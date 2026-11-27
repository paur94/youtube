"use client";

import { ArrowRightIcon, EyeIcon } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { Field } from "@/components/form-fields";
import { ListInput, TimeInput, WarningList } from "@/components/stories/manual-inputs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  checkStoryboard,
  formatTimecode,
  parseStoryboard,
  timelineLength,
  type ParsedAct,
  type ParsedShot,
  type ParsedStoryboard,
} from "@/lib/manual-story";
import { cn } from "@/lib/utils";

const PLACEHOLDER = `ACT 1 — Under the bed (0:00–0:12)
Shot 1 · 0:00–0:02 — Slow push-in on Levon asleep under a star-print blanket. SFX: clock ticking, soft snore.
Shot 2 · 0:02–0:04 — Close-up: a striped sock slides off the bed by itself. SFX: soft swish.

ACT 2 — Calling for backup (0:04–0:09)
Shot 3 · 0:04–0:09 — Levon tiptoes to Yana's bed. SFX: creaky floorboard. MUSIC: sneaky strings`;

type Props = {
  text: string;
  onText: (text: string) => void;
  styleBlock: string;
  onStyleBlock: (text: string) => void;
  preview: ParsedStoryboard | null;
  onPreview: (preview: ParsedStoryboard | null) => void;
  targetDurationSeconds: number;
  /** Shots already in the Form tab, which "Use in form" replaces. */
  formShotCount: number;
  onUse: (preview: ParsedStoryboard) => void;
};

export function StoryboardPaste({
  text,
  onText,
  styleBlock,
  onStyleBlock,
  preview,
  onPreview,
  targetDurationSeconds,
  formShotCount,
  onUse,
}: Props) {
  const id = useId();
  // The text the preview was built from; a restored draft's preview counts as current.
  const [previewOf, setPreviewOf] = useState<string | null>(preview ? text : null);
  const stale = preview !== null && previewOf !== text;
  const warnings = useMemo(
    () => (preview ? checkStoryboard(preview, targetDurationSeconds) : []),
    [preview, targetDurationSeconds],
  );
  const shotCount = preview?.acts.reduce((n, act) => n + act.shots.length, 0) ?? 0;

  function runPreview() {
    onPreview(parseStoryboard(text));
    setPreviewOf(text);
  }

  return (
    <div className="grid gap-4">
      <Field id={`${id}-text`} label="Storyboard" hint="ACT and Shot lines; “SFX:” and “MUSIC:” become cues">
        <Textarea
          id={`${id}-text`}
          rows={14}
          maxLength={100_000}
          className="min-h-64 font-mono text-xs leading-relaxed"
          placeholder={PLACEHOLDER}
          value={text}
          onChange={(e) => onText(e.target.value)}
          spellCheck={false}
        />
      </Field>
      <Field id={`${id}-style`} label="Global style block" hint="Optional · put in front of every scene's visual prompt">
        <Textarea
          id={`${id}-style`}
          rows={3}
          maxLength={4000}
          className="font-mono text-xs"
          placeholder="Soft 3D animation, vertical 9:16, warm night light, characters centred, no text."
          value={styleBlock}
          onChange={(e) => onStyleBlock(e.target.value)}
        />
      </Field>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant={preview && !stale ? "outline" : "default"} onClick={runPreview} disabled={!text.trim()}>
          <EyeIcon />
          {preview ? "Preview again" : "Preview"}
        </Button>
        {preview && (
          <Button type="button" variant={stale ? "outline" : "default"} onClick={() => onUse(preview)} disabled={shotCount === 0}>
            <ArrowRightIcon />
            Use in form
          </Button>
        )}
        {preview && formShotCount > 0 && (
          <span className="text-xs text-muted-foreground">
            Replaces the {formShotCount} {formShotCount === 1 ? "shot" : "shots"} in the Form tab; the rest of the form stays.
          </span>
        )}
      </div>

      {stale && (
        <p className="text-xs text-amber-300">The text changed since this preview. Preview again to pick up the changes.</p>
      )}

      {preview && (
        <div className="grid gap-3">
          <p className="text-sm text-muted-foreground">
            {preview.acts.length} {preview.acts.length === 1 ? "act" : "acts"} · {shotCount}{" "}
            {shotCount === 1 ? "shot" : "shots"} · {formatTimecode(timelineLength(preview.acts))} of{" "}
            {formatTimecode(targetDurationSeconds)} target. Click any cell to fix it before using it.
          </p>
          <WarningList warnings={warnings} />
          <PreviewTable preview={preview} onChange={onPreview} flagged={new Set(warnings.flatMap((w) => (w.line ? [w.line] : [])))} />
        </div>
      )}
    </div>
  );
}

function PreviewTable({
  preview,
  onChange,
  flagged,
}: {
  preview: ParsedStoryboard;
  onChange: (next: ParsedStoryboard) => void;
  flagged: Set<number>;
}) {
  function updateAct(a: number, patch: Partial<ParsedAct>) {
    onChange({ ...preview, acts: preview.acts.map((act, i) => (i === a ? { ...act, ...patch } : act)) });
  }
  function updateShot(a: number, s: number, patch: Partial<ParsedShot>) {
    updateAct(a, { shots: preview.acts[a].shots.map((shot, i) => (i === s ? { ...shot, ...patch } : shot)) });
  }

  const cell = "h-7 px-1.5 text-xs";
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full min-w-[46rem] text-xs">
        <thead className="bg-muted/40 text-left text-muted-foreground">
          <tr>
            <th className="w-14 px-2 py-1.5 font-medium">#</th>
            <th className="w-20 px-2 py-1.5 font-medium">Start</th>
            <th className="w-20 px-2 py-1.5 font-medium">End</th>
            <th className="px-2 py-1.5 font-medium">Description / visual prompt</th>
            <th className="w-44 px-2 py-1.5 font-medium">SFX</th>
            <th className="w-36 px-2 py-1.5 font-medium">Music</th>
          </tr>
        </thead>
        {preview.acts.map((act, a) => (
          <tbody key={a} className="border-t">
            <tr className={cn("bg-primary/5", act.line && flagged.has(act.line) && "bg-amber-500/10")}>
              <td className="px-2 py-1.5">
                <Input
                  aria-label={`Act ${a + 1} number`}
                  type="number"
                  min={1}
                  className={cn(cell, "w-12 font-semibold")}
                  value={act.number}
                  onChange={(e) => updateAct(a, { number: Number(e.target.value) || 0 })}
                />
              </td>
              <td className="px-2 py-1.5">
                <TimeInput label={`Act ${act.number} start`} value={act.start} onCommit={(start) => updateAct(a, { start })} />
              </td>
              <td className="px-2 py-1.5">
                <TimeInput label={`Act ${act.number} end`} value={act.end} onCommit={(end) => updateAct(a, { end })} />
              </td>
              <td colSpan={3} className="px-2 py-1.5">
                <Input
                  aria-label={`Act ${act.number} title`}
                  className={cn(cell, "font-semibold")}
                  placeholder={`Act ${act.number} title`}
                  value={act.title}
                  onChange={(e) => updateAct(a, { title: e.target.value })}
                />
              </td>
            </tr>
            {act.shots.map((shot, s) => (
              <tr key={s} className={cn("border-t border-border/50 align-top", flagged.has(shot.line) && "bg-amber-500/10")}>
                <td className="px-2 py-1.5">
                  <Input
                    aria-label={`Shot ${shot.number} number`}
                    type="number"
                    min={1}
                    className={cn(cell, "w-12")}
                    value={shot.number}
                    onChange={(e) => updateShot(a, s, { number: Number(e.target.value) || 0 })}
                  />
                </td>
                <td className="px-2 py-1.5">
                  <TimeInput
                    label={`Shot ${shot.number} start`}
                    value={shot.start}
                    invalid={!(shot.end > shot.start)}
                    onCommit={(start) => updateShot(a, s, { start })}
                  />
                </td>
                <td className="px-2 py-1.5">
                  <TimeInput
                    label={`Shot ${shot.number} end`}
                    value={shot.end}
                    invalid={!(shot.end > shot.start)}
                    onCommit={(end) => updateShot(a, s, { end })}
                  />
                </td>
                <td className="px-2 py-1.5">
                  <Textarea
                    aria-label={`Shot ${shot.number} description`}
                    rows={2}
                    className="min-h-0 px-1.5 py-1 text-xs"
                    value={shot.description}
                    onChange={(e) => updateShot(a, s, { description: e.target.value })}
                  />
                </td>
                <td className="px-2 py-1.5">
                  <ListInput
                    aria-label={`Shot ${shot.number} sound effects`}
                    className={cell}
                    value={shot.soundEffects}
                    onCommit={(soundEffects) => updateShot(a, s, { soundEffects })}
                  />
                </td>
                <td className="px-2 py-1.5">
                  <Input
                    aria-label={`Shot ${shot.number} music`}
                    className={cell}
                    value={shot.musicCue}
                    onChange={(e) => updateShot(a, s, { musicCue: e.target.value })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}
