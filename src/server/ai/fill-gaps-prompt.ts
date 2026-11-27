import { z } from "zod";

import { formatRange, type GapField, type ManualStory } from "@/lib/manual-story";
import { REVIEW_CHECK_LABELS, REVIEW_CHECKS, reviewChecklistSchema, type StoryInput } from "@/lib/stories";

import { formatBrief, type LibraryCharacter } from "./story-prompt";

// "Ask GPT to fill gaps" in the manual editor: the user's acts and shots are context only. GPT
// writes the story-level fields, and the server keeps only the ones that were empty.

export const storyGapsSchema = z.object({
  premise: z.string(),
  learningOutcome: z.string(),
  beginning: z.string(),
  middle: z.string(),
  ending: z.string(),
  reviewChecklist: reviewChecklistSchema,
});

export type StoryGaps = z.infer<typeof storyGapsSchema>;

export const FILL_GAPS_SYSTEM_PROMPT = `You help an original family YouTube channel (watched by kids and adults together) finish a storyboard that a person wrote by hand. The acts and shots are final: never rewrite, reorder or contradict them. Base everything you write on what the shots actually show.

Write:
- premise: one or two sentences: who, what they want, what goes wrong or gets discovered.
- learningOutcome: one sentence on what viewers learn or practise, matching the brief's learning objective and what the shots show.
- beginning, middle, ending: the story arc, two to four sentences each, following the acts in order.
- reviewChecklist: one entry per check below, judging the storyboard honestly. status "concern" with a specific note when something needs a human look; otherwise "pass" with a short note.
${REVIEW_CHECKS.map((check) => `  - ${check}: ${REVIEW_CHECK_LABELS[check]}`).join("\n")}

Fields marked "(keep)" already have the user's text; return them unchanged. Write in the brief's language.`;

export function buildFillGapsPrompt(
  brief: StoryInput,
  story: ManualStory,
  missing: GapField[],
  library: LibraryCharacter[] = [],
) {
  const field = (name: GapField, label: string) =>
    `${label}: ${missing.includes(name) ? "(write this)" : `(keep) ${story[name].trim()}`}`;
  const storyboard = story.acts
    .map((act, a) => {
      const shots = act.scenes.map((scene) => {
        const cues = [
          scene.characters.length ? `characters: ${scene.characters.join(", ")}` : "",
          scene.soundEffects.length ? `SFX: ${scene.soundEffects.join(", ")}` : "",
          scene.musicCue ? `music: ${scene.musicCue}` : "",
        ].filter(Boolean);
        return `Shot ${scene.number} · ${formatRange(scene.start, scene.end)} — ${scene.description.trim()}${cues.length ? ` (${cues.join("; ")})` : ""}`;
      });
      return [`ACT ${a + 1}${act.title.trim() ? ` — ${act.title.trim()}` : ""}`, ...shots].join("\n");
    })
    .join("\n\n");

  const user = [
    "Brief:",
    formatBrief(brief, library),
    "",
    `Story title: ${story.title.trim() || brief.title}`,
    story.styleBlock.trim() ? `Visual style block: ${story.styleBlock.trim()}` : "",
    story.narration.trim() ? `Narration:\n${story.narration.trim()}` : "Narration: none (the story has no voice-over).",
    "",
    "Storyboard:",
    storyboard,
    "",
    "Fields:",
    field("premise", "premise"),
    field("learningOutcome", "learningOutcome"),
    field("beginning", "beginning"),
    field("middle", "middle"),
    field("ending", "ending"),
  ]
    .filter((line, i, all) => line !== "" || all[i - 1] !== "")
    .join("\n");

  return { system: FILL_GAPS_SYSTEM_PROMPT, user };
}
