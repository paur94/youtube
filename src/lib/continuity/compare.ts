import {
  findByName,
  keepsPlaceAndTime,
  normalizeKey,
  requiresVisualMatch,
  sameThing,
  type SceneState,
  similarity,
  type TransitionType,
} from "./state";

// Free, deterministic comparison of two scene states (no AI call). Model-written descriptions vary in wording, so
// only structured facts (who holds what, which injuries exist, which place) can be critical; fuzzy descriptions
// (outfit, position) only ever warn.

export const FINDING_AREAS = ["character", "object", "physical", "environment", "camera", "action"] as const;
export type FindingArea = (typeof FINDING_AREAS)[number];

export const FINDING_AREA_LABELS: Record<FindingArea, string> = {
  character: "Characters",
  object: "Objects",
  physical: "Physical state",
  environment: "Environment",
  camera: "Camera",
  action: "Actions",
};

export type ContinuityFinding = {
  status: "critical" | "warning";
  area: FindingArea;
  label: string;
  detail: string;
  fix: string;
};

/** How different two free-text descriptions must be before a change is reported. */
const DESCRIPTION_CHANGE = 0.2;

const heldBy = (state: SceneState, object: string) =>
  state.characters.find((c) => c.holding.some((h) => sameThing(h, object)))?.name ??
  (findByName(state.objects, object)?.heldBy.trim() || "");

/**
 * What changes between where one scene ends (`before`) and where the next begins (`after`) that the transition
 * doesn't explain. `completedEarlier` are actions finished anywhere earlier in the story.
 */
export function compareStates(
  before: SceneState,
  after: SceneState,
  type: TransitionType,
  options: { completedEarlier?: string[]; subject?: string } = {},
): ContinuityFinding[] {
  const out: ContinuityFinding[] = [];
  const matched = requiresVisualMatch(type);
  const samePlace = keepsPlaceAndTime(type);
  // Things that must hold across a matched cut are critical; across other cuts the story may have moved on.
  const strict = matched ? "critical" : "warning";
  const add = (f: ContinuityFinding) => out.push(f);

  // Characters present on both sides.
  for (const b of before.characters) {
    const a = findByName(after.characters, b.name);
    if (!a) {
      if (matched) {
        add({
          status: "warning",
          area: "character",
          label: `${b.name} disappears`,
          detail: `${b.name} is on screen at the end of the previous scene but not at the start of this one.`,
          fix: `Show ${b.name} where the previous scene left them (${b.position || "same place"}), or make them leave on screen.`,
        });
      }
      continue;
    }
    if (b.outfit.trim() && a.outfit.trim() && similarity(b.outfit, a.outfit) < DESCRIPTION_CHANGE && type !== "time_skip") {
      add({
        status: "warning",
        area: "character",
        label: `${b.name}'s outfit changes`,
        detail: `Previous ending: ${b.outfit}. This start: ${a.outfit}.`,
        fix: `${b.name} wears ${b.outfit}, exactly as at the end of the previous scene.`,
      });
    }
    if (matched && b.position.trim() && a.position.trim() && similarity(b.position, a.position) < DESCRIPTION_CHANGE) {
      add({
        status: "warning",
        area: "character",
        label: `${b.name} changes position`,
        detail: `Previous ending: ${b.position}. This start: ${a.position}.`,
        fix: `${b.name} starts ${b.position}, where the previous scene ended.`,
      });
    }
    if (matched && b.orientation.trim() && a.orientation.trim() && similarity(b.orientation, a.orientation) < DESCRIPTION_CHANGE) {
      add({
        status: "warning",
        area: "character",
        label: `${b.name} faces a different way`,
        detail: `Previous ending: ${b.orientation}. This start: ${a.orientation}.`,
        fix: `${b.name} starts ${b.orientation}.`,
      });
    }
    // Injuries, dirt, wet clothes don't vanish on their own.
    for (const mark of b.physical) {
      if (a.physical.some((m) => sameThing(m, mark))) continue;
      add({
        status: type === "time_skip" ? "warning" : strict,
        area: "physical",
        label: `${b.name}: "${mark}" disappears`,
        detail: `At the end of the previous scene ${b.name} has ${mark}; this scene's start doesn't.`,
        fix: `${b.name} still has ${mark}.`,
      });
    }
  }

  // Objects: held objects can't vanish or jump hands; other objects shouldn't vanish across a matched cut.
  const names = new Map<string, string>();
  for (const c of before.characters) for (const h of c.holding) names.set(normalizeKey(h), h);
  for (const o of before.objects) names.set(normalizeKey(o.name), o.name);
  for (const object of names.values()) {
    const holderBefore = heldBy(before, object);
    const inAfter = Boolean(findByName(after.objects, object)) || after.characters.some((c) => c.holding.some((h) => sameThing(h, object)));
    if (!inAfter) {
      if (holderBefore || matched) {
        add({
          status: holderBefore && samePlace ? strict : "warning",
          area: "object",
          label: `${object} disappears`,
          detail: holderBefore ? `${holderBefore} holds the ${object} at the end of the previous scene; it's missing at this start.` : `The ${object} is in the previous ending but not in this start.`,
          fix: holderBefore ? `${holderBefore} still holds the ${object}.` : `Keep the ${object} ${findByName(before.objects, object)?.location || "where it was"}.`,
        });
      }
      continue;
    }
    const holderAfter = heldBy(after, object);
    if (holderBefore && holderAfter && !sameThing(holderBefore, holderAfter) && type !== "object_handoff") {
      add({
        status: samePlace ? strict : "warning",
        area: "object",
        label: `${object} changes hands`,
        detail: `${holderBefore} holds it at the end of the previous scene; ${holderAfter} holds it at this start, with no handoff in between.`,
        fix: `${holderBefore} holds the ${object}; if it should pass to ${holderAfter}, show the handoff on screen.`,
      });
    } else if (holderBefore && !holderAfter && matched) {
      add({
        status: "warning",
        area: "object",
        label: `${holderBefore} lets go of the ${object}`,
        detail: `${holderBefore} holds it at the end of the previous scene but not at this start.`,
        fix: `${holderBefore} still holds the ${object} at the start, and puts it down only on screen.`,
      });
    }
  }

  // Environment: only when the place and time stay the same.
  if (samePlace) {
    const e0 = before.environment;
    const e1 = after.environment;
    if (e0.location.trim() && e1.location.trim() && !sameThing(e0.location, e1.location) && similarity(e0.location, e1.location) < DESCRIPTION_CHANGE) {
      add({
        status: matched ? "critical" : "warning",
        area: "environment",
        label: "Location changes",
        detail: `Previous ending: ${e0.location}. This start: ${e1.location}.${matched ? " The transition is planned as continuous." : ""}`,
        fix: matched ? `Set the transition to "Location change" if intended; otherwise start in ${e0.location}.` : `Stay in ${e0.location}.`,
      });
    }
    for (const [field, label] of [
      ["lighting", "Lighting"],
      ["timeOfDay", "Time of day"],
      ["weather", "Weather"],
    ] as const) {
      if (e0[field].trim() && e1[field].trim() && similarity(e0[field], e1[field]) < DESCRIPTION_CHANGE) {
        add({
          status: "warning",
          area: "environment",
          label: `${label} changes`,
          detail: `Previous ending: ${e0[field]}. This start: ${e1[field]}.`,
          fix: `${label}: ${e0[field]}, as at the end of the previous scene.`,
        });
      }
    }
  }

  // Camera: a camera move that is supposed to continue keeps its direction.
  if (type === "camera_continuation") {
    const c0 = before.camera;
    const c1 = after.camera;
    if (c0.movement.trim() && c1.movement.trim() && similarity(c0.movement, c1.movement) < DESCRIPTION_CHANGE) {
      add({
        status: "warning",
        area: "camera",
        label: "Camera move doesn't continue",
        detail: `Previous ending: ${c0.movement}. This start: ${c1.movement}.`,
        fix: `The camera continues ${c0.movement}.`,
      });
    }
  }

  // Actions already finished must not start over.
  const done = [...(options.completedEarlier ?? []), ...before.actions.completed];
  for (const action of [...after.actions.ongoing, ...after.actions.next]) {
    const repeat = done.find((d) => similarity(d, action) >= 0.7);
    if (repeat) {
      add({
        status: "warning",
        area: "action",
        label: "Repeats a finished action",
        detail: `"${action}" was already completed earlier ("${repeat}").`,
        fix: `Start after "${repeat}" is done; don't perform it again.`,
      });
    }
  }
  return out;
}

/** Worst status of a list of findings. */
export function worstStatus(findings: { status: "critical" | "warning" | "passed" }[]): "critical" | "warning" | "passed" {
  if (findings.some((f) => f.status === "critical")) return "critical";
  if (findings.some((f) => f.status === "warning")) return "warning";
  return "passed";
}
