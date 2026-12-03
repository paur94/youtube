import "server-only";

import { readFile } from "node:fs/promises";

import type Anthropic from "@anthropic-ai/sdk";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";

import { db } from "@/db";
import { assets, characters, productionPlans, productionScenes, sceneCharacters, shortGenerations, storyCharacters } from "@/db/schema";
import { pickTailCandidates } from "@/lib/continuity/frames";
import type { ClipEnding, ClipEndingOutput, FrameCandidate } from "@/lib/continuity/state";
import { effectiveTransition } from "@/lib/continuity/story";
import { kidsContentKey, readGateState } from "@/lib/generation-qc";
import { readSceneFrames } from "@/lib/kling";
import { resolveLook } from "@/lib/production";
import {
  buildCorrectedPrompt,
  checkPlanRules,
  consistencyCheck,
  criticalIssues,
  type PlanContinuity,
  pickFrameTimes,
  preflightResultSchema,
  type QcIssue,
  type QcScene,
  readSceneContinuity,
  readVisionReport,
  type SceneContinuity,
  sceneQcState,
  stripCorrections,
  toQcIssues,
  visionClipResultSchema,
  visionResultSchema,
  toQcScene,
  type VisionReport,
  visionStatus,
} from "@/lib/story-qc";
import type { ShortPart } from "@/lib/shorts";
import { buildClipEndingText, buildPreflightPrompt, buildVisionText, CLIP_ENDING_RULES, VISION_SYSTEM_PROMPT } from "@/server/ai/qc-prompt";
import { getClaudeClient, getClaudeConfig, NOT_CONFIGURED_MESSAGE, runStructuredGeneration, type StructuredResult } from "@/server/ai/claude";
import { getOpenAIConfig, OPENAI_NOT_CONFIGURED_MESSAGE, runOpenAIStructuredGeneration } from "@/server/ai/openai";
import { downscaleImage, extractFrames, FfmpegError, getFfmpegVersion, measureTailBlur, probeMedia } from "@/server/media/ffmpeg";
import { resolveMediaPath, saveMedia } from "@/server/media/storage";

import { sceneContinuity } from "../continuity/service";
import { pickCharacterReferences } from "../production/service";

export type QcResult = { ok: true; message: string } | { ok: false; message: string };

/** Reference images per vision call: enough to pin down the cast without paying for a gallery. */
const MAX_VISION_REFERENCES = 4;
const MAX_FRAMES = 8;

// ---------- Loading ----------

type SceneRow = typeof productionScenes.$inferSelect;

export type SceneQc = {
  scene: SceneRow;
  qc: QcScene;
  continuity: SceneContinuity;
  rules: QcIssue[];
  state: ReturnType<typeof sceneQcState>;
};

/** Every scene of a plan with its rule checks (which need the earlier scenes) and stored QC state. */
export async function loadPlanQc(planId: string) {
  const [plan] = await db.select().from(productionPlans).where(eq(productionPlans.id, planId));
  if (!plan) return null;
  const scenes = await db
    .select()
    .from(productionScenes)
    .where(eq(productionScenes.planId, planId))
    .orderBy(asc(productionScenes.position), asc(productionScenes.createdAt));
  const sceneIds = scenes.map((s) => s.id);
  const links = sceneIds.length
    ? await db
        .select({
          sceneId: sceneCharacters.sceneId,
          id: characters.id,
          name: characters.name,
          visualDescription: characters.visualDescription,
          looks: characters.looks,
          lookId: sceneCharacters.lookId,
          primaryReferenceId: characters.primaryReferenceId,
        })
        .from(sceneCharacters)
        .innerJoin(characters, eq(sceneCharacters.characterId, characters.id))
        .where(inArray(sceneCharacters.sceneId, sceneIds))
        .orderBy(asc(characters.name))
    : [];
  const characterIds = [...new Set(links.map((l) => l.id))];
  const withReference = new Set(
    characterIds.length
      ? (
          await db
            .select({ characterId: assets.characterId })
            .from(assets)
            .where(and(inArray(assets.characterId, characterIds), eq(assets.kind, "image"), eq(assets.status, "approved")))
        ).map((r) => r.characterId)
      : [],
  );

  const qcScenes: QcScene[] = scenes.map((scene, i) =>
    toQcScene(
      scene,
      i + 1,
      links
        .filter((l) => l.sceneId === scene.id)
        .map((l) => ({ name: l.name, visualDescription: resolveLook(l, l.lookId).visualDescription, hasReference: withReference.has(l.id) })),
    ),
  );
  const rules = checkPlanRules(qcScenes);
  const rows: SceneQc[] = scenes.map((scene, i) => {
    const continuity = readSceneContinuity(scene.continuity);
    const sceneRules = rules.get(scene.id) ?? [];
    return { scene, qc: qcScenes[i], continuity, rules: sceneRules, state: sceneQcState(qcScenes[i], sceneRules, continuity) };
  });
  return { plan, scenes: rows, links };
}

export async function loadSceneQc(sceneId: string) {
  const [row] = await db.select({ planId: productionScenes.planId }).from(productionScenes).where(eq(productionScenes.id, sceneId));
  if (!row) return null;
  const plan = await loadPlanQc(row.planId);
  const scene = plan?.scenes.find((s) => s.scene.id === sceneId);
  return plan && scene ? { ...plan, current: scene } : null;
}

/** Hash of everything that shapes the scene's clip; a pre-generation review or approval only counts for it. */
export function sceneContentKey(s: SceneQc, plan: { visualStyle: string | null }, continuityKey = "") {
  const frames = readSceneFrames(s.continuity);
  return kidsContentKey({
    continuity: continuityKey,
    visualPrompt: s.scene.visualPrompt,
    action: s.scene.action,
    setting: s.scene.setting,
    dialogue: s.scene.dialogue,
    durationSeconds: s.scene.durationSeconds,
    negativePrompt: s.scene.negativePrompt,
    visualStyle: plan.visualStyle,
    characters: s.qc.characters,
    middleAssetIds: frames.middleAssetIds,
    endAssetId: frames.endAssetId,
    referenceAssetIds: s.continuity.referenceAssetIds,
  });
}

/** Issues that still count: not dismissed and not already written into the prompt as a correction. */
export function settled(continuity: SceneContinuity) {
  return [...continuity.dismissed, ...(continuity.corrected ?? [])];
}

/** Critical, unresolved preflight issues. Generating with any of these would waste money. */
export function generationBlockers(scene: SceneQc) {
  return criticalIssues(scene.state.issues, settled(scene.continuity));
}

export async function sceneGenerationBlockers(sceneId: string) {
  const loaded = await loadSceneQc(sceneId);
  return loaded ? generationBlockers(loaded.current) : [];
}

// ---------- Logging ----------

export async function logUsage(planId: string, kind: string, result: StructuredResult<unknown>) {
  await db.insert(shortGenerations).values({
    planId,
    kind,
    ok: result.ok,
    model: result.model,
    inputTokens: result.usage?.inputTokens ?? null,
    outputTokens: result.usage?.outputTokens ?? null,
    cacheReadTokens: result.usage?.cacheReadTokens ?? null,
    cacheWriteTokens: result.usage?.cacheWriteTokens ?? null,
    durationMs: result.durationMs,
    error: result.ok ? null : result.message,
  });
}

// ---------- Stage 1: Claude preflight ----------

/**
 * One text-only Claude call for the whole plan: shot lists, continuity bible and logical issues.
 * Skipped when every scene was already checked with its current script, unless forced.
 */
export async function runPreflight(planId: string, force = false): Promise<QcResult> {
  const loaded = await loadPlanQc(planId);
  if (!loaded) return { ok: false, message: "Plan not found" };
  if (!loaded.scenes.length) return { ok: false, message: "The plan has no scenes" };
  // Checks made before continuity planning existed have no plan yet, so they don't count as current here.
  if (!force && loaded.plan.continuity && loaded.scenes.every((s) => s.state.preflightCurrent && s.continuity.preflight?.plan)) {
    return { ok: true, message: "Every scene was already checked with its current script. Nothing was sent to Claude." };
  }
  const client = getClaudeClient();
  if (!client) return { ok: false, message: NOT_CONFIGURED_MESSAGE };

  const referenceLabels = await labelSceneReferences(loaded.scenes.flatMap((s) => s.continuity.referenceAssetIds));
  const cast = new Map<string, { name: string; visualDescription: string; references: number }>();
  for (const s of loaded.scenes) {
    for (const c of s.qc.characters) cast.set(c.name, { name: c.name, visualDescription: c.visualDescription, references: c.hasReference ? 1 : 0 });
  }
  const prompt = buildPreflightPrompt({
    title: loaded.plan.title,
    visualStyle: loaded.plan.visualStyle,
    characters: [...cast.values()],
    scenes: loaded.scenes.map((s) => ({
      ...s.qc,
      visualPrompt: stripCorrections(s.qc.visualPrompt),
      referenceLabels: s.continuity.referenceAssetIds.map((id) => referenceLabels.get(id) ?? "image"),
    })),
  });
  const config = getClaudeConfig();
  const result = await runStructuredGeneration(
    client,
    // Two full scene states per scene make the output several times longer than the shot lists alone.
    { ...prompt, model: config.model, effort: config.effort, maxTokens: 64_000, subject: "story QC" },
    preflightResultSchema,
  );
  await logUsage(planId, "qc_preflight", result);
  if (!result.ok) return { ok: false, message: result.message };

  const now = new Date().toISOString();
  let flagged = 0;
  await db.transaction(async (tx) => {
    for (const s of loaded.scenes) {
      const out = result.data.scenes.find((r) => Number(r.sceneNumber) === s.qc.number);
      if (!out) continue;
      const issues = toQcIssues("ai", out.issues);
      if (issues.some((i) => i.severity === "critical")) flagged++;
      const continuity: SceneContinuity = {
        ...s.continuity,
        preflight: {
          specHash: s.state.specHash,
          checkedAt: now,
          model: result.model,
          shots: out.shots,
          issues,
          promptAdditions: out.promptAdditions.trim(),
          plan: out.continuity,
        },
        // Corrections for issues that no longer exist are forgotten.
        corrected: (s.continuity.corrected ?? []).filter((id) => issues.some((i) => i.id === id)),
      };
      await tx.update(productionScenes).set({ continuity }).where(eq(productionScenes.id, s.scene.id));
    }
    const plan: PlanContinuity = { bible: result.data.bible, checkedAt: now, model: result.model };
    await tx.update(productionPlans).set({ continuity: plan }).where(eq(productionPlans.id, planId));
  });
  return {
    ok: true,
    message: flagged
      ? `Story checked. ${flagged} scene${flagged === 1 ? " has" : "s have"} critical issues to fix before generating.`
      : "Story checked. No critical contradictions found.",
  };
}

async function labelSceneReferences(ids: string[]) {
  const labels = new Map<string, string>();
  if (!ids.length) return labels;
  const rows = await db
    .select({ id: assets.id, revision: assets.revision, characterName: characters.name, sceneTitle: productionScenes.title })
    .from(assets)
    .leftJoin(characters, eq(assets.characterId, characters.id))
    .leftJoin(productionScenes, eq(assets.sceneId, productionScenes.id))
    .where(inArray(assets.id, [...new Set(ids)]));
  for (const r of rows) labels.set(r.id, r.characterName ? `${r.characterName} reference` : `keyframe from "${r.sceneTitle ?? "a scene"}" r${r.revision}`);
  return labels;
}

// ---------- Stage 2: vision check ----------

export function imageBlock(jpeg: Buffer): Anthropic.Beta.BetaImageBlockParam {
  return { type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpeg.toString("base64") } };
}

/** A reference as a small JPEG; without FFmpeg, the original when the API accepts it as is. */
export async function referenceImage(asset: typeof assets.$inferSelect, ffmpeg: boolean): Promise<Anthropic.Beta.BetaImageBlockParam | null> {
  if (!asset.filePath) return null;
  if (ffmpeg) return imageBlock(await downscaleImage(asset.filePath));
  const file = resolveMediaPath(asset.filePath);
  const type = asset.contentType as "image/jpeg" | "image/png" | "image/webp" | "image/gif" | null;
  if (!file || !type || !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(type) || (asset.sizeBytes ?? 0) > 4_000_000) return null;
  return { type: "image", source: { type: "base64", media_type: type, data: (await readFile(file)).toString("base64") } };
}

/**
 * Compares a generated clip (or keyframe) with the story: frames at every shot, the character and
 * scene references, the script and the continuity bible. The report is saved on the asset and reused
 * until the script changes, so each clip is paid for once.
 */
export async function runVisionCheck(assetId: string, force = false): Promise<QcResult & { status?: string }> {
  const [asset] = await db.select().from(assets).where(eq(assets.id, assetId));
  if (!asset?.sceneId) return { ok: false, message: "Only scene assets can be inspected" };
  if (!asset.filePath || !resolveMediaPath(asset.filePath)) return { ok: false, message: "The file isn't stored locally, so it can't be inspected" };
  const loaded = await loadSceneQc(asset.sceneId);
  if (!loaded) return { ok: false, message: "Scene not found" };
  const { current, plan, links } = loaded;

  const existing = readVisionReport(asset.metadata);
  // Clips inspected before ending analysis existed are worth one more look: the next scene continues from them.
  if (!force && existing && existing.specHash === current.state.specHash && (asset.kind === "image" || existing.ending)) {
    return { ok: true, message: "Already inspected against the current script. Nothing was sent to OpenAI." };
  }
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return { ok: false, message: OPENAI_NOT_CONFIGURED_MESSAGE };
  const ffmpeg = Boolean(await getFfmpegVersion());
  const isImage = asset.kind === "image";
  if (!isImage && !ffmpeg) return { ok: false, message: "FFmpeg is needed to extract frames from the clip. Install it or set FFMPEG_PATH." };

  const shots = current.state.preflightCurrent ? (current.continuity.preflight?.shots ?? []) : [];
  let frames: { time: number; jpeg: Buffer }[] = [];
  let tail: TailFrame[] = [];
  let still: Anthropic.Beta.BetaImageBlockParam | null = null;
  try {
    if (isImage) {
      still = await referenceImage(asset, ffmpeg);
      if (!still) return { ok: false, message: "This image format can't be inspected without FFmpeg" };
    } else {
      const probe = await probeMedia(asset.filePath);
      const duration = probe.durationSeconds ?? (asset.durationSeconds ? Number(asset.durationSeconds) : current.scene.durationSeconds);
      // Two spread frames fewer, because the clip's last second gets its own candidates.
      frames = await extractFrames(asset.filePath, pickFrameTimes(duration, shots, MAX_FRAMES - 2));
      tail = await tailCandidates(asset.filePath, duration);
    }
  } catch (error) {
    return { ok: false, message: error instanceof FfmpegError ? error.message : "Could not read frames from the file" };
  }

  // Character references (primary first) and the scene's own extra references, capped to keep the call cheap.
  const linked = links.filter((l) => l.sceneId === current.scene.id);
  const characterRefs = await pickCharacterReferences(linked, current.continuity.referenceAssetIds);
  const sceneRefs = current.continuity.referenceAssetIds.length
    ? (await db.select().from(assets).where(and(inArray(assets.id, current.continuity.referenceAssetIds), ne(assets.status, "rejected")))).filter(
        (a) => !characterRefs.some((r) => r.asset.id === a.id),
      )
    : [];
  const refs = [
    ...characterRefs.map((r) => ({ label: `${r.names.join(" and ")} (character reference)`, asset: r.asset })),
    ...sceneRefs.map((a) => ({ label: `scene reference r${a.revision}`, asset: a })),
  ].slice(0, MAX_VISION_REFERENCES);

  // OpenAI takes every image before the text, so a numbered legend says which image is which.
  const images: string[] = [];
  const legend: string[] = [];
  const referenceLabels: string[] = [];
  const attach = (block: Anthropic.Beta.BetaImageBlockParam, label: string) => {
    if (block.source.type !== "base64") return false;
    images.push(`data:${block.source.media_type};base64,${block.source.data}`);
    legend.push(`Image ${images.length}: ${label}`);
    return true;
  };
  for (const ref of refs) {
    const block = await referenceImage(ref.asset, ffmpeg).catch(() => null);
    if (block && attach(block, `reference: ${ref.label}`)) referenceLabels.push(ref.label);
  }
  if (still) {
    attach(still, "keyframe to inspect");
  } else {
    for (const f of frames) attach(imageBlock(f.jpeg), `clip frame at ${f.time}s`);
    tail.forEach((f, i) =>
      attach(
        imageBlock(f.jpeg),
        `TAIL candidate ${i + 1} at ${f.time.toFixed(2)}s${f.last ? " (the clip's true final frame)" : ""}${f.blur !== null ? `, blur score ${f.blur.toFixed(1)}` : ""}`,
      ),
    );
  }
  // What the clip was supposed to end on, and what the next scene needs from it.
  const continuity = tail.length ? await sceneContinuity(loaded, current.scene.id) : null;
  const self = continuity?.inputs[continuity.index];
  const next = continuity?.inputs[continuity.index + 1];
  const nextTransition = continuity && next ? effectiveTransition(continuity.inputs, continuity.index + 1) : null;
  const text = [
    `Attached images, in order:\n${legend.join("\n")}`,
    buildVisionText({
      scene: current.qc,
      shots,
      bible: plan.continuity?.bible ?? null,
      frameTimes: frames.map((f) => f.time),
      referenceLabels,
      isImage,
    }),
    ...(tail.length
      ? [
          buildClipEndingText({
            candidates: tail.length,
            expectedEnd: self?.plan && self.planCurrent ? self.plan.endState : null,
            next: next ? { number: next.number, transition: nextTransition?.type ?? null, start: next.plan?.startState ?? null } : null,
          }),
        ]
      : []),
  ].join("\n\n");

  const config = getOpenAIConfig();
  const request = {
    system: tail.length ? `${VISION_SYSTEM_PROMPT}\n\n${CLIP_ENDING_RULES}` : VISION_SYSTEM_PROMPT,
    user: text,
    images,
    model: config.model,
    effort: config.effort,
    // The ending adds a full scene state to the answer.
    maxOutputTokens: tail.length ? 24_000 : 16_000,
    subject: "vision check",
    name: "vision_check",
  };
  const result = tail.length
    ? await runOpenAIStructuredGeneration({ apiKey }, request, visionClipResultSchema)
    : await runOpenAIStructuredGeneration({ apiKey }, request, visionResultSchema);
  await logUsage(plan.id, "qc_vision", result);
  if (!result.ok) return { ok: false, message: result.message };

  const report: VisionReport = {
    specHash: current.state.specHash,
    checkedAt: new Date().toISOString(),
    model: result.model,
    frames: result.data.frames,
    issues: toQcIssues("vision", result.data.issues),
    thumbnail: result.data.thumbnail,
    summary: result.data.summary.trim(),
    promptAdditions: result.data.promptAdditions.trim(),
  };
  if ("ending" in result.data) report.ending = await toClipEnding(result.data.ending as ClipEndingOutput, tail, current.scene.id);
  // Re-read inside the update so a concurrent metadata change (e.g. a download error note) isn't lost.
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ metadata: assets.metadata }).from(assets).where(eq(assets.id, asset.id)).for("update");
    await tx.update(assets).set({ metadata: { ...(row?.metadata ?? {}), qc: report } }).where(eq(assets.id, asset.id));
  });
  const status = visionStatus(report, current.state.specHash, current.continuity.dismissed);
  const critical = report.issues.filter((i) => i.severity === "critical").length;
  return {
    ok: true,
    status,
    message:
      status === "fail"
        ? `Inspected: ${critical} critical mismatch${critical === 1 ? "" : "es"} with the story. Fix the prompt and regenerate.`
        : status === "warn"
          ? "Inspected: minor mismatches only. Review them."
          : "Inspected: the picture matches the story.",
  };
}

// ---------- Clip ending (Story Continuity Engine) ----------

type TailFrame = { time: number; blur: number | null; last: boolean; jpeg: Buffer };

/**
 * Candidate continuity frames from the clip's last second: blur is measured locally on every frame, then the true
 * final frame and the sharpest frame of each earlier window are extracted. Empty when FFmpeg can't measure them;
 * the inspection then runs without ending analysis.
 */
async function tailCandidates(filePath: string, duration: number): Promise<TailFrame[]> {
  try {
    const picked = pickTailCandidates(await measureTailBlur(filePath, duration));
    const out: TailFrame[] = [];
    for (const p of picked) {
      // A millisecond before the frame's timestamp, so the seek can't land past the clip's final frame.
      const [frame] = await extractFrames(filePath, [Math.max(0, p.time - 0.001)]).catch(() => []);
      if (frame) out.push({ ...p, jpeg: frame.jpeg });
    }
    return out;
  } catch (error) {
    console.error("tailCandidates failed", error);
    return [];
  }
}

/** Saves the candidate previews and resolves the inspector's pick to a clip time. */
async function toClipEnding(out: ClipEndingOutput, tail: TailFrame[], sceneId: string): Promise<ClipEnding> {
  const candidates: FrameCandidate[] = [];
  for (const [i, f] of tail.entries()) {
    const saved = await saveMedia(new Uint8Array(f.jpeg), "image/jpeg", `scenes/${sceneId}/frames`).catch(() => null);
    candidates.push({
      time: f.time,
      blur: f.blur,
      filePath: saved?.filePath ?? null,
      problems: out.candidateNotes.find((n) => Math.round(n.candidate) === i + 1)?.problems.trim() ?? "",
      last: f.last,
    });
  }
  const chosen = tail[Math.round(out.bestFrame.candidate) - 1] ?? tail[tail.length - 1];
  let verdict = out.bestFrame.verdict;
  // Keep the verdict consistent with the frame actually picked.
  if (verdict === "use_nearby" && chosen.last) verdict = "use_last";
  if (verdict === "use_last" && !chosen.last) verdict = "use_nearby";
  return {
    state: out.state,
    matchesPlan: out.matchesPlan,
    summary: out.summary.trim(),
    candidates,
    best: {
      time: chosen.time,
      verdict,
      reason: out.bestFrame.reason.trim(),
      transitionImagePrompt: verdict === "needs_transition_image" ? out.bestFrame.transitionImagePrompt.trim() : "",
    },
  };
}

// ---------- Corrections and regeneration ----------

/** The newest inspected video of the scene that failed: its findings feed the corrected prompt. */
function latestFailedReport(sceneAssets: (typeof assets.$inferSelect)[], scene: SceneQc) {
  for (const a of sceneAssets) {
    const report = readVisionReport(a.metadata);
    if (report && visionStatus(report, scene.state.specHash, scene.continuity.dismissed) === "fail") return report;
  }
  return null;
}

/**
 * Appends explicit visual requirements for every open issue (script rules, Claude preflight and the
 * last failed vision check) to the scene's visual prompt. The previous prompt is kept in the history.
 */
export async function applyPromptCorrections(sceneId: string): Promise<QcResult> {
  const loaded = await loadSceneQc(sceneId);
  if (!loaded) return { ok: false, message: "Scene not found" };
  const s = loaded.current;
  const sceneAssets = await db.select().from(assets).where(eq(assets.sceneId, sceneId)).orderBy(desc(assets.revision));
  const failed = latestFailedReport(sceneAssets, s);
  const dismissed = new Set(s.continuity.dismissed);
  const open = [...s.state.issues, ...(failed?.issues ?? [])].filter((i) => !dismissed.has(i.id));
  // The pre-generation review of the current version adds its open findings and requirements too.
  const review = readGateState(s.continuity.gate).review;
  const continuityKey = (await sceneContinuity(loaded, sceneId))?.key ?? "";
  const reviewCurrent = review && review.contentKey === sceneContentKey(s, loaded.plan, continuityKey) ? review : null;
  const reviewFixes = (reviewCurrent?.checks ?? []).filter((c) => c.status !== "passed" && c.fix && !dismissed.has(c.id)).map((c) => c.fix!);
  const additions = [
    s.state.preflightCurrent ? (s.continuity.preflight?.promptAdditions ?? "") : "",
    failed?.promptAdditions ?? "",
    reviewCurrent?.promptAdditions ?? "",
    ...reviewFixes,
  ];
  const corrected = buildCorrectedPrompt(s.scene.visualPrompt, open, additions);
  if (!corrected || corrected === s.scene.visualPrompt) return { ok: true, message: "No corrections needed: the prompt already covers every open issue." };

  const continuity: SceneContinuity = {
    ...s.continuity,
    corrected: [...new Set([...(s.continuity.corrected ?? []), ...open.filter((i) => i.source !== "rules").map((i) => i.id)])],
    promptHistory: [{ prompt: s.scene.visualPrompt, replacedAt: new Date().toISOString(), reason: "Automatic continuity correction" }, ...s.continuity.promptHistory].slice(0, 10),
  };
  await db.update(productionScenes).set({ visualPrompt: corrected, continuity }).where(eq(productionScenes.id, sceneId));
  return { ok: true, message: "Continuity requirements added to the visual prompt. The previous prompt is kept in the history." };
}

export async function restorePreviousPrompt(sceneId: string): Promise<QcResult> {
  const [scene] = await db.select().from(productionScenes).where(eq(productionScenes.id, sceneId));
  if (!scene) return { ok: false, message: "Scene not found" };
  const continuity = readSceneContinuity(scene.continuity);
  const [previous, ...rest] = continuity.promptHistory;
  if (!previous) return { ok: false, message: "There is no earlier prompt" };
  await db
    .update(productionScenes)
    .set({ visualPrompt: previous.prompt, continuity: { ...continuity, promptHistory: rest, corrected: [] } })
    .where(eq(productionScenes.id, sceneId));
  return { ok: true, message: "Previous visual prompt restored" };
}

export async function updateSceneContinuity(sceneId: string, change: (c: SceneContinuity) => SceneContinuity) {
  const [scene] = await db.select({ continuity: productionScenes.continuity }).from(productionScenes).where(eq(productionScenes.id, sceneId));
  if (!scene) return false;
  await db.update(productionScenes).set({ continuity: change(readSceneContinuity(scene.continuity)) }).where(eq(productionScenes.id, sceneId));
  return true;
}

/** Scenes whose current final clip, or newest inspected clip, failed the vision check. */
export async function scenesNeedingRegeneration(planId: string) {
  const loaded = await loadPlanQc(planId);
  if (!loaded) return [];
  const ids = loaded.scenes.map((s) => s.scene.id);
  const sceneAssets = ids.length
    ? await db.select().from(assets).where(and(inArray(assets.sceneId, ids), eq(assets.kind, "video"))).orderBy(desc(assets.revision))
    : [];
  return loaded.scenes.filter((s) => {
    const own = sceneAssets.filter((a) => a.sceneId === s.scene.id);
    const final = own.find((a) => a.id === s.scene.selectedAssetId);
    const inspected = final && readVisionReport(final.metadata) ? final : own.find((a) => readVisionReport(a.metadata));
    return inspected ? visionStatus(readVisionReport(inspected.metadata), s.state.specHash, s.continuity.dismissed) === "fail" : false;
  });
}

// ---------- Stage 3: publishing ----------

export type ConsistencyItem = { sceneId: string | null; assetId: string | null; label: string };

/**
 * The story-consistency check for a Short (one clip) or a full video (many). Combines the preflight
 * criticals of each scene with the vision report of the exact clip being published.
 */
export async function evaluateConsistency(items: ConsistencyItem[], plans = new Map<string, ReturnType<typeof loadPlanQc>>()) {
  const usable = items.filter((i): i is ConsistencyItem & { sceneId: string } => Boolean(i.sceneId));
  if (!usable.length) return null;
  const [planRow] = await db.select({ planId: productionScenes.planId }).from(productionScenes).where(eq(productionScenes.id, usable[0].sceneId));
  if (planRow && !plans.has(planRow.planId)) plans.set(planRow.planId, loadPlanQc(planRow.planId));
  const plan = planRow ? await plans.get(planRow.planId)! : null;
  const assetIds = usable.map((i) => i.assetId).filter((id): id is string => Boolean(id));
  const reports = new Map(
    (assetIds.length ? await db.select({ id: assets.id, metadata: assets.metadata }).from(assets).where(inArray(assets.id, assetIds)) : []).map((a) => [
      a.id,
      readVisionReport(a.metadata),
    ]),
  );

  const results = usable.map((item) => {
    const s = plan?.scenes.find((x) => x.scene.id === item.sceneId);
    const report = item.assetId ? (reports.get(item.assetId) ?? null) : null;
    const dismissed = s ? settled(s.continuity) : [];
    return consistencyCheck({
      sceneLabel: item.label,
      preflightCritical: s ? generationBlockers(s) : [],
      vision: report,
      visionStatus: visionStatus(report, s?.state.specHash ?? null, s?.continuity.dismissed ?? []),
      dismissed,
    });
  });
  const status = results.some((r) => r.status === "fail") ? "fail" : results.some((r) => r.status === "warn") ? "warn" : "pass";
  const details = results.flatMap((r) => (status === "pass" ? r.details : r.details.filter((d) => !d.includes("matches the story"))));
  return { status, details: details.slice(0, 8) } as const;
}

/**
 * Why an approved asset can't become the scene's final yet, or null. A replacement must pass the
 * vision check before it takes over, so the current final stays in place until then. Without Claude
 * configured, only known failures block, so the studio keeps working.
 */
export async function selectionBlocker(sceneId: string, assetId: string) {
  const loaded = await loadSceneQc(sceneId);
  if (!loaded) return null;
  const s = loaded.current;
  const [asset] = await db.select().from(assets).where(eq(assets.id, assetId));
  if (!asset) return null;
  const report = readVisionReport(asset.metadata);
  const status = visionStatus(report, s.state.specHash, s.continuity.dismissed);
  if (status === "fail") {
    const first = criticalIssues(report!.issues, s.continuity.dismissed)[0];
    return `This version doesn't match the story${first ? `: ${first.message}` : ""}. Fix the prompt and regenerate, or dismiss the issue after checking it yourself.`;
  }
  const replacing = s.scene.selectedAssetId && s.scene.selectedAssetId !== assetId;
  if (replacing && asset.kind === "video" && (status === "unchecked" || status === "stale") && getOpenAIConfig().configured) {
    return "Inspect this replacement with the vision check first. The current final clip stays in place until a replacement passes.";
  }
  return null;
}

/**
 * Re-generates only the scenes whose clip failed the vision check. Nothing is corrected or approved
 * automatically: each scene goes out only when its corrected version passed the pre-generation QC and a
 * person approved it, with the model and start image they approved. Originals stay selected until a
 * replacement passes review.
 */
export async function regenerateFailedScenes(
  planId: string,
  approvedRequest: (sceneId: string) => Promise<{ modelId: string; startAssetId: string | null } | { problem: string }>,
  submit: (sceneId: string, modelId: string, startAssetId: string | null) => Promise<QcResult>,
): Promise<QcResult> {
  const failed = await scenesNeedingRegeneration(planId);
  if (!failed.length) return { ok: true, message: "No scene has a clip that failed the vision check." };

  const outcomes: string[] = [];
  let submitted = 0;
  for (const s of failed) {
    const label = `Scene ${s.qc.number}`;
    const request = await approvedRequest(s.scene.id);
    if ("problem" in request) {
      outcomes.push(`${label}: ${request.problem}`);
      continue;
    }
    const result = await submit(s.scene.id, request.modelId, request.startAssetId);
    if (result.ok) submitted++;
    else outcomes.push(`${label}: ${result.message}`);
  }
  const message = `Resubmitted ${submitted} of ${failed.length} failed scene${failed.length === 1 ? "" : "s"}.${outcomes.length ? ` ${outcomes.join(" · ")}` : ""}`;
  return { ok: submitted > 0, message };
}

type ShortRef = { id: string; sceneId: string | null; sourceAssetId: string | null; sceneNumber: number; parts: ShortPart[] | null };

/** The clip(s) a Short is made of: one scene, or every part of a merged Short. */
function shortItems(short: Omit<ShortRef, "id">): ConsistencyItem[] {
  return short.parts?.length
    ? short.parts.map((p) => ({ sceneId: p.sceneId, assetId: p.assetId, label: `Scene ${p.sceneNumber}` }))
    : [{ sceneId: short.sceneId, assetId: short.sourceAssetId, label: `Scene ${short.sceneNumber}` }];
}

export function shortConsistency(short: Omit<ShortRef, "id">, plans?: Map<string, ReturnType<typeof loadPlanQc>>) {
  return evaluateConsistency(shortItems(short), plans);
}

/** Consistency of many Shorts (list pages), loading each plan once. */
export async function shortsConsistency(shorts: ShortRef[]) {
  const plans = new Map<string, ReturnType<typeof loadPlanQc>>();
  const results = new Map<string, Awaited<ReturnType<typeof evaluateConsistency>>>();
  for (const short of shorts) results.set(short.id, await shortConsistency(short, plans));
  return results;
}

export function videoConsistency(video: { clips: { sceneId: string | null; assetId: string; sceneNumber: number }[] }) {
  return evaluateConsistency(video.clips.map((c) => ({ sceneId: c.sceneId, assetId: c.assetId, label: `Scene ${c.sceneNumber}` })));
}

/**
 * A reviewer accepts every open critical issue of the clip(s) after checking them: the script
 * criticals of each scene and the vision criticals of the exact clip. Same effect as dismissing
 * each issue by hand, so it also unblocks approval and upload. Returns how many were dismissed.
 */
export async function acceptCriticalIssues(items: ConsistencyItem[]) {
  const plans = new Map<string, ReturnType<typeof loadPlanQc>>();
  let accepted = 0;
  for (const item of items) {
    if (!item.sceneId) continue;
    const [row] = await db.select({ planId: productionScenes.planId }).from(productionScenes).where(eq(productionScenes.id, item.sceneId));
    if (!row) continue;
    if (!plans.has(row.planId)) plans.set(row.planId, loadPlanQc(row.planId));
    const s = (await plans.get(row.planId))?.scenes.find((x) => x.scene.id === item.sceneId);
    if (!s) continue;
    const [asset] = item.assetId ? await db.select({ metadata: assets.metadata }).from(assets).where(eq(assets.id, item.assetId)) : [];
    const report = asset ? readVisionReport(asset.metadata) : null;
    const ids = [...generationBlockers(s), ...(report ? criticalIssues(report.issues, s.continuity.dismissed) : [])].map((i) => i.id);
    if (!ids.length) continue;
    await updateSceneContinuity(s.scene.id, (c) => ({ ...c, dismissed: [...new Set([...c.dismissed, ...ids])] }));
    accepted += ids.length;
  }
  return accepted;
}

export function acceptShortCriticalIssues(short: Omit<ShortRef, "id">) {
  return acceptCriticalIssues(shortItems(short));
}

export function acceptVideoCriticalIssues(video: { clips: { sceneId: string | null; assetId: string; sceneNumber: number }[] }) {
  return acceptCriticalIssues(video.clips.map((c) => ({ sceneId: c.sceneId, assetId: c.assetId, label: `Scene ${c.sceneNumber}` })));
}

/** Refuses an upload while the published clip(s) have unresolved critical story mismatches. */
export function consistencyPublishBlocker(result: Awaited<ReturnType<typeof evaluateConsistency>>) {
  return result?.status === "fail" ? `Story consistency: ${result.details[0] ?? "unresolved critical issues"}` : null;
}

/**
 * Images that can be attached as scene references: every image generated for the story (any scene,
 * approved or still awaiting review) and the approved references of the story's characters.
 * This scene's own images come first.
 */
export async function getReferenceCandidates(input: { planId: string; sceneId: string; storyId: string | null; characterIds: string[] }) {
  const storyCast = input.storyId
    ? (await db.select({ id: storyCharacters.characterId }).from(storyCharacters).where(eq(storyCharacters.storyId, input.storyId))).map((r) => r.id)
    : [];
  const castIds = [...new Set([...input.characterIds, ...storyCast])];
  const [sceneImages, characterImages] = await Promise.all([
    db
      .select({
        id: assets.id,
        status: assets.status,
        revision: assets.revision,
        filePath: assets.filePath,
        sourceUrl: assets.sourceUrl,
        contentType: assets.contentType,
        sceneId: productionScenes.id,
        sceneTitle: productionScenes.title,
        position: productionScenes.position,
      })
      .from(assets)
      .innerJoin(productionScenes, eq(assets.sceneId, productionScenes.id))
      .where(and(eq(productionScenes.planId, input.planId), eq(assets.kind, "image"), ne(assets.status, "rejected")))
      .orderBy(asc(productionScenes.position), desc(assets.revision)),
    castIds.length
      ? db
          .select({
            id: assets.id,
            status: assets.status,
            revision: assets.revision,
            filePath: assets.filePath,
            sourceUrl: assets.sourceUrl,
            contentType: assets.contentType,
            name: characters.name,
          })
          .from(assets)
          .innerJoin(characters, eq(assets.characterId, characters.id))
          .where(and(inArray(assets.characterId, castIds), eq(assets.kind, "image"), eq(assets.status, "approved")))
          .orderBy(asc(characters.name), desc(assets.revision))
      : Promise.resolve([]),
  ]);
  const own = sceneImages.filter((a) => a.sceneId === input.sceneId);
  const others = sceneImages.filter((a) => a.sceneId !== input.sceneId);
  const base = (a: { id: string; status: (typeof sceneImages)[number]["status"]; filePath: string | null; sourceUrl: string | null; contentType: string | null }) => ({
    id: a.id,
    status: a.status,
    filePath: a.filePath,
    sourceUrl: a.sourceUrl,
    contentType: a.contentType,
  });
  return [
    ...own.map((a) => ({ ...base(a), group: "This scene", label: `r${a.revision}` })),
    ...others.map((a) => ({
      ...base(a),
      group: "Other scenes in this story",
      label: `Scene ${a.position + 1} “${a.sceneTitle}” r${a.revision}`,
    })),
    ...characterImages.map((a) => ({ ...base(a), group: "Characters", label: `${a.name} r${a.revision}` })),
  ];
}

/** Per-scene QC overview for the plan page. */
export async function getPlanQcOverview(planId: string) {
  const loaded = await loadPlanQc(planId);
  if (!loaded) return null;
  const finalIds = loaded.scenes.map((s) => s.scene.selectedAssetId).filter((id): id is string => Boolean(id));
  const finals = new Map(
    (finalIds.length ? await db.select({ id: assets.id, metadata: assets.metadata }).from(assets).where(inArray(assets.id, finalIds)) : []).map((a) => [
      a.id,
      readVisionReport(a.metadata),
    ]),
  );
  const failing = new Set((await scenesNeedingRegeneration(planId)).map((s) => s.scene.id));
  return {
    bible: loaded.plan.continuity,
    scenes: loaded.scenes.map((s) => ({
      id: s.scene.id,
      number: s.qc.number,
      title: s.scene.title,
      issues: s.state.issues,
      settled: settled(s.continuity),
      preflightCurrent: s.state.preflightCurrent,
      finalVision: s.scene.selectedAssetId
        ? visionStatus(finals.get(s.scene.selectedAssetId) ?? null, s.state.specHash, s.continuity.dismissed)
        : null,
      needsRegeneration: failing.has(s.scene.id),
    })),
  };
}

/** Everything the Shorts Studio shows about the story consistency of a Short's source clip. */
export async function getShortStoryQc(short: { sceneId: string | null; sourceAssetId: string | null }) {
  if (!short.sceneId) return null;
  const loaded = await loadSceneQc(short.sceneId);
  if (!loaded) return null;
  const s = loaded.current;
  const [asset] = short.sourceAssetId ? await db.select({ metadata: assets.metadata }).from(assets).where(eq(assets.id, short.sourceAssetId)) : [];
  const report = asset ? readVisionReport(asset.metadata) : null;
  return {
    sceneId: s.scene.id,
    planId: s.scene.planId,
    preflightIssues: s.state.issues,
    settled: settled(s.continuity),
    dismissed: s.continuity.dismissed,
    report,
    status: visionStatus(report, s.state.specHash, s.continuity.dismissed),
  };
}
