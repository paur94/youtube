import { describe, expect, it } from "vitest";

import { sampleContent } from "@/test/fixtures";
import { STORYBOARD_SAMPLE } from "@/test/storyboard-sample";

import {
  checkManualStory,
  checkStoryboard,
  contentToManual,
  emptyManualStory,
  formatTimecode,
  manualToContent,
  newScene,
  parseBriefCharacters,
  parseManualStoryForSave,
  parseStoryboard,
  parseTimecode,
  recalcActs,
  splitCues,
  storyboardToActs,
  type ManualStory,
} from "./manual-story";
import { scenesFromStory } from "./production";
import { validateStoryContent } from "./stories";

describe("parseTimecode / formatTimecode", () => {
  it.each([
    ["0:00", 0],
    ["0:12", 12],
    ["1:03", 63],
    ["1:02:03", 3723],
    ["0:02.5", 2.5],
    ["12", 12],
    ["12s", 12],
  ])("%s → %d", (text, seconds) => expect(parseTimecode(text)).toBe(seconds));

  it("rejects non-times", () => {
    expect(parseTimecode("abc")).toBeNull();
    expect(parseTimecode("")).toBeNull();
    expect(parseTimecode("1:")).toBeNull();
  });

  it("formats back", () => {
    expect(formatTimecode(0)).toBe("0:00");
    expect(formatTimecode(63)).toBe("1:03");
    expect(formatTimecode(2.5)).toBe("0:02.5");
    expect(formatTimecode(3723)).toBe("1:02:03");
  });
});

describe("parseStoryboard with the 6-act / 39-shot sample", () => {
  const parsed = parseStoryboard(STORYBOARD_SAMPLE);
  const shots = parsed.acts.flatMap((a) => a.shots);

  it("finds every act with its number, title and range", () => {
    expect(parsed.acts.map((a) => [a.number, a.title, a.start, a.end])).toEqual([
      [1, "Under the bed", 0, 12],
      [2, "Calling for backup", 12, 27],
      [3, "The sock trail", 27, 45],
      [4, "Meet Fuzzle", 45, 63],
      [5, "Pairing mission", 63, 81],
      [6, "Goodnight, Fuzzle", 81, 96],
    ]);
    expect(parsed.acts.map((a) => a.shots.length)).toEqual([6, 6, 7, 7, 7, 6]);
  });

  it("finds all 39 shots in order with their times", () => {
    expect(shots).toHaveLength(39);
    expect(shots.map((s) => s.number)).toEqual(Array.from({ length: 39 }, (_, i) => i + 1));
    expect(shots[0]).toMatchObject({ number: 1, start: 0, end: 2, line: 4 });
    expect(shots[38]).toMatchObject({ number: 39, start: 94, end: 96 });
  });

  it("splits SFX and music cues out of the description", () => {
    expect(shots[0].description).toBe(
      "Slow push-in on Levon asleep under a star-print blanket, moonlight through the window.",
    );
    expect(shots[0].soundEffects).toEqual(["clock ticking", "soft snore"]);
    expect(shots[11].soundEffects).toEqual(["tiptoe rhythm"]);
    expect(shots[11].musicCue).toBe("sneaky pizzicato strings");
    expect(shots[13]).toMatchObject({ soundEffects: [], musicCue: "" });
    // A dash inside the description is not a separator.
    expect(shots[25].description).toContain("nod — a new mission");
  });

  it("flags only the title line and has no timing warnings", () => {
    expect(parsed.unparsed).toEqual([{ line: 1, text: "Levon & Yana — The Sock Monster (vertical 9:16)" }]);
    const warnings = checkStoryboard(parsed, 96);
    expect(warnings.map((w) => w.kind)).toEqual(["unparsed"]);
  });

  it("warns when the total doesn't match the brief", () => {
    expect(checkStoryboard(parsed, 120).map((w) => w.message)).toContain(
      "Shots run 1:36 but the brief asks for 2:00.",
    );
  });

  it("imports into the form unchanged", () => {
    const acts = storyboardToActs(parsed);
    expect(acts).toHaveLength(6);
    const scenes = acts.flatMap((a) => a.scenes);
    expect(scenes.every((s) => s.autoNumber && s.autoTiming)).toBe(true);
    // Recalculating contiguous imported shots changes nothing.
    expect(recalcActs(acts).flatMap((a) => a.scenes.map((s) => [s.number, s.start, s.end]))).toEqual(
      scenes.map((s) => [s.number, s.start, s.end]),
    );
  });
});

describe("parseStoryboard variants and problems", () => {
  it("accepts plain hyphens, pipes, en dashes and markdown bullets", () => {
    const parsed = parseStoryboard(
      [
        "## ACT 1 - Morning (0:00-0:05)",
        "- Shot 1 | 0:00-0:02 | Wide of the kitchen. SFX: kettle",
        "**Shot 2** · 0:02–0:05 – Toast pops; Yana catches it.",
        "  It lands butter-side up.",
      ].join("\n"),
    );
    expect(parsed.unparsed).toEqual([]);
    expect(parsed.acts[0]).toMatchObject({ number: 1, title: "Morning", start: 0, end: 5 });
    expect(parsed.acts[0].shots.map((s) => [s.number, s.start, s.end, s.description, s.soundEffects])).toEqual([
      [1, 0, 2, "Wide of the kitchen.", ["kettle"]],
      [2, 2, 5, "Toast pops; Yana catches it. It lands butter-side up.", []],
    ]);
  });

  it("puts shots without an act heading into an implicit act", () => {
    const parsed = parseStoryboard("Shot 1 · 0:00–0:03 — Hello");
    expect(parsed.acts).toHaveLength(1);
    expect(parsed.acts[0]).toMatchObject({ number: 1, title: "", start: null, shots: [{ number: 1 }] });
  });

  it("flags malformed headings, gaps, overlaps and act ranges", () => {
    const parsed = parseStoryboard(
      [
        "ACT 1 — Start (0:00–0:10)",
        "Shot 1 · 0:00–0:03 — One",
        "Shot 2 · 0:04–0:06 — Two",
        "Shot 3 · 0:05–0:08 — Three",
        "Shot 4 · 0:08 — missing end",
        "ACT 2 — Empty (0:08–0:09)",
      ].join("\n"),
    );
    const warnings = checkStoryboard(parsed, null);
    expect(warnings.map((w) => [w.kind, w.line])).toEqual([
      ["unparsed", 5],
      ["gap", 3],
      ["overlap", 4],
      ["act-range", 1],
      ["empty-act", 6],
    ]);
    expect(warnings[1].message).toBe("Gap of 1s between shot 1 and shot 2 (0:03–0:04).");
    expect(warnings[3].message).toBe("Act 1 is marked 0:00–0:10 but its shots run 0:00–0:08.");
  });

  it("splitCues handles music before SFX", () => {
    expect(splitCues("Pan left. MUSIC: drums. SFX: boom; crash.")).toEqual({
      description: "Pan left.",
      soundEffects: ["boom", "crash"],
      musicCue: "drums",
    });
  });
});

describe("recalcActs", () => {
  it("renumbers and chains auto times, respecting manual overrides", () => {
    const acts = recalcActs([
      {
        id: "a",
        title: "",
        scenes: [
          newScene({ start: 0, end: 3 }),
          newScene({ start: 10, end: 14, autoTiming: false, number: 7, autoNumber: false }),
          newScene({ start: 0, end: 2 }),
        ],
      },
      { id: "b", title: "", scenes: [newScene({ start: 0, end: 5 })] },
    ]);
    expect(acts.flatMap((a) => a.scenes.map((s) => [s.number, s.start, s.end]))).toEqual([
      [1, 0, 3],
      [7, 10, 14],
      [3, 14, 16],
      [4, 16, 21],
    ]);
    expect(checkManualStory({ acts }, null).map((w) => w.kind)).toEqual(["gap"]);
  });
});

describe("manual story ↔ StoryContent", () => {
  const brief = { title: "The Sock Monster", learningObjective: "Sorting and pairing" };

  function sampleStory(): ManualStory {
    return {
      ...emptyManualStory(brief),
      premise: "Levon and Yana find a creature made of socks.",
      styleBlock: "Soft 3D animation, vertical 9:16, warm night light.",
      acts: storyboardToActs(parseStoryboard(STORYBOARD_SAMPLE)),
    };
  }

  it("converts to valid content that production can import", () => {
    const story = sampleStory();
    story.acts[0].scenes[0].characters = ["Levon"];
    const content = manualToContent(story, {
      briefTitle: brief.title,
      briefCharacters: parseBriefCharacters("Levon – curious boy, 7\nYana: his big sister"),
    });
    const valid = validateStoryContent(JSON.parse(JSON.stringify(content)));
    expect(valid.success).toBe(true);
    expect(content.scenes).toHaveLength(39);
    expect(content.estimatedDurationSeconds).toBe(96);
    expect(content.acts?.map((a) => a.title)).toEqual([
      "Under the bed",
      "Calling for backup",
      "The sock trail",
      "Meet Fuzzle",
      "Pairing mission",
      "Goodnight, Fuzzle",
    ]);
    expect(content.characters.map((c) => [c.name, c.description])).toEqual([
      ["Levon", "curious boy, 7"],
      ["Yana", "his big sister"],
    ]);
    expect(content.scenes[0]).toMatchObject({
      number: 1,
      title: "Act 1 · Shot 1",
      durationSeconds: 2,
      act: 1,
      startSeconds: 0,
      characters: ["Levon"],
      soundEffects: ["clock ticking", "soft snore"],
    });
    expect(content.scenes[0].visualPrompt).toBe(
      "Soft 3D animation, vertical 9:16, warm night light.\n\nSlow push-in on Levon asleep under a star-print blanket, moonlight through the window.",
    );
    expect(content.scenes[0].action).toBe(
      "Slow push-in on Levon asleep under a star-print blanket, moonlight through the window.",
    );
    // Narration stays empty for a story with no dialogue.
    expect(content.narration).toBe("");

    const drafts = scenesFromStory(content);
    expect(drafts).toHaveLength(39);
    expect(drafts[38].title).toBe("Act 6 · Shot 39");
  });

  it("round-trips through the editor without losing anything", () => {
    const content = manualToContent(sampleStory(), { briefTitle: brief.title, briefCharacters: [] });
    const reopened = contentToManual(content);
    expect(reopened.styleBlock).toBe("Soft 3D animation, vertical 9:16, warm night light.");
    expect(reopened.acts.map((a) => a.scenes.length)).toEqual([6, 6, 7, 7, 7, 6]);
    expect(reopened.acts[0].scenes[0].description).toBe(
      "Slow push-in on Levon asleep under a star-print blanket, moonlight through the window.",
    );
    expect(manualToContent(reopened, { briefTitle: brief.title, briefCharacters: [] })).toEqual(content);
  });

  it("keeps generated-only fields when a generated story is edited by hand", () => {
    const reopened = contentToManual(sampleContent);
    expect(reopened.acts).toHaveLength(1);
    expect(reopened.acts[0].scenes.map((s) => [s.start, s.end])).toEqual([
      [0, 60],
      [60, 120],
    ]);
    const saved = manualToContent(reopened, { briefTitle: "x", briefCharacters: [], previous: sampleContent });
    expect(saved.scenes[0]).toMatchObject({
      title: "Rainy morning",
      action: "Pip peeks out at the rain",
      dialogue: sampleContent.scenes[0].dialogue,
      visualPrompt: sampleContent.scenes[0].visualPrompt,
      productionNotes: sampleContent.scenes[0].productionNotes,
    });
    expect(saved.characters).toEqual(sampleContent.characters);
  });
});

describe("parseManualStoryForSave", () => {
  const base = emptyManualStory({ title: "T", learningObjective: "L" });

  it("needs at least one scene", () => {
    const result = parseManualStoryForSave(JSON.stringify({ ...base, acts: [{ id: "a", title: "", scenes: [] }] }));
    expect(result).toEqual({ success: false, message: "Add at least one scene before saving." });
  });

  it("needs start before end and positive times", () => {
    const scene = newScene({ description: "x", start: 5, end: 5 });
    const story = { ...base, acts: [{ id: "a", title: "", scenes: [scene] }] };
    expect(parseManualStoryForSave(JSON.stringify(story))).toMatchObject({ success: false, message: "Act 1, shot 1: the start must be before the end." });
    scene.start = -1;
    expect(parseManualStoryForSave(JSON.stringify(story))).toMatchObject({ success: false, message: "Act 1, shot 1: times must be positive numbers." });
  });

  it("accepts a valid story", () => {
    const story = { ...base, acts: [{ id: "a", title: "", scenes: [newScene({ description: "x" })] }] };
    expect(parseManualStoryForSave(JSON.stringify(story)).success).toBe(true);
  });
});
