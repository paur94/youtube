import { describe, expect, it } from "vitest";

import { compareStates } from "./compare";
import { continuityRules } from "./gate";
import { buildContinuitySection, CONTINUITY_HEADING, MAX_CONTINUITY_CHARS } from "./prompt";
import { EMPTY_SCENE_STATE, readClipEnding, readSceneState, type SceneContinuityPlan, type SceneState, sameThing, similarity } from "./state";
import {
  buildContinuityView,
  continuityGateContext,
  continuityPromptInput,
  effectiveTransition,
  type StorySceneInput,
  transitionKey,
} from "./story";

function state(over: Partial<SceneState> & { mila?: Partial<SceneState["characters"][number]> } = {}): SceneState {
  const { mila, ...rest } = over;
  return {
    ...EMPTY_SCENE_STATE,
    characters: [
      {
        name: "Mila",
        position: "left foreground by the kitchen table",
        posture: "standing",
        orientation: "facing the fridge",
        outfit: "yellow raincoat and red boots",
        appearance: "curly brown hair",
        expression: "smiling",
        emotion: "curious",
        holding: ["red apple"],
        physical: ["muddy knees"],
        ...mila,
      },
    ],
    objects: [{ name: "red apple", location: "in Mila's right hand", size: "small", color: "red", owner: "Mila", heldBy: "Mila", condition: "" }],
    environment: { location: "kitchen", background: "white cupboards", weather: "", lighting: "warm morning sunlight", timeOfDay: "morning" },
    camera: { position: "eye level", angle: "front", framing: "medium shot", movement: "static", lens: "normal" },
    actions: { completed: ["Mila washes the apple"], ongoing: [], next: ["Mila bites the apple"] },
    narrative: { summary: "Mila washed an apple and is about to eat it.", mustHappenNext: ["Mila bites the apple"] },
    ...rest,
  };
}

const plan = (start: SceneState, end: SceneState, type: SceneContinuityPlan["transition"]["type"] = "continuous_action"): SceneContinuityPlan => ({
  startState: start,
  endState: end,
  transition: { type, previousEnding: "", currentBeginning: "", expected: "", characterMoves: ["Mila lifts the apple to her mouth"], objectMoves: [], camera: "", risks: [] },
});

function scene(n: number, over: Partial<StorySceneInput> = {}): StorySceneInput {
  return {
    id: `s${n}`,
    number: n,
    title: `Scene ${n}`,
    plan: null,
    planCurrent: true,
    decision: { typeOverride: null, approval: null },
    clip: null,
    startImage: null,
    lastFrames: {},
    missingReferences: [],
    ...over,
  };
}

const ending = (s: SceneState, best = 4.96) => ({
  state: s,
  matchesPlan: true,
  summary: "ok",
  candidates: [{ time: best, blur: 3, filePath: "f.jpg", problems: "", last: true }],
  best: { time: best, verdict: "use_last" as const, reason: "sharp", transitionImagePrompt: "" },
});

describe("text matching", () => {
  it("treats rewordings as the same thing", () => {
    expect(sameThing("red apple", "the red apple")).toBe(true);
    expect(sameThing("yellow raincoat", "blue sweater")).toBe(false);
    expect(similarity("", "")).toBe(1);
  });
});

describe("readSceneState / readClipEnding", () => {
  it("round-trips a valid state and rejects junk", () => {
    expect(readSceneState(state())).toEqual(state());
    expect(readSceneState(null)).toBeNull();
    expect(readSceneState({ characters: "x" })).toBeNull();
    expect(readClipEnding({ state: state(), best: { time: 1 } })?.best.verdict).toBe("use_last");
    expect(readClipEnding({ state: state() })).toBeNull();
  });
});

describe("compareStates", () => {
  it("finds nothing when the start continues the ending", () => {
    expect(compareStates(state(), state({ actions: { completed: [], ongoing: [], next: [] } }), "continuous_action")).toEqual([]);
  });

  it("flags an object that vanishes from a hand as critical on a continuous cut", () => {
    const after = state({ mila: { holding: [] }, objects: [] });
    const f = compareStates(state(), after, "continuous_action");
    expect(f).toContainEqual(expect.objectContaining({ status: "critical", area: "object", label: "red apple disappears" }));
  });

  it("flags a handoff that never happened, but not on an object_handoff transition", () => {
    const after = state({
      mila: { holding: [] },
      characters: [
        { ...state().characters[0], holding: [] },
        { ...state().characters[0], name: "Levon", holding: ["red apple"], physical: [] },
      ],
      objects: [{ ...state().objects[0], heldBy: "Levon" }],
    });
    expect(compareStates(state(), after, "continuous_action").map((f) => f.label)).toContain("red apple changes hands");
    expect(compareStates(state(), after, "object_handoff").map((f) => f.label)).not.toContain("red apple changes hands");
  });

  it("flags vanished injuries and outfit changes", () => {
    const after = state({ mila: { physical: [], outfit: "blue pyjamas" } });
    const labels = compareStates(state(), after, "continuous_action").map((f) => `${f.status}:${f.label}`);
    expect(labels).toContain('critical:Mila: "muddy knees" disappears');
    expect(labels).toContain("warning:Mila's outfit changes");
  });

  it("does not demand matching places or light across a location change", () => {
    const after = state({ environment: { location: "garden", background: "trees", weather: "rain", lighting: "grey", timeOfDay: "evening" } });
    expect(compareStates(state(), after, "location_change").filter((f) => f.area === "environment")).toEqual([]);
    expect(compareStates(state(), after, "continuous_action").some((f) => f.area === "environment" && f.status === "critical")).toBe(true);
  });

  it("flags a repeated completed action", () => {
    const after = state({ actions: { completed: [], ongoing: ["Mila washes the apple"], next: [] } });
    expect(compareStates(state(), after, "continuous_action").map((f) => f.label)).toContain("Repeats a finished action");
  });
});

describe("buildContinuitySection", () => {
  it("is empty for a single scene without a plan", () => {
    expect(buildContinuitySection({ transition: null, previous: null, current: { start: null, end: null }, next: null, startImage: true })).toBe("");
  });

  it("continues from the previous clip's actual ending on a matched cut", () => {
    const actual = state({ mila: { position: "right of the sink" } });
    const text = buildContinuitySection({
      transition: { type: "continuous_action", plan: plan(state(), state()).transition },
      previous: { number: 1, ending: actual, verified: true },
      current: { start: state(), end: state({ mila: { posture: "sitting", holding: ["half-eaten red apple"] } }) },
      next: { number: 3, type: "continuous_action", start: null },
      startImage: true,
    });
    expect(text.startsWith(CONTINUITY_HEADING)).toBe(true);
    expect(text).toContain("Starts exactly where it left off: Mila right of the sink");
    expect(text).toContain("Movement: Mila lifts the apple to her mouth.");
    expect(text).toContain("Ends on: Mila");
    expect(text).toContain("Sets up scene 3");
    expect(text).toContain("same place, lighting and time of day");
    // The base prompt already pins outfits to the start image.
    expect(text).not.toContain("wears");
  });

  it("drops visual matching across a time skip but keeps persistent state", () => {
    const text = buildContinuitySection({
      transition: { type: "time_skip", plan: null },
      previous: { number: 1, ending: state(), verified: true },
      current: { start: state({ mila: { position: "on the sofa" } }), end: null },
      next: null,
      startImage: false,
    });
    expect(text).toContain("Starts on: Mila on the sofa");
    expect(text).not.toContain("left off");
    expect(text).not.toContain("same place, lighting");
    expect(text).toContain("Mila wears yellow raincoat");
  });

  it("stays within the length cap", () => {
    const long = "x".repeat(400);
    const text = buildContinuitySection({
      transition: { type: "continuous_action", plan: { ...plan(state(), state()).transition, characterMoves: [long, long] } },
      previous: { number: 1, ending: state({ narrative: { summary: long, mustHappenNext: [] } }), verified: true },
      current: { start: state(), end: state() },
      next: null,
      startImage: true,
    });
    expect(text.length).toBeLessThanOrEqual(MAX_CONTINUITY_CHARS);
  });
});

describe("story continuity", () => {
  const s1 = scene(1, { plan: plan(state(), state()), clip: { assetId: "c1", revision: 2, filePath: "c1.mp4", ending: ending(state()) } });

  it("guesses the transition from a sent frame when there is no plan", () => {
    const sent = scene(2, { lastFrames: { img: { clipId: "c1", sceneNumber: 1, time: 4.96 } } });
    expect(effectiveTransition([s1, sent], 1)).toEqual({ type: "continuous_action", source: "default" });
    expect(effectiveTransition([s1, scene(2)], 1)).toEqual({ type: "cinematic_cut", source: "default" });
    expect(effectiveTransition([s1, scene(2, { decision: { typeOverride: "time_skip", approval: null } })], 1)?.source).toBe("override");
  });

  it("passes a scene that starts on the analysed previous frame", () => {
    const s2 = scene(2, { plan: plan(state({ actions: { completed: [], ongoing: [], next: [] } }), state()), lastFrames: { img: { clipId: "c1", sceneNumber: 1, time: 4.96 } } });
    const rules = continuityRules(continuityGateContext([s1, s2], 1), "img");
    expect(rules.filter((r) => r.status !== "passed")).toEqual([]);
    expect(rules.map((r) => r.label)).toContain("Starts on the previous clip's frame");
  });

  it("requires the previous clip to be analysed on a matched cut", () => {
    const unanalysed = { ...s1, clip: { ...s1.clip!, ending: null } };
    const s2 = scene(2, { plan: plan(state(), state()), lastFrames: { img: { clipId: "c1", sceneNumber: 1, time: null } } });
    const rules = continuityRules(continuityGateContext([unanalysed, s2], 1), "img");
    expect(rules).toContainEqual(expect.objectContaining({ status: "critical", label: "Scene 1's ending not analysed" }));
  });

  it("flags a start frame from an older clip and a missing frame", () => {
    const s2 = scene(2, { plan: plan(state(), state()), lastFrames: { old: { clipId: "c0", sceneNumber: 1, time: 4.9 } } });
    const ctx = continuityGateContext([s1, s2], 1);
    expect(continuityRules(ctx, "old").map((r) => r.label)).toContain("Start frame is from an older clip");
    expect(continuityRules(ctx, "keyframe").map((r) => r.label)).toContain("Doesn't start on the previous frame");
  });

  it("downgrades plan-vs-plan findings to warnings", () => {
    const planned = scene(1, { plan: plan(state(), state()) });
    const s2 = scene(2, { plan: plan(state({ mila: { holding: [] }, objects: [] }), state()) });
    const rules = continuityRules(continuityGateContext([planned, s2], 1), null);
    const vanish = rules.find((r) => r.label.includes("red apple disappears"));
    expect(vanish?.status).toBe("warning");
  });

  it("builds the prompt input from the actual previous ending", () => {
    const actual = state({ mila: { position: "by the window" } });
    const s1b = { ...s1, clip: { ...s1.clip!, ending: ending(actual) } };
    const input = continuityPromptInput([s1b, scene(2, { plan: plan(state(), state()) })], 1, true);
    expect(input.previous?.ending?.characters[0].position).toBe("by the window");
    expect(input.previous?.verified).toBe(true);
  });

  it("summarises the story for the dashboard and changes the key when the clip changes", () => {
    const s2 = scene(2, { plan: plan(state(), state({ mila: { outfit: "green pyjamas" } })), lastFrames: { img: { clipId: "c1", sceneNumber: 1, time: 4.96 } }, startImage: { assetId: "img", filePath: null, label: "x" } });
    const view = buildContinuityView([s1, s2]);
    expect(view.transitions).toHaveLength(1);
    expect(view.transitions[0].previousFrame?.filePath).toBe("f.jpg");
    expect(view.characters.find((r) => r.name === "Mila")?.cells[1]?.changed).toBe(true);
    expect(view.current?.afterScene).toBe(2);
    const key = transitionKey([s1, s2], 1);
    const s1new = { ...s1, clip: { ...s1.clip!, assetId: "c9" } };
    expect(transitionKey([s1new, s2], 1)).not.toBe(key);
  });

  it("handles a single-scene story", () => {
    const view = buildContinuityView([s1]);
    expect(view.transitions).toEqual([]);
    expect(continuityRules(continuityGateContext([s1], 0), null)).toEqual([expect.objectContaining({ status: "passed", label: "Single-scene story" })]);
  });
});
