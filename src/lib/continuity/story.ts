import { hashText } from "../story-qc";
import { compareStates, type ContinuityFinding, worstStatus } from "./compare";
import { type ContinuityGateContext, continuityRules, type TransitionSource } from "./gate";
import { type ContinuityPromptInput } from "./prompt";
import {
  type ClipEnding,
  type SceneContinuityPlan,
  type SceneState,
  similarity,
  type TransitionDecision,
  type TransitionType,
} from "./state";

// The story as one continuous film: every scene's planned and actual states in order, the transitions between
// consecutive scenes, and the derived story state. Pure, so the gate, the prompt and the dashboard all read the
// same facts the same way.

export type StoryClip = {
  assetId: string;
  revision: number;
  filePath: string | null;
  /** The inspection's ending analysis, or null when the clip wasn't analysed. */
  ending: ClipEnding | null;
};

export type StoryStartImage = { assetId: string; filePath: string | null; label: string };

export type StorySceneInput = {
  id: string;
  number: number;
  title: string;
  /** Planned states from the story check (null before it ran, or when it predates continuity planning). */
  plan: SceneContinuityPlan | null;
  /** The plan was made against the scene's current script. */
  planCurrent: boolean;
  decision: TransitionDecision;
  /** The clip the story continues from: the scene's final clip, else its newest approved clip. */
  clip: StoryClip | null;
  /** Start image the next generation will use (the approved/reviewed one, else the best guess). */
  startImage: StoryStartImage | null;
  /** Approved images of this scene saved from a clip frame: image id → where they came from. */
  lastFrames: Record<string, { clipId: string; sceneNumber: number; time: number | null }>;
  missingReferences: string[];
};

export type SceneEnding = { state: SceneState; verified: boolean } | null;

/** The actual ending when the clip was analysed, else the planned one. */
export function sceneEnding(scene: StorySceneInput): SceneEnding {
  if (scene.clip?.ending) return { state: scene.clip.ending.state, verified: true };
  if (scene.plan) return { state: scene.plan.endState, verified: false };
  return null;
}

/** The transition into scene `index` (0-based): the person's override, the story check's plan, else a guess. */
export function effectiveTransition(scenes: StorySceneInput[], index: number): { type: TransitionType; source: TransitionSource } | null {
  if (index <= 0) return null;
  const scene = scenes[index];
  if (scene.decision.typeOverride) return { type: scene.decision.typeOverride, source: "override" };
  if (scene.plan) return { type: scene.plan.transition.type, source: "plan" };
  // Without a plan, a frame already sent from the previous clip says the cut is meant to be continuous.
  const prevNumber = scenes[index - 1].number;
  const continued = Object.values(scene.lastFrames).some((f) => f.sceneNumber === prevNumber);
  return { type: continued ? "continuous_action" : "cinematic_cut", source: "default" };
}

/** Actions completed before scene `index` starts (from actual endings where known). */
export function completedBefore(scenes: StorySceneInput[], index: number) {
  const done: string[] = [];
  for (const s of scenes.slice(0, Math.max(0, index - 1))) {
    for (const a of sceneEnding(s)?.state.actions.completed ?? []) if (!done.some((d) => similarity(d, a) >= 0.7)) done.push(a);
  }
  return done;
}

export type TransitionEvaluation = {
  startFindings: ContinuityFinding[];
  startFindingsSource: "clip" | "plan" | null;
  endFindings: ContinuityFinding[];
};

export function evaluateTransition(scenes: StorySceneInput[], index: number): TransitionEvaluation {
  const scene = scenes[index];
  const transition = effectiveTransition(scenes, index);
  const prev = index > 0 ? sceneEnding(scenes[index - 1]) : null;
  const startFindings =
    transition && prev && scene.plan
      ? compareStates(prev.state, scene.plan.startState, transition.type, { completedEarlier: completedBefore(scenes, index) })
      : [];
  const next = scenes[index + 1];
  const nextTransition = next ? effectiveTransition(scenes, index + 1) : null;
  const endFindings = next?.plan && scene.plan && nextTransition ? compareStates(scene.plan.endState, next.plan.startState, nextTransition.type) : [];
  return { startFindings, startFindingsSource: transition && prev && scene.plan ? (prev.verified ? "clip" : "plan") : null, endFindings };
}

export function continuityGateContext(scenes: StorySceneInput[], index: number): ContinuityGateContext {
  const scene = scenes[index];
  const prev = index > 0 ? scenes[index - 1] : null;
  const evaluation = evaluateTransition(scenes, index);
  return {
    sceneNumber: scene.number,
    sceneCount: scenes.length,
    transition: effectiveTransition(scenes, index),
    planCurrent: Boolean(scene.plan) && scene.planCurrent,
    previous: prev
      ? {
          number: prev.number,
          clip: prev.clip
            ? {
                assetId: prev.clip.assetId,
                revision: prev.clip.revision,
                analyzed: Boolean(prev.clip.ending),
                verdict: prev.clip.ending?.best.verdict ?? null,
                bestTime: prev.clip.ending?.best.time ?? null,
                matchesPlan: prev.clip.ending ? prev.clip.ending.matchesPlan : null,
              }
            : null,
        }
      : null,
    lastFrames: scene.lastFrames,
    ...evaluation,
    nextNumber: scenes[index + 1]?.number ?? null,
    missingReferences: scene.missingReferences,
  };
}

/** What the clip prompt's continuity section is built from (see ./prompt). */
export function continuityPromptInput(scenes: StorySceneInput[], index: number, startImage: boolean): ContinuityPromptInput {
  const scene = scenes[index];
  const transition = effectiveTransition(scenes, index);
  const prev = index > 0 ? scenes[index - 1] : null;
  const prevEnding = prev ? sceneEnding(prev) : null;
  const next = scenes[index + 1];
  const nextTransition = next ? effectiveTransition(scenes, index + 1) : null;
  return {
    transition: transition ? { type: transition.type, plan: transition.source === "override" ? null : (scene.plan?.transition ?? null) } : null,
    previous: prev ? { number: prev.number, ending: prevEnding?.state ?? null, verified: Boolean(prevEnding?.verified) } : null,
    current: { start: scene.plan?.startState ?? null, end: scene.plan?.endState ?? null },
    next: next && nextTransition ? { number: next.number, type: nextTransition.type, start: next.plan?.startState ?? null } : null,
    startImage,
    completedEarlier: completedBefore(scenes, index),
  };
}

/**
 * Identifies what a person approved about a transition: the clip it continues from (and its analysis), the type,
 * the start image and the findings. Any change asks for a new approval.
 */
export function transitionKey(scenes: StorySceneInput[], index: number) {
  const scene = scenes[index];
  const prev = scenes[index - 1];
  const evaluation = evaluateTransition(scenes, index);
  return hashText(
    JSON.stringify([
      prev?.clip?.assetId ?? null,
      prev?.clip?.ending ? prev.clip.ending.best.time : null,
      effectiveTransition(scenes, index)?.type ?? null,
      scene.startImage?.assetId ?? null,
      evaluation.startFindings.map((f) => `${f.status}:${f.label}`),
    ]),
  );
}

// ---------- Dashboard view ----------

export type ContinuityStatus = "passed" | "warning" | "critical" | "unchecked";

export type TransitionView = {
  sceneId: string;
  number: number;
  title: string;
  previousNumber: number;
  type: TransitionType;
  typeSource: TransitionSource;
  status: ContinuityStatus;
  /** Previous scene's continuity frame: the recommended frame of its clip, or the clip itself. */
  previousFrame: { filePath: string | null; label: string; clipId: string; time: number | null; verified: boolean } | null;
  startImage: StoryStartImage | null;
  checks: { status: "critical" | "warning" | "passed"; label: string; detail: string; fix?: string }[];
  transitionImagePrompt: string;
  approved: boolean;
  key: string;
};

export type SceneView = {
  sceneId: string;
  number: number;
  title: string;
  planned: boolean;
  analyzed: boolean;
  matchesPlan: boolean | null;
  summary: string;
};

export type MatrixRow = { name: string; cells: ({ text: string; changed: boolean; verified: boolean } | null)[] };

export type StoryContinuityView = {
  status: ContinuityStatus;
  counts: { critical: number; warning: number; passed: number; unchecked: number; approved: number };
  scenes: SceneView[];
  transitions: TransitionView[];
  characters: MatrixRow[];
  objects: MatrixRow[];
  environment: MatrixRow[];
  /** Story state after the last scene with a known ending. */
  current: { state: SceneState; afterScene: number; verified: boolean } | null;
};

function transitionView(scenes: StorySceneInput[], index: number): TransitionView {
  const scene = scenes[index];
  const prev = scenes[index - 1];
  const transition = effectiveTransition(scenes, index)!;
  const ctx = continuityGateContext(scenes, index);
  const checks = continuityRules(ctx, scene.startImage?.assetId ?? null);
  const status = worstStatus(checks);
  const ending = prev.clip?.ending ?? null;
  const best = ending ? ending.candidates.find((c) => Math.abs(c.time - ending.best.time) < 0.001) : undefined;
  const key = transitionKey(scenes, index);
  return {
    sceneId: scene.id,
    number: scene.number,
    title: scene.title,
    previousNumber: prev.number,
    type: transition.type,
    typeSource: transition.source,
    status: !prev.clip && !scene.plan ? "unchecked" : status,
    previousFrame: prev.clip
      ? {
          filePath: best?.filePath ?? null,
          label: ending ? `Scene ${prev.number} r${prev.clip.revision} at ${ending.best.time.toFixed(2)}s` : `Scene ${prev.number} r${prev.clip.revision} (not analysed)`,
          clipId: prev.clip.assetId,
          time: ending?.best.time ?? null,
          verified: Boolean(ending),
        }
      : null,
    startImage: scene.startImage,
    checks,
    transitionImagePrompt: ending?.best.verdict === "needs_transition_image" ? ending.best.transitionImagePrompt : "",
    approved: scene.decision.approval?.key === key,
    key,
  };
}

const cellChanged = (a: string | undefined, b: string) => a !== undefined && a.trim() !== "" && b.trim() !== "" && similarity(a, b) < 0.2;

/** Each row's cell: the text shown, and the part compared with the previous scene to spot a change. */
type Cell = { text: string; key: string };

function matrix(scenes: StorySceneInput[], rows: (ending: SceneState) => Map<string, Cell>): MatrixRow[] {
  const endings = scenes.map(sceneEnding);
  const perScene = endings.map((e) => (e ? rows(e.state) : new Map<string, Cell>()));
  const names = [...new Set(perScene.flatMap((m) => [...m.keys()]))];
  return names.map((name) => {
    let last: string | undefined;
    return {
      name,
      cells: perScene.map((m, i) => {
        const cell = m.get(name);
        if (cell === undefined) return null;
        const changed = cellChanged(last, cell.key);
        last = cell.key;
        return { text: cell.text, changed, verified: Boolean(endings[i]?.verified) };
      }),
    };
  });
}

export function buildContinuityView(scenes: StorySceneInput[]): StoryContinuityView {
  const transitions = scenes.slice(1).map((_, i) => transitionView(scenes, i + 1));
  const counts = { critical: 0, warning: 0, passed: 0, unchecked: 0, approved: 0 };
  for (const t of transitions) {
    counts[t.status]++;
    if (t.approved) counts.approved++;
  }
  const status: ContinuityStatus = counts.critical ? "critical" : counts.warning ? "warning" : counts.unchecked || !scenes.some((s) => s.plan) ? "unchecked" : "passed";

  let current: StoryContinuityView["current"] = null;
  scenes.forEach((s) => {
    const e = sceneEnding(s);
    if (e) current = { state: e.state, afterScene: s.number, verified: e.verified };
  });

  return {
    status,
    counts,
    scenes: scenes.map((s) => ({
      sceneId: s.id,
      number: s.number,
      title: s.title,
      planned: Boolean(s.plan) && s.planCurrent,
      analyzed: Boolean(s.clip?.ending),
      matchesPlan: s.clip?.ending ? s.clip.ending.matchesPlan : null,
      summary: s.clip?.ending?.summary || s.plan?.endState.narrative.summary || "",
    })),
    transitions,
    characters: matrix(
      scenes,
      (st) =>
        new Map(
          st.characters.map((c) => [
            c.name,
            { text: [c.outfit, ...c.physical, ...c.holding.map((h) => `holds ${h}`)].filter(Boolean).join("; "), key: c.outfit },
          ]),
        ),
    ),
    objects: matrix(
      scenes,
      (st) =>
        new Map(
          st.objects.map((o) => {
            const where = o.heldBy ? `held by ${o.heldBy}` : o.location;
            return [o.name, { text: [where, o.color, o.condition].filter(Boolean).join("; "), key: o.heldBy ? o.heldBy : "" }];
          }),
        ),
    ),
    environment: matrix(
      scenes,
      (st) =>
        new Map(
          [
            ["Location", st.environment.location],
            ["Lighting", st.environment.lighting],
            ["Time of day", st.environment.timeOfDay],
            ["Weather", st.environment.weather],
          ]
            .filter(([, v]) => v.trim())
            .map(([k, v]): [string, Cell] => [k, { text: v, key: v }]),
        ),
    ),
    current,
  };
}
