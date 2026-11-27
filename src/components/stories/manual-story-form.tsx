"use client";

import {
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  GripVerticalIcon,
  Loader2Icon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  WandSparklesIcon,
} from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { Field } from "@/components/form-fields";
import { ListInput, TimeInput, WarningList } from "@/components/stories/manual-inputs";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  actRange,
  checkManualStory,
  DEFAULT_SHOT_SECONDS,
  emptyGaps,
  formatRange,
  formatTimecode,
  newAct,
  newId,
  newScene,
  recalcActs,
  timelineLength,
  type ManualAct,
  type ManualScene,
  type ManualStory,
} from "@/lib/manual-story";
import { REVIEW_CHECK_LABELS, REVIEW_CHECKS, type ReviewCheck } from "@/lib/stories";
import { cn } from "@/lib/utils";

type Props = {
  story: ManualStory;
  onChange: (next: ManualStory) => void;
  targetDurationSeconds: number;
  /** Character names from the brief, offered as toggles on every scene. */
  briefCharacters: string[];
  writerConfigured: boolean;
  filling: boolean;
  onFillGaps: () => void;
};

type Drag = { kind: "act" | "scene"; id: string } | null;

const nameKey = (name: string) => name.trim().toLowerCase();

export function ManualStoryForm({
  story,
  onChange,
  targetDurationSeconds,
  briefCharacters,
  writerConfigured,
  filling,
  onFillGaps,
}: Props) {
  const id = useId();
  const [drag, setDrag] = useState<Drag>(null);
  const [over, setOver] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const set = <K extends keyof ManualStory>(key: K, value: ManualStory[K]) => onChange({ ...story, [key]: value });
  const setActs = (acts: ManualAct[]) => onChange({ ...story, acts: recalcActs(acts) });

  const warnings = useMemo(() => checkManualStory(story, targetDurationSeconds), [story, targetDurationSeconds]);
  const shotCount = story.acts.reduce((n, act) => n + act.scenes.length, 0);
  const total = timelineLength(story.acts.map((act) => ({ shots: act.scenes })));
  const gaps = emptyGaps(story);
  const gapCount = gaps.fields.length + (gaps.checklist ? 1 : 0);

  // ----- structure edits -----

  function withUndo(message: string) {
    const before = story;
    toast(message, { action: { label: "Undo", onClick: () => onChange(before) } });
  }

  function updateScene(sceneId: string, patch: Partial<ManualScene>) {
    setActs(
      story.acts.map((act) => ({
        ...act,
        scenes: act.scenes.map((scene) => (scene.id === sceneId ? { ...scene, ...patch } : scene)),
      })),
    );
  }

  function addScene(actId: string) {
    setActs(
      story.acts.map((act) => {
        if (act.id !== actId) return act;
        const last = act.scenes.at(-1);
        const scene = newScene({ characters: last?.characters ?? [], musicCue: last?.musicCue ?? "" });
        // Same length as the shot before it; recalc moves it to the right start.
        if (last && last.end > last.start) scene.end = last.end - last.start;
        return { ...act, scenes: [...act.scenes, scene] };
      }),
    );
  }

  function duplicateScene(sceneId: string) {
    setActs(
      story.acts.map((act) => ({
        ...act,
        scenes: act.scenes.flatMap((scene) =>
          scene.id === sceneId ? [scene, { ...scene, id: newId(), autoNumber: true, autoTiming: true, carry: undefined }] : [scene],
        ),
      })),
    );
  }

  function removeScene(sceneId: string) {
    withUndo("Shot deleted");
    setActs(story.acts.map((act) => ({ ...act, scenes: act.scenes.filter((s) => s.id !== sceneId) })));
  }

  function duplicateAct(actId: string) {
    setActs(
      story.acts.flatMap((act) =>
        act.id === actId
          ? [
              act,
              {
                id: newId(),
                title: act.title ? `${act.title} (copy)` : "",
                scenes: act.scenes.map((s) => ({ ...s, id: newId(), autoNumber: true, autoTiming: true, carry: undefined })),
              },
            ]
          : [act],
      ),
    );
  }

  function removeAct(actId: string) {
    withUndo("Act deleted");
    setActs(story.acts.filter((act) => act.id !== actId));
  }

  function moveAct(actId: string, targetId: string) {
    const from = story.acts.findIndex((a) => a.id === actId);
    const to = story.acts.findIndex((a) => a.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...story.acts];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setActs(next);
  }

  /** Dropping on a scene takes its place (after it when moving down, before it when moving up). */
  function moveScene(sceneId: string, targetActId: string, targetSceneId: string | null) {
    const scene = story.acts.flatMap((a) => a.scenes).find((s) => s.id === sceneId);
    const toAct = story.acts.findIndex((a) => a.id === targetActId);
    if (!scene || toAct < 0 || sceneId === targetSceneId) return;
    const toIndex = targetSceneId ? story.acts[toAct].scenes.findIndex((s) => s.id === targetSceneId) : story.acts[toAct].scenes.length;
    const next = story.acts.map((a) => ({ ...a, scenes: a.scenes.filter((s) => s.id !== sceneId) }));
    next[toAct].scenes.splice(toIndex, 0, scene);
    setActs(next);
  }

  /** Keyboard alternative to dragging: arrows move one step, crossing into the next act at the ends. */
  function nudgeScene(sceneId: string, direction: -1 | 1) {
    const a = story.acts.findIndex((act) => act.scenes.some((s) => s.id === sceneId));
    const i = story.acts[a].scenes.findIndex((s) => s.id === sceneId);
    const within = direction === -1 ? i > 0 : i < story.acts[a].scenes.length - 1;
    if (!within && !story.acts[a + direction]) return;
    const next = story.acts.map((act) => ({ ...act, scenes: [...act.scenes] }));
    const [scene] = next[a].scenes.splice(i, 1);
    if (within) next[a].scenes.splice(i + direction, 0, scene);
    else if (direction === -1) next[a - 1].scenes.push(scene);
    else next[a + 1].scenes.unshift(scene);
    setActs(next);
  }

  function nudgeAct(actId: string, direction: -1 | 1) {
    const from = story.acts.findIndex((a) => a.id === actId);
    const target = story.acts[from + direction];
    if (target) moveAct(actId, target.id);
  }

  const dragProps = (kind: "act" | "scene", itemId: string, preview: React.RefObject<HTMLElement | null>) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.stopPropagation();
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", itemId);
      if (preview.current) e.dataTransfer.setDragImage(preview.current, 16, 16);
      setDrag({ kind, id: itemId });
    },
    onDragEnd: () => {
      setDrag(null);
      setOver(null);
    },
  });

  function dropZone(accepts: boolean, targetId: string, onDrop: () => void) {
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!accepts) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
        if (over !== targetId) setOver(targetId);
      },
      onDrop: (e: React.DragEvent) => {
        if (!accepts) return;
        e.preventDefault();
        e.stopPropagation();
        onDrop();
        setDrag(null);
        setOver(null);
      },
    };
  }

  // ----- checklist -----

  function setCheck(check: ReviewCheck, status: "pass" | "concern" | null, note?: string) {
    const existing = story.reviewChecklist.find((c) => c.check === check);
    const rest = story.reviewChecklist.filter((c) => c.check !== check);
    const next = status ? [...rest, { check, status, note: note ?? existing?.note ?? "" }] : rest;
    set(
      "reviewChecklist",
      next.sort((x, y) => REVIEW_CHECKS.indexOf(x.check) - REVIEW_CHECKS.indexOf(y.check)),
    );
  }

  return (
    <div className="grid min-w-0 gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Story</CardTitle>
          <CardDescription>The same fields a generated story has. Narration can stay empty for stories with no voice-over.</CardDescription>
          <CardAction>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onFillGaps}
              disabled={!writerConfigured || filling || gapCount === 0 || shotCount === 0}
              title={
                !writerConfigured
                  ? "Needs OPENAI_API_KEY"
                  : gapCount === 0
                    ? "Premise, arc and checklist are already filled in"
                    : "GPT writes only the empty premise, learning outcome, arc and checklist; acts and shots are untouched"
              }
            >
              {filling ? <Loader2Icon className="animate-spin" /> : <WandSparklesIcon />}
              {filling ? "Filling gaps…" : "Ask GPT to fill gaps"}
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="grid gap-4">
          <Field id={`${id}-title`} label="Title">
            <Input id={`${id}-title`} maxLength={200} value={story.title} onChange={(e) => set("title", e.target.value)} />
          </Field>
          <Field id={`${id}-premise`} label="Premise">
            <Textarea id={`${id}-premise`} rows={2} maxLength={4000} value={story.premise} onChange={(e) => set("premise", e.target.value)} />
          </Field>
          <Field id={`${id}-outcome`} label="Learning outcome">
            <Textarea
              id={`${id}-outcome`}
              rows={2}
              maxLength={2000}
              value={story.learningOutcome}
              onChange={(e) => set("learningOutcome", e.target.value)}
            />
          </Field>
          <div className="grid gap-4 md:grid-cols-3">
            {(["beginning", "middle", "ending"] as const).map((part) => (
              <Field key={part} id={`${id}-${part}`} label={`Arc: ${part}`}>
                <Textarea id={`${id}-${part}`} rows={3} maxLength={4000} value={story[part]} onChange={(e) => set(part, e.target.value)} />
              </Field>
            ))}
          </div>
          <Field id={`${id}-narration`} label="Narration" hint="Optional">
            <Textarea
              id={`${id}-narration`}
              rows={4}
              maxLength={40_000}
              placeholder="Leave empty for a story with no voice-over or dialogue."
              value={story.narration}
              onChange={(e) => set("narration", e.target.value)}
            />
          </Field>
          <div className="grid gap-4 md:grid-cols-2">
            <Field id={`${id}-music`} label="Overall music mood" hint="Optional">
              <Input id={`${id}-music`} maxLength={500} value={story.musicMood} onChange={(e) => set("musicMood", e.target.value)} />
            </Field>
            <Field id={`${id}-style`} label="Global style block" hint="Put in front of every visual prompt">
              <Textarea
                id={`${id}-style`}
                rows={2}
                maxLength={4000}
                className="min-h-9 font-mono text-xs"
                value={story.styleBlock}
                onChange={(e) => set("styleBlock", e.target.value)}
              />
            </Field>
          </div>
        </CardContent>
      </Card>

      <section className="grid gap-3" aria-labelledby={`${id}-acts`}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id={`${id}-acts`} className="text-lg font-semibold">
            Acts and shots
          </h2>
          <p className="text-sm text-muted-foreground">
            {story.acts.length} {story.acts.length === 1 ? "act" : "acts"} · {shotCount} {shotCount === 1 ? "shot" : "shots"} ·{" "}
            {formatTimecode(total)} of {formatTimecode(targetDurationSeconds)}
          </p>
        </div>
        <p className="text-xs text-muted-foreground">
          Numbers and times follow the order automatically: drag the handles (or focus one and use the arrow keys) to reorder.
          Typing a number or start time pins it; the reset button hands it back.
        </p>
        <WarningList warnings={warnings} />

        {story.acts.map((act, a) => (
          <ActCard
            key={act.id}
            act={act}
            index={a}
            isCollapsed={collapsed.has(act.id)}
            onToggle={() =>
              setCollapsed((prev) => {
                const next = new Set(prev);
                if (next.has(act.id)) next.delete(act.id);
                else next.add(act.id);
                return next;
              })
            }
            highlighted={over === act.id}
            dragging={drag?.id === act.id}
            dragProps={(ref) => dragProps("act", act.id, ref)}
            dropProps={dropZone(
              (drag?.kind === "act" && drag.id !== act.id) || (drag?.kind === "scene" && act.scenes.length === 0),
              act.id,
              () => (drag?.kind === "act" ? moveAct(drag.id, act.id) : drag && moveScene(drag.id, act.id, null)),
            )}
            onNudge={(d) => nudgeAct(act.id, d)}
            onTitle={(title) => setActs(story.acts.map((x) => (x.id === act.id ? { ...x, title } : x)))}
            onDuplicate={() => duplicateAct(act.id)}
            onRemove={() => removeAct(act.id)}
            onAddScene={() => addScene(act.id)}
          >
            {act.scenes.map((scene) => (
              <SceneRow
                key={scene.id}
                scene={scene}
                briefCharacters={briefCharacters}
                highlighted={over === scene.id}
                dragging={drag?.id === scene.id}
                dragProps={(ref) => dragProps("scene", scene.id, ref)}
                dropProps={dropZone(drag?.kind === "scene" && drag.id !== scene.id, scene.id, () => drag && moveScene(drag.id, act.id, scene.id))}
                onNudge={(d) => nudgeScene(scene.id, d)}
                onChange={(patch) => updateScene(scene.id, patch)}
                onDuplicate={() => duplicateScene(scene.id)}
                onRemove={() => removeScene(scene.id)}
              />
            ))}
          </ActCard>
        ))}

        <Button
          type="button"
          variant="outline"
          className="justify-self-start"
          onClick={() => {
            const last = story.acts.at(-1)?.scenes.at(-1);
            setActs([...story.acts, newAct("", [newScene({ characters: last?.characters ?? [] })])]);
          }}
        >
          <PlusIcon />
          Add act
        </Button>
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Review checklist</CardTitle>
          <CardDescription>
            Your own age-appropriateness and originality review. Unchecked items show as “check manually” in the story view.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-2">
            {REVIEW_CHECKS.map((check) => {
              const item = story.reviewChecklist.find((c) => c.check === check);
              return (
                <li
                  key={check}
                  className={cn(
                    "grid gap-2 rounded-lg border p-2.5 text-sm",
                    item?.status === "concern" && "border-amber-500/40 bg-amber-500/5",
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{REVIEW_CHECK_LABELS[check]}</span>
                    <div role="radiogroup" aria-label={REVIEW_CHECK_LABELS[check]} className="flex rounded-md border p-0.5">
                      {([null, "pass", "concern"] as const).map((status) => (
                        <button
                          key={status ?? "none"}
                          type="button"
                          role="radio"
                          aria-checked={(item?.status ?? null) === status}
                          onClick={() => setCheck(check, status)}
                          className={cn(
                            "rounded px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground",
                            (item?.status ?? null) === status &&
                              (status === "pass"
                                ? "bg-emerald-500/15 text-emerald-300"
                                : status === "concern"
                                  ? "bg-amber-500/15 text-amber-300"
                                  : "bg-muted text-foreground"),
                          )}
                        >
                          {status === null ? "Not checked" : status === "pass" ? "Pass" : "Concern"}
                        </button>
                      ))}
                    </div>
                  </div>
                  {item && (
                    <Input
                      aria-label={`Note for ${REVIEW_CHECK_LABELS[check]}`}
                      className="h-7 text-xs"
                      placeholder="Note (optional)"
                      maxLength={1000}
                      value={item.note}
                      onChange={(e) => setCheck(check, item.status, e.target.value)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}

type DragBinding = (preview: React.RefObject<HTMLElement | null>) => {
  draggable: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
};
type DropBinding = { onDragOver: (e: React.DragEvent) => void; onDrop: (e: React.DragEvent) => void };

function DragHandle({
  label,
  binding,
  preview,
  onNudge,
}: {
  label: string;
  binding: DragBinding;
  preview: React.RefObject<HTMLElement | null>;
  onNudge: (direction: -1 | 1) => void;
}) {
  return (
    <button
      type="button"
      aria-label={`${label}: drag, or press the up and down arrow keys, to reorder`}
      title="Drag to reorder (or use ↑ ↓)"
      className="flex h-7 w-5 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none active:cursor-grabbing"
      onKeyDown={(e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          onNudge(e.key === "ArrowUp" ? -1 : 1);
          // Keep focus on the handle after the item re-renders in its new place.
          const target = e.currentTarget;
          requestAnimationFrame(() => target.isConnected && target.focus());
        }
      }}
      {...binding(preview)}
    >
      <GripVerticalIcon className="size-4" />
    </button>
  );
}

function ActCard({
  act,
  index,
  isCollapsed,
  onToggle,
  highlighted,
  dragging,
  dragProps,
  dropProps,
  onNudge,
  onTitle,
  onDuplicate,
  onRemove,
  onAddScene,
  children,
}: {
  act: ManualAct;
  index: number;
  isCollapsed: boolean;
  onToggle: () => void;
  highlighted: boolean;
  dragging: boolean;
  dragProps: DragBinding;
  dropProps: DropBinding;
  onNudge: (direction: -1 | 1) => void;
  onTitle: (title: string) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onAddScene: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const range = actRange(act);
  const label = `Act ${index + 1}`;
  return (
    <div
      ref={ref}
      {...dropProps}
      className={cn(
        "grid gap-3 rounded-xl border bg-card p-3 transition-colors",
        highlighted && "border-primary ring-2 ring-primary/30",
        dragging && "opacity-50",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <DragHandle label={label} binding={dragProps} preview={ref} onNudge={onNudge} />
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!isCollapsed}
          aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${label}`}
          className="flex items-center gap-1 rounded text-sm font-semibold text-primary hover:text-primary/80"
        >
          {isCollapsed ? <ChevronRightIcon className="size-4" /> : <ChevronDownIcon className="size-4" />}
          {label}
        </button>
        <Input
          aria-label={`${label} title`}
          placeholder="Act title"
          maxLength={200}
          className="h-8 min-w-40 flex-1"
          value={act.title}
          onChange={(e) => onTitle(e.target.value)}
        />
        <span className="text-xs text-muted-foreground tabular-nums">
          {range ? formatRange(range.start, range.end) : "No shots"} · {act.scenes.length}{" "}
          {act.scenes.length === 1 ? "shot" : "shots"}
        </span>
        <div className="ml-auto flex">
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Duplicate ${label}`} title="Duplicate act" onClick={onDuplicate}>
            <CopyIcon />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Delete ${label}`} title="Delete act" onClick={onRemove}>
            <Trash2Icon />
          </Button>
        </div>
      </div>
      {!isCollapsed && (
        <>
          {children}
          <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={onAddScene}>
            <PlusIcon />
            Add shot
          </Button>
        </>
      )}
    </div>
  );
}

function SceneRow({
  scene,
  briefCharacters,
  highlighted,
  dragging,
  dragProps,
  dropProps,
  onNudge,
  onChange,
  onDuplicate,
  onRemove,
}: {
  scene: ManualScene;
  briefCharacters: string[];
  highlighted: boolean;
  dragging: boolean;
  dragProps: DragBinding;
  dropProps: DropBinding;
  onNudge: (direction: -1 | 1) => void;
  onChange: (patch: Partial<ManualScene>) => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const label = `Shot ${scene.number}`;
  const invalid = !(scene.end > scene.start);
  const selected = new Set(scene.characters.map(nameKey));
  // Brief characters first, then any extra names the scene already has (e.g. from a generated story).
  const options = [...briefCharacters, ...scene.characters.filter((n) => !briefCharacters.some((b) => nameKey(b) === nameKey(n)))];

  function toggleCharacter(name: string) {
    onChange({
      characters: selected.has(nameKey(name))
        ? scene.characters.filter((n) => nameKey(n) !== nameKey(name))
        : [...scene.characters, name],
    });
  }

  return (
    <div
      ref={ref}
      {...dropProps}
      className={cn(
        "grid gap-2.5 rounded-lg border bg-background/40 p-2.5 transition-colors",
        highlighted && "border-primary ring-2 ring-primary/30",
        dragging && "opacity-50",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <DragHandle label={label} binding={dragProps} preview={ref} onNudge={onNudge} />
        <div className="flex items-center gap-1">
          <Input
            aria-label={`${label} number`}
            type="number"
            min={1}
            max={9999}
            className={cn("h-7 w-14 px-1.5 text-xs font-semibold", !scene.autoNumber && "border-primary/60")}
            value={scene.number}
            onChange={(e) => {
              const n = Math.trunc(Number(e.target.value));
              if (n >= 1) onChange({ number: n, autoNumber: false });
            }}
          />
          {!scene.autoNumber && (
            <Button type="button" variant="ghost" size="icon-xs" title="Number automatically" aria-label={`Number ${label} automatically`} onClick={() => onChange({ autoNumber: true })}>
              <RotateCcwIcon />
            </Button>
          )}
        </div>
        <div className="flex items-center gap-1">
          <TimeInput
            label={`${label} start`}
            value={scene.start}
            invalid={invalid}
            className={cn(!scene.autoTiming && "border-primary/60")}
            // Pinning a start moves the whole shot; its length stays the same.
            onCommit={(start) => {
              const length = scene.end > scene.start ? scene.end - scene.start : DEFAULT_SHOT_SECONDS;
              onChange({ start, end: Math.round((start + length) * 100) / 100, autoTiming: false });
            }}
          />
          <span className="text-muted-foreground">–</span>
          {/* The end only sets the duration, so an auto-timed shot stays chained to the one before. */}
          <TimeInput label={`${label} end`} value={scene.end} invalid={invalid} onCommit={(end) => onChange({ end })} />
          <span className="pl-1 text-xs text-muted-foreground tabular-nums">{Math.round((scene.end - scene.start) * 100) / 100}s</span>
          {!scene.autoTiming && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title="Start where the previous shot ends"
              aria-label={`Time ${label} automatically`}
              onClick={() => onChange({ autoTiming: true })}
            >
              <RotateCcwIcon />
            </Button>
          )}
        </div>
        <div className="ml-auto flex">
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Duplicate ${label}`} title="Duplicate shot" onClick={onDuplicate}>
            <CopyIcon />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Delete ${label}`} title="Delete shot" onClick={onRemove}>
            <Trash2Icon />
          </Button>
        </div>
      </div>

      <Textarea
        id={`${id}-description`}
        aria-label={`${label} description / visual prompt`}
        rows={2}
        maxLength={8000}
        placeholder="Description / visual prompt: camera, who is where, what happens"
        className="text-sm"
        value={scene.description}
        onChange={(e) => onChange({ description: e.target.value })}
      />

      <div className="grid gap-2 md:grid-cols-[1fr_1fr_1fr]">
        <div className="grid content-start gap-1">
          <span className="text-xs text-muted-foreground">Characters in the shot</span>
          {options.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {options.map((name) => {
                const on = selected.has(nameKey(name));
                return (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleCharacter(name)}
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-xs transition-colors",
                      on ? "border-primary/60 bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {name}
                  </button>
                );
              })}
            </div>
          ) : (
            <span className="text-xs text-muted-foreground/70">List characters in the brief to tag them here.</span>
          )}
        </div>
        <label className="grid content-start gap-1">
          <span className="text-xs text-muted-foreground">Sound effects · comma-separated</span>
          <ListInput className="h-7 text-xs" maxLength={2000} value={scene.soundEffects} onCommit={(soundEffects) => onChange({ soundEffects })} />
        </label>
        <label className="grid content-start gap-1">
          <span className="text-xs text-muted-foreground">Music cue</span>
          <Input className="h-7 text-xs" maxLength={500} value={scene.musicCue} onChange={(e) => onChange({ musicCue: e.target.value })} />
        </label>
      </div>
    </div>
  );
}
