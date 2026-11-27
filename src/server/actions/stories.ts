"use server";

import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { db } from "@/db";
import { ideas, stories, storyGenerations, storyRevisions } from "@/db/schema";
import {
  emptyGaps,
  manualStorySchema,
  manualToContent,
  MAX_DRAFT_BYTES,
  parseBriefCharacters,
  parseManualDraftJson,
  parseManualStoryForSave,
} from "@/lib/manual-story";
import {
  parseStoryContentJson,
  parseStoryForm,
  type RevisionSource,
  type StoryContent,
  type StoryFormState,
  type StorySource,
  validateStoryContent,
} from "@/lib/stories";
import { buildFillGapsPrompt, storyGapsSchema, type StoryGaps } from "@/server/ai/fill-gaps-prompt";
import {
  getOpenAIConfig,
  OPENAI_NOT_CONFIGURED_MESSAGE,
  runOpenAIStoryGeneration,
  runOpenAIStructuredGeneration,
} from "@/server/ai/openai";
import { buildStoryPrompt } from "@/server/ai/story-prompt";
import { getCharacterOptions } from "@/server/queries/production";
import { getStory } from "@/server/queries/stories";

import type { ActionResult } from "./ideas";

// No auth yet: this app only runs locally. Add an auth check to every action
// before deploying anywhere reachable from the network.

const idSchema = z.uuid();
const notesSchema = z.string().trim().max(2000, "Revision notes are limited to 2000 characters");

const DB_ERROR = "Could not reach the database. Is Postgres running (npm run db:up)?";

// The form can outlive its idea (deleted in another tab), and Postgres would reject the link.
async function missingIdea(ideaId: string | null): Promise<StoryFormState> {
  if (!ideaId) return null;
  const [idea] = await db.select({ id: ideas.id }).from(ideas).where(eq(ideas.id, ideaId));
  if (idea) return null;
  return {
    ok: false,
    errors: { ideaId: ["This idea no longer exists. Reload the page and pick it again, or start from scratch."] },
  };
}

function revalidateStory(id?: string) {
  revalidatePath("/");
  revalidatePath("/stories");
  if (id) revalidatePath(`/stories/${id}`);
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Every content change is a new revision; the story row mirrors the latest one and goes back
// to review, so an edited story always needs to be approved again.
async function addRevision(
  tx: Tx,
  storyId: string,
  revision: {
    source: RevisionSource;
    content: StoryContent;
    generationId?: string;
    instructions?: string | null;
  },
  /** Who wrote the content now on the story; left as is when undefined (edits, some restores). */
  storySource?: StorySource,
) {
  const [{ next }] = await tx
    .select({ next: sql`coalesce(max(${storyRevisions.number}), 0) + 1`.mapWith(Number) })
    .from(storyRevisions)
    .where(eq(storyRevisions.storyId, storyId));
  await tx.insert(storyRevisions).values({ storyId, number: next, ...revision });
  await tx
    .update(stories)
    .set({
      content: revision.content,
      status: "review",
      approvedAt: null,
      ...(storySource ? { source: storySource } : {}),
    })
    .where(eq(stories.id, storyId));
  return next;
}

export async function createStory(_prev: StoryFormState, formData: FormData): Promise<StoryFormState> {
  const parsed = parseStoryForm(formData);
  if (!parsed.success) {
    return { ok: false, errors: z.flattenError(parsed.error).fieldErrors };
  }

  let id: string;
  try {
    const invalid = await missingIdea(parsed.data.ideaId);
    if (invalid) return invalid;
    [{ id }] = await db.insert(stories).values(parsed.data).returning({ id: stories.id });
  } catch (error) {
    console.error("createStory failed", error);
    return { ok: false, message: DB_ERROR };
  }
  revalidateStory();
  redirect(`/stories/${id}`);
}

export async function updateStoryBrief(
  id: string,
  _prev: StoryFormState,
  formData: FormData,
): Promise<StoryFormState> {
  const storyId = idSchema.safeParse(id);
  const parsed = parseStoryForm(formData);
  if (!storyId.success) return { ok: false, message: "Invalid story id" };
  if (!parsed.success) {
    return { ok: false, errors: z.flattenError(parsed.error).fieldErrors };
  }

  let updated: { id: string }[];
  try {
    const invalid = await missingIdea(parsed.data.ideaId);
    if (invalid) return invalid;
    updated = await db
      .update(stories)
      .set(parsed.data)
      .where(eq(stories.id, storyId.data))
      .returning({ id: stories.id });
  } catch (error) {
    console.error("updateStoryBrief failed", error);
    return { ok: false, message: DB_ERROR };
  }
  if (updated.length === 0) return { ok: false, message: "Story not found" };

  revalidateStory(storyId.data);
  return { ok: true, message: "Brief updated. Regenerate to apply it to the story." };
}

export async function deleteStory(id: string): Promise<ActionResult> {
  const storyId = idSchema.safeParse(id);
  if (!storyId.success) return { ok: false, message: "Invalid story id" };

  try {
    await db.delete(stories).where(eq(stories.id, storyId.data));
  } catch (error) {
    console.error("deleteStory failed", error);
    return { ok: false, message: DB_ERROR };
  }
  revalidateStory();
  return { ok: true, message: "Story deleted" };
}

export async function generateStory(id: string, notes = ""): Promise<ActionResult> {
  const storyId = idSchema.safeParse(id);
  const revisionNotes = notesSchema.safeParse(notes);
  if (!storyId.success) return { ok: false, message: "Invalid story id" };
  if (!revisionNotes.success) return { ok: false, message: revisionNotes.error.issues[0].message };

  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return { ok: false, message: OPENAI_NOT_CONFIGURED_MESSAGE };

  let story: Awaited<ReturnType<typeof getStory>>;
  let library: Awaited<ReturnType<typeof getCharacterOptions>>;
  try {
    [story, library] = await Promise.all([getStory(storyId.data), getCharacterOptions()]);
  } catch (error) {
    console.error("generateStory: load failed", error);
    return { ok: false, message: DB_ERROR };
  }
  if (!story) return { ok: false, message: "Story not found" };

  const { model, effort } = getOpenAIConfig();
  const prompt = buildStoryPrompt(story, { previous: story.content, notes: revisionNotes.data, library });
  const result = await runOpenAIStoryGeneration({ apiKey }, { model, effort, ...prompt });

  let revisionNumber: number | null;
  try {
    revisionNumber = await db.transaction(async (tx) => {
      const [generation] = await tx
        .insert(storyGenerations)
        .values({
          storyId: story.id,
          ok: result.ok,
          model: result.model,
          inputTokens: result.usage?.inputTokens,
          outputTokens: result.usage?.outputTokens,
          cacheReadTokens: result.usage?.cacheReadTokens,
          cacheWriteTokens: result.usage?.cacheWriteTokens,
          durationMs: result.durationMs,
          error: result.ok ? null : result.message,
        })
        .returning({ id: storyGenerations.id });

      if (!result.ok) return null;
      return addRevision(
        tx,
        story.id,
        {
          source: story.content ? "regenerated" : "generated",
          content: result.content,
          generationId: generation.id,
          instructions: revisionNotes.data || null,
        },
        "generated",
      );
    });
  } catch (error) {
    console.error("generateStory: save failed", error);
    return {
      ok: false,
      message: result.ok ? `The story was generated but could not be saved. ${DB_ERROR}` : DB_ERROR,
    };
  }

  revalidateStory(story.id);
  if (!result.ok) return { ok: false, message: result.message };
  return { ok: true, message: `Revision ${revisionNumber} is ready for review` };
}

export async function saveStoryEdits(id: string, contentJson: string): Promise<ActionResult> {
  const storyId = idSchema.safeParse(id);
  if (!storyId.success) return { ok: false, message: "Invalid story id" };
  const parsed = parseStoryContentJson(contentJson);
  if (!parsed.success) return { ok: false, message: parsed.message };

  let revisionNumber: number | null;
  try {
    revisionNumber = await db.transaction(async (tx) => {
      const [story] = await tx
        .select({ id: stories.id })
        .from(stories)
        .where(eq(stories.id, storyId.data))
        .for("update");
      if (!story) return null;
      return addRevision(tx, storyId.data, { source: "edited", content: parsed.data });
    });
  } catch (error) {
    console.error("saveStoryEdits failed", error);
    return { ok: false, message: DB_ERROR };
  }
  if (revisionNumber === null) return { ok: false, message: "Story not found" };

  revalidateStory(storyId.data);
  return { ok: true, message: `Saved as revision ${revisionNumber}` };
}

// Edited and restored revisions don't say who wrote the text underneath, so those leave the source alone.
const RESTORED_SOURCE: Record<RevisionSource, StorySource | undefined> = {
  generated: "generated",
  regenerated: "generated",
  manual: "manual",
  edited: undefined,
  restored: undefined,
};

export async function restoreRevision(id: string, revisionId: string): Promise<ActionResult> {
  const storyId = idSchema.safeParse(id);
  const revId = idSchema.safeParse(revisionId);
  if (!storyId.success || !revId.success) return { ok: false, message: "Invalid revision" };

  let restored: { from: number; to: number } | null;
  try {
    restored = await db.transaction(async (tx) => {
      const [revision] = await tx
        .select({ number: storyRevisions.number, content: storyRevisions.content, source: storyRevisions.source })
        .from(storyRevisions)
        .where(and(eq(storyRevisions.id, revId.data), eq(storyRevisions.storyId, storyId.data)));
      if (!revision) return null;
      const to = await addRevision(
        tx,
        storyId.data,
        { source: "restored", content: revision.content, instructions: `Restored from revision ${revision.number}` },
        RESTORED_SOURCE[revision.source],
      );
      return { from: revision.number, to };
    });
  } catch (error) {
    console.error("restoreRevision failed", error);
    return { ok: false, message: DB_ERROR };
  }
  if (!restored) return { ok: false, message: "Revision not found" };

  const { from, to } = restored;
  revalidateStory(storyId.data);
  return { ok: true, message: `Revision ${from} restored as revision ${to}` };
}

// Approval is a manual step and never publishes anything; it marks the story ready for the
// Production Studio and moves a linked idea forward to "scripted".
export async function setStoryApproval(id: string, approved: boolean): Promise<ActionResult> {
  const storyId = idSchema.safeParse(id);
  if (!storyId.success) return { ok: false, message: "Invalid story id" };

  let outcome: ActionResult;
  try {
    outcome = await db.transaction(async (tx) => {
      const [story] = await tx
        .select({ status: stories.status, hasContent: sql<boolean>`${stories.content} is not null`, ideaId: stories.ideaId })
        .from(stories)
        .where(eq(stories.id, storyId.data))
        .for("update");
      if (!story) return { ok: false, message: "Story not found" };

      if (!approved) {
        await tx.update(stories).set({ status: "review", approvedAt: null }).where(eq(stories.id, storyId.data));
        return { ok: true, message: "Story moved back to review" };
      }

      if (!story.hasContent) return { ok: false, message: "Generate or write the story before approving it" };
      await tx
        .update(stories)
        .set({ status: "approved", approvedAt: new Date() })
        .where(eq(stories.id, storyId.data));

      if (story.ideaId) {
        const moved = await tx
          .update(ideas)
          .set({ status: "scripted" })
          .where(and(eq(ideas.id, story.ideaId), inArray(ideas.status, ["draft", "approved"])))
          .returning({ id: ideas.id });
        if (moved.length > 0) {
          return { ok: true, message: "Approved for production. The linked idea is now Scripted." };
        }
      }
      return { ok: true, message: "Approved for production" };
    });
  } catch (error) {
    console.error("setStoryApproval failed", error);
    return { ok: false, message: DB_ERROR };
  }

  revalidateStory(storyId.data);
  revalidatePath("/ideas");
  return outcome;
}

// ---------- Manual stories (no GPT) ----------

/** Saves the manual editor's story as a new revision, in the same shape "Generate story" saves. */
export async function saveManualStory(id: string, storyJson: string): Promise<ActionResult> {
  const storyId = idSchema.safeParse(id);
  if (!storyId.success) return { ok: false, message: "Invalid story id" };
  const parsed = parseManualStoryForSave(storyJson);
  if (!parsed.success) return { ok: false, message: parsed.message };

  let library: Awaited<ReturnType<typeof getCharacterOptions>>;
  try {
    library = await getCharacterOptions();
  } catch (error) {
    console.error("saveManualStory: load failed", error);
    return { ok: false, message: DB_ERROR };
  }

  let outcome: ActionResult;
  try {
    outcome = await db.transaction(async (tx) => {
      const [story] = await tx
        .select({ title: stories.title, characters: stories.characters, content: stories.content })
        .from(stories)
        .where(eq(stories.id, storyId.data))
        .for("update");
      if (!story) return { ok: false, message: "Story not found" };

      const content = manualToContent(parsed.data, {
        briefTitle: story.title,
        briefCharacters: parseBriefCharacters(story.characters),
        library,
        previous: story.content,
      });
      const valid = validateStoryContent(content);
      if (!valid.success) return { ok: false, message: valid.message };

      const number = await addRevision(tx, storyId.data, { source: "manual", content: valid.data }, "manual");
      await tx.update(stories).set({ manualDraft: null }).where(eq(stories.id, storyId.data));
      return { ok: true, message: `Saved as revision ${number}. It is ready for review.` };
    });
  } catch (error) {
    console.error("saveManualStory failed", error);
    return { ok: false, message: DB_ERROR };
  }

  if (outcome.ok) revalidateStory(storyId.data);
  return outcome;
}

/**
 * Autosave for the manual editor. Lenient on purpose (half-written shots are fine), and it neither
 * bumps updatedAt nor revalidates, so typing never reorders the story list or re-renders the page.
 */
export async function saveManualStoryDraft(id: string, draftJson: string): Promise<ActionResult> {
  const storyId = idSchema.safeParse(id);
  if (!storyId.success) return { ok: false, message: "Invalid story id" };
  const draft = parseManualDraftJson(draftJson);
  if (!draft) return { ok: false, message: "Could not read the draft" };

  try {
    const updated = await db
      .update(stories)
      .set({ manualDraft: draft, updatedAt: sql`${stories.updatedAt}` })
      .where(eq(stories.id, storyId.data))
      .returning({ id: stories.id });
    if (updated.length === 0) return { ok: false, message: "Story not found" };
  } catch (error) {
    console.error("saveManualStoryDraft failed", error);
    return { ok: false, message: DB_ERROR };
  }
  return { ok: true, message: "Draft saved" };
}

export async function discardManualStoryDraft(id: string): Promise<ActionResult> {
  const storyId = idSchema.safeParse(id);
  if (!storyId.success) return { ok: false, message: "Invalid story id" };
  try {
    await db
      .update(stories)
      .set({ manualDraft: null, updatedAt: sql`${stories.updatedAt}` })
      .where(eq(stories.id, storyId.data));
  } catch (error) {
    console.error("discardManualStoryDraft failed", error);
    return { ok: false, message: DB_ERROR };
  }
  revalidateStory(storyId.data);
  return { ok: true, message: "Draft discarded" };
}

export type FillGapsResult =
  | { ok: true; message: string; gaps: Partial<StoryGaps> }
  | { ok: false; message: string };

/**
 * "Ask GPT to fill gaps": writes only the story-level fields that are empty in the editor (premise,
 * learning outcome, arc, review checklist). Nothing is saved here; acts and shots are never touched.
 */
export async function fillStoryGaps(id: string, storyJson: string): Promise<FillGapsResult> {
  const storyId = idSchema.safeParse(id);
  if (!storyId.success) return { ok: false, message: "Invalid story id" };
  if (storyJson.length > MAX_DRAFT_BYTES) return { ok: false, message: "The story is too large" };
  let manual: z.infer<typeof manualStorySchema>;
  try {
    const parsed = manualStorySchema.safeParse(JSON.parse(storyJson));
    if (!parsed.success) return { ok: false, message: "Could not read the story" };
    manual = parsed.data;
  } catch {
    return { ok: false, message: "Could not read the story" };
  }

  const gaps = emptyGaps(manual);
  if (gaps.fields.length === 0 && !gaps.checklist) {
    return { ok: false, message: "Nothing to fill: every field already has text" };
  }
  if (!manual.acts.some((act) => act.scenes.some((scene) => scene.description.trim()))) {
    return { ok: false, message: "Add some shots first so GPT has something to work from" };
  }
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return { ok: false, message: OPENAI_NOT_CONFIGURED_MESSAGE };

  let story: Awaited<ReturnType<typeof getStory>>;
  let library: Awaited<ReturnType<typeof getCharacterOptions>>;
  try {
    [story, library] = await Promise.all([getStory(storyId.data), getCharacterOptions()]);
  } catch (error) {
    console.error("fillStoryGaps: load failed", error);
    return { ok: false, message: DB_ERROR };
  }
  if (!story) return { ok: false, message: "Story not found" };

  const { model, effort } = getOpenAIConfig();
  const result = await runOpenAIStructuredGeneration(
    { apiKey },
    {
      model,
      effort,
      ...buildFillGapsPrompt(story, manual, gaps.fields, library),
      maxOutputTokens: 16_000,
      subject: "story details",
      name: "story_gaps",
      refusalHint: "Try rewording the shots.",
      cutOffHint: "Try again.",
    },
    storyGapsSchema,
  );

  try {
    await db.insert(storyGenerations).values({
      storyId: story.id,
      ok: result.ok,
      model: result.model,
      inputTokens: result.usage?.inputTokens,
      outputTokens: result.usage?.outputTokens,
      cacheReadTokens: result.usage?.cacheReadTokens,
      cacheWriteTokens: result.usage?.cacheWriteTokens,
      durationMs: result.durationMs,
      error: result.ok ? null : result.message,
    });
  } catch (error) {
    // The usage log is best effort here: the result still goes back to the editor.
    console.error("fillStoryGaps: usage log failed", error);
  }
  revalidateStory(story.id);
  if (!result.ok) return { ok: false, message: result.message };

  const filled: Partial<StoryGaps> = {};
  for (const field of gaps.fields) {
    const text = result.data[field].trim();
    if (text) filled[field] = text;
  }
  if (gaps.checklist) filled.reviewChecklist = result.data.reviewChecklist;
  const count = Object.keys(filled).length;
  return {
    ok: true,
    message: `GPT filled ${count} ${count === 1 ? "field" : "fields"}. Review them, then save.`,
    gaps: filled,
  };
}
