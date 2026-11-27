import { z } from "zod";

import {
  REVIEW_CHECKS,
  reviewChecklistSchema,
  storySceneSchema,
  type StoryContent,
} from "./stories";

// The manual story editor: a storyboard the user pastes or types in, organised as acts of shots,
// converted into the same StoryContent that "Generate story" produces. Pure functions only, so
// the client editor, the server actions and the tests share one implementation.

const EPSILON = 0.01;
export const DEFAULT_SHOT_SECONDS = 5;

const round2 = (n: number) => Math.round(n * 100) / 100;
const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

export function newId() {
  return globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// ---------- Timecodes ----------

const TIME = String.raw`\d+(?::\d{1,2}){0,2}(?:\.\d+)?s?`;

/** "0:12", "1:02:03", "0:02.5", "12", "12s" → seconds; null when it isn't a time. */
export function parseTimecode(input: string): number | null {
  const text = input.trim().toLowerCase().replace(/s$/, "").trim();
  if (!/^\d+(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(text)) return null;
  const seconds = text.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  return Number.isFinite(seconds) ? round2(seconds) : null;
}

/** Seconds → "m:ss" (or "h:mm:ss"), keeping fractions such as "0:02.5". */
export function formatTimecode(seconds: number) {
  const total = Math.max(0, round2(Number(seconds) || 0));
  const whole = Math.floor(total);
  const fraction = round2(total - whole);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, "0") + (fraction ? String(fraction).slice(1) : "");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export const formatRange = (start: number, end: number) => `${formatTimecode(start)}–${formatTimecode(end)}`;

// ---------- Paste parser ----------

export type ParsedShot = {
  number: number;
  start: number;
  end: number;
  description: string;
  soundEffects: string[];
  musicCue: string;
  /** 1-based line in the pasted text, for warnings. */
  line: number;
};

export type ParsedAct = {
  number: number;
  title: string;
  /** The range written in the act heading, if any; checked against its shots. */
  start: number | null;
  end: number | null;
  line: number | null;
  shots: ParsedShot[];
};

export type ParsedStoryboard = { acts: ParsedAct[]; unparsed: { line: number; text: string }[] };

const DASH = "[-–—]";
const SEP = "[·|]";
const RANGE = String.raw`(${TIME})\s*${DASH}\s*(${TIME})`;
// ACT 1 — Under the bed (0:00–0:12)   ·   ACT 2: Into the dark — 0:12–0:27   ·   Act 3
const ACT_RE = new RegExp(
  String.raw`^act\s+(\d+)\b\s*(?:[-–—:·|.]\s*)?(.*?)\s*(?:\(\s*${RANGE}\s*\)|(?:${DASH}|${SEP}|,)\s*${RANGE})?\s*$`,
  "i",
);
// Shot 1 · 0:00–0:02 — Slow push-in…   ·   Shot 1 | 0:00-0:02 | Slow push-in…
const SHOT_RE = new RegExp(
  String.raw`^(?:shot|scene)\s+(\d+)\s*(?:${SEP}|:|${DASH})?\s*${RANGE}\s*(?:(?:${SEP}|:|${DASH})\s*)?(.*)$`,
  "i",
);
// Something that tries to be a heading; when it doesn't match it's flagged, not glued to a shot.
const HEADING_RE = /^(?:act|shot|scene)\s+\d/i;
const DECORATION_RE = /^[\s\-–—=_*#·|.~]*$/;

function cleanLine(raw: string) {
  return raw
    .replace(/\*\*|__/g, "")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*•]\s+|\d+[.)]\s+(?=(?:act|shot|scene)\b))/i, "")
    .trim();
}

const cleanTitle = (title: string) => title.replace(/^[\s\-–—:·|.]+|[\s\-–—:·|,]+$/g, "");

function splitList(text: string) {
  return text
    .split(/[,;]/)
    .map((item) => item.trim().replace(/[.\s]+$/, ""))
    .filter(Boolean);
}

const CUE_RE = /\b(sfx|sound effects?|music)\s*:/gi;

/** "Push-in on Levon. SFX: clock ticking, soft snore. MUSIC: soft lullaby" → description + cues. */
export function splitCues(text: string) {
  const marks = [...text.matchAll(CUE_RE)];
  if (marks.length === 0) return { description: text.trim(), soundEffects: [] as string[], musicCue: "" };
  const soundEffects: string[] = [];
  const music: string[] = [];
  marks.forEach((mark, k) => {
    const body = text.slice(mark.index + mark[0].length, marks[k + 1]?.index ?? text.length).trim();
    if (mark[1].toLowerCase() === "music") music.push(body.replace(/[.\s]+$/, ""));
    else soundEffects.push(...splitList(body));
  });
  return {
    description: text
      .slice(0, marks[0].index)
      .trim()
      .replace(/\s*[|–—-]$/, ""),
    soundEffects,
    musicCue: music.filter(Boolean).join("; "),
  };
}

export function parseStoryboard(text: string): ParsedStoryboard {
  const acts: ParsedAct[] = [];
  const unparsed: ParsedStoryboard["unparsed"] = [];
  const raw = new Map<ParsedShot, string>();
  let act: ParsedAct | null = null;
  let shot: ParsedShot | null = null;

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = cleanLine(lines[i]);
    if (!line || DECORATION_RE.test(line)) continue;

    const actMatch = ACT_RE.exec(line);
    if (actMatch) {
      act = {
        number: Number(actMatch[1]),
        title: cleanTitle(actMatch[2] ?? ""),
        start: parseTimecode(actMatch[3] ?? actMatch[5] ?? ""),
        end: parseTimecode(actMatch[4] ?? actMatch[6] ?? ""),
        line: lineNo,
        shots: [],
      };
      acts.push(act);
      shot = null;
      continue;
    }

    const shotMatch = SHOT_RE.exec(line);
    const start = shotMatch ? parseTimecode(shotMatch[2]) : null;
    const end = shotMatch ? parseTimecode(shotMatch[3]) : null;
    if (shotMatch && start !== null && end !== null) {
      if (!act) {
        act = { number: acts.length + 1, title: "", start: null, end: null, line: null, shots: [] };
        acts.push(act);
      }
      shot = { number: Number(shotMatch[1]), start, end, description: "", soundEffects: [], musicCue: "", line: lineNo };
      raw.set(shot, shotMatch[4] ?? "");
      act.shots.push(shot);
      continue;
    }

    // A wrapped description continues the shot above it.
    if (shot && !HEADING_RE.test(line)) {
      raw.set(shot, `${raw.get(shot)} ${line}`.trim());
      continue;
    }
    unparsed.push({ line: lineNo, text: lines[i].trim() });
  }

  for (const [parsedShot, text] of raw) Object.assign(parsedShot, splitCues(text));
  return { acts, unparsed };
}

// ---------- Timeline checks (warnings only, never block saving) ----------

export type TimelineWarning = {
  kind: "unparsed" | "invalid" | "gap" | "overlap" | "act-range" | "empty-act" | "total" | "no-shots";
  message: string;
  line?: number;
};

type TimelineAct = {
  number: number;
  start?: number | null;
  end?: number | null;
  line?: number | null;
  shots: { number: number; start: number; end: number; line?: number }[];
};

export function checkTimeline(acts: TimelineAct[], targetSeconds: number | null): TimelineWarning[] {
  const warnings: TimelineWarning[] = [];
  const shots = acts.flatMap((act) => act.shots);
  if (shots.length === 0) return [{ kind: "no-shots", message: "No shots yet. Add at least one to save." }];

  let previous: (typeof shots)[number] | null = null;
  for (const shot of shots) {
    const at = shot.line ? { line: shot.line } : {};
    if (!(shot.end > shot.start)) {
      warnings.push({ kind: "invalid", message: `Shot ${shot.number} ends at or before it starts (${formatRange(shot.start, shot.end)}).`, ...at });
    }
    const prevEnd = previous ? previous.end : 0;
    const prevLabel = previous ? `shot ${previous.number}` : "the start";
    if (shot.start - prevEnd > EPSILON) {
      warnings.push({
        kind: "gap",
        message: `Gap of ${formatSeconds(shot.start - prevEnd)} between ${prevLabel} and shot ${shot.number} (${formatRange(prevEnd, shot.start)}).`,
        ...at,
      });
    } else if (previous && prevEnd - shot.start > EPSILON) {
      warnings.push({
        kind: "overlap",
        message: `Shot ${shot.number} starts at ${formatTimecode(shot.start)}, ${formatSeconds(prevEnd - shot.start)} before shot ${previous.number} ends.`,
        ...at,
      });
    }
    previous = shot;
  }

  for (const act of acts) {
    const at = act.line ? { line: act.line } : {};
    if (act.shots.length === 0) {
      warnings.push({ kind: "empty-act", message: `Act ${act.number} has no shots.`, ...at });
      continue;
    }
    if (act.start == null || act.end == null) continue;
    const first = act.shots[0].start;
    const last = act.shots.at(-1)!.end;
    if (Math.abs(first - act.start) > EPSILON || Math.abs(last - act.end) > EPSILON) {
      warnings.push({
        kind: "act-range",
        message: `Act ${act.number} is marked ${formatRange(act.start, act.end)} but its shots run ${formatRange(first, last)}.`,
        ...at,
      });
    }
  }

  const total = timelineLength(acts);
  if (targetSeconds && Math.abs(total - targetSeconds) >= 1) {
    warnings.push({
      kind: "total",
      message: `Shots run ${formatTimecode(total)} but the brief asks for ${formatTimecode(targetSeconds)}.`,
    });
  }
  return warnings;
}

function formatSeconds(seconds: number) {
  return `${round2(seconds)}s`;
}

export function timelineLength(acts: Pick<TimelineAct, "shots">[]) {
  return acts.reduce((max, act) => act.shots.reduce((m, shot) => Math.max(m, shot.end), max), 0);
}

export function checkStoryboard(parsed: ParsedStoryboard, targetSeconds: number | null): TimelineWarning[] {
  return [
    ...parsed.unparsed.map((u) => ({
      kind: "unparsed" as const,
      message: `Line ${u.line} couldn't be read: “${u.text.length > 90 ? `${u.text.slice(0, 90)}…` : u.text}”`,
      line: u.line,
    })),
    ...checkTimeline(parsed.acts, targetSeconds),
  ];
}

// ---------- The form's model ----------

/** Scene fields the form doesn't edit, carried over from a saved scene so a round trip loses nothing. */
const carrySchema = storySceneSchema
  .pick({ title: true, setting: true, action: true, narration: true, dialogue: true, productionNotes: true, looks: true })
  .partial();

const manualSceneSchema = z.object({
  id: z.string().min(1).max(64),
  number: z.number().int().min(0).max(9999),
  /** Number follows the scene's position; false once the user types a number. */
  autoNumber: z.boolean(),
  start: z.number(),
  end: z.number(),
  /** Start follows the previous scene's end (keeping the duration); false once the user types a time. */
  autoTiming: z.boolean(),
  description: z.string().max(8000),
  characters: z.array(z.string().max(120)).max(30),
  soundEffects: z.array(z.string().max(300)).max(40),
  musicCue: z.string().max(500),
  carry: carrySchema.optional(),
});

const manualActSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().max(200),
  scenes: z.array(manualSceneSchema).max(300),
});

export const manualStorySchema = z.object({
  title: z.string().max(200),
  premise: z.string().max(4000),
  learningOutcome: z.string().max(2000),
  beginning: z.string().max(4000),
  middle: z.string().max(4000),
  ending: z.string().max(4000),
  narration: z.string().max(40_000),
  musicMood: z.string().max(500),
  styleBlock: z.string().max(4000),
  reviewChecklist: reviewChecklistSchema.max(REVIEW_CHECKS.length),
  acts: z.array(manualActSchema).max(60),
});

export type ManualScene = z.infer<typeof manualSceneSchema>;
export type ManualAct = z.infer<typeof manualActSchema>;
export type ManualStory = z.infer<typeof manualStorySchema>;

const parsedStoryboardSchema = z.object({
  acts: z.array(
    z.object({
      number: z.number(),
      title: z.string().max(200),
      start: z.number().nullable(),
      end: z.number().nullable(),
      line: z.number().nullable(),
      shots: z.array(
        z.object({
          number: z.number(),
          start: z.number(),
          end: z.number(),
          description: z.string().max(8000),
          soundEffects: z.array(z.string().max(300)).max(40),
          musicCue: z.string().max(500),
          line: z.number(),
        }),
      ),
    }),
  ),
  unparsed: z.array(z.object({ line: z.number(), text: z.string().max(4000) })),
});

export const MANUAL_TABS = ["paste", "form"] as const;
export type ManualTab = (typeof MANUAL_TABS)[number];

export const manualStoryDraftSchema = z.object({
  tab: z.enum(MANUAL_TABS),
  pasteText: z.string().max(100_000),
  preview: parsedStoryboardSchema.nullable(),
  story: manualStorySchema,
  savedAt: z.string().max(40),
});

export type ManualStoryDraft = z.infer<typeof manualStoryDraftSchema>;

export const MAX_DRAFT_BYTES = 600_000;

export function parseManualDraftJson(json: string) {
  if (new TextEncoder().encode(json).length > MAX_DRAFT_BYTES) return null;
  try {
    const parsed = manualStoryDraftSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Strict checks for saving: at least one shot, real times, start before end, a description. */
export function parseManualStoryForSave(json: string) {
  if (new TextEncoder().encode(json).length > MAX_DRAFT_BYTES) {
    return { success: false as const, message: "The story is too large to save" };
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { success: false as const, message: "Could not read the story" };
  }
  const parsed = manualStorySchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { success: false as const, message: `Invalid story at ${issue.path.join(".") || "root"}: ${issue.message}` };
  }
  const problem = saveProblem(parsed.data);
  if (problem) return { success: false as const, message: problem };
  return { success: true as const, data: parsed.data };
}

export function saveProblem(story: ManualStory): string | null {
  if (!story.acts.some((act) => act.scenes.length > 0)) return "Add at least one scene before saving.";
  for (const [a, act] of story.acts.entries()) {
    for (const scene of act.scenes) {
      const where = `Act ${a + 1}, shot ${scene.number}`;
      if (!Number.isFinite(scene.start) || !Number.isFinite(scene.end) || scene.start < 0 || scene.end <= 0) {
        return `${where}: times must be positive numbers.`;
      }
      if (scene.start >= scene.end) return `${where}: the start must be before the end.`;
      if (!scene.description.trim()) return `${where}: add a description.`;
    }
  }
  return null;
}

// ---------- Building and editing ----------

export function newScene(fields: Partial<ManualScene> = {}): ManualScene {
  return {
    id: newId(),
    number: 1,
    autoNumber: true,
    start: 0,
    end: DEFAULT_SHOT_SECONDS,
    autoTiming: true,
    description: "",
    characters: [],
    soundEffects: [],
    musicCue: "",
    ...fields,
  };
}

export function newAct(title = "", scenes: ManualScene[] = [newScene()]): ManualAct {
  return { id: newId(), title, scenes };
}

export function emptyManualStory(brief: { title: string; learningObjective: string }): ManualStory {
  return {
    title: brief.title,
    premise: "",
    learningOutcome: brief.learningObjective,
    beginning: "",
    middle: "",
    ending: "",
    narration: "",
    musicMood: "",
    styleBlock: "",
    reviewChecklist: [],
    acts: [newAct()],
  };
}

/**
 * Renumbers scenes and chains their times: an auto-timed scene starts where the previous one ends
 * and keeps its duration; a scene with typed times keeps them, and the scenes after it follow it.
 */
export function recalcActs(acts: ManualAct[]): ManualAct[] {
  let index = 0;
  let prevEnd = 0;
  return acts.map((act) => ({
    ...act,
    scenes: act.scenes.map((scene) => {
      index++;
      const next = { ...scene };
      if (next.autoNumber) next.number = index;
      if (next.autoTiming) {
        const duration = next.end - next.start > 0 ? next.end - next.start : DEFAULT_SHOT_SECONDS;
        next.start = round2(prevEnd);
        next.end = round2(prevEnd + duration);
      }
      prevEnd = next.end;
      return next;
    }),
  }));
}

export function actRange(act: Pick<ManualAct, "scenes">) {
  if (act.scenes.length === 0) return null;
  return {
    start: Math.min(...act.scenes.map((s) => s.start)),
    end: Math.max(...act.scenes.map((s) => s.end)),
  };
}

export function checkManualStory(story: Pick<ManualStory, "acts">, targetSeconds: number | null) {
  return checkTimeline(
    story.acts.map((act, i) => ({ number: i + 1, shots: act.scenes })),
    targetSeconds,
  );
}

/** Imported shots keep their written times and numbers; contiguous ones stay auto so edits reflow. */
export function storyboardToActs(parsed: ParsedStoryboard): ManualAct[] {
  let index = 0;
  let prevEnd = 0;
  return parsed.acts.map((act) => ({
    id: newId(),
    title: act.title,
    scenes: act.shots.map((shot) => {
      index++;
      const contiguous = Math.abs(shot.start - prevEnd) <= EPSILON && shot.end > shot.start;
      prevEnd = shot.end;
      return newScene({
        number: shot.number,
        autoNumber: shot.number === index,
        start: shot.start,
        end: shot.end,
        autoTiming: contiguous,
        description: shot.description,
        soundEffects: shot.soundEffects,
        musicCue: shot.musicCue,
      });
    }),
  }));
}

/** The style block goes in front of every visual prompt, separated by a blank line. */
export function joinStyle(styleBlock: string, description: string) {
  const style = styleBlock.trim();
  const text = description.trim();
  return style && text ? `${style}\n\n${text}` : style || text;
}

const AUTO_TITLE_RE = /^Act \d+ · Shot \d+$/;
export const autoSceneTitle = (act: number, shot: number) => `Act ${act} · Shot ${shot}`;

export type BriefCharacter = { name: string; description: string };

/** "Pip – a small yellow duckling" / "Levon: curious boy" / "Yana" → name + description, one per line. */
export function parseBriefCharacters(text: string): BriefCharacter[] {
  const seen = new Set<string>();
  return text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
    .filter(Boolean)
    .flatMap((line) => {
      const at = line.search(/\s[-–—]\s|[–—:(,]/);
      const name = (at > 0 ? line.slice(0, at) : line).trim();
      const description = at > 0 ? line.slice(at).replace(/^[\s\-–—:(,]+/, "").replace(/\)$/, "").trim() : "";
      if (!name || name.length > 60 || seen.has(nameKey(name))) return [];
      seen.add(nameKey(name));
      return [{ name, description }];
    });
}

type ContentContext = {
  briefTitle: string;
  briefCharacters: BriefCharacter[];
  /** Library characters, whose visual description is used for brief characters with no saved one. */
  library?: { name: string; visualDescription: string }[];
  previous?: StoryContent | null;
};

/** The manual story as StoryContent, the shape "Generate story" saves. */
export function manualToContent(story: ManualStory, ctx: ContentContext): StoryContent {
  const acts = recalcActs(story.acts).filter((act) => act.scenes.length > 0);
  const scenes: StoryContent["scenes"] = acts.flatMap((act, a) =>
    act.scenes.map((scene) => {
      const carry = scene.carry ?? {};
      const present = new Set(scene.characters.map(nameKey));
      return {
        number: scene.number,
        title: carry.title?.trim() || autoSceneTitle(a + 1, scene.number),
        durationSeconds: round2(scene.end - scene.start),
        setting: carry.setting ?? "",
        action: carry.action?.trim() || scene.description.trim(),
        narration: carry.narration ?? "",
        characters: scene.characters,
        dialogue: carry.dialogue ?? [],
        visualPrompt: joinStyle(story.styleBlock, scene.description),
        productionNotes: carry.productionNotes ?? "",
        soundEffects: scene.soundEffects,
        musicMood: scene.musicCue,
        looks: (carry.looks ?? []).filter((l) => present.has(nameKey(l.character))),
        act: a + 1,
        startSeconds: scene.start,
      };
    }),
  );

  // Keep saved characters (they may have edited descriptions), add brief characters, and drop
  // saved ones that neither the brief nor any scene mentions any more.
  const used = new Set(scenes.flatMap((s) => s.characters.map(nameKey)));
  const libraryVisual = new Map((ctx.library ?? []).map((c) => [nameKey(c.name), c.visualDescription]));
  const characters: StoryContent["characters"] = [];
  const listed = new Set<string>();
  const brief = new Set(ctx.briefCharacters.map((c) => nameKey(c.name)));
  for (const c of ctx.previous?.characters ?? []) {
    const key = nameKey(c.name);
    if (!key || listed.has(key) || !(brief.has(key) || used.has(key))) continue;
    listed.add(key);
    characters.push(c);
  }
  for (const c of ctx.briefCharacters) {
    const key = nameKey(c.name);
    if (listed.has(key)) continue;
    listed.add(key);
    characters.push({
      name: c.name,
      role: "",
      description: c.description,
      visualDescription: libraryVisual.get(key) || c.description,
    });
  }
  for (const name of scenes.flatMap((s) => s.characters)) {
    if (listed.has(nameKey(name))) continue;
    listed.add(nameKey(name));
    characters.push({ name, role: "", description: "", visualDescription: libraryVisual.get(nameKey(name)) ?? "" });
  }

  const firstMusic = scenes.find((s) => s.musicMood.trim())?.musicMood ?? "";
  return {
    title: story.title.trim() || ctx.briefTitle,
    premise: story.premise.trim(),
    learningOutcome: story.learningOutcome.trim(),
    beginning: story.beginning.trim(),
    middle: story.middle.trim(),
    ending: story.ending.trim(),
    narration: story.narration.trim(),
    characters,
    scenes,
    musicMood: story.musicMood.trim() || firstMusic,
    estimatedDurationSeconds: Math.round(Math.max(0, ...scenes.map((s) => (s.startSeconds ?? 0) + s.durationSeconds))),
    reviewChecklist: story.reviewChecklist,
    acts: acts.map((act, i) => ({ number: i + 1, title: act.title.trim() })),
    styleBlock: story.styleBlock.trim(),
  };
}

/** Saved content back into the form, so "Edit story" reopens what was saved (or generated). */
export function contentToManual(content: StoryContent): ManualStory {
  const style = content.styleBlock?.trim() ?? "";
  const ordered = [...content.scenes].sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
  const actCount = Math.max(1, content.acts?.length ?? 0, ...ordered.map((s) => Number(s.act) || 0));
  const acts: ManualAct[] = Array.from({ length: actCount }, (_, i) => ({
    id: newId(),
    title: content.acts?.find((a) => a.number === i + 1)?.title ?? "",
    scenes: [],
  }));

  let prevEnd = 0;
  ordered.forEach((scene, index) => {
    const description = style && scene.visualPrompt.startsWith(style) ? scene.visualPrompt.slice(style.length).trim() : scene.visualPrompt.trim();
    const start = typeof scene.startSeconds === "number" ? scene.startSeconds : prevEnd;
    const end = round2(start + Math.max(0, Number(scene.durationSeconds) || 0));
    const carry: ManualScene["carry"] = {
      setting: scene.setting,
      narration: scene.narration,
      dialogue: scene.dialogue,
      productionNotes: scene.productionNotes,
      looks: scene.looks,
    };
    // Titles and actions the converter wrote itself are rebuilt on save; anything else is kept.
    if (!AUTO_TITLE_RE.test(scene.title.trim())) carry.title = scene.title;
    if (scene.action.trim() !== description) carry.action = scene.action;
    const actIndex = Math.min(actCount, Math.max(1, Number(scene.act) || actCount)) - 1;
    acts[actIndex].scenes.push({
      id: newId(),
      number: Number(scene.number) || index + 1,
      autoNumber: Number(scene.number) === index + 1,
      start,
      end,
      autoTiming: Math.abs(start - prevEnd) <= EPSILON && end > start,
      description,
      characters: scene.characters,
      soundEffects: scene.soundEffects,
      musicCue: scene.musicMood,
      carry,
    });
    prevEnd = end;
  });

  return {
    title: content.title,
    premise: content.premise,
    learningOutcome: content.learningOutcome,
    beginning: content.beginning,
    middle: content.middle,
    ending: content.ending,
    narration: content.narration,
    musicMood: content.musicMood,
    styleBlock: style,
    reviewChecklist: content.reviewChecklist,
    acts: acts.filter((act, i) => act.scenes.length > 0 || i < (content.acts?.length ?? 0)),
  };
}

/** Story-level fields that "Ask GPT to fill gaps" may write; it never touches acts or shots. */
export const GAP_FIELDS = ["premise", "learningOutcome", "beginning", "middle", "ending"] as const;
export type GapField = (typeof GAP_FIELDS)[number];

export function emptyGaps(story: ManualStory) {
  return {
    fields: GAP_FIELDS.filter((field) => !story[field].trim()),
    checklist: story.reviewChecklist.length === 0,
  };
}
