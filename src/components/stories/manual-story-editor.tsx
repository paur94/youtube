"use client";

import {
  CheckIcon,
  ClipboardPasteIcon,
  CloudOffIcon,
  ListTreeIcon,
  Loader2Icon,
  SaveIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { ManualStoryForm } from "@/components/stories/manual-story-form";
import { StoryboardPaste } from "@/components/stories/storyboard-paste";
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
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  manualStoryDraftSchema,
  recalcActs,
  saveProblem,
  storyboardToActs,
  type ManualStory,
  type ManualStoryDraft,
  type ManualTab,
  type ParsedStoryboard,
} from "@/lib/manual-story";
import { cn } from "@/lib/utils";
import {
  discardManualStoryDraft,
  fillStoryGaps,
  saveManualStory,
  saveManualStoryDraft,
} from "@/server/actions/stories";

const AUTOSAVE_MS = 1200;
const timeFormat = new Intl.DateTimeFormat("en", { timeStyle: "short" });

type Props = {
  storyId: string;
  /** What the editor starts from without a draft: the saved story, or an empty one. */
  initial: ManualStory;
  /** The autosaved draft, if any (server copy; a newer local backup wins). */
  draft: ManualStoryDraft | null;
  targetDurationSeconds: number;
  briefCharacters: string[];
  writerConfigured: boolean;
  /** Called with the draft left behind (null when saved or discarded). */
  onClose: (draft: ManualStoryDraft | null) => void;
};

// A local copy written on every change and on page hide, so even edits made in the last second
// before the tab closes survive. The server draft is the main copy.
const localKey = (storyId: string) => `kids-studio:manual-story-draft:${storyId}`;

function readLocalDraft(storyId: string) {
  try {
    const raw = window.localStorage.getItem(localKey(storyId));
    if (!raw) return null;
    const parsed = manualStoryDraftSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function writeLocalDraft(storyId: string, draft: ManualStoryDraft | null) {
  try {
    if (draft) window.localStorage.setItem(localKey(storyId), JSON.stringify(draft));
    else window.localStorage.removeItem(localKey(storyId));
  } catch {
    // Storage full or disabled: the server draft still applies.
  }
}

function startingDraft(storyId: string, draft: ManualStoryDraft | null, initial: ManualStory): ManualStoryDraft {
  const local = readLocalDraft(storyId);
  const newest = local && (!draft || local.savedAt > draft.savedAt) ? local : draft;
  if (newest) return newest;
  const hasShots = initial.acts.some((act) => act.scenes.some((scene) => scene.description.trim()));
  return { tab: hasShots ? "form" : "paste", pasteText: "", preview: null, story: initial, savedAt: "" };
}

export function ManualStoryEditor({
  storyId,
  initial,
  draft,
  targetDurationSeconds,
  briefCharacters,
  writerConfigured,
  onClose,
}: Props) {
  const [start] = useState(() => startingDraft(storyId, draft, initial));
  const [tab, setTab] = useState<ManualTab>(start.tab);
  const [pasteText, setPasteText] = useState(start.pasteText);
  const [preview, setPreview] = useState<ParsedStoryboard | null>(start.preview);
  const [story, setStory] = useState<ManualStory>(start.story);
  // Remounts blur-committed inputs when the story is replaced wholesale (import, discard).
  const [version, setVersion] = useState(0);

  const snapshot = useMemo(() => JSON.stringify({ tab, pasteText, preview, story }), [tab, pasteText, preview, story]);
  const [savedSnapshot, setSavedSnapshot] = useState(() =>
    start.savedAt ? JSON.stringify({ tab: start.tab, pasteText: start.pasteText, preview: start.preview, story: start.story }) : snapshot,
  );
  const [savedAt, setSavedAt] = useState(start.savedAt);
  const [autosave, setAutosave] = useState<"idle" | "saving" | "error">("idle");
  const unsaved = snapshot !== savedSnapshot;

  const [saving, startSaving] = useTransition();
  const [filling, startFilling] = useTransition();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const done = useRef(false);

  const toDraft = useCallback((snap: string, at: string): ManualStoryDraft => ({ ...JSON.parse(snap), savedAt: at }), []);

  const flush = useCallback(
    async (snap: string) => {
      if (done.current) return;
      const at = new Date().toISOString();
      setAutosave("saving");
      try {
        const result = await saveManualStoryDraft(storyId, JSON.stringify(toDraft(snap, at)));
        if (done.current) return;
        if (result.ok) {
          setSavedSnapshot(snap);
          setSavedAt(at);
          setAutosave("idle");
        } else {
          setAutosave("error");
        }
      } catch {
        if (!done.current) setAutosave("error");
      }
    },
    [storyId, toDraft],
  );

  // Debounced autosave to the server, plus an immediate local backup.
  useEffect(() => {
    if (!unsaved) return;
    writeLocalDraft(storyId, toDraft(snapshot, new Date().toISOString()));
    const timer = setTimeout(() => void flush(snapshot), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [snapshot, unsaved, storyId, flush, toDraft]);

  // Leaving the page: warn while the server copy is behind, and try one last save.
  const latest = useRef({ snapshot, unsaved });
  useEffect(() => {
    latest.current = { snapshot, unsaved };
  }, [snapshot, unsaved]);
  useEffect(() => {
    done.current = false; // Strict Mode remounts after a simulated unmount.
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (latest.current.unsaved && !done.current) event.preventDefault();
    };
    const pageHide = () => {
      if (latest.current.unsaved && !done.current) void flush(latest.current.snapshot);
    };
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("pagehide", pageHide);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("pagehide", pageHide);
      // Unmounted without Close/Save (e.g. a link to another page): send the last edits.
      if (latest.current.unsaved && !done.current) {
        done.current = true;
        const last = toDraft(latest.current.snapshot, new Date().toISOString());
        void saveManualStoryDraft(storyId, JSON.stringify(last)).catch(() => undefined);
      }
    };
  }, [flush, storyId, toDraft]);

  function close() {
    done.current = true;
    const current = toDraft(snapshot, unsaved ? new Date().toISOString() : savedAt);
    // Fire and forget: the local backup already has these edits if this doesn't land.
    if (unsaved) void saveManualStoryDraft(storyId, JSON.stringify(current)).catch(() => undefined);
    onClose(current);
  }

  function importStoryboard(parsed: ParsedStoryboard) {
    setStory((s) => ({ ...s, acts: recalcActs(storyboardToActs(parsed)) }));
    setVersion((v) => v + 1);
    setTab("form");
    toast.success("Imported into the form. Refine it there, then save.");
  }

  function save() {
    const problem = saveProblem(story);
    if (problem) {
      toast.error(problem);
      setTab("form");
      return;
    }
    startSaving(async () => {
      try {
        const result = await saveManualStory(storyId, JSON.stringify(story));
        if (!result.ok) {
          toast.error(result.message);
          return;
        }
        done.current = true;
        writeLocalDraft(storyId, null);
        toast.success(result.message);
        onClose(null);
      } catch {
        toast.error("Could not save. Your story is still here and autosaved as a draft; try again.");
      }
    });
  }

  function discard() {
    done.current = true;
    writeLocalDraft(storyId, null);
    void discardManualStoryDraft(storyId).catch(() => undefined);
    onClose(null);
  }

  function fillGaps() {
    startFilling(async () => {
      try {
        const result = await fillStoryGaps(storyId, JSON.stringify(story));
        if (!result.ok) {
          toast.error(result.message);
          return;
        }
        const { gaps } = result;
        // Re-check against the latest text: anything typed while GPT was writing wins.
        setStory((s) => {
          const next = { ...s };
          for (const field of ["premise", "learningOutcome", "beginning", "middle", "ending"] as const) {
            const value = gaps[field];
            if (value && !next[field].trim()) next[field] = value;
          }
          if (gaps.reviewChecklist && next.reviewChecklist.length === 0) next.reviewChecklist = gaps.reviewChecklist;
          return next;
        });
        toast.success(result.message);
      } catch {
        toast.error("Lost contact with the server. Try again.");
      }
    });
  }

  const shotCount = story.acts.reduce((n, act) => n + act.scenes.length, 0);
  const writtenShots = story.acts.reduce((n, act) => n + act.scenes.filter((s) => s.description.trim()).length, 0);
  const busy = saving || filling;

  return (
    <div className="grid min-w-0 gap-4">
      <Card className="sticky top-2 z-30 gap-3 border-primary/40 bg-card/95 py-4 backdrop-blur">
        <CardHeader className="px-4">
          <CardTitle>Write the story</CardTitle>
          <CardDescription className="flex flex-wrap items-center gap-x-1.5">
            <AutosaveStatus state={autosave} unsaved={unsaved} savedAt={savedAt} />
          </CardDescription>
          <CardAction className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDiscard(true)} disabled={busy}>
              <Trash2Icon />
              Discard draft
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={close} disabled={busy}>
              <XIcon />
              Close
            </Button>
            <Button type="button" size="sm" onClick={save} disabled={busy || shotCount === 0}>
              {saving ? <Loader2Icon className="animate-spin" /> : <SaveIcon />}
              {saving ? "Saving…" : "Save story"}
            </Button>
          </CardAction>
        </CardHeader>
        <div role="tablist" aria-label="How to add the story" className="mx-4 flex w-fit rounded-lg border bg-background/60 p-0.5">
          {(
            [
              ["paste", "Paste storyboard", ClipboardPasteIcon],
              ["form", "Form", ListTreeIcon],
            ] as const
          ).map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              role="tab"
              id={`manual-tab-${value}`}
              aria-selected={tab === value}
              aria-controls={`manual-panel-${value}`}
              onClick={() => setTab(value)}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-3 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground",
                tab === value && "bg-primary/15 font-medium text-primary hover:text-primary",
              )}
            >
              <Icon className="size-4" />
              {label}
              {value === "form" && writtenShots > 0 && <span className="text-xs opacity-70">· {writtenShots}</span>}
            </button>
          ))}
        </div>
      </Card>

      <fieldset disabled={saving} className="min-w-0 disabled:opacity-60">
        <div role="tabpanel" id={`manual-panel-${tab}`} aria-labelledby={`manual-tab-${tab}`} key={`${tab}-${version}`}>
          {tab === "paste" ? (
            <Card className="px-4">
              <StoryboardPaste
                text={pasteText}
                onText={setPasteText}
                styleBlock={story.styleBlock}
                onStyleBlock={(styleBlock) => setStory((s) => ({ ...s, styleBlock }))}
                preview={preview}
                onPreview={setPreview}
                targetDurationSeconds={targetDurationSeconds}
                formShotCount={writtenShots}
                onUse={importStoryboard}
              />
            </Card>
          ) : (
            <ManualStoryForm
              story={story}
              onChange={setStory}
              targetDurationSeconds={targetDurationSeconds}
              briefCharacters={briefCharacters}
              writerConfigured={writerConfigured}
              filling={filling}
              onFillGaps={fillGaps}
            />
          )}
        </div>
      </fieldset>

      <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this draft?</AlertDialogTitle>
            <AlertDialogDescription>
              Everything typed or pasted since the last save is thrown away. The saved story (if any) and its
              revisions stay as they are.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={discard}>
              Discard draft
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function AutosaveStatus({ state, unsaved, savedAt }: { state: "idle" | "saving" | "error"; unsaved: boolean; savedAt: string }) {
  if (state === "error") {
    return (
      <span className="flex items-center gap-1 text-amber-300">
        <CloudOffIcon className="size-3.5" />
        Autosave failed; kept in this browser and retrying on the next change
      </span>
    );
  }
  if (state === "saving" || unsaved) {
    return (
      <span className="flex items-center gap-1">
        <Loader2Icon className="size-3.5 animate-spin" />
        Saving draft…
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1">
      <CheckIcon className="size-3.5 text-emerald-400" />
      {savedAt ? `Draft autosaved at ${timeFormat.format(new Date(savedAt))}` : "Drafts autosave as you type"}
      <span className="text-muted-foreground/70">· no GPT is used unless you ask it to fill gaps</span>
    </span>
  );
}
