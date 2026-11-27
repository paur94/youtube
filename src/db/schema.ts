import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import {
  AGE_GROUPS,
  CATEGORIES,
  IDEA_STATUSES,
  ORIGINALITY_STATUSES,
  PRIORITIES,
  VIDEO_FORMATS,
} from "../lib/ideas";
import {
  ASSET_KINDS,
  ASSET_SOURCES,
  ASSET_STATUSES,
  CHARACTER_STATUSES,
  type CharacterLook,
  JOB_MODES,
  JOB_STATUSES,
  PLAN_STATUSES,
  SCENE_STATUSES,
} from "../lib/production";
import { type EditSettings, VIDEO_STATUSES, type VideoClip } from "../lib/long-video";
import type { LabJobStatus, LabReference, LabStory } from "../lib/lab";
import type { LabClipReport, LabQcState } from "../lib/lab-qc";
import type { SceneOverlay } from "../lib/overlays";
import type { AudioLevels, MediaProbe } from "../lib/short-video";
import type { PlanContinuity, SceneContinuity } from "../lib/story-qc";
import { type CaptionCue, SHORT_STATUSES, type ShortAnalysis, type ShortPart, type TrafficSource, type VideoSettings } from "../lib/shorts";
import type { ManualStoryDraft } from "../lib/manual-story";
import { REVISION_SOURCES, STORY_SOURCES, STORY_STATUSES, type StoryContent, type StoryScene } from "../lib/stories";
import { TIKTOK_POST_STATES } from "../lib/tiktok";

export const ideaStatus = pgEnum("idea_status", IDEA_STATUSES);
export const ageGroup = pgEnum("age_group", AGE_GROUPS);
export const videoFormat = pgEnum("video_format", VIDEO_FORMATS);
export const priority = pgEnum("priority", PRIORITIES);
export const category = pgEnum("idea_category", CATEGORIES);
export const originalityStatus = pgEnum("originality_status", ORIGINALITY_STATUSES);

export const ideas = pgTable(
  "ideas",
  {
    id: uuid().primaryKey().defaultRandom(),
    title: text().notNull(),
    description: text().notNull().default(""),
    // Carried into the story brief.
    learningObjective: text().notNull().default(""),
    category: category().notNull().default("other"),
    sourceUrl: text(),
    status: ideaStatus().notNull().default("draft"),
    originalityStatus: originalityStatus().notNull().default("not_reviewed"),
    ageGroup: ageGroup().notNull().default("3-5"),
    format: videoFormat().notNull().default("standard"),
    priority: priority().notNull().default("medium"),
    tags: text().array().notNull().default([]),
    notes: text().notNull().default(""),
    // YouTube compliance: COPPA "made for kids" and altered/synthetic content disclosure.
    madeForKids: boolean().notNull().default(true),
    containsSyntheticMedia: boolean().notNull().default(true),
    // Demo rows created by "Load sample ideas"; removable in one click from Settings.
    isSample: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index().on(t.status), index().on(t.createdAt)],
);

export type Idea = typeof ideas.$inferSelect;
export type NewIdea = typeof ideas.$inferInsert;

export const storyStatus = pgEnum("story_status", STORY_STATUSES);
export const revisionSource = pgEnum("revision_source", REVISION_SOURCES);
export const storySource = pgEnum("story_source", STORY_SOURCES);

export const stories = pgTable(
  "stories",
  {
    id: uuid().primaryKey().defaultRandom(),
    // Optional link to the idea the story was developed from.
    ideaId: uuid().references(() => ideas.id, { onDelete: "set null" }),
    title: text().notNull(),
    ageGroup: ageGroup().notNull(),
    topic: text().notNull(),
    learningObjective: text().notNull(),
    characters: text().notNull().default(""),
    targetDurationSeconds: integer().notNull(),
    tone: text().notNull(),
    visualStyle: text().notNull(),
    language: text().notNull().default("English"),
    notes: text().notNull().default(""),
    status: storyStatus().notNull().default("draft"),
    // Latest revision's content, denormalised so pages don't need to join the history.
    content: jsonb().$type<StoryContent>(),
    // Who wrote the current content; null until there is any.
    source: storySource(),
    // Autosaved state of the manual story editor, cleared when the story is saved.
    manualDraft: jsonb().$type<ManualStoryDraft>(),
    approvedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index().on(t.status), index().on(t.updatedAt), index().on(t.ideaId)],
);

// One row per Claude API call, successful or not, so token usage is never under-reported.
export const storyGenerations = pgTable(
  "story_generations",
  {
    id: uuid().primaryKey().defaultRandom(),
    storyId: uuid()
      .notNull()
      .references(() => stories.id, { onDelete: "cascade" }),
    ok: boolean().notNull(),
    model: text().notNull(),
    inputTokens: integer(),
    outputTokens: integer(),
    cacheReadTokens: integer(),
    cacheWriteTokens: integer(),
    durationMs: integer().notNull(),
    error: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.storyId)],
);

export const storyRevisions = pgTable(
  "story_revisions",
  {
    id: uuid().primaryKey().defaultRandom(),
    storyId: uuid()
      .notNull()
      .references(() => stories.id, { onDelete: "cascade" }),
    number: integer().notNull(),
    source: revisionSource().notNull(),
    content: jsonb().$type<StoryContent>().notNull(),
    generationId: uuid().references(() => storyGenerations.id, { onDelete: "set null" }),
    // Revision notes given to Claude when regenerating.
    instructions: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.storyId, t.number)],
);

export type Story = typeof stories.$inferSelect;
export type StoryRevision = typeof storyRevisions.$inferSelect;
export type StoryGeneration = typeof storyGenerations.$inferSelect;

// ---------- Production Studio ----------

export const planStatus = pgEnum("plan_status", PLAN_STATUSES);
export const sceneStatus = pgEnum("scene_status", SCENE_STATUSES);
export const jobMode = pgEnum("job_mode", JOB_MODES);
export const jobStatus = pgEnum("job_status", JOB_STATUSES);
export const assetKind = pgEnum("asset_kind", ASSET_KINDS);
export const assetStatus = pgEnum("asset_status", ASSET_STATUSES);
export const assetSource = pgEnum("asset_source", ASSET_SOURCES);
export const characterStatus = pgEnum("character_status", CHARACTER_STATUSES);

// Reusable character bible shared across stories and episodes.
export const characters = pgTable(
  "characters",
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    role: text().notNull().default(""),
    description: text().notNull().default(""),
    // Default look, appended to every prompt the character appears in unless the scene picks another one.
    visualDescription: text().notNull(),
    // Alternative looks (outfits, seasons…); a scene picks one through scene_characters.look_id.
    looks: jsonb().$type<CharacterLook[]>().notNull().default([]),
    notes: text().notNull().default(""),
    status: characterStatus().notNull().default("draft"),
    primaryReferenceId: uuid().references((): AnyPgColumn => assets.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index().on(t.status)],
);

export const storyCharacters = pgTable(
  "story_characters",
  {
    storyId: uuid()
      .notNull()
      .references(() => stories.id, { onDelete: "cascade" }),
    characterId: uuid()
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.storyId, t.characterId] }), index().on(t.characterId)],
);

export const productionPlans = pgTable(
  "production_plans",
  {
    id: uuid().primaryKey().defaultRandom(),
    // Kept when the story is deleted so production work is never lost.
    storyId: uuid().references(() => stories.id, { onDelete: "set null" }),
    title: text().notNull(),
    visualStyle: text().notNull().default(""),
    status: planStatus().notNull().default("planning"),
    aspectRatio: text().notNull().default("9:16"),
    imageModel: text().notNull(),
    videoModel: text().notNull(),
    // "none" keeps generated clips free of music; "music_mood" asks for the story's music mood.
    clipMusic: text().notNull().default("none"),
    // Story revision the scenes were imported from.
    sourceRevision: integer(),
    // Continuity bible (characters, props, places) from the last story QC run.
    continuity: jsonb().$type<PlanContinuity>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex().on(t.storyId), index().on(t.updatedAt)],
);

export const productionScenes = pgTable(
  "production_scenes",
  {
    id: uuid().primaryKey().defaultRandom(),
    planId: uuid()
      .notNull()
      .references(() => productionPlans.id, { onDelete: "cascade" }),
    // 0-based order; the scene number shown in the UI is position + 1.
    position: integer().notNull(),
    title: text().notNull(),
    setting: text().notNull().default(""),
    action: text().notNull().default(""),
    narration: text().notNull().default(""),
    dialogue: jsonb().$type<StoryScene["dialogue"]>().notNull().default([]),
    durationSeconds: integer().notNull(),
    visualPrompt: text().notNull().default(""),
    negativePrompt: text().notNull().default(""),
    // Character names from the story that didn't match a library character.
    unmatchedCharacters: text().array().notNull().default([]),
    notes: text().notNull().default(""),
    // Chat bubbles and captions burned in during Final assembly; never sent to image or video models.
    overlays: jsonb().$type<SceneOverlay[]>().notNull().default([]),
    status: sceneStatus().notNull().default("ready"),
    error: text(),
    selectedAssetId: uuid().references((): AnyPgColumn => assets.id, { onDelete: "set null" }),
    // Story QC: extra reference images, shot list and preflight issues, dismissals, prompt history.
    continuity: jsonb().$type<SceneContinuity>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index().on(t.planId, t.position)],
);

export const sceneCharacters = pgTable(
  "scene_characters",
  {
    sceneId: uuid()
      .notNull()
      .references(() => productionScenes.id, { onDelete: "cascade" }),
    characterId: uuid()
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    // One of the character's looks; null (or a look that was removed) uses the default description.
    lookId: text(),
  },
  (t) => [primaryKey({ columns: [t.sceneId, t.characterId] }), index().on(t.characterId)],
);

// One row per generation attempt: automated (Higgsfield API) or manual (made in the Higgsfield
// web app and imported). A retry is a new row linked to the attempt it retries.
export const generationJobs = pgTable(
  "generation_jobs",
  {
    id: uuid().primaryKey().defaultRandom(),
    sceneId: uuid()
      .notNull()
      .references(() => productionScenes.id, { onDelete: "cascade" }),
    mode: jobMode().notNull(),
    provider: text().notNull().default("higgsfield"),
    model: text(),
    outputKind: assetKind().notNull(),
    status: jobStatus().notNull(),
    prompt: text().notNull(),
    negativePrompt: text(),
    // Exact request body sent to the provider.
    request: jsonb().$type<Record<string, unknown>>(),
    externalRequestId: text(),
    idempotencyKey: uuid(),
    estimatedCostUsd: numeric({ precision: 10, scale: 4 }),
    attempt: integer().notNull().default(1),
    retryOfId: uuid().references((): AnyPgColumn => generationJobs.id, { onDelete: "set null" }),
    error: text(),
    submittedAt: timestamp({ withTimezone: true }),
    lastCheckedAt: timestamp({ withTimezone: true }),
    completedAt: timestamp({ withTimezone: true }),
    // When the provider deletes the outputs.
    outputExpiresAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.sceneId), index().on(t.status)],
);

// Images and clips: scene outputs and character reference images. Files live under MEDIA_DIR.
export const assets = pgTable(
  "assets",
  {
    id: uuid().primaryKey().defaultRandom(),
    sceneId: uuid().references((): AnyPgColumn => productionScenes.id, { onDelete: "cascade" }),
    characterId: uuid().references((): AnyPgColumn => characters.id, { onDelete: "cascade" }),
    jobId: uuid().references(() => generationJobs.id, { onDelete: "set null" }),
    kind: assetKind().notNull(),
    source: assetSource().notNull(),
    provider: text().notNull(),
    model: text(),
    status: assetStatus().notNull().default("pending_review"),
    // Relative to MEDIA_DIR; null when the file couldn't be downloaded.
    filePath: text(),
    originalName: text(),
    // Where the file came from (provider CDN or pasted URL). Provider URLs expire.
    sourceUrl: text(),
    contentType: text(),
    sizeBytes: integer(),
    durationSeconds: numeric({ precision: 8, scale: 2 }),
    prompt: text(),
    // Per-scene revision counter, so replacements keep their originals.
    revision: integer().notNull().default(1),
    replacesId: uuid().references((): AnyPgColumn => assets.id, { onDelete: "set null" }),
    reviewNotes: text(),
    reviewedAt: timestamp({ withTimezone: true }),
    metadata: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.sceneId), index().on(t.characterId), index().on(t.status), index().on(t.createdAt)],
);

export type Character = typeof characters.$inferSelect;
export type ProductionPlan = typeof productionPlans.$inferSelect;
export type ProductionScene = typeof productionScenes.$inferSelect;
export type GenerationJob = typeof generationJobs.$inferSelect;
export type Asset = typeof assets.$inferSelect;

// ---------- Shorts Studio ----------

export const shortStatus = pgEnum("short_status", SHORT_STATUSES);

// One vertical Short per production scene. The source clip is referenced, never modified: the
// 9:16 version is a new file under MEDIA_DIR/shorts/<short id>/.
export const shorts = pgTable(
  "shorts",
  {
    id: uuid().primaryKey().defaultRandom(),
    // Kept (set to null) when the scene, plan, story or asset is deleted; the snapshot below remains.
    sceneId: uuid().references(() => productionScenes.id, { onDelete: "set null" }),
    planId: uuid().references(() => productionPlans.id, { onDelete: "set null" }),
    storyId: uuid().references(() => stories.id, { onDelete: "set null" }),
    sourceAssetId: uuid().references(() => assets.id, { onDelete: "set null" }),
    sceneTitle: text().notNull(),
    sceneNumber: integer().notNull(),
    sourceFilePath: text(),
    sourceProbe: jsonb().$type<MediaProbe>(),
    // Set for a Short that joins several scenes of one story (sceneId is then null); sourceFilePath
    // is the joined clip.
    parts: jsonb().$type<ShortPart[]>(),
    status: shortStatus().notNull().default("draft"),
    title: text().notNull(),
    description: text().notNull().default(""),
    hashtags: text().array().notNull().default([]),
    playlist: text().notNull().default(""),
    hook: text().notNull().default(""),
    hookSeconds: real().notNull().default(2.5),
    publishOrder: integer(),
    publishOrderReason: text(),
    metadataApprovedAt: timestamp({ withTimezone: true }),
    captions: jsonb().$type<CaptionCue[]>().notNull().default([]),
    captionsReviewed: boolean().notNull().default(false),
    videoSettings: jsonb().$type<VideoSettings>().notNull(),
    analysis: jsonb().$type<ShortAnalysis>(),
    analyzedAt: timestamp({ withTimezone: true }),
    renderFilePath: text(),
    renderKey: text(),
    renderedAt: timestamp({ withTimezone: true }),
    renderError: text(),
    outputProbe: jsonb().$type<MediaProbe>(),
    outputAudio: jsonb().$type<AudioLevels>(),
    reviewNotes: text(),
    reviewedAt: timestamp({ withTimezone: true }),
    scheduledAt: timestamp({ withTimezone: true }),
    publishedAt: timestamp({ withTimezone: true }),
    youtubeUrl: text(),
    // Set when this app uploaded the video (null when it was uploaded by hand in YouTube Studio).
    youtubeVideoId: text(),
    // Guards against two uploads of the same Short running at once.
    uploadStartedAt: timestamp({ withTimezone: true }),
    publishError: text(),
    publishFailedAt: timestamp({ withTimezone: true }),
    notes: text().notNull().default(""),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex().on(t.sceneId), index().on(t.status), index().on(t.planId)],
);

// Every Claude call made for Shorts (analysis of one Short, or publishing order for a set).
export const shortGenerations = pgTable(
  "short_generations",
  {
    id: uuid().primaryKey().defaultRandom(),
    shortId: uuid().references(() => shorts.id, { onDelete: "cascade" }),
    planId: uuid().references(() => productionPlans.id, { onDelete: "set null" }),
    kind: text().notNull(),
    ok: boolean().notNull(),
    model: text().notNull(),
    inputTokens: integer(),
    outputTokens: integer(),
    cacheReadTokens: integer(),
    cacheWriteTokens: integer(),
    durationMs: integer().notNull(),
    error: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.shortId)],
);

// Performance snapshots, entered by hand from YouTube Studio until an analytics integration
// exists. Null means "not entered", never zero.
export const shortMetrics = pgTable(
  "short_metrics",
  {
    id: uuid().primaryKey().defaultRandom(),
    shortId: uuid()
      .notNull()
      .references(() => shorts.id, { onDelete: "cascade" }),
    capturedAt: timestamp({ withTimezone: true }).notNull(),
    source: text().notNull().default("manual"),
    views: integer(),
    averageViewDurationSeconds: real(),
    viewedPercent: real(),
    averagePercentageViewed: real(),
    likes: integer(),
    subscribersGained: integer(),
    trafficSources: jsonb().$type<Partial<Record<TrafficSource, number>>>(),
    notes: text().notNull().default(""),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.shortId, t.capturedAt)],
);

export type Short = typeof shorts.$inferSelect;
export type ShortMetric = typeof shortMetrics.$inferSelect;

// ---------- Video Studio ----------

export const videoStatus = pgEnum("video_status", VIDEO_STATUSES);

// A full-length 16:9 video joined from a plan's approved scene clips. The clips are referenced,
// never modified: the render is a new file under MEDIA_DIR/videos/<video id>/.
export const videos = pgTable(
  "videos",
  {
    id: uuid().primaryKey().defaultRandom(),
    // Kept (set to null) when the plan or story is deleted; the clip snapshots below remain.
    planId: uuid().references(() => productionPlans.id, { onDelete: "set null" }),
    storyId: uuid().references(() => stories.id, { onDelete: "set null" }),
    status: videoStatus().notNull().default("draft"),
    clips: jsonb().$type<VideoClip[]>().notNull().default([]),
    editSettings: jsonb().$type<EditSettings>().notNull(),
    captionsReviewed: boolean().notNull().default(false),
    title: text().notNull(),
    description: text().notNull().default(""),
    hashtags: text().array().notNull().default([]),
    playlist: text().notNull().default(""),
    notes: text().notNull().default(""),
    metadataApprovedAt: timestamp({ withTimezone: true }),
    renderFilePath: text(),
    renderKey: text(),
    renderedAt: timestamp({ withTimezone: true }),
    renderError: text(),
    // Set while FFmpeg runs in the background; also guards against two renders at once.
    renderStartedAt: timestamp({ withTimezone: true }),
    renderProgress: real(),
    outputProbe: jsonb().$type<MediaProbe>(),
    outputAudio: jsonb().$type<AudioLevels>(),
    reviewNotes: text(),
    reviewedAt: timestamp({ withTimezone: true }),
    scheduledAt: timestamp({ withTimezone: true }),
    publishedAt: timestamp({ withTimezone: true }),
    youtubeUrl: text(),
    youtubeVideoId: text(),
    uploadStartedAt: timestamp({ withTimezone: true }),
    publishError: text(),
    publishFailedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index().on(t.status), index().on(t.planId)],
);

export type Video = typeof videos.$inferSelect;

// ---------- YouTube ----------

// The connected channel (at most one row). Tokens are AES-256-GCM encrypted with YOUTUBE_TOKEN_KEY
// and never leave the server.
export const youtubeConnections = pgTable("youtube_connections", {
  id: uuid().primaryKey().defaultRandom(),
  channelId: text().notNull().unique(),
  channelTitle: text().notNull(),
  channelHandle: text(),
  thumbnailUrl: text(),
  scopes: text().array().notNull().default([]),
  refreshToken: text().notNull(),
  accessToken: text(),
  accessTokenExpiresAt: timestamp({ withTimezone: true }),
  connectedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export type YouTubeConnection = typeof youtubeConnections.$inferSelect;

// ---------- TikTok ----------

// The connected TikTok account (at most one row). Tokens are AES-256-GCM encrypted with TIKTOK_TOKEN_KEY
// and never leave the server.
export const tiktokConnections = pgTable("tiktok_connections", {
  id: uuid().primaryKey().defaultRandom(),
  openId: text().notNull().unique(),
  username: text(),
  displayName: text().notNull(),
  avatarUrl: text(),
  scopes: text().array().notNull().default([]),
  refreshToken: text().notNull(),
  refreshTokenExpiresAt: timestamp({ withTimezone: true }).notNull(),
  accessToken: text(),
  accessTokenExpiresAt: timestamp({ withTimezone: true }),
  connectedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const tiktokPostState = pgEnum("tiktok_post_state", TIKTOK_POST_STATES);

// The latest TikTok post of a Short or a video (exactly one of shortId / videoId is set). Kept apart
// from the YouTube status: the same Short can be on both platforms.
export const tiktokPosts = pgTable(
  "tiktok_posts",
  {
    id: uuid().primaryKey().defaultRandom(),
    shortId: uuid().references(() => shorts.id, { onDelete: "cascade" }),
    videoId: uuid().references(() => videos.id, { onDelete: "cascade" }),
    // "uploading" also guards against two posts of the same item at once.
    state: tiktokPostState().notNull().default("uploading"),
    openId: text().notNull(),
    publishId: text(),
    // TikTok's own status, e.g. PROCESSING_UPLOAD or PUBLISH_COMPLETE.
    tiktokStatus: text(),
    privacyLevel: text().notNull(),
    caption: text().notNull(),
    postId: text(),
    url: text(),
    error: text(),
    uploadStartedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex().on(t.shortId), uniqueIndex().on(t.videoId)],
);

export type TikTokPost = typeof tiktokPosts.$inferSelect;

// Adult Lab (/adult): a standalone test bench, deliberately separate from the kids pipeline tables.
export const labProjects = pgTable("lab_projects", {
  id: uuid().primaryKey().defaultRandom(),
  topic: text().notNull(),
  aspectRatio: text().notNull().default("9:16"),
  references: jsonb().$type<LabReference[]>().notNull().default([]),
  story: jsonb().$type<LabStory | null>(),
  // Bumped on every story generation so the page editor reloads the new draft.
  storyVersion: integer().notNull().default(0),
  approved: boolean().notNull().default(false),
  // Pre-generation QC per scene: AI review, approval of the exact version, dismissed checks.
  qc: jsonb().$type<LabQcState>().notNull().default({ scenes: {} }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const labJobs = pgTable(
  "lab_jobs",
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => labProjects.id, { onDelete: "cascade" }),
    sceneId: text().notNull(),
    kind: assetKind().notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    status: text().$type<LabJobStatus>().notNull(),
    prompt: text().notNull(),
    request: jsonb().$type<Record<string, unknown>>(),
    externalRequestId: text(),
    estimatedCostUsd: numeric({ precision: 10, scale: 4 }),
    error: text(),
    filePath: text(),
    contentType: text(),
    sourceUrl: text(),
    // Post-generation inspection of a finished clip (frames, timestamped issues, suggested prompt).
    qc: jsonb().$type<LabClipReport | null>(),
    submittedAt: timestamp({ withTimezone: true }),
    completedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.projectId), index().on(t.status)],
);

export type LabProject = typeof labProjects.$inferSelect;
export type LabJob = typeof labJobs.$inferSelect;
