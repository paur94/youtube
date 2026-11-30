# Kids Studio

Personal AI-assisted YouTube Kids content production dashboard.

**Current milestone (4):** dashboard, **Idea Discovery**, the AI-powered **Story Workshop**, the **Production Studio** (scene plans, Higgsfield generation, asset review), the **Characters** library and the **Shorts Studio** (one vertical YouTube Short per scene, with a publishing queue and manual analytics) are functional. Playlists and Advertising Budget have placeholder pages only. A YouTube channel can be connected over OAuth to upload approved Shorts, but only when you start and confirm each upload: nothing is ever published automatically. There are no advertising integrations and no advertising money is spent.

**Stack:** Next.js 16 (App Router, Cache Components) · TypeScript · Tailwind CSS 4 · shadcn/ui · PostgreSQL 17 (Docker) · Drizzle ORM · Zod · Anthropic TypeScript SDK · FFmpeg · Vitest

## Getting started

Requires Node.js 22+ and Docker Desktop. The Shorts Studio also needs FFmpeg (free) for rendering
and measuring videos; see [FFmpeg setup](#ffmpeg-setup).

```powershell
npm install
Copy-Item .env.example .env.local   # if .env.local doesn't exist yet
npm run db:up                       # start Postgres on localhost:5440
npm run db:migrate                  # apply migrations (includes Story Workshop, Production Studio, Shorts and YouTube tables)
npm run dev                         # http://localhost:3000
```

### OpenAI API setup (Story Workshop)

Story generation calls the OpenAI Responses API from the server only. Without a key the Story
Workshop still works for writing and editing briefs; the Generate buttons are disabled and the
page explains what's missing. Story QC, the Shorts Studio and video copy still use Claude
(`ANTHROPIC_API_KEY`, see `.env.example`).

1. Create an API key at <https://platform.openai.com/api-keys>.
2. Put it in `.env.local` (never in `.env.example`, never with a `NEXT_PUBLIC_` prefix):

   ```dotenv
   OPENAI_API_KEY=sk-...
   # Optional:
   # OPENAI_MODEL=gpt-6.1-sol    # default
   # OPENAI_EFFORT=medium        # none | minimal | low | medium | high | xhigh
   ```

3. Restart `npm run dev`. **Settings → Workspace** and the Story Workshop page show the API as
   configured once the key is picked up.

`.env*` files are git-ignored except `.env.example`. The key is read only in
`src/server/ai/claude.ts`, which imports `server-only`, so importing it from a client component
fails the build.

To explore with demo content, click **Load sample ideas** on the empty Idea Discovery page or in **Settings**.

Production build: `npm run build` then `npm run start`.

## Features in this milestone

| Area | Status |
| --- | --- |
| Dashboard | Total ideas, stories in progress, videos in production, published videos, production pipeline, recent projects, quick actions |
| Idea Discovery | Create, edit, delete, change status; search (title, description, tags); filters for workflow status, category, age range, priority and originality review; filters live in the URL; **Start story** from any idea's menu |
| Story Workshop | Briefs from an idea or from scratch; GPT-6.1 Sol generation, revision with notes and fresh versions; editable preview; revision history with restore; manual approval; token usage and cost estimates |
| Production Studio | Production plans from approved stories; scene editing and reordering; per-scene status; Higgsfield API generation with polling, retries and timeouts; manual generate-and-import workflow; asset review and final selection; progress and cost estimates; ready-for-assembly gate |
| Characters | Reusable character library with consistent visual descriptions, reference images, approval for reuse, appearances across stories |
| Asset library | All scene images and clips with preview, provider, model, date, duration, size, file location and review status; filters in the URL |
| Shorts Studio | One Short per approved scene video; Claude standalone review, hook, narration/music/sound suggestions and metadata; 9:16 rendering with FFmpeg; captions; side-by-side source and final previews; quality control; approve / reject |
| Publishing | Review → approval → schedule/publish workflow; confirmed uploads to a connected YouTube channel (OAuth), or YouTube-ready metadata for uploading by hand. Nothing is published automatically |
| Analytics | Per-Short performance snapshots entered from YouTube Studio; which metrics exist where |
| Settings | Load / remove sample data, workspace info, Higgsfield, FFmpeg and media folder status |
| Other modules | Placeholder pages (Playlists, Advertising Budget) describing the planned scope |

Each idea stores: title, description, category, target age range, source URL, originality review status, priority, workflow status, format, tags, notes, and YouTube compliance flags (`madeForKids`, `containsSyntheticMedia`).

**How dashboard metrics are derived.**

- Stories in progress = Story Workshop stories that are *Brief only* or *In review*
- Videos in production = ideas in `scripted` + `generated` (idea status; per-scene production progress is on the Production Studio pages)
- Published videos = ideas in `published`

## Story Workshop

1. **Brief** (`/stories/new`). Pick an idea to pre-fill the title, age range, topic, duration and
   notes, or start from scratch. Fields: title, target age range, topic, learning objective, main
   characters (optional: GPT invents them), duration, tone, visual style, language and extra
   notes. Validated with Zod on the server and with native checks in the browser.
2. **Generate** (`/stories/[id]`). GPT returns one structured document: title and premise;
   beginning, middle and ending; full narration; characters with fixed visual descriptions; a
   scene-by-scene storyboard (setting, action, narration, dialogue, characters, visual prompt,
   sound effects, music mood, seconds); overall music mood; estimated duration; and a review
   checklist for age-appropriateness and originality. Generation usually takes 1–3 minutes, and
   the page shows a progress card with the elapsed time.
3. **Review and edit.** Every field is editable. *Save revision* stores your edits as a new
   revision. *Revise with notes* sends the current draft and your notes to GPT. *Write a new
   version* asks for a different take. Nothing is overwritten: every change is a revision, and
   any revision can be restored.
4. **Approve.** Approval is manual and requires ticking that you've read the story. It marks the
   story *Approved for production* and moves a linked idea that is in Draft or Approved to
   *Scripted*. Editing or regenerating afterwards sends the story back to review. Approval does
   not publish anything.

The model's checklist is a self-review and is only advisory. Originality and safety remain your call.

### How the story call works

- Model `gpt-6.1-sol` by default, reasoning effort `medium` (override with `OPENAI_MODEL` and
  `OPENAI_EFFORT`).
- Streaming request to `POST /v1/responses` with strict structured output (`json_schema`) built
  from the Zod schema in `src/lib/stories.ts`; the result is validated again before it is saved.
  `store: false`, so OpenAI doesn't keep the story.
- A refusal or a truncated output is shown as a clear error, with the tokens that were billed.
- Rate limits, 5xx and network errors are retried twice. Remaining failures are mapped to specific
  messages (bad key, unknown model, out of credit, rate limit, network, outage).

### Usage and cost

Every API call is logged in `story_generations`, including failed calls that still used tokens.
The story page shows call count, input and output tokens, and the most recent calls. The Story
Workshop index shows workspace totals.

Costs are **estimates**: token counts reported by the API multiplied by the list prices in
`src/lib/ai-usage.ts` (as of October 2026). Models without a known price show tokens only. Your
actual bill is in the Anthropic Console.

### Data

| Table | Contents |
| --- | --- |
| `stories` | Brief, status, current content (JSON), optional link to an idea |
| `story_revisions` | Every version (generated, regenerated, edited or restored) with revision notes |
| `story_generations` | Every story-writing call: model, tokens, duration, error |

Deleting a story removes its revisions and usage log. Deleting an idea keeps its stories.

### Sample data

The 10 demo ideas in `src/lib/sample-ideas.ts` are fictional. They are stored with `is_sample = true`, shown with a **Sample** badge, and can be removed in one click from Settings without touching your own ideas.

## Production Studio

### Workflow

1. **Approve a story** in the Story Workshop.
2. **Create a production plan** (`/production` → *New production plan*). Only approved stories
   can be picked. The plan imports every scene (title, setting, action, narration, dialogue,
   duration, visual prompt) in storyboard order, adds a default negative prompt, and links the
   story's characters. A character whose name matches one in the library (case-insensitive) is
   reused, preferring approved ones. Otherwise it's added to the library as a draft. The story
   itself isn't changed, and later story edits are **not** synced into the plan.
3. **Edit scenes** (`/production/[plan]/scenes/[scene]`): title, narration, dialogue, duration,
   setting, action, linked characters, visual prompt, negative prompt and notes. Reorder scenes with
   the arrows on the plan page; add or delete scenes.
4. **Generate**, automatically through the Higgsfield API or manually in the Higgsfield web app (see
   below). The prompt that's sent or copied is the scene's visual prompt plus each linked
   character's library description ("Keep these characters exactly consistent: …") plus the plan's
   visual style if the prompt doesn't mention it.
5. **Review** each asset: tick the confirmation, then *Approve* or *Reject* (with optional notes).
   Only approved assets can be chosen with *Use as final*. Rejecting or un-approving the final asset
   clears it. *Replace with new revision* imports a newer version and keeps the original.
6. **Mark ready for assembly** on the plan page once every scene has an approved final asset. This
   requires a confirmation and only changes the plan status. Nothing is rendered, uploaded or published.

### Scene status

Derived from the scene's jobs and assets (`deriveSceneStatus` in `src/lib/production.ts`) after
every change:

| Status | Meaning |
| --- | --- |
| Needs prompt | No visual prompt yet |
| Ready to generate | Prompt present, nothing in flight |
| Generating | An API job is queued or running, or a manual job is waiting for its import |
| Needs review | At least one asset is waiting for review |
| Failed | The latest job failed, was blocked by moderation or timed out. The error is shown on the scene |
| Approved | The scene has an approved final asset |

### Higgsfield integration

Built only on Higgsfield's published API (<https://docs.higgsfield.ai>, OpenAPI spec checked
October 2026). No endpoint is guessed, and a job is marked completed only when Higgsfield returns
output files.

**Integrated through the API (needs `HF_API_KEY_ID` and `HF_API_KEY_SECRET`):**

| Operation | Endpoint |
| --- | --- |
| Submit a generation | `POST /{model path}` with `Authorization: Key id:secret` and an `Idempotency-Key` |
| Poll status | `GET /requests/{id}/status` (queued → in_progress → completed / failed / nsfw / canceled) |
| Cancel a queued request | `POST /requests/{id}/cancel` |
| Upload a start image for image-to-video | `POST /files/generate-upload-url`, then `PUT` to the presigned URL |
| Cost estimate before submission | `POST /estimate/{model path}` → `{ usd }` |

Models (`src/lib/higgsfield.ts`), with only documented body fields:

- Images: Soul (`/higgsfield-ai/soul/standard`, with aspect ratio and 1–4 variations) and Soul V2
  (`/higgsfield-ai/soul/v2/standard`, prompt only).
- Video: Wan 3.0 image-to-video, character-references-to-video and text-to-video
  (`/alibaba/wan-3.0/...`, 2–30 s, 720p with native sound), plus Wan 3.0 on Replicate.
- GPT Image isn't available: Higgsfield's API catalog has no GPT Image endpoint. It's only mentioned
  as the renderer behind Ads Studio. Use it in the Higgsfield web app and import the result.

How jobs are handled:

- **Submission:** the request body, model, prompt and estimate are stored before submitting.
  Network errors, 5xx and 429 (honouring `Retry-After`) are retried up to 3 times with the same
  idempotency key, so a retry can't create a duplicate generation. 401/403/422 errors get specific
  messages and aren't retried.
- **Asynchronous completion:** while a plan or scene page is open, the browser asks the server to
  poll active jobs every 5 s, backing off to 30 s when nothing changes. On completion the output
  files are downloaded to the media folder, because Higgsfield deletes outputs after 7 days, and
  saved as assets that need review. If a download fails, the asset keeps the provider URL and shows
  when it expires.
- **Failures:** `failed` and `nsfw` results are recorded with their error. Higgsfield doesn't charge
  for them.
- **Timeouts:** a job still queued or running after 30 minutes is marked *Timed out*. A queued one is
  canceled, which refunds it. *Check again* polls it once more without the time limit.
- **Retries:** *Retry same request* re-sends the stored request as a new attempt linked to the old
  one. To use an edited prompt, start a new generation instead.
- **Safety gate:** prompts that name well-known franchises, characters or studios, or ask for "in
  the style of" an artist, are blocked from API submission until edited (`findPromptConcerns`). The
  list isn't exhaustive, so human review remains the real safeguard.

**Manual (always available, and the only option without API keys):**

- Copy the prompt and negative prompt, open Higgsfield, generate there, and download the result.
- Optionally press *Start manual image/video job* so the scene shows as generating and the import
  completes that job.
- Import the file (upload, up to 500 MB for video) or a direct https link. Manual work is labelled
  **Manual** with a hand icon everywhere, and API work is labelled **API**.
- **Character references:** with *Grok Image 2.0* (the default image model for new plans), each
  linked character's approved reference image (the primary one when set) is uploaded and sent as
  `image_urls`. The prompt says which image shows which character. Soul has no documented
  reference-image parameter, so with Soul characters are drawn from the text alone and drift between
  scenes. The generation panel warns about linked characters that have no approved reference.

**Not integrated:** webhooks (`hf_webhook`) need a public HTTPS endpoint, and this app runs on
localhost, so it polls instead. There's also no account balance or billing lookup.

#### Setup

1. Create an API key pair at <https://console.higgsfield.ai>. API usage is pay-as-you-go from an
   API balance, separate from a Higgsfield web subscription.
2. Add to `.env.local` (never with a `NEXT_PUBLIC_` prefix):

   ```dotenv
   HF_API_KEY_ID=...
   HF_API_KEY_SECRET=...
   # Optional, default ./storage/media
   # MEDIA_DIR=D:/kids-studio-media
   ```

3. Restart `npm run dev`. The Production Studio and Settings show the API as configured.

The keys are read only in `src/server/providers/higgsfield.ts`, which imports `server-only`.

### kie.ai integration (Kling 4.0 Flash)

With `KIE_API_KEY` in `.env.local`, the video picker also lists Kling 4.0 Flash start-frame-to-video served by
kie.ai's Market API (`src/server/providers/kie.ts`, built only on <https://docs.kie.ai>): `POST /api/v1/jobs/createTask`
with model `kling-4.0/flash-keyframe-to-video`, then `GET /api/v1/jobs/recordInfo` until the task succeeds or fails.
The body is `first_frame_url`, `prompt`, `duration` (integer, 3–20 s) and `resolution: "720p"`. Flash takes no
end frame or middle keyframes, so only the start image is sent. `aspect_ratio` is ignored when a first frame is
given (the clip follows the image), so it isn't sent. There's no negative prompt, no audio switch, and no cancel
endpoint. kie.ai's docs don't say whether the output has sound, so like Kling 4.0 it's treated as voiced (the
prompt carries the dialogue). kie.ai documents no upload API, so local start images are hosted through Higgsfield's
presigned upload, which means the Higgsfield keys must be set too. The estimate uses kie.ai's published $0.085/s,
and results are downloaded right away (kie.ai deletes them after 14 days).

### Replicate integration (Wan 3.0 and Kling 4.0)

With `REPLICATE_API_TOKEN` in `.env.local`, the model pickers also list Wan 3.0
(`alibaba/wan-3`) and Kling 4.0 (`kwaivgi/kling-v4.0`) served by Replicate's predictions API
(`src/server/providers/replicate.ts`, built only on <https://replicate.com/docs/reference/http>).
Images are uploaded with `POST /files` right before each submission, so Replicate can read them.
Both models always generate sound, so the prompt carries the dialogue and no voice-over. Prices are
Replicate's published per-second rates at 720p (`src/lib/higgsfield.ts`), used for the job estimate.

**Kling 4.0 keyframes (start, middle and end images).** The input schema of
`kwaivgi/kling-v4.0` (checked November 2026) takes, besides the prompt:

| Field | Meaning |
| --- | --- |
| `start_image` | First frame of the clip |
| `middle_images[]` | Keyframes between the first and last frame, in order |
| `end_image` | Last frame of the clip |
| `reference_images[]` | Characters, objects, places or style, not tied to a moment |

Every image must be JPEG or PNG, at most 30 MB, at least 300 px on each side and between 2:5 and 5:2
in aspect ratio. At most **10 images in total** across all image inputs, and Kling's keyframe mode
takes at most 8 middle images. Kling numbers the images `@image_1`, `@image_2`, … in the order start,
middle, end, references, and `aspect_ratio` is ignored whenever an image is sent (the clip takes the
images' ratio).

In the app, the *Kling 4.0 via Replicate (start, middle & end frames to video)* model shows a
**Keyframes for Kling 4.0** block in the generation panel:

- **Start image** is the start image chosen above it (an approved keyframe of this scene, a character
  reference, or a picked scene reference).
- **Middle images** are added from any non-rejected image of this story or an approved character
  reference, can be uploaded from the computer (they land in the scene's assets as *Needs review*),
  reordered with the arrows and removed. The clip passes through them in the listed order.
- **End image** is optional; without one Kling decides how the clip ends.
- Each slot is labelled with its `@image_N` number, and the prompt that is sent gets a sentence saying
  which image is the first frame, which are keyframes in order, and which is the last frame.

Middle and end images are saved on the scene (`production_scenes.continuity.frames`) with *Save
keyframes*, so the same keyframes are used by retries and by *Regenerate failed* on the plan page;
the Generate button waits until unsaved picks are saved. Before any money is spent the server checks
every image (start included) against the rules above, reading the pixel size from the PNG or JPEG
header, and refuses the request with a specific message otherwise (for example a WebP start image,
which the app stores but Kling rejects). It also refuses duplicates, a start image reused as a middle
or end frame, and images that were rejected or deleted since they were saved.

The Kling text-to-video and character-references-to-video entries, and all Wan 3.0 entries, are
unchanged: they never send `middle_images` or `end_image`.

### Costs

Before each API submission the app asks Higgsfield's estimate endpoint for a USD price and stores
it on the job. The plan page sums estimates for jobs that are or may be charged. Failed, moderated
and canceled jobs are excluded. If Higgsfield returns no estimate for a model, the job shows
"no price estimate" and isn't counted. No prices are hard-coded. Manual jobs use your web-plan
credits and aren't tracked. Your actual bill is in the Higgsfield console.

### Characters

`/characters` holds a reusable character bible: name, role, personality, a **consistent visual
description** (added to every prompt the character appears in), notes, and a status (Draft,
Approved, Archived). Approve a character to signal its look is final, then reuse it in later
episodes. New plans link to existing characters with the same name. Upload reference images
(PNG/JPEG/WebP), approve them, and choose a primary one. Approved references can be the start
frame for image-to-video and are what you upload to Higgsfield manually. The form reminds you to
design original characters, and descriptions are checked for franchise names.

### Assets and storage

- Files live in `MEDIA_DIR` (default `storage/media`, git-ignored): `scenes/<scene id>/` and
  `characters/<character id>/`, with random file names. They're served by `/media/...`, which
  blocks path traversal and supports range requests for video seeking.
- Every asset records its source (Higgsfield API or manual import), provider, model, prompt,
  creation date, duration (from the request for API clips, or read in the browser for uploads),
  size, local path, original URL, per-scene revision number, the revision it replaces, review
  status, notes and request metadata.
- Nothing deletes files. Rejected assets are kept, and deleting a plan, scene or character removes
  the database records but leaves files on disk.
- Uploads go through `POST /api/assets` (a route handler, because server actions cap bodies at
  1 MB). It only accepts same-origin requests.

### Production data

| Table | Contents |
| --- | --- |
| `production_plans` | One per story (kept if the story is deleted): title, style, status, aspect ratio, default models |
| `production_scenes` | Ordered scenes with narration, dialogue, duration, prompts, status, error, final asset |
| `scene_characters` / `story_characters` | Character links |
| `characters` | Character library |
| `generation_jobs` | Every API or manual attempt: model, request, provider request id, estimate, status, error, timings |
| `assets` | Scene images and clips, and character reference images |

## Shorts Studio

Each finished scene is published as its own YouTube Short instead of being combined into one long
episode. The original scene clips are never changed: the vertical version is a new file.

### Preparing Shorts

1. **Import** (`/shorts` → *Import scenes*). Lists every scene whose final asset is an approved
   video stored on disk, grouped by production plan. Each selected scene becomes one draft Short that
   keeps references to its scene, plan, story and source asset, plus a snapshot of the scene title,
   number and file path (so it survives if the scene is deleted). Scenes that already have a Short are
   skipped. First-draft captions are built from the scene's dialogue.
2. **Analyse with Claude** (per Short, or *Analyse N with Claude* for all). Claude reads the story and
   the scene script (it can't watch the clip) and returns: whether the scene works on its own
   (*strong*, *usable* or *weak*, with reasons), the beginning, middle and ending within the clip, how
   strong the opening seconds are, an on-screen hook, narration suggestions, music and sound-effect
   suggestions, title, description, hashtags, a playlist name and a children's-suitability review.
   The prompt forbids suggesting new footage or asking viewers to like or subscribe. On the first
   analysis the suggested metadata is filled in; later analyses keep your edits (use *Apply
   suggestions* to replace them).
3. **Suggest publishing order** (per plan). Claude orders the plan's Shorts, leading with strong
   standalone scenes and keeping dependent scenes in story order. Each position gets a reason and can
   be edited on the Short.
4. **Frame and caption** (`/shorts/[id]`). The source clip and the final 9:16 version sit side by
   side. Before rendering, the final side is a live browser simulation that uses the same framing maths
   as FFmpeg and shows the captions and hook at the current playback time.
   - *Zoom 1×* (default) keeps the **whole original frame**, centred on a blurred, dimmed copy of the
     same picture, so no character or action can be cropped and no footage is invented. Zooming in
     crops around a focus point; the page and the quality check say how much of the picture is lost
     and warn when the source is enlarged more than 1.5×.
   - Captions are edited as `start-end | text` lines. Their first timing is estimated from word counts,
     because the generated voice isn't transcribed, so play the preview, fix the times and tick
     *Captions match the audio*. Captions can be burned in, and are always downloadable as `.srt`.
   - The hook is shown at the top for the first seconds (default 2.5 s).
   - *Normalise loudness* applies FFmpeg's `loudnorm` filter, targeting about -14 LUFS.
5. **Render 9:16** writes `MEDIA_DIR/shorts/<short id>/<random>.mp4` (1080×1920, H.264, AAC 48 kHz,
   `+faststart`). Every render is a new file. The output is then measured with `ffprobe` and FFmpeg's
   `ebur128` loudness filter. Changing settings, captions, hook or source marks the render out of date.
6. **Approve the metadata** (title up to 100 characters, description, hashtags, playlist, hook), then
   **approve the Short**. Approval needs a current render, approved metadata and no failed quality
   check, and you confirm that you watched the rendered version with sound. Editing an approved or
   scheduled Short sends it back to draft. *Reject* keeps the Short with your reason; it never enters
   the queue.

Scenes are never extended and no footage is generated here. If a scene is weak on its own, you can
improve the hook and title, publish it later, or reject it.

If a scene's final clip is replaced in the Production Studio later, the Short shows a banner with
*Use the current clip*.

### Quality control

Worked out on every page load from stored measurements (nothing is stored as "passed"):

| Check | Pass / warn / fail |
| --- | --- |
| Vertical render | Fails until rendered or when out of date; *not available* without FFmpeg |
| Duration | Pass up to 60 s · warn 60–180 s or under 5 s · fail over 180 s (the Shorts limit) |
| Vertical 9:16 | Output must be exactly 9:16 |
| Resolution | Pass 1080×1920 · warn 720×1280, or a source enlarged over 1.5× · fail below 720p |
| Characters and action in frame | Warns whenever part of the picture is cropped, with the percentage |
| Audio | Fails without an audio track or when silent · warns below -24 or above -9 LUFS, or a true peak above -0.5 dBFS |
| Caption sync | Fails on overlaps or captions past the end · warns on very short or fast (> 15 characters/s) captions, missing captions for dialogue, or timing you haven't checked yet |
| Opening seconds | From Claude's review; warns when the opening is weak |
| Standalone storytelling | Warns for *weak* scenes or no clear beginning, middle and ending, with Claude's reasons |
| Children's suitability | Fails when Claude raises a concern. Advisory: your own review is the real check |
| Metadata | Fails on calls to like, subscribe, comment or buy, franchise names, an empty title or over 60 hashtags · warns on over 15 hashtags or unapproved metadata |

Claude reviews the script, and the generated clip may differ from it. The audio check can't detect
garbled lines or the wrong character speaking, so listening is part of approval.

### Publishing workflow

```
Draft ──Submit for review──▶ Ready for review ──Approve (you confirm you watched it)──▶ Approved
                                    │                                                     │
                                  Reject ──▶ Rejected                    Schedule (time only) ──▶ Scheduled
                                                                                          │
                              Upload to YouTube (confirmation dialog) ◀──────────────────┘
                                    │                     │
                               Published            Failed (error kept; retry, reschedule or back to draft)
```

| Status | Meaning |
| --- | --- |
| Draft | Being edited. Any edit to a Short in a later status (except published/uploaded) sends it back here |
| Ready for review | Passed the automatic checks (render, approved metadata, no failing quality checks) |
| Approved | You watched it and approved it. Only now can it be scheduled or published |
| Scheduled | Has a planned publish time. If uploaded by the app, YouTube holds it private and publishes it then |
| Published | Live on YouTube (uploaded by the app, or marked published after a manual upload) |
| Failed | The upload was refused or broke; the reason is shown and nothing was published |
| Rejected | Won't be published; reopen it any time |

Approval is never implied: *Submit for review* and *Approve* are separate clicks, the server
re-checks the gates on approval, and the publish action requires an explicit `confirmed: true` from
the upload dialog. There is no cron job, queue worker or background task that uploads or publishes.

### Publishing queue (`/publishing`)

Approved, scheduled, failed and published Shorts, with counts per status.

- **Schedule** records a future time (in your local time zone). It doesn't upload anything.
- **Upload to YouTube** (shown when a channel is connected) opens a confirmation dialog: *Publish
  now* (public) or, for a Short scheduled at least 5 minutes ahead, *Upload now, publish at the
  scheduled time* (uploaded private with YouTube's `publishAt`; YouTube makes it public then). You
  tick an approval checkbox before the button enables. Uploaded Shorts are locked; **Check YouTube**
  reads the video status and marks a scheduled Short published once it is public; **Forget upload**
  only clears this app's record (delete the video in YouTube Studio).
- A failed upload sets the Short to **Failed** with the reason. If the connection dropped mid-upload,
  check YouTube Studio before retrying, since the video may already exist.
- **YouTube metadata** shows the title, the description with hashtags appended, tags (capped at
  YouTube's 500 characters), a settings checklist (made for kids, altered or synthetic content,
  visibility, playlist, captions, category), download links for the vertical `.mp4` and the `.srt`,
  and the equivalent YouTube Data API `videos.insert` body (`privacyStatus: private` plus `publishAt`
  for scheduled uploads, `selfDeclaredMadeForKids`, `containsSyntheticMedia`). *Made for kids* and
  *synthetic media* come from the linked idea, defaulting to yes.
- **Mark published** (optionally with the YouTube link) for Shorts you uploaded in YouTube Studio
  yourself. Published Shorts are locked until you undo this.

### YouTube channel connection (Settings)

OAuth 2.0 authorization-code flow with PKCE, run entirely on the server:

1. In [Google Cloud Console](https://console.cloud.google.com/), enable **YouTube Data API v3**,
   configure the OAuth consent screen (add yourself as a test user while it is in *Testing*), and
   create an OAuth client of type **Web application** with the authorized redirect URI
   `http://127.0.0.1:3000/api/youtube/callback` (use the origin you open the app on).
2. Put `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `YOUTUBE_TOKEN_KEY` in `.env.local` (see
   `.env.example`), restart, and click **Connect YouTube channel** in Settings.

Security notes:

- Scopes are limited to `youtube.upload` and `youtube.readonly`; a grant missing either is revoked
  and rejected.
- The client secret and tokens are only read in `server-only` modules
  (`src/server/providers/youtube.ts`, `src/server/youtube/`). The browser only ever sees the consent
  URL (client id, redirect URI, PKCE challenge, state) and the channel's public name.
- The `state` and PKCE verifier live in a 10-minute, httpOnly, `SameSite=Lax` cookie scoped to
  `/api/youtube`, compared in constant time on the callback.
- Refresh and access tokens are stored AES-256-GCM encrypted with `YOUTUBE_TOKEN_KEY` in
  `youtube_connections`. **Disconnect** revokes the grant at Google and deletes the row.
- The app still has no login of its own: keep it on localhost.

Google's limits to know about: an upload costs about 1,600 of the default 10,000 daily quota units,
and API projects that haven't passed Google's API compliance audit have their uploads locked to
**private**. The app tells you when YouTube kept a "publish now" upload private, so you can make it
public in YouTube Studio. Captions and playlists are still added in YouTube Studio.

### TikTok account connection (Settings) and posting

Approved videos and Shorts can also be posted to one connected TikTok account with TikTok's
Content Posting API (Direct Post). TikTok status is tracked separately from YouTube (`tiktok_posts`),
so the same item can be on both.

1. At [developers.tiktok.com](https://developers.tiktok.com/), create an app, add **Login Kit** and the
   **Content Posting API** with **Direct Post** turned on, and request `user.info.basic` and
   `video.publish`.
2. Register `https://<your origin>/api/tiktok/callback` as a redirect URI. TikTok accepts **https
   only**, so open the app through an https tunnel (for example `cloudflared tunnel --url
   http://127.0.0.1:3000`) and use that origin, or set `TIKTOK_REDIRECT_URI`.
3. Put `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` and `TIKTOK_TOKEN_KEY` in `.env.local`, restart,
   and click **Connect TikTok account** in Settings.

**Post to TikTok** on the Publishing page follows TikTok's required posting UX: it reads the
account's current options each time it opens, shows the account name and a preview, lets you edit
the caption, has no preselected visibility, leaves comment/duet/stitch off until you tick them (and
greys out what the account disabled), offers commercial-content disclosure (*Your brand* /
*Branded content*), and shows TikTok's consent text before **Post**. The *AI-generated* label
defaults to the idea's `containsSyntheticMedia`. Posting is asynchronous: **Check TikTok** reads the
status and records the public link once TikTok has published and moderated it.

TikTok's limits to know about: until TikTok audits the app, posts can only be **Only me** and the
TikTok account must be private (and at most 5 accounts can post per day). Videos sent through the
API can be up to 10 minutes. Access tokens last 2 hours and are refreshed automatically; the
authorization itself lasts 180 days, after which you reconnect (Settings warns two weeks ahead).
Tokens are AES-256-GCM encrypted with `TIKTOK_TOKEN_KEY` in `tiktok_connections`.

Monetization is not something the API controls: TikTok's Creator Rewards Program is joined in the
TikTok app once the account qualifies (18+, 10,000 followers, 100,000 views in the last 30 days, an
eligible country), and it only pays for original videos **longer than one minute**. The post dialog
says whether an item is long enough. TikTok has no "made for kids" setting and requires users to be 13+.

### Analytics (`/analytics`)

One row per Short with the latest snapshot of views, average view duration, viewed vs swiped away,
audience retention (average % viewed), likes, subscribers gained and traffic sources. Numbers are
entered by hand from YouTube Studio (*Add numbers*) as dated snapshots, and earlier snapshots are kept
as history. Empty cells say why they're empty (*not published* or *not entered*), so nothing shows as
zero unless you typed zero.

The page also lists where each metric is in YouTube Studio and whether the YouTube Analytics API
offers it, for a later automatic import. All of them are in the API except *viewed vs swiped away*,
which is only in Studio.

### FFmpeg setup

FFmpeg is free and runs locally; no paid service is involved.

```powershell
winget install Gyan.FFmpeg      # or download a build from https://ffmpeg.org/download.html
```

Restart the terminal and `npm run dev`. If `ffmpeg` and `ffprobe` aren't on `PATH`, set their full
paths in `.env.local`:

```dotenv
FFMPEG_PATH=C:/tools/ffmpeg/bin/ffmpeg.exe
FFPROBE_PATH=C:/tools/ffmpeg/bin/ffprobe.exe
```

Settings and the Shorts Studio show whether FFmpeg was found. Without it you can still import,
analyse, edit captions and metadata and use the live preview, but you can't render, measure or approve.

FFmpeg is called with an argument list (no shell). Burned-in captions and the hook go into an ASS
subtitle file in a temporary folder. The output is always a new file under `shorts/`, and the renderer
refuses to write to the source path.

### Shorts data

| Table | Contents |
| --- | --- |
| `shorts` | One per scene (unique): scene, plan, story and source-asset references plus a snapshot, status, metadata, hook, publish order and reason, captions, video settings, Claude analysis, source and output measurements, render file and key, review notes, schedule, publish date and YouTube link |
| `short_generations` | Every Claude call for Shorts (analysis or publishing order): model, tokens, duration, error |
| `short_metrics` | Dated performance snapshots entered by hand |

Deleting a Short removes its analysis log and metrics but no files. Deleting a scene, plan, story or
asset keeps the Short.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Dev server, bound to 127.0.0.1 |
| `npm run build` / `start` | Production build / serve |
| `npm run typecheck` / `lint` | TypeScript and ESLint |
| `npm test` / `test:watch` | Vitest unit tests (no database or API key needed) |
| `npm run db:up` / `db:down` | Start / stop the Postgres container |
| `npm run db:generate` | Create a migration after editing `src/db/schema.ts` |
| `npm run db:migrate` | Apply pending migrations |
| `npm run db:studio` | Browse the database in Drizzle Studio |
| `npm run db:psql` | Open a `psql` shell inside the container |

## Layout

```
src/
  app/                   routes: / (dashboard), /ideas, /settings, placeholder modules,
                         error.tsx and not-found.tsx
  components/            app sidebar, page header, module placeholder
  components/ui/         shadcn/ui components
  components/ideas/      idea dialogs, filter bar, row actions, badges, sample-data button
  components/stories/    story brief form, workspace, editor, approval, history, usage
  components/production/ plan and scene UI, generation panel, job list, asset cards, import dialog
  components/characters/ character form and actions
  components/shorts/     Shorts workbench (previews, framing, captions), metadata and review,
                         import, publishing queue and metrics forms
  db/                    Drizzle schema and client
  lib/ideas.ts           shared enums, labels, Zod validation, filter parsing
  lib/stories.ts         story enums, brief and story-content Zod schemas, editor helpers
  lib/ai-usage.ts        token usage totals and cost estimates
  lib/production.ts      production enums, scene status, progress, costs, prompts, safety checks
  lib/higgsfield.ts      documented Higgsfield models and request bodies
  lib/generation-jobs.ts provider status → job update (completion, failure, timeout)
  lib/shorts.ts          Shorts statuses, captions, metadata, YouTube body, Claude schemas, metrics
  lib/short-video.ts     9:16 framing, FFmpeg arguments, ASS captions, ffprobe/loudness parsing
  lib/short-qc.ts        Shorts quality control and approval rules
  lib/navigation.ts      module registry (sidebar + placeholder pages)
  lib/sample-ideas.ts    demo data
  server/actions/        server actions (mutations)
  server/queries/        read queries
  server/ai/             Claude client, story generation and prompt, Shorts prompts (server-only)
  server/providers/      Higgsfield API client (server-only)
  server/production/     job submission, polling, asset records, scene status sync
  server/media/          local media storage, FFmpeg runner
  test/                  test fixtures
drizzle/                 generated SQL migrations (commit these)
```

## Notes and limitations

- **No authentication.** Keep the app on localhost until auth is added to every server action.
- **Single user.** There are no accounts or workspaces yet.
- **Error handling.** If Postgres is not running, data pages show an error with a retry button. Placeholder pages keep working. Mutations report a "could not reach the database" toast.
- **Validation.** Done with Zod on the server (title length, URL format, enum values), plus native browser checks in the form.
- **Originality review** of ideas is a manual status. Stories get Claude's self-review checklist,
  which is advisory. There is no automated similarity check against existing content.
- **Tests** cover validation, prompt building, cost estimates, error mapping and the generation
  flow with a mocked Claude client; scene status, progress, costs, safety checks, story import,
  Higgsfield request bodies, the Higgsfield client (auth, idempotent retries, errors, uploads,
  estimates) with a fake `fetch`, job status interpretation and media storage; and for Shorts:
  caption building, parsing and SRT, metadata checks, the YouTube upload body, publishing order,
  9:16 framing, the FFmpeg command and subtitle file, ffprobe and loudness parsing, quality control
  and the Claude prompts. They never call a real API or run FFmpeg.
- **Higgsfield polling** only runs while a plan or scene page is open. Close the tab and jobs
  finish on Higgsfield's side; reopen the page (or press *Check now*) to collect them within the
  7-day retention window.
- **No long-form episode assembly yet.** Scenes are published as separate Shorts for now; combining
  them into one episode is a later milestone.
- **No audio mixing.** Music and sound effects are suggestions; add them in an editor or YouTube
  Studio. Narration suggestions need a new recording or clip.
- **Rendering runs inside a server action** and takes roughly as long as the clip on a typical PC.
- **Caption timing is estimated** from the script, not transcribed from the audio.
- **Long requests.** Generation runs inside a server action and can take a few minutes. That's
  fine locally; a serverless host would need a longer function timeout.
- **Dark theme only.** The app forces dark mode, and the light tokens in `globals.css` are shadcn defaults.
