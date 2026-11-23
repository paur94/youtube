import { z } from "zod";

import type { SceneOverlay } from "./overlays";
import { findPromptConcerns } from "./production";
import type { StoryScene } from "./stories";

// Shared by the DB schema, server actions, the Claude prompt and client components.
export const SHORT_STATUSES = ["draft", "ready_for_review", "approved", "rejected", "scheduled", "published", "failed"] as const;
export type ShortStatus = (typeof SHORT_STATUSES)[number];

export const SHORT_STATUS_LABELS: Record<ShortStatus, string> = {
  draft: "Draft",
  ready_for_review: "Ready for review",
  approved: "Approved",
  rejected: "Rejected",
  scheduled: "Scheduled",
  published: "Published",
  failed: "Failed",
};

/** A scheduled Short whose planned time has passed without being marked published. */
export function isOverdue(status: ShortStatus, scheduledAt: Date | null, now = Date.now()) {
  return status === "scheduled" && scheduledAt !== null && scheduledAt.getTime() < now;
}

/** Statuses that appear in the publishing queue. */
export const QUEUE_STATUSES: readonly ShortStatus[] = ["approved", "scheduled", "failed", "published"];

/**
 * Statuses a Short may be published or scheduled from. Every one of them is reached only through an
 * explicit approval in the Shorts Studio; any edit sends the Short back to draft.
 */
export const PUBLISHABLE_STATUSES: readonly ShortStatus[] = ["approved", "scheduled", "failed"];

export function isPublishable(status: ShortStatus) {
  return PUBLISHABLE_STATUSES.includes(status);
}

/** Published Shorts, and Shorts already uploaded to YouTube, can't be edited in the studio. */
export function isShortLocked(short: { status: ShortStatus; youtubeVideoId: string | null }) {
  return short.status === "published" || short.youtubeVideoId !== null;
}

/** YouTube limits (Data API `videos` resource). */
export const TITLE_MAX = 100;
export const DESCRIPTION_MAX = 5000;
export const TAGS_MAX_CHARS = 500;
/** YouTube ignores every hashtag on a video that has more than this many. */
export const HASHTAGS_IGNORED_ABOVE = 60;
export const HASHTAGS_RECOMMENDED_MAX = 15;

/** A YouTube Short may be up to 3 minutes long. */
export const SHORT_MAX_SECONDS = 180;
export const SHORT_COMFORT_SECONDS = 60;

// ---------- Merged Shorts ----------

/**
 * One scene of a Short that joins several scenes of the same story into one clip. A snapshot from
 * when the clips were joined: it stays when the scene or its asset is deleted.
 */
export type ShortPart = {
  sceneId: string | null;
  assetId: string;
  sceneNumber: number;
  title: string;
  filePath: string;
  durationSeconds: number;
};

export const MERGE_MAX_SCENES = 20;

// Transitions between joined clips. Shared with the Video Studio (lib/long-video re-exports them).
export const TRANSITIONS = ["cut", "crossfade", "dip"] as const;
export type Transition = (typeof TRANSITIONS)[number];

export const TRANSITION_LABELS: Record<Transition, string> = {
  cut: "Hard cut",
  crossfade: "Crossfade",
  dip: "Dip to black",
};

export const MIN_TRANSITION_SECONDS = 0.2;
export const MAX_TRANSITION_SECONDS = 2;

export const transitionSettingsSchema = z.object({
  transition: z.enum(TRANSITIONS),
  transitionSeconds: z.coerce.number().min(MIN_TRANSITION_SECONDS).max(MAX_TRANSITION_SECONDS),
});

export type TransitionSettings = z.infer<typeof transitionSettingsSchema>;

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Where each clip starts once joined. Transitions overlap neighbouring clips, so each one starts
 * `overlap` seconds before the previous one ends. The overlap is capped at half the shortest clip
 * so a transition never swallows a whole clip.
 */
export function joinTimeline(lengths: number[], settings: TransitionSettings) {
  const shortest = lengths.length ? Math.min(...lengths) : 0;
  const overlap = settings.transition === "cut" || lengths.length < 2 ? 0 : round2(Math.min(settings.transitionSeconds, shortest / 2));
  let t = 0;
  const segments = lengths.map((length, i) => {
    const start = round2(t);
    t += length - (i < lengths.length - 1 ? overlap : 0);
    return { start, length };
  });
  return { segments, overlap, total: round2(t) };
}

/** A merged Short's transition. Shorts merged before it could be chosen were joined with hard cuts. */
export function shortTransition(settings: Pick<VideoSettings, "transition" | "transitionSeconds">): TransitionSettings {
  return {
    transition: settings.transition ?? "cut",
    transitionSeconds: settings.transitionSeconds ?? 0.5,
  };
}

/** Where each part of a merged Short starts on its joined clip. */
export function partStarts(parts: Pick<ShortPart, "durationSeconds">[], settings: Pick<VideoSettings, "transition" | "transitionSeconds">) {
  return joinTimeline(
    parts.map((p) => p.durationSeconds),
    shortTransition(settings),
  ).segments.map((s) => s.start);
}

/**
 * Moves captions along with their part when the parts' start times change (a new transition):
 * each cue belongs to the last part that started at or before it.
 */
export function retimeCaptions(cues: CaptionCue[], oldStarts: number[], newStarts: number[]): CaptionCue[] {
  return cues.map((cue) => {
    let part = 0;
    oldStarts.forEach((start, i) => {
      if (start <= cue.start + 0.001) part = i;
    });
    const shift = (newStarts[part] ?? oldStarts[part]) - oldStarts[part];
    return {
      start: round1(Math.max(0, cue.start + shift)),
      end: round1(Math.max(0, cue.end + shift)),
      text: cue.text,
    };
  });
}

/** "Scene 3", "Scenes 2–4" or "Scenes 2, 3, 5". */
export function scenesLabel(short: { sceneNumber: number; parts: ShortPart[] | null }) {
  const numbers = short.parts?.length ? short.parts.map((p) => p.sceneNumber) : [short.sceneNumber];
  if (numbers.length === 1) return `Scene ${numbers[0]}`;
  const consecutive = numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1);
  return consecutive ? `Scenes ${numbers[0]}–${numbers.at(-1)}` : `Scenes ${numbers.join(", ")}`;
}

/** Title for a new merged Short, from its scenes' titles. */
export function mergedTitle(titles: string[]) {
  return titles.map((t) => t.trim()).filter(Boolean).join(" → ");
}

// ---------- Video settings ----------

export const MIN_CAPTION_MARGIN = 60;
export const MAX_CAPTION_MARGIN = 1500;

export const videoSettingsSchema = z.object({
  /** 1 = whole source frame visible (letterboxed on a blurred background); higher crops in. */
  zoom: z.coerce.number().min(1).max(4),
  /** Horizontal / vertical focus point (0-100 %) used when zooming crops the frame. */
  focusX: z.coerce.number().min(0).max(100),
  focusY: z.coerce.number().min(0).max(100),
  burnCaptions: z.boolean(),
  showHook: z.boolean(),
  /** Burned-in captions' distance from the bottom (1080×1920 units). Unset = placed automatically. */
  captionMargin: z.coerce.number().int().min(MIN_CAPTION_MARGIN).max(MAX_CAPTION_MARGIN).optional(),
  normalizeAudio: z.boolean(),
  // Audio edits. Optional so settings saved before they existed still parse; read them through audioSettings().
  /** Drops the clip's own sound (its voices and any music baked into it). */
  muteOriginal: z.boolean().optional(),
  /** Uploaded background music. Only the upload route sets it: updateVideoSettings keeps the stored value. */
  music: z.object({ filePath: z.string().min(1), name: z.string().max(200) }).nullable().optional(),
  /** Music level, 0-1 of its original volume. */
  musicVolume: z.coerce.number().min(0).max(1).optional(),
  /** Lowers the music while the clip's own sound plays. */
  duckMusic: z.boolean().optional(),
  /**
   * How a merged Short's scenes are joined. Changing it joins the clips again, so only
   * updateShortTransition sets it: updateVideoSettings keeps the stored value. Read it through shortTransition().
   */
  transition: z.enum(TRANSITIONS).optional(),
  transitionSeconds: z.coerce.number().min(MIN_TRANSITION_SECONDS).max(MAX_TRANSITION_SECONDS).optional(),
});

export type VideoSettings = z.infer<typeof videoSettingsSchema>;

export const DEFAULT_MUSIC_VOLUME = 0.25;

export function audioSettings(s: VideoSettings) {
  return {
    muteOriginal: s.muteOriginal ?? false,
    music: s.music ?? null,
    musicVolume: s.musicVolume ?? DEFAULT_MUSIC_VOLUME,
    duckMusic: s.duckMusic ?? true,
  };
}

export const MUSIC_TYPES: Record<string, string> = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
};
export const MAX_MUSIC_BYTES = 50 * 1024 * 1024;

/** Returns an error message, or null when the file can be used as background music. */
export function checkMusicFile(contentType: string, sizeBytes: number) {
  if (!MUSIC_TYPES[contentType]) return "Use an MP3, WAV, M4A, AAC or OGG audio file";
  if (sizeBytes === 0) return "The audio file is empty";
  if (sizeBytes > MAX_MUSIC_BYTES) return "The audio file is larger than 50 MB";
  return null;
}

export const DEFAULT_VIDEO_SETTINGS: VideoSettings = {
  zoom: 1,
  focusX: 50,
  focusY: 50,
  burnCaptions: true,
  showHook: true,
  normalizeAudio: true,
};

export function parseVideoSettingsForm(formData: FormData) {
  return videoSettingsSchema.safeParse({
    zoom: formData.get("zoom") ?? 1,
    focusX: formData.get("focusX") ?? 50,
    focusY: formData.get("focusY") ?? 50,
    burnCaptions: formData.get("burnCaptions") === "on",
    showHook: formData.get("showHook") === "on",
    normalizeAudio: formData.get("normalizeAudio") === "on",
  });
}

/** Everything that changes the rendered file; a render is stale when its key differs. */
export function renderKey(input: {
  sourceFilePath: string | null;
  settings: VideoSettings;
  captions: CaptionCue[];
  hook: string;
  hookSeconds: number;
  /** The scenes' text overlays on the Short's timeline. */
  overlays?: SceneOverlay[];
}) {
  const s = input.settings;
  const audio = audioSettings(s);
  return JSON.stringify({
    source: input.sourceFilePath,
    zoom: s.zoom,
    focusX: s.focusX,
    focusY: s.focusY,
    normalizeAudio: s.normalizeAudio,
    // Left out when unchanged so renders made before audio edits existed stay current.
    ...(audio.muteOriginal ? { muteOriginal: true } : {}),
    ...(audio.music ? { music: [audio.music.filePath, audio.musicVolume, audio.duckMusic] } : {}),
    captions: s.burnCaptions ? input.captions : null,
    // Left out when automatic so renders made before it existed stay current.
    ...(s.burnCaptions && s.captionMargin !== undefined ? { captionMargin: s.captionMargin } : {}),
    hook: s.showHook && input.hook.trim() ? [input.hook.trim(), input.hookSeconds] : null,
    // Left out when there are none so renders made before overlays existed stay current.
    ...(input.overlays?.length ? { overlays: input.overlays } : {}),
  });
}

// ---------- Captions ----------

export type CaptionCue = { start: number; end: number; text: string };

const MAX_CUE_CHARS = 42;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Splits a line into caption-sized chunks on word boundaries. */
export function chunkLine(line: string, maxChars = MAX_CUE_CHARS) {
  const words = line.trim().split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  let current = "";
  for (const word of words) {
    if (current && `${current} ${word}`.length > maxChars) {
      chunks.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * First-draft captions from the scene's dialogue, spread over the clip in proportion to word
 * count. The timing is an estimate: the generated audio isn't transcribed, so it must be checked
 * against the video before the captions are marked reviewed.
 */
export function buildCaptionsFromDialogue(
  lines: StoryScene["dialogue"],
  durationSeconds: number,
  options: { lead?: number; tail?: number } = {},
): CaptionCue[] {
  const lead = options.lead ?? 0.4;
  const tail = options.tail ?? 0.4;
  const chunks = lines.flatMap((d, lineIndex) =>
    chunkLine(d.line).map((text, i, all) => ({ text, words: text.split(/\s+/).length, gapAfter: i === all.length - 1, lineIndex })),
  );
  if (!chunks.length || durationSeconds <= lead + tail) return [];

  // A pause between speakers counts as roughly half a word.
  const PAUSE = 0.5;
  const weight = chunks.reduce((sum, c) => sum + c.words + (c.gapAfter ? PAUSE : 0), 0);
  const perUnit = (durationSeconds - lead - tail) / weight;
  let t = lead;
  return chunks.map((c) => {
    const start = round1(t);
    t += c.words * perUnit;
    const end = round1(t);
    if (c.gapAfter) t += PAUSE * perUnit;
    return { start, end: Math.max(end, round1(start + 0.1)), text: c.text };
  });
}

/**
 * Estimated captions for joined clips: each scene's dialogue is spread over its own clip, then
 * shifted to where the clip starts (`starts`; back to back when left out). Where a transition
 * overlaps two clips, a cue ends when the next one begins.
 */
export function buildMergedCaptions(parts: { dialogue: StoryScene["dialogue"]; durationSeconds: number }[], starts?: number[]): CaptionCue[] {
  let offset = 0;
  const cues: CaptionCue[] = [];
  parts.forEach((part, i) => {
    const start = starts?.[i] ?? offset;
    for (const c of buildCaptionsFromDialogue(part.dialogue, part.durationSeconds)) {
      cues.push({
        start: round1(c.start + start),
        end: round1(c.end + start),
        text: c.text,
      });
    }
    offset = start + part.durationSeconds;
  });
  return cues.map((cue, i) => {
    const next = cues[i + 1];
    return next && cue.end > next.start && next.start - cue.start >= 0.2 ? { ...cue, end: next.start } : cue;
  });
}

function formatSeconds(n: number) {
  return Number.isInteger(n) ? n.toFixed(1) : String(round1(n));
}

/** Editor format: one cue per line, `start-end | text` in seconds. */
export function formatCaptionLines(cues: CaptionCue[]) {
  return cues.map((c) => `${formatSeconds(c.start)}-${formatSeconds(c.end)} | ${c.text}`).join("\n");
}

function parseTime(value: string) {
  const parts = value.trim().split(":");
  if (!parts.length || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return NaN;
  return parts.reduce((total, p) => total * 60 + Number(p), 0);
}

export function parseCaptionLines(text: string): { cues: CaptionCue[]; errors: string[] } {
  const cues: CaptionCue[] = [];
  const errors: string[] = [];
  text.split("\n").forEach((raw, i) => {
    const row = raw.trim();
    if (!row) return;
    const match = /^([\d:.]+)\s*-\s*([\d:.]+)\s*\|\s*(.+)$/.exec(row);
    if (!match) {
      errors.push(`Line ${i + 1}: use “start-end | text”, e.g. 0.5-2.8 | Hello!`);
      return;
    }
    const start = parseTime(match[1]);
    const end = parseTime(match[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      errors.push(`Line ${i + 1}: times must be seconds like 1.5 or 0:01.5`);
      return;
    }
    if (end <= start) {
      errors.push(`Line ${i + 1}: the end time must be after the start time`);
      return;
    }
    cues.push({ start: round1(start), end: round1(end), text: match[3].trim().slice(0, 200) });
  });
  cues.sort((a, b) => a.start - b.start);
  return { cues, errors };
}

function srtTime(seconds: number) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

/** SubRip file for uploading as a YouTube caption track. */
export function toSrt(cues: CaptionCue[]) {
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join("\n");
}

export type Issue = { level: "warn" | "fail"; message: string };

/** Readable-speed limit for young viewers (and the parents reading along). */
export const MAX_CHARS_PER_SECOND = 15;

export function validateCaptions(cues: CaptionCue[], durationSeconds: number | null): Issue[] {
  const issues: Issue[] = [];
  cues.forEach((c, i) => {
    const n = i + 1;
    if (durationSeconds !== null && c.end > durationSeconds + 0.05) {
      issues.push({ level: "fail", message: `Caption ${n} ends at ${c.end}s, after the video ends (${round1(durationSeconds)}s)` });
    }
    const next = cues[i + 1];
    if (next && next.start < c.end - 0.05) {
      issues.push({ level: "fail", message: `Captions ${n} and ${n + 1} overlap` });
    }
    const length = c.end - c.start;
    if (length < 0.7) issues.push({ level: "warn", message: `Caption ${n} is on screen for only ${round1(length)}s` });
    else if (c.text.length / length > MAX_CHARS_PER_SECOND) {
      issues.push({ level: "warn", message: `Caption ${n} is too fast to read (${Math.round(c.text.length / length)} characters/s)` });
    }
  });
  return issues;
}

// ---------- Metadata ----------

/** Normalises user or Claude hashtags: one word each, `#` prefix, no duplicates. */
export function normalizeHashtags(input: string | string[]) {
  const raw = Array.isArray(input) ? input : input.split(/[\s,]+/);
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of raw) {
    const word = item.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    tags.push(`#${word}`);
  }
  return tags;
}

const text = (max: number) => z.string().trim().max(max).default("");

export const shortMetadataSchema = z.object({
  title: z.string().trim().min(1, "Give the Short a title").max(TITLE_MAX, `YouTube titles are limited to ${TITLE_MAX} characters`),
  description: text(DESCRIPTION_MAX),
  hashtags: z.string().default("").transform(normalizeHashtags),
  playlist: text(150),
  hook: text(120),
  hookSeconds: z.coerce.number("Enter seconds").min(0.5, "At least 0.5 s").max(10, "At most 10 s"),
  publishOrder: z
    .string()
    .trim()
    .default("")
    .transform((s) => (s === "" ? null : Number(s)))
    .refine((n) => n === null || (Number.isInteger(n) && n >= 1 && n <= 999), "Use a whole number from 1"),
  notes: text(4000),
});

export type ShortMetadataInput = z.infer<typeof shortMetadataSchema>;
export type ShortMetadataErrors = Partial<Record<keyof z.input<typeof shortMetadataSchema>, string[]>>;
export type ShortMetadataState =
  { ok: true; message: string } | { ok: false; message?: string; errors?: ShortMetadataErrors } | null;

export function parseShortMetadataForm(formData: FormData) {
  return shortMetadataSchema.safeParse({
    title: formData.get("title") ?? "",
    description: formData.get("description") ?? "",
    hashtags: formData.get("hashtags") ?? "",
    playlist: formData.get("playlist") ?? "",
    hook: formData.get("hook") ?? "",
    hookSeconds: formData.get("hookSeconds") ?? "",
    publishOrder: formData.get("publishOrder") ?? "",
    notes: formData.get("notes") ?? "",
  });
}

// Made-for-kids content may not ask viewers to engage or buy (COPPA / YouTube Kids policies).
const CALL_TO_ACTION = /\b(subscribe|like (this|the) video|smash (that|the) like|hit the bell|comment below|leave a comment|link in (the )?(bio|description)|buy now|shop now)\b/i;

/** Hard problems in the metadata that block approval. */
export function findMetadataConcerns(meta: { title: string; description: string; hashtags: string[]; hook: string }) {
  const all = [meta.title, meta.description, meta.hashtags.join(" "), meta.hook].join("\n");
  const concerns = findPromptConcerns(all.replace(/#/g, " "));
  if (CALL_TO_ACTION.test(all)) {
    concerns.push("Asks viewers to subscribe, like, comment or buy. Not allowed in made-for-kids content");
  }
  return concerns;
}

// ---------- YouTube upload metadata ----------

const LANGUAGE_CODES: Record<string, string> = {
  english: "en",
  spanish: "es",
  french: "fr",
  german: "de",
  portuguese: "pt",
  armenian: "hy",
  russian: "ru",
  italian: "it",
};

/** "Film & Animation". Change in YouTube Studio if "Education" (27) fits better. */
export const DEFAULT_CATEGORY_ID = "1";

export function buildDescription(description: string, hashtags: string[]) {
  const body = description.trim();
  const tags = hashtags.join(" ");
  return [body, tags].filter(Boolean).join("\n\n");
}

/**
 * Body for the YouTube Data API `videos.insert` call (snippet + status), plus the extras that
 * are separate calls (playlist, caption track). Used for the upload integration and for filling
 * in YouTube Studio by hand. `visibility: "public"` publishes immediately; otherwise the upload is
 * private, and a future `scheduledAt` makes YouTube publish it at that time.
 */
export function buildYouTubeMetadata(input: {
  title: string;
  description: string;
  hashtags: string[];
  playlist: string;
  language: string | null;
  madeForKids: boolean;
  containsSyntheticMedia: boolean;
  scheduledAt: Date | null;
  hasCaptions: boolean;
  visibility?: "public" | "private";
  /** Shown in the upload package; defaults to the vertical Short format. */
  orientation?: string;
}) {
  const language = input.language ? LANGUAGE_CODES[input.language.trim().toLowerCase()] : undefined;
  const tags: string[] = [];
  let tagChars = 0;
  for (const tag of input.hashtags.map((h) => h.replace(/^#/, ""))) {
    // YouTube counts the comma separators toward the 500-character limit.
    if (tagChars + tag.length + (tags.length ? 1 : 0) > TAGS_MAX_CHARS) break;
    tagChars += tag.length + (tags.length ? 1 : 0);
    tags.push(tag);
  }
  const publicNow = input.visibility === "public";
  const future = !publicNow && input.scheduledAt && input.scheduledAt.getTime() > Date.now() ? input.scheduledAt : null;
  return {
    snippet: {
      title: input.title.trim().slice(0, TITLE_MAX),
      description: buildDescription(input.description, input.hashtags).slice(0, DESCRIPTION_MAX),
      tags,
      categoryId: DEFAULT_CATEGORY_ID,
      ...(language ? { defaultLanguage: language, defaultAudioLanguage: language } : {}),
    },
    status: {
      // Scheduled uploads must be private with a publishAt time; YouTube makes them public then.
      privacyStatus: publicNow ? ("public" as const) : ("private" as const),
      ...(future ? { publishAt: future.toISOString() } : {}),
      selfDeclaredMadeForKids: input.madeForKids,
      containsSyntheticMedia: input.containsSyntheticMedia,
      license: "youtube" as const,
      embeddable: true,
    },
    extras: {
      playlist: input.playlist.trim() || null,
      captionsFile: input.hasCaptions ? "captions.srt" : null,
      orientation: input.orientation ?? "vertical 9:16 (1080×1920)",
    },
  };
}

// ---------- Claude analysis ----------

// Number constraints are left out on purpose (structured outputs support a subset of JSON Schema).
export const shortAnalysisSchema = z.object({
  standalone: z.object({
    verdict: z.enum(["strong", "usable", "weak"]),
    reasons: z.array(z.string()),
  }),
  structure: z.object({
    beginning: z.string(),
    middle: z.string(),
    ending: z.string(),
    clearArc: z.boolean(),
    note: z.string(),
  }),
  opening: z.object({ strength: z.enum(["strong", "ok", "weak"]), note: z.string() }),
  hook: z.object({ onScreenText: z.string(), rationale: z.string() }),
  narrationSuggestions: z.array(z.object({ issue: z.string(), suggestion: z.string() })),
  music: z.object({ mood: z.string(), description: z.string() }),
  soundEffects: z.array(z.object({ moment: z.string(), effect: z.string() })),
  metadata: z.object({
    title: z.string(),
    description: z.string(),
    hashtags: z.array(z.string()),
    playlist: z.string(),
  }),
  childSafety: z.object({ status: z.enum(["pass", "concern"]), notes: z.string() }),
});

/** `childSafety.acceptedAt`: a reviewer checked Claude's concern and accepted it; a new analysis clears it. */
export type ShortAnalysis = z.infer<typeof shortAnalysisSchema> & { childSafety: { acceptedAt?: string } };

export const STANDALONE_LABELS: Record<ShortAnalysis["standalone"]["verdict"], string> = {
  strong: "Strong standalone",
  usable: "Works standalone",
  weak: "Weak standalone",
};

export const publishOrderSchema = z.object({
  order: z.array(z.object({ shortNumber: z.number(), reason: z.string() })),
  note: z.string(),
});

export type PublishOrderSuggestion = z.infer<typeof publishOrderSchema>;

/**
 * Maps Claude's 1-based order onto short ids. Unknown or repeated numbers are ignored and shorts
 * Claude left out go last in their current order, so the result is always a full permutation.
 */
export function applyPublishOrder(ids: string[], suggestion: PublishOrderSuggestion) {
  const used = new Set<number>();
  const ordered: { id: string; reason: string }[] = [];
  for (const item of suggestion.order) {
    const index = Math.round(item.shortNumber) - 1;
    if (index < 0 || index >= ids.length || used.has(index)) continue;
    used.add(index);
    ordered.push({ id: ids[index], reason: item.reason });
  }
  ids.forEach((id, index) => {
    if (!used.has(index)) ordered.push({ id, reason: "Not ranked by Claude; kept in scene order." });
  });
  return ordered.map((o, i) => ({ ...o, position: i + 1 }));
}

// ---------- Analytics ----------

export type MetricKey =
  | "views"
  | "averageViewDurationSeconds"
  | "viewedPercent"
  | "averagePercentageViewed"
  | "likes"
  | "subscribersGained"
  | "trafficSources";

export type MetricDefinition = {
  key: MetricKey;
  label: string;
  /** Where YouTube reports it. */
  studio: string;
  /** YouTube Analytics API metric or dimension, or null when the API doesn't expose it. */
  api: string | null;
};

// Availability as documented when this milestone was built; check YouTube's docs before relying on it.
export const SHORT_METRICS: MetricDefinition[] = [
  { key: "views", label: "Views", studio: "Studio → Content → Shorts → Analytics → Overview", api: "views" },
  {
    key: "averageViewDurationSeconds",
    label: "Average view duration",
    studio: "Analytics → Engagement",
    api: "averageViewDuration",
  },
  {
    key: "viewedPercent",
    label: "Viewed vs swiped away",
    studio: "Analytics → Engagement (Shorts only)",
    api: null,
  },
  {
    key: "averagePercentageViewed",
    label: "Audience retention (avg % viewed)",
    studio: "Analytics → Engagement → Audience retention",
    api: "averageViewPercentage (curve: audienceWatchRatio)",
  },
  { key: "likes", label: "Likes", studio: "Analytics → Engagement", api: "likes" },
  { key: "subscribersGained", label: "Subscribers gained", studio: "Analytics → Audience", api: "subscribersGained" },
  {
    key: "trafficSources",
    label: "Traffic sources",
    studio: "Analytics → Reach → Traffic source types",
    api: "insightTrafficSourceType (dimension)",
  },
];

export const TRAFFIC_SOURCES = ["shorts_feed", "browse", "search", "channel", "external", "other"] as const;
export type TrafficSource = (typeof TRAFFIC_SOURCES)[number];

export const TRAFFIC_SOURCE_LABELS: Record<TrafficSource, string> = {
  shorts_feed: "Shorts feed",
  browse: "Browse features",
  search: "YouTube search",
  channel: "Channel pages",
  external: "External",
  other: "Other",
};

const optionalNumber = (max: number, integer = false) =>
  z
    .string()
    .trim()
    .default("")
    .transform((s) => (s === "" ? null : Number(s.replace(/,/g, ""))))
    .refine((n) => n === null || (Number.isFinite(n) && n >= 0 && n <= max && (!integer || Number.isInteger(n))), {
      message: integer ? "Enter a whole number" : "Enter a number",
    });

export const metricsInputSchema = z.object({
  capturedAt: z.coerce.date("Enter the date the numbers are from"),
  views: optionalNumber(1e12, true),
  averageViewDurationSeconds: optionalNumber(3600),
  viewedPercent: optionalNumber(100),
  averagePercentageViewed: optionalNumber(1000),
  likes: optionalNumber(1e12, true),
  subscribersGained: optionalNumber(1e9, true),
  traffic_shorts_feed: optionalNumber(100),
  traffic_browse: optionalNumber(100),
  traffic_search: optionalNumber(100),
  traffic_channel: optionalNumber(100),
  traffic_external: optionalNumber(100),
  traffic_other: optionalNumber(100),
  notes: text(2000),
});

export function parseMetricsForm(formData: FormData) {
  const parsed = metricsInputSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return parsed;
  const trafficSources: Partial<Record<TrafficSource, number>> = {};
  for (const s of TRAFFIC_SOURCES) {
    const value = parsed.data[`traffic_${s}`];
    if (value !== null) trafficSources[s] = value;
  }
  return {
    success: true as const,
    data: {
      capturedAt: parsed.data.capturedAt,
      views: parsed.data.views,
      averageViewDurationSeconds: parsed.data.averageViewDurationSeconds,
      viewedPercent: parsed.data.viewedPercent,
      averagePercentageViewed: parsed.data.averagePercentageViewed,
      likes: parsed.data.likes,
      subscribersGained: parsed.data.subscribersGained,
      trafficSources: Object.keys(trafficSources).length ? trafficSources : null,
      notes: parsed.data.notes,
    },
  };
}

export type MetricState = "value" | "not_entered" | "not_published";

/** Why a metric cell is empty: never pretend a missing number is zero. */
export function metricState(published: boolean, value: unknown): MetricState {
  if (!published) return "not_published";
  if (value === null || value === undefined) return "not_entered";
  return "value";
}
