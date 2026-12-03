import { z } from "zod";

import { AGE_GROUPS } from "./ideas";

// Shared by the DB schema, server actions, the Claude prompt and client forms.
export const STORY_STATUSES = ["draft", "review", "approved"] as const;
export const REVISION_SOURCES = ["generated", "regenerated", "edited", "restored", "manual"] as const;
/** Who wrote the story's current content: GPT, or the user in the manual editor. */
export const STORY_SOURCES = ["generated", "manual"] as const;

export type StoryStatus = (typeof STORY_STATUSES)[number];
export type RevisionSource = (typeof REVISION_SOURCES)[number];
export type StorySource = (typeof STORY_SOURCES)[number];

export const STORY_STATUS_LABELS: Record<StoryStatus, string> = {
  draft: "Brief only",
  review: "In review",
  approved: "Approved for production",
};

export const REVISION_SOURCE_LABELS: Record<RevisionSource, string> = {
  generated: "Generated",
  regenerated: "Regenerated",
  edited: "Edited",
  restored: "Restored",
  manual: "Written by hand",
};

export const MIN_DURATION_SECONDS = 15;
export const MAX_DURATION_SECONDS = 900;

export function formatDuration(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m}m ${rest}s` : `${m} min`;
}

export const TONE_SUGGESTIONS = [
  "Warm and gentle",
  "Playful and silly",
  "Calm bedtime",
  "Curious and adventurous",
  "Upbeat and energetic",
];

// The style is prompt text: image and video models read the whole string, so each names the look,
// materials and camera rather than just a label.
export const VISUAL_STYLE_PRESETS = [
  { label: "Soft 3D", style: "Soft 3D animation, pastel colours" },
  {
    label: "Isometric",
    style: "Isometric 3D animation: miniature diorama world seen from a fixed high isometric angle, clean shapes, bright pastel colours",
  },
  {
    label: "Claymation",
    style: "Claymation stop-motion: handmade plasticine characters and sets, visible fingerprint texture, soft studio lighting",
  },
  { label: "Watercolour storybook", style: "Hand-drawn watercolour storybook" },
  { label: "Flat 2D cartoon", style: "Bright flat 2D cartoon" },
  { label: "Paper cut-out", style: "Paper cut-out collage" },
];

export const VISUAL_STYLE_SUGGESTIONS = VISUAL_STYLE_PRESETS.map((p) => p.style);

export const LANGUAGE_SUGGESTIONS = ["English", "Spanish", "French", "German", "Portuguese", "Armenian", "Russian"];

// ---------- Story brief (user input) ----------

export const storyInputSchema = z.object({
  ideaId: z
    .string()
    .trim()
    .default("")
    .refine((s) => s === "" || z.uuid().safeParse(s).success, "Invalid idea")
    .transform((s) => s || null),
  title: z.string().trim().min(3, "Title must be at least 3 characters").max(120),
  ageGroup: z.enum(AGE_GROUPS, "Choose an age range"),
  topic: z.string().trim().min(3, "Describe the topic in a few words").max(4000),
  learningObjective: z
    .string()
    .trim()
    .min(3, "Add a learning objective, e.g. “count to five”")
    .max(500),
  characters: z.string().trim().max(2000).default(""),
  targetDurationSeconds: z.coerce
    .number("Enter a duration in seconds")
    .int("Use whole seconds")
    .min(MIN_DURATION_SECONDS, `At least ${MIN_DURATION_SECONDS} seconds`)
    .max(MAX_DURATION_SECONDS, `At most ${MAX_DURATION_SECONDS} seconds`),
  tone: z.string().trim().min(2, "Describe the tone").max(160),
  visualStyle: z.string().trim().min(2, "Describe the visual style").max(160),
  language: z.string().trim().min(2, "Enter a language").max(40),
  notes: z.string().trim().max(4000).default(""),
});

export type StoryInput = z.infer<typeof storyInputSchema>;
export type StoryFieldErrors = Partial<Record<keyof z.input<typeof storyInputSchema>, string[]>>;

export type StoryFormState =
  { ok: true; message: string } | { ok: false; message?: string; errors?: StoryFieldErrors } | null;

export function parseStoryForm(formData: FormData) {
  return storyInputSchema.safeParse({
    ideaId: formData.get("ideaId") ?? "",
    title: formData.get("title") ?? "",
    ageGroup: formData.get("ageGroup"),
    topic: formData.get("topic") ?? "",
    learningObjective: formData.get("learningObjective") ?? "",
    characters: formData.get("characters") ?? "",
    targetDurationSeconds: formData.get("targetDurationSeconds") ?? "",
    tone: formData.get("tone") ?? "",
    visualStyle: formData.get("visualStyle") ?? "",
    language: formData.get("language") ?? "",
    notes: formData.get("notes") ?? "",
  });
}

// ---------- Generated story (Claude structured output, also used to validate edits) ----------

export const REVIEW_CHECKS = [
  "age_appropriate_language",
  "no_frightening_content",
  "no_unsafe_imitable_behavior",
  "positive_messages",
  "learning_objective_addressed",
  "original_characters",
  "original_plot",
  "no_brands_or_real_people",
  "inclusive_and_respectful",
] as const;

export type ReviewCheck = (typeof REVIEW_CHECKS)[number];

export const REVIEW_CHECK_LABELS: Record<ReviewCheck, string> = {
  age_appropriate_language: "Clear for kids and still interesting for adults",
  no_frightening_content: "Nothing graphic, gory or genuinely frightening; body visuals stay clean and stylised",
  no_unsafe_imitable_behavior: "No unsafe behaviour children might copy (food, kitchen or otherwise)",
  positive_messages: "Positive and respectful; no food or body shaming",
  learning_objective_addressed: "The food-and-body facts are accurate, not overclaimed, and shown visually",
  original_characters: "Characters are original (no existing shows or franchises)",
  original_plot: "Plot is original, not a retelling of a known story",
  no_brands_or_real_people: "No brands, products or real people",
  inclusive_and_respectful: "Inclusive and respectful; no stereotypes",
};

// Number constraints (.int(), .min()) are deliberately left out: structured outputs only support a
// subset of JSON Schema, and the SDK moves unsupported keywords into descriptions.
const dialogueLineSchema = z.object({ character: z.string(), line: z.string() });

export const storySceneSchema = z.object({
  number: z.number(),
  title: z.string(),
  durationSeconds: z.number(),
  setting: z.string(),
  action: z.string(),
  narration: z.string(),
  characters: z.array(z.string()),
  dialogue: z.array(dialogueLineSchema),
  visualPrompt: z.string(),
  // Defaulted so stories saved before this field existed still parse; the model is still required to fill it.
  productionNotes: z.string().default(""),
  soundEffects: z.array(z.string()),
  musicMood: z.string(),
  // Which of a library character's looks (by label) they wear here; characters not listed use their
  // default look. Defaulted so stories saved before this field existed still parse.
  looks: z.array(z.object({ character: z.string(), look: z.string() })).default([]),
});

/** The look label a scene picks for a character, or null for the default look. */
export function sceneLookOf(scene: Pick<StoryScene, "looks">, characterName: string) {
  const key = characterName.trim().toLowerCase();
  return scene.looks.find((l) => l.character.trim().toLowerCase() === key)?.look.trim() || null;
}

export const reviewChecklistSchema = z.array(
  z.object({ check: z.enum(REVIEW_CHECKS), status: z.enum(["pass", "concern"]), note: z.string() }),
);

/** What GPT fills (strict structured output). Stored content is the superset `savedStoryContentSchema`. */
export const storyContentSchema = z.object({
  title: z.string(),
  premise: z.string(),
  learningOutcome: z.string(),
  beginning: z.string(),
  middle: z.string(),
  ending: z.string(),
  narration: z.string(),
  characters: z.array(
    z.object({ name: z.string(), role: z.string(), description: z.string(), visualDescription: z.string() }),
  ),
  scenes: z.array(storySceneSchema),
  musicMood: z.string(),
  estimatedDurationSeconds: z.number(),
  reviewChecklist: reviewChecklistSchema,
});

// Stories written in the manual editor also keep their act structure and exact shot timing. These
// fields are optional and never sent to GPT, so generated stories and older rows parse unchanged;
// everything downstream (production import, QC) only reads the flat scene list.
const savedSceneSchema = storySceneSchema.extend({
  /** 1-based index into `acts`. */
  act: z.number().optional(),
  /** Where the shot starts on the story timeline; the end is start + durationSeconds. */
  startSeconds: z.number().optional(),
});

export const savedStoryContentSchema = storyContentSchema.extend({
  scenes: z.array(savedSceneSchema),
  acts: z.array(z.object({ number: z.number(), title: z.string() })).optional(),
  /** Global style block put in front of every scene's visual prompt. */
  styleBlock: z.string().optional(),
});

export type GeneratedStoryContent = z.infer<typeof storyContentSchema>;
export type StoryContent = z.infer<typeof savedStoryContentSchema>;
export type StoryScene = StoryContent["scenes"][number];

// Edits are posted as JSON; cap the size so a runaway payload can't bloat the revision table.
export const MAX_CONTENT_BYTES = 300_000;

export function parseStoryContentJson(json: string) {
  if (new TextEncoder().encode(json).length > MAX_CONTENT_BYTES) {
    return { success: false as const, message: "The story is too large to save" };
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { success: false as const, message: "Could not read the edited story" };
  }
  return validateStoryContent(value);
}

export function validateStoryContent(value: unknown) {
  const parsed = savedStoryContentSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      success: false as const,
      message: `Invalid story content at ${issue.path.join(".") || "root"}: ${issue.message}`,
    };
  }
  if (!parsed.data.title.trim()) return { success: false as const, message: "The story needs a title" };
  return { success: true as const, data: parsed.data };
}

export function sumSceneDurations(content: Pick<StoryContent, "scenes">) {
  return content.scenes.reduce((total, scene) => total + (Number(scene.durationSeconds) || 0), 0);
}

// The editor shows dialogue as "Name: line" rows, one per line.
export function formatDialogue(lines: StoryScene["dialogue"]) {
  return lines.map((d) => `${d.character}: ${d.line}`).join("\n");
}

export function parseDialogue(text: string): StoryScene["dialogue"] {
  return text
    .split("\n")
    .map((row) => row.trim())
    .filter(Boolean)
    .map((row) => {
      const at = row.indexOf(":");
      if (at <= 0) return { character: "Narrator", line: row };
      return { character: row.slice(0, at).trim(), line: row.slice(at + 1).trim() };
    });
}

export function parseList(text: string) {
  return text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
