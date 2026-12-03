"use client";

import {
  KeyRoundIcon,
  Loader2Icon,
  PencilIcon,
  RefreshCwIcon,
  SaveIcon,
  SparklesIcon,
  TriangleAlertIcon,
  Undo2Icon,
  WandSparklesIcon,
} from "lucide-react";
import { useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";

import { ManualStoryEditor } from "@/components/stories/manual-story-editor";
import { StoryEditor } from "@/components/stories/story-editor";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { contentToManual, emptyManualStory, type ManualStory, type ManualStoryDraft } from "@/lib/manual-story";
import { formatDuration, type StoryContent, type StorySource } from "@/lib/stories";
import type { CharacterOption } from "@/server/queries/production";
import { generateStory, saveStoryEdits } from "@/server/actions/stories";

type Props = {
  storyId: string;
  content: StoryContent | null;
  latestRevision: number | null;
  targetDurationSeconds: number;
  /** The model that writes stories (OpenAI). */
  writer: { configured: boolean; model: string };
  /** Library characters; their looks can be picked per scene. */
  library: CharacterOption[];
  /** Who wrote the current content (null before there is any). */
  source: StorySource | null;
  /** The manual editor's autosaved draft. */
  manualDraft: ManualStoryDraft | null;
  /** Brief fields the manual editor starts from; characters are the names listed in the brief. */
  brief: { title: string; learningObjective: string; characters: string[] };
};

const NETWORK_ERROR =
  "Lost contact with the server. If a revision appears in the history, the request still finished.";

export function StoryWorkspace({
  storyId,
  content,
  latestRevision,
  targetDurationSeconds,
  writer,
  library,
  source,
  manualDraft,
  brief,
}: Props) {
  const [draft, setDraft] = useState(content);
  const [version, setVersion] = useState(0);
  // Reset the editor whenever the server has a new revision; adjusting state during render
  // avoids an extra effect pass.
  const [syncedRevision, setSyncedRevision] = useState(latestRevision);
  if (latestRevision !== syncedRevision) {
    setSyncedRevision(latestRevision);
    setDraft(content);
    setVersion((v) => v + 1);
  }

  // The manual editor: what it starts from, and the draft it left behind (the server prop is only
  // refreshed on a full reload, since autosave doesn't revalidate).
  const [manual, setManual] = useState<{ key: number; initial: ManualStory } | null>(null);
  const [localDraft, setLocalDraft] = useState<ManualStoryDraft | null | undefined>(undefined);
  const manualDraftNow = localDraft === undefined ? manualDraft : localDraft;
  // Asking before GPT replaces a hand-written story; holds whether it was "revise with notes".
  const [confirmGenerate, setConfirmGenerate] = useState<boolean | null>(null);

  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [generating, startGenerating] = useTransition();
  const [saving, startSaving] = useTransition();

  const dirty = useMemo(
    () => draft !== null && content !== null && JSON.stringify(draft) !== JSON.stringify(content),
    [draft, content],
  );

  useEffect(() => {
    if (!dirty && !generating) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, generating]);

  function openManual() {
    setManual((m) => ({
      key: (m?.key ?? 0) + 1,
      initial: content ? contentToManual(content) : emptyManualStory(brief),
    }));
  }

  function requestGenerate(revise: boolean) {
    if (source === "manual" && content) setConfirmGenerate(revise);
    else generate(revise);
  }

  function generate(revise: boolean) {
    setError(null);
    startGenerating(async () => {
      try {
        const result = await generateStory(storyId, revise ? notes : "");
        if (result.ok) {
          toast.success(result.message);
          setNotes("");
        } else {
          setError(result.message);
          toast.error("Story generation failed");
        }
      } catch {
        setError(NETWORK_ERROR);
      }
    });
  }

  function save() {
    if (!draft) return;
    startSaving(async () => {
      try {
        const result = await saveStoryEdits(storyId, JSON.stringify(draft));
        if (result.ok) toast.success(result.message);
        else toast.error(result.message);
      } catch {
        toast.error("Could not save. Your edits are still here; try again.");
      }
    });
  }

  function discard() {
    setDraft(content);
    setVersion((v) => v + 1);
  }

  const busy = generating || saving;

  if (manual) {
    return (
      <ManualStoryEditor
        key={manual.key}
        storyId={storyId}
        initial={manual.initial}
        draft={manualDraftNow}
        targetDurationSeconds={targetDurationSeconds}
        briefCharacters={brief.characters}
        writerConfigured={writer.configured}
        onClose={(left) => {
          setLocalDraft(left);
          setManual(null);
        }}
      />
    );
  }

  const draftNote = manualDraftNow?.savedAt
    ? `Manual draft autosaved ${dateTimeFormat.format(new Date(manualDraftNow.savedAt))}`
    : null;

  return (
    <div className="grid min-w-0 gap-6">
      {!writer.configured && <NotConfiguredCard />}
      {generating && <GeneratingCard model={writer.model} revising={!!content} />}
      {error && !generating && (
        <Card className="border-destructive/50">
          <CardContent className="flex flex-wrap items-start gap-3">
            <TriangleAlertIcon className="mt-0.5 size-5 shrink-0 text-destructive" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">Generation did not complete</p>
              <p className="text-sm text-muted-foreground">{error}</p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setError(null)}>
              Dismiss
            </Button>
          </CardContent>
        </Card>
      )}

      {!draft ? (
        !generating && (
          <Card className="border-dashed">
            <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
              <div className="flex size-12 items-center justify-center rounded-full bg-primary/10">
                <SparklesIcon className="size-5 text-primary" />
              </div>
              <p className="font-medium">No story yet</p>
              <p className="max-w-md text-sm text-muted-foreground">
                Let GPT write the premise, story arc, narration, a scene-by-scene storyboard with
                visual prompts, sound and music cues, and a review checklist from this brief (one to
                three minutes), or add your own: paste a storyboard or fill in acts and shots by hand.
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button onClick={() => generate(false)} disabled={!writer.configured || busy}>
                  <WandSparklesIcon />
                  Generate story
                </Button>
                <Button variant="outline" onClick={openManual} disabled={busy}>
                  <PencilIcon />
                  {manualDraftNow ? "Continue manual draft" : "Add story manually"}
                </Button>
              </div>
              {draftNote && <p className="text-xs text-muted-foreground">{draftNote}</p>}
            </CardContent>
          </Card>
        )
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium">{source === "manual" ? "Written by hand" : "Written by GPT"}</p>
                <p className="text-sm text-muted-foreground">
                  {draft.acts?.length ? `${draft.acts.length} ${draft.acts.length === 1 ? "act" : "acts"} · ` : ""}
                  {draft.scenes.length} {draft.scenes.length === 1 ? "scene" : "scenes"} ·{" "}
                  {formatDuration(draft.estimatedDurationSeconds)}
                  {draftNote && ` · ${draftNote.toLowerCase()}`}
                </p>
              </div>
              <Button
                variant="outline"
                onClick={openManual}
                disabled={busy || dirty}
                title={dirty ? "Save or discard your edits first" : undefined}
              >
                <PencilIcon />
                {draftNote ? "Continue editing" : "Edit story"}
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Revise with GPT</CardTitle>
              <CardDescription>
                Describe what to change, or write a completely new version. Each result is saved as a
                new revision; nothing is overwritten.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              <Textarea
                aria-label="Revision notes"
                rows={2}
                maxLength={4000}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Make the ending funnier and add a counting song in scene 3"
                disabled={busy}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  onClick={() => requestGenerate(true)}
                  disabled={!writer.configured || busy || dirty || !notes.trim()}
                >
                  <WandSparklesIcon />
                  Revise with notes
                </Button>
                <Button variant="outline" onClick={() => requestGenerate(false)} disabled={!writer.configured || busy || dirty}>
                  {source === "manual" ? <WandSparklesIcon /> : <RefreshCwIcon />}
                  {source === "manual" ? "Generate story" : "Write a new version"}
                </Button>
                {dirty && (
                  <span className="text-xs text-muted-foreground">Save or discard your edits first.</span>
                )}
              </div>
            </CardContent>
          </Card>

          <StoryEditor
            value={draft}
            onChange={setDraft}
            version={version}
            targetDurationSeconds={targetDurationSeconds}
            library={library}
            source={source}
            disabled={busy}
          />

          {dirty && (
            <div className="sticky bottom-4 z-30 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/40 bg-card/95 px-4 py-3 shadow-lg backdrop-blur">
              <p className="text-sm">
                Unsaved edits
                <span className="text-muted-foreground"> · saving creates revision {(latestRevision ?? 0) + 1}</span>
              </p>
              <div className="flex gap-2">
                <Button variant="ghost" onClick={discard} disabled={saving}>
                  <Undo2Icon />
                  Discard
                </Button>
                <Button onClick={save} disabled={saving}>
                  {saving ? <Loader2Icon className="animate-spin" /> : <SaveIcon />}
                  {saving ? "Saving…" : "Save revision"}
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      <AlertDialog open={confirmGenerate !== null} onOpenChange={(open) => !open && setConfirmGenerate(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace your manual story?</AlertDialogTitle>
            <AlertDialogDescription>
              This will replace your manual story. GPT writes a new version
              {confirmGenerate ? " from your notes" : " from the brief"}; the hand-written version stays in the
              revision history and can be restored.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep my story</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const revise = confirmGenerate ?? false;
                setConfirmGenerate(null);
                generate(revise);
              }}
            >
              <WandSparklesIcon />
              {confirmGenerate ? "Revise with GPT" : "Generate story"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

const dateTimeFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

function GeneratingCard({ model, revising }: { model: string; revising: boolean }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <Card className="border-primary/40" role="status" aria-live="polite">
      <CardContent className="flex items-center gap-4">
        <Loader2Icon className="size-6 shrink-0 animate-spin text-primary" />
        <div className="min-w-0">
          <p className="font-medium">{revising ? "GPT is writing a new revision…" : "GPT is writing your story…"}</p>
          <p className="text-sm text-muted-foreground">
            {model} · {seconds}s elapsed. This usually takes one to three minutes. Keep this tab
            open.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function NotConfiguredCard() {
  return (
    <Card className="border-amber-500/40">
      <CardContent className="flex items-start gap-3">
        <KeyRoundIcon className="mt-0.5 size-5 shrink-0 text-amber-400" />
        <div className="grid gap-1 text-sm">
          <p className="font-medium">OpenAI API key not configured</p>
          <p className="text-muted-foreground">
            You can write and save the brief, but generating needs an API key. Add{" "}
            <code className="rounded bg-muted px-1">OPENAI_API_KEY=…</code> to{" "}
            <code className="rounded bg-muted px-1">.env.local</code> and restart{" "}
            <code className="rounded bg-muted px-1">npm run dev</code>. See the README for details.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
