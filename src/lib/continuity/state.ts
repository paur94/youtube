import { z } from "zod";

// Story Continuity Engine: the structured, machine-readable state of the story at a scene boundary.
//
// A SceneState is a full snapshot (not a delta) of what is on screen at one moment: the planned start and end of
// every scene come from the Claude story check (preflight), the actual end of a generated clip comes from the clip
// inspection (vision check). The story state at any point is derived from those snapshots in scene order (see
// ./story), so there is exactly one stored copy of each fact.
//
// Every field is required and uses "" or [] for "unknown / none", because OpenAI strict structured outputs need
// every property required, and Claude's structured outputs accept the same schema.

export const characterStateSchema = z.object({
  name: z.string(),
  /** Where in the frame and in the place: "left foreground, by the door". */
  position: z.string(),
  /** Body pose: "sitting cross-legged", "mid-stride". */
  posture: z.string(),
  /** Which way they face: "facing camera", "back to camera, looking at the lake". */
  orientation: z.string(),
  outfit: z.string(),
  /** Hair, face and other visible traits that must stay the same. */
  appearance: z.string(),
  expression: z.string(),
  emotion: z.string(),
  /** Objects in their hands or carried by them, by object name. */
  holding: z.array(z.string()),
  /** Persistent physical changes: injuries, dirt, wet clothes, accessories put on or taken off. */
  physical: z.array(z.string()),
});
export type CharacterState = z.infer<typeof characterStateSchema>;

export const objectStateSchema = z.object({
  name: z.string(),
  location: z.string(),
  size: z.string(),
  color: z.string(),
  /** Who it belongs to, "" when nobody in particular. */
  owner: z.string(),
  /** Character holding or carrying it right now, "" when nobody. */
  heldBy: z.string(),
  /** open, broken, half-eaten, lit... */
  condition: z.string(),
});
export type ObjectState = z.infer<typeof objectStateSchema>;

export const environmentStateSchema = z.object({
  location: z.string(),
  background: z.string(),
  weather: z.string(),
  lighting: z.string(),
  timeOfDay: z.string(),
});
export type EnvironmentState = z.infer<typeof environmentStateSchema>;

export const cameraStateSchema = z.object({
  position: z.string(),
  angle: z.string(),
  framing: z.string(),
  movement: z.string(),
  /** Lens / focal perspective: "wide", "close-up telephoto". */
  lens: z.string(),
});
export type CameraState = z.infer<typeof cameraStateSchema>;

export const sceneStateSchema = z.object({
  characters: z.array(characterStateSchema),
  objects: z.array(objectStateSchema),
  environment: environmentStateSchema,
  camera: cameraStateSchema,
  actions: z.object({
    completed: z.array(z.string()),
    ongoing: z.array(z.string()),
    next: z.array(z.string()),
  }),
  narrative: z.object({
    /** What has happened so far, one or two sentences. */
    summary: z.string(),
    mustHappenNext: z.array(z.string()),
  }),
});
export type SceneState = z.infer<typeof sceneStateSchema>;

export const EMPTY_SCENE_STATE: SceneState = {
  characters: [],
  objects: [],
  environment: { location: "", background: "", weather: "", lighting: "", timeOfDay: "" },
  camera: { position: "", angle: "", framing: "", movement: "", lens: "" },
  actions: { completed: [], ongoing: [], next: [] },
  narrative: { summary: "", mustHappenNext: [] },
};

/** Tolerates partial or older stored data; returns null when there is nothing usable. */
export function readSceneState(value: unknown): SceneState | null {
  const parsed = sceneStateSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<SceneState>;
  const state: SceneState = {
    characters: Array.isArray(v.characters) ? v.characters.filter((c) => characterStateSchema.safeParse(c).success) : [],
    objects: Array.isArray(v.objects) ? v.objects.filter((o) => objectStateSchema.safeParse(o).success) : [],
    environment: { ...EMPTY_SCENE_STATE.environment, ...(environmentStateSchema.partial().safeParse(v.environment).data ?? {}) },
    camera: { ...EMPTY_SCENE_STATE.camera, ...(cameraStateSchema.partial().safeParse(v.camera).data ?? {}) },
    actions: { ...EMPTY_SCENE_STATE.actions, ...(v.actions ?? {}) },
    narrative: { ...EMPTY_SCENE_STATE.narrative, ...(v.narrative ?? {}) },
  };
  return state.characters.length || state.objects.length || state.environment.location ? state : null;
}

// ---------- Transitions ----------

export const TRANSITION_TYPES = [
  "continuous_action",
  "movement_continuation",
  "object_handoff",
  "camera_continuation",
  "location_change",
  "time_skip",
  "cinematic_cut",
] as const;
export type TransitionType = (typeof TRANSITION_TYPES)[number];

export const TRANSITION_LABELS: Record<TransitionType, string> = {
  continuous_action: "Continuous action",
  movement_continuation: "Character movement continues",
  object_handoff: "Object handoff",
  camera_continuation: "Camera move continues",
  location_change: "Location change",
  time_skip: "Time skip",
  cinematic_cut: "Intentional cut",
};

/** Transitions where the next clip picks up the exact moment the previous one ended on. */
const MATCHED: ReadonlySet<TransitionType> = new Set(["continuous_action", "movement_continuation", "object_handoff", "camera_continuation"]);

/** True when the next clip must start on the previous clip's final frame (positions, poses, props, light). */
export function requiresVisualMatch(type: TransitionType) {
  return MATCHED.has(type);
}

/**
 * True when the place and time stay the same, so lighting, weather and the set must too (a cut inside one place
 * still keeps them; a location change or time skip doesn't).
 */
export function keepsPlaceAndTime(type: TransitionType) {
  return type !== "location_change" && type !== "time_skip";
}

export const transitionPlanSchema = z.object({
  type: z.enum(TRANSITION_TYPES),
  previousEnding: z.string(),
  currentBeginning: z.string(),
  /** What the cut from the previous clip to this one should feel like. */
  expected: z.string(),
  characterMoves: z.array(z.string()),
  objectMoves: z.array(z.string()),
  camera: z.string(),
  risks: z.array(z.string()),
});
export type TransitionPlan = z.infer<typeof transitionPlanSchema>;

/** Planned continuity of one scene, from the story check. Stored in ScenePreflight.plan. */
export const sceneContinuityPlanSchema = z.object({
  startState: sceneStateSchema,
  endState: sceneStateSchema,
  /** The transition INTO this scene from the previous one; scene 1 uses cinematic_cut. */
  transition: transitionPlanSchema,
});
export type SceneContinuityPlan = z.infer<typeof sceneContinuityPlanSchema>;

export function readContinuityPlan(value: unknown): SceneContinuityPlan | null {
  const parsed = sceneContinuityPlanSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

// ---------- Clip ending (vision check output) ----------

export const FRAME_VERDICTS = ["use_last", "use_nearby", "needs_transition_image"] as const;
export type FrameVerdict = (typeof FRAME_VERDICTS)[number];

export const FRAME_VERDICT_LABELS: Record<FrameVerdict, string> = {
  use_last: "Use the final frame",
  use_nearby: "Use a nearby frame",
  needs_transition_image: "Make a corrected transition image",
};

export const clipEndingOutputSchema = z.object({
  state: sceneStateSchema,
  /** The actual ending matches the planned ending closely enough for the next scene. */
  matchesPlan: z.boolean(),
  summary: z.string(),
  bestFrame: z.object({
    /** 1-based number of the tail candidate the next scene should start from. */
    candidate: z.number(),
    verdict: z.enum(FRAME_VERDICTS),
    reason: z.string(),
    /** Only for needs_transition_image: an image prompt for a corrected start frame; "" otherwise. */
    transitionImagePrompt: z.string(),
  }),
  /** Per tail candidate, what's wrong with it ("" when it's clean). */
  candidateNotes: z.array(z.object({ candidate: z.number(), problems: z.string() })),
});
export type ClipEndingOutput = z.infer<typeof clipEndingOutputSchema>;

export type FrameCandidate = {
  /** Seconds into the clip. */
  time: number;
  /** FFmpeg blurdetect score: higher is blurrier; null when unmeasured. */
  blur: number | null;
  /** Small JPEG under MEDIA_DIR for previews. */
  filePath: string | null;
  /** What the inspector saw wrong with this frame. */
  problems: string;
  /** The clip's true final frame. */
  last: boolean;
};

/** Stored in assets.metadata.qc.ending (video clips only). */
export type ClipEnding = {
  state: SceneState;
  matchesPlan: boolean;
  summary: string;
  candidates: FrameCandidate[];
  best: { time: number; verdict: FrameVerdict; reason: string; transitionImagePrompt: string };
};

export function readClipEnding(value: unknown): ClipEnding | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<ClipEnding>;
  const state = readSceneState(v.state);
  if (!state || !v.best || typeof v.best.time !== "number") return null;
  return {
    state,
    matchesPlan: Boolean(v.matchesPlan),
    summary: typeof v.summary === "string" ? v.summary : "",
    candidates: Array.isArray(v.candidates) ? v.candidates : [],
    best: {
      time: v.best.time,
      verdict: FRAME_VERDICTS.includes(v.best.verdict as FrameVerdict) ? (v.best.verdict as FrameVerdict) : "use_last",
      reason: v.best.reason ?? "",
      transitionImagePrompt: v.best.transitionImagePrompt ?? "",
    },
  };
}

// ---------- Per-scene user choices ----------

/** Stored in production_scenes.continuity.transition: what the person decided about the cut INTO this scene. */
export type TransitionDecision = {
  /** Overrides the planned transition type; null follows the story check. */
  typeOverride: TransitionType | null;
  /** The person inspected this transition and accepted it, for this exact key (see transitionKey). */
  approval: { key: string; approvedAt: string } | null;
};

export const EMPTY_TRANSITION_DECISION: TransitionDecision = { typeOverride: null, approval: null };

export function readTransitionDecision(value: unknown): TransitionDecision {
  if (!value || typeof value !== "object") return EMPTY_TRANSITION_DECISION;
  const v = value as Partial<TransitionDecision>;
  return {
    typeOverride: TRANSITION_TYPES.includes(v.typeOverride as TransitionType) ? (v.typeOverride as TransitionType) : null,
    approval: v.approval && typeof v.approval.key === "string" ? v.approval : null,
  };
}

// ---------- Text matching ----------

const STOPWORDS = new Set(
  "a an the and or of in on at to with by from for into onto over under her his their its is are was were be being been has have had it they them this that these those still now very slightly just".split(" "),
);

/** Lower-case content words, for fuzzy comparison of model-written descriptions. */
export function contentWords(text: string) {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, " ")
      .split(/[\s-]+/)
      .filter((w) => w.length > 1 && !STOPWORDS.has(w))
      .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)),
  );
}

/** Jaccard similarity of content words; 1 when both are empty. */
export function similarity(a: string, b: string) {
  const x = contentWords(a);
  const y = contentWords(b);
  if (!x.size && !y.size) return 1;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared);
}

/** Same thing described twice: identical content words, or one description contains the other's. */
export function sameThing(a: string, b: string) {
  const x = contentWords(a);
  const y = contentWords(b);
  if (!x.size || !y.size) return false;
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  let shared = 0;
  for (const w of small) if (big.has(w)) shared++;
  return shared === small.size || similarity(a, b) >= 0.6;
}

export function normalizeKey(name: string) {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

export function findByName<T extends { name: string }>(items: T[], name: string) {
  const key = normalizeKey(name);
  return items.find((i) => normalizeKey(i.name) === key) ?? items.find((i) => sameThing(i.name, name));
}
