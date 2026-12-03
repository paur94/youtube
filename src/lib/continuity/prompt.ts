import {
  type CharacterState,
  keepsPlaceAndTime,
  type ObjectState,
  requiresVisualMatch,
  type SceneState,
  type TransitionPlan,
  type TransitionType,
} from "./state";

// The continuity section of a clip prompt. It carries only what this clip needs from the story's actual state:
// the previous ending it continues, where everyone starts and must end, what may move, what must persist and what
// the next scene needs. Never the whole story history.
//
// Sections (A-I in the spec), each one line, left out when empty or not relevant to the transition:
//   A Previous scene      B Starts exactly on   C Already in progress   D Movement
//   E Stays the same      F Camera              G Ends on               H Sets up the next scene
//   I No unexpected changes

export const CONTINUITY_HEADING = "Story continuity:";

/** Kling reads long prompts poorly; the continuity section stays well under the scene's own text. */
export const MAX_CONTINUITY_CHARS = 1_400;
const MAX_ITEMS = 4;

export type ContinuityPromptInput = {
  /** The cut into this scene; null for the first (or only) scene. */
  transition: { type: TransitionType; plan: TransitionPlan | null } | null;
  previous: {
    number: number;
    /** The previous clip's actual ending (verified) or its planned ending. */
    ending: SceneState | null;
    verified: boolean;
  } | null;
  current: { start: SceneState | null; end: SceneState | null };
  next: { number: number; type: TransitionType; start: SceneState | null } | null;
  /** The clip animates a start image, and the base prompt already pins identity and outfits to it. */
  startImage: boolean;
  /** Actions finished anywhere earlier in the story. */
  completedEarlier?: string[];
};

const clean = (s: string) => s.replace(/\s+/g, " ").trim().replace(/[.;,]+$/, "");
const list = (items: string[]) => items.map(clean).filter(Boolean).slice(0, MAX_ITEMS);
const join = (items: string[], sep = "; ") => list(items).join(sep);

function pose(c: CharacterState, withHolding = true) {
  const parts = [c.position, c.posture, c.orientation].map(clean).filter(Boolean);
  if (withHolding && c.holding.length) parts.push(`holding ${list(c.holding).join(" and ")}`);
  return parts.length ? `${c.name} ${parts.join(", ")}` : "";
}

function place(o: ObjectState) {
  if (o.heldBy.trim()) return "";
  return o.location.trim() ? `the ${clean(o.name)} ${clean(o.location)}` : "";
}

function snapshot(state: SceneState) {
  return join([...state.characters.map((c) => pose(c)), ...state.objects.map(place)]);
}

/** One block of lines, or "" when nothing applies (e.g. a single scene with no story check yet). */
export function buildContinuitySection(input: ContinuityPromptInput): string {
  const lines: string[] = [];
  const add = (label: string, text: string) => {
    const t = clean(text);
    if (t) lines.push(`${label}: ${t}.`);
  };
  const type = input.transition?.type ?? null;
  const matched = type !== null && requiresVisualMatch(type);
  const prevEnd = input.previous?.ending ?? null;
  const start = input.current.start;
  const end = input.current.end;
  const plan = input.transition?.plan ?? null;

  // A. Previous scene context: one sentence, only what this clip continues from.
  if (input.previous && type) {
    const summary = prevEnd?.narrative.summary || plan?.previousEnding || "";
    add(`Previous scene ${input.previous.number}`, summary);
  }

  // B. Exact starting state. On a matched cut the truth is the previous clip's real ending (what the first frame
  // shows); otherwise this scene's own planned start.
  const startFrom = matched && prevEnd ? prevEnd : start;
  if (startFrom) add(matched ? "Starts exactly where it left off" : "Starts on", snapshot(startFrom));

  // C. Actions already in progress at the cut continue instead of restarting.
  if (matched && prevEnd?.actions.ongoing.length) add("Already in progress, continue without restarting", join(prevEnd.actions.ongoing));

  // D. Movement constraints from the transition plan.
  if (plan) add("Movement", join([...plan.characterMoves, ...plan.objectMoves]));

  // E. Persistent visual properties: physical changes and who holds what. Outfits only when no start image pins them.
  const persist = startFrom ?? end;
  if (persist) {
    const props = [
      ...persist.characters.flatMap((c) => c.physical.map((p) => `${c.name}: ${clean(p)}`)),
      ...persist.objects.filter((o) => o.heldBy.trim()).map((o) => `${o.heldBy.trim()} has the ${clean([o.color, o.name].filter((s) => s.trim()).join(" "))}`),
      ...persist.objects.filter((o) => o.condition.trim()).map((o) => `the ${clean(o.name)} is ${clean(o.condition)}`),
      ...(input.startImage ? [] : persist.characters.filter((c) => c.outfit.trim()).map((c) => `${c.name} wears ${clean(c.outfit)}`)),
    ];
    add("Stays the same throughout", join(props));
  }

  // F. Camera continuity.
  if (type === "camera_continuation" && prevEnd?.camera.movement.trim()) {
    add("Camera", `continues the previous move (${clean(prevEnd.camera.movement)})`);
  } else if (matched && prevEnd) {
    const c = prevEnd.camera;
    const framing = join([c.position, c.angle, c.framing], ", ");
    if (framing) add("Camera", `starts ${framing}, as the previous clip ended`);
  } else if (plan?.camera.trim()) {
    add("Camera", plan.camera);
  }

  // G. Exact ending state.
  if (end) add("Ends on", snapshot(end));

  // H. Next scene preparation: only when the next clip continues from this one's final frame.
  if (input.next && requiresVisualMatch(input.next.type)) {
    const ready = end ? [...end.actions.next, ...end.narrative.mustHappenNext] : [];
    add(
      `Sets up scene ${input.next.number}`,
      ready.length ? `the last second holds steady, ready for ${join(ready, ", ")}` : "the last second holds steady so the next clip can continue from it",
    );
  }

  // I. Prohibited unexpected changes, made specific to this state.
  const guard = startFrom ?? end;
  if (guard) {
    const rules: string[] = [];
    const held = guard.characters.flatMap((c) => c.holding.map((h) => `${c.name} keeps the ${clean(h)} unless the action hands it over`));
    rules.push(...held);
    if (guard.characters.some((c) => c.physical.length)) rules.push("injuries, dirt and wet clothes stay visible");
    const done = [...(input.completedEarlier ?? []), ...(prevEnd?.actions.completed ?? [])];
    if (done.length) rules.push(`already done, not repeated: ${join(done.slice(-MAX_ITEMS), ", ")}`);
    if (type && keepsPlaceAndTime(type)) rules.push("same place, lighting and time of day");
    if (guard.characters.length) rules.push("no one else appears, no costume or hairstyle changes, no objects appear or vanish without a cause");
    add("No unexpected changes", join(rules));
  }

  if (!lines.length) return "";
  let text = [CONTINUITY_HEADING, ...lines].join("\n");
  // Drop the least important lines (from the middle sections outward) until it fits.
  const optional = ["Already in progress", "Movement", "Stays the same", "Camera", "Previous scene"];
  for (const prefix of optional) {
    if (text.length <= MAX_CONTINUITY_CHARS) break;
    const i = lines.findIndex((l) => l.startsWith(prefix));
    if (i >= 0) lines.splice(i, 1);
    text = [CONTINUITY_HEADING, ...lines].join("\n");
  }
  return text.length > MAX_CONTINUITY_CHARS ? `${text.slice(0, MAX_CONTINUITY_CHARS - 1).trimEnd()}…` : text;
}
