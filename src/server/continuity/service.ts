import "server-only";

import { desc, inArray } from "drizzle-orm";

import { db } from "@/db";
import { assets } from "@/db/schema";
import { buildContinuitySection } from "@/lib/continuity/prompt";
import { readContinuityPlan, readTransitionDecision } from "@/lib/continuity/state";
import {
  buildContinuityView,
  continuityGateContext,
  continuityPromptInput,
  type StorySceneInput,
  transitionKey,
} from "@/lib/continuity/story";
import { readGateState } from "@/lib/generation-qc";
import { hashText, readVisionReport } from "@/lib/story-qc";
import type { loadPlanQc } from "@/server/qc/service";

// Story Continuity Engine, server side: turns the stored plan, scenes and assets into the story model of
// @/lib/continuity/story. It reads only what the database already holds (story check plans, clip inspections,
// frames sent between scenes) and never calls a model or a video provider.

type Asset = typeof assets.$inferSelect;
export type PlanQc = NonNullable<Awaited<ReturnType<typeof loadPlanQc>>>;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Where an image saved from a clip frame came from, or null for any other image. */
export function frameOrigin(asset: Pick<Asset, "metadata">) {
  const meta = asset.metadata ?? {};
  if (typeof meta.lastFrameOfAssetId !== "string") return null;
  return { clipId: meta.lastFrameOfAssetId, sceneNumber: num(meta.lastFrameOfScene) ?? 0, time: num(meta.frameTime) };
}

/** The clip the story continues from: the scene's final clip, else its newest approved clip with a file. */
export function continuityClip(sceneAssets: Asset[], selectedAssetId: string | null) {
  const videos = sceneAssets.filter((a) => a.kind === "video" && a.status === "approved" && a.filePath);
  return videos.find((v) => v.id === selectedAssetId) ?? videos[0] ?? null;
}

function imageLabel(asset: Asset) {
  const origin = frameOrigin(asset);
  if (origin) return `Frame of scene ${origin.sceneNumber}${origin.time !== null ? ` at ${origin.time.toFixed(2)}s` : " (last frame)"} r${asset.revision}`;
  if (asset.characterId) return `Character reference r${asset.revision}`;
  return `Scene keyframe r${asset.revision}`;
}

/** Every scene of a loaded plan as continuity input, in order, plus the assets read for it. */
export async function loadStoryScenes(loaded: PlanQc) {
  const ids = loaded.scenes.map((s) => s.scene.id);
  const rows = ids.length ? await db.select().from(assets).where(inArray(assets.sceneId, ids)).orderBy(desc(assets.revision)) : [];
  const bySceneId = new Map<string, Asset[]>();
  for (const a of rows) bySceneId.set(a.sceneId!, [...(bySceneId.get(a.sceneId!) ?? []), a]);

  // Start images chosen in the gate may be character or scene references from elsewhere.
  const chosen = loaded.scenes.map((s) => {
    const gate = readGateState(s.continuity.gate);
    return gate.approval?.startAssetId ?? gate.review?.startAssetId ?? null;
  });
  const known = new Map(rows.map((a) => [a.id, a]));
  const missing = [...new Set(chosen.filter((id): id is string => Boolean(id) && !known.has(id!)))];
  if (missing.length) for (const a of await db.select().from(assets).where(inArray(assets.id, missing))) known.set(a.id, a);

  const inputs: StorySceneInput[] = loaded.scenes.map((s, i) => {
    const sceneAssets = bySceneId.get(s.scene.id) ?? [];
    const clip = continuityClip(sceneAssets, s.scene.selectedAssetId);
    const images = sceneAssets.filter((a) => a.kind === "image" && a.status === "approved");
    const lastFrames: StorySceneInput["lastFrames"] = {};
    for (const a of images) {
      const origin = frameOrigin(a);
      if (origin) lastFrames[a.id] = origin;
    }
    const prevNumber = s.qc.number - 1;
    const start =
      (chosen[i] && known.get(chosen[i]!)) ||
      images.find((a) => frameOrigin(a)?.sceneNumber === prevNumber) ||
      images.find((a) => !frameOrigin(a)) ||
      null;
    const preflight = s.continuity.preflight;
    return {
      id: s.scene.id,
      number: s.qc.number,
      title: s.scene.title,
      plan: readContinuityPlan(preflight?.plan),
      planCurrent: s.state.preflightCurrent,
      decision: readTransitionDecision(s.continuity.transition),
      clip: clip
        ? { assetId: clip.id, revision: clip.revision, filePath: clip.filePath, ending: readVisionReport(clip.metadata)?.ending ?? null }
        : null,
      startImage: start ? { assetId: start.id, filePath: start.filePath, label: imageLabel(start) } : null,
      lastFrames,
      missingReferences: s.qc.characters.filter((c) => !c.hasReference).map((c) => c.name),
    };
  });
  return { inputs, assets: rows };
}

export async function getStoryContinuity(loaded: PlanQc) {
  const { inputs } = await loadStoryScenes(loaded);
  return { inputs, view: buildContinuityView(inputs) };
}

/** Everything the gate and the clip prompt need about one scene's place in the story. */
export async function sceneContinuity(loaded: PlanQc, sceneId: string) {
  const { inputs } = await loadStoryScenes(loaded);
  const index = inputs.findIndex((s) => s.id === sceneId);
  if (index < 0) return null;
  const promptInput = (startImage: boolean) => continuityPromptInput(inputs, index, startImage);
  const prev = index > 0 ? inputs[index - 1] : null;
  const ending = prev?.clip?.ending ?? null;
  const bestFrame = ending?.candidates.find((c) => Math.abs(c.time - ending.best.time) < 0.001) ?? null;
  return {
    inputs,
    index,
    gate: continuityGateContext(inputs, index),
    /** The continuity section of the clip prompt. */
    section: (startImage: boolean) => buildContinuitySection(promptInput(startImage)),
    /**
     * Changes whenever the continuity section would change; part of the gate's content key. Empty when there is no
     * section at all, so scenes without continuity data keep their existing gate approvals.
     */
    key: buildContinuitySection(promptInput(true)) || buildContinuitySection(promptInput(false)) ? hashText(JSON.stringify(promptInput(true))) : "",
    transitionKey: index > 0 ? transitionKey(inputs, index) : null,
    /** The previous clip's recommended continuity frame (a small JPEG), for the AI review. */
    previousFrame: prev && bestFrame?.filePath ? { sceneNumber: prev.number, time: bestFrame.time, filePath: bestFrame.filePath, clipId: prev.clip!.assetId } : null,
  };
}
