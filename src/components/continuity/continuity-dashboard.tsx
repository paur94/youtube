import { ArrowRightIcon, CircleCheckIcon, CircleDashedIcon, CircleXIcon, ImageOffIcon, ShieldCheckIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";

import { CopyButton } from "@/components/production/copy-button";
import { SeverityIcon } from "@/components/qc/qc-issue-list";
import { Badge } from "@/components/ui/badge";
import { FRAME_VERDICT_LABELS, TRANSITION_LABELS, type ClipEnding } from "@/lib/continuity/state";
import type { ContinuityStatus, MatrixRow, StoryContinuityView, TransitionView } from "@/lib/continuity/story";
import { mediaUrl } from "@/lib/production";
import { cn } from "@/lib/utils";

import { ApproveTransitionButton, SendFrameButton, TransitionTypeSelect } from "./transition-actions";

const STATUS_STYLES: Record<ContinuityStatus, string> = {
  unchecked: "bg-muted text-muted-foreground",
  passed: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  warning: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  critical: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300",
};
const STATUS_LABELS: Record<ContinuityStatus, string> = {
  unchecked: "Not checked",
  passed: "Continuous",
  warning: "Warnings",
  critical: "Critical issues",
};
const STATUS_ICONS = { unchecked: CircleDashedIcon, passed: CircleCheckIcon, warning: TriangleAlertIcon, critical: CircleXIcon };
const BORDER: Record<ContinuityStatus, string> = {
  unchecked: "border-border",
  passed: "border-emerald-500/30",
  warning: "border-amber-500/50",
  critical: "border-rose-500/60",
};

export function ContinuityStatusBadge({ status, className }: { status: ContinuityStatus; className?: string }) {
  const Icon = STATUS_ICONS[status];
  return (
    <Badge variant="outline" className={cn("border-transparent", STATUS_STYLES[status], className)}>
      <Icon />
      {STATUS_LABELS[status]}
    </Badge>
  );
}

function Frame({ filePath, label, aspectRatio, empty = "No preview" }: { filePath: string | null; label: string; aspectRatio: string; empty?: string }) {
  const portrait = aspectRatio === "9:16" || aspectRatio === "3:4";
  return (
    <figure className="grid min-w-0 content-start gap-1">
      <div className={cn("overflow-hidden rounded-md border bg-black/40", portrait ? "mx-auto aspect-9/16 w-full max-w-40" : "aspect-video")}>
        {filePath ? (
          // Local media; next/image optimisation adds nothing here.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={mediaUrl(filePath)} alt={label} loading="lazy" className="size-full object-contain" />
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-xs text-muted-foreground">
            <ImageOffIcon className="size-4" />
            {empty}
          </div>
        )}
      </div>
      <figcaption className="text-center text-xs text-muted-foreground">{label}</figcaption>
    </figure>
  );
}

const ORDER = { critical: 0, warning: 1, passed: 2 } as const;

function TransitionChecks({ checks }: { checks: TransitionView["checks"] }) {
  const open = checks.filter((c) => c.status !== "passed").sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  const passed = checks.filter((c) => c.status === "passed");
  return (
    <div className="grid gap-2">
      {open.length > 0 && (
        <ul className="grid gap-1.5">
          {open.map((c, i) => (
            <li key={i} className="flex gap-2 text-sm">
              <SeverityIcon severity={c.status === "critical" ? "critical" : "warning"} className="mt-0.5" />
              <div className="grid min-w-0 gap-0.5">
                <span className="font-medium">{c.label}</span>
                <span className="text-xs text-muted-foreground">{c.detail}</span>
                {c.fix && <span className="text-xs">Fix: {c.fix}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {passed.length > 0 && (
        <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <CircleCheckIcon className="size-3.5 text-emerald-400" />
          {passed.map((c) => c.label).join(" · ")}
        </p>
      )}
    </div>
  );
}

/** One cut between consecutive scenes: both frames side by side, the findings, and the person's decisions. */
export function TransitionCard({ t, planId, aspectRatio, showSceneLink = true }: { t: TransitionView; planId: string; aspectRatio: string; showSceneLink?: boolean }) {
  return (
    <article id={`transition-${t.number}`} className={cn("grid scroll-mt-20 gap-3 rounded-lg border-2 p-3", BORDER[t.status])}>
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-1.5 font-medium">
          Scene {t.previousNumber}
          <ArrowRightIcon className="size-4 text-muted-foreground" />
          {showSceneLink ? (
            <Link href={`/production/${planId}/scenes/${t.sceneId}`} className="hover:text-primary hover:underline">
              Scene {t.number}: {t.title}
            </Link>
          ) : (
            <span>
              Scene {t.number}: {t.title}
            </span>
          )}
        </h3>
        <ContinuityStatusBadge status={t.status} />
        <Badge variant="outline">
          {TRANSITION_LABELS[t.type]}
          {t.typeSource === "default" ? " (guessed)" : t.typeSource === "override" ? " (your choice)" : ""}
        </Badge>
        {t.approved && (
          <Badge variant="outline" className="border-transparent bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
            <ShieldCheckIcon />
            Approved
          </Badge>
        )}
      </header>
      <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="grid grid-cols-2 gap-2">
          {t.previousFrame ? (
            <Frame
              filePath={t.previousFrame.filePath}
              label={`Ends: ${t.previousFrame.label}`}
              empty={t.previousFrame.verified ? "No preview" : "Inspect the clip to see its ending"}
              aspectRatio={aspectRatio}
            />
          ) : (
            <Frame filePath={null} label={`Scene ${t.previousNumber} has no approved clip`} aspectRatio={aspectRatio} />
          )}
          <Frame filePath={t.startImage?.filePath ?? null} label={`Starts: ${t.startImage?.label ?? "no start image yet"}`} aspectRatio={aspectRatio} />
        </div>
        <div className="grid content-start gap-3">
          <TransitionChecks checks={t.checks} />
          {t.transitionImagePrompt && (
            <div className="grid gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/5 p-2">
              <p className="text-xs font-medium">Suggested corrected transition image</p>
              <p className="text-xs text-muted-foreground">{t.transitionImagePrompt}</p>
              <div>
                <CopyButton text={t.transitionImagePrompt} label="Copy image prompt" />
              </div>
            </div>
          )}
        </div>
      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t pt-2">
        <TransitionTypeSelect sceneId={t.sceneId} value={t.type} source={t.typeSource} />
        <div className="ml-auto flex flex-wrap gap-1">
          {t.previousFrame && t.previousFrame.verified && (
            <SendFrameButton clipId={t.previousFrame.clipId} time={t.previousFrame.time} label="Use recommended frame" />
          )}
          <ApproveTransitionButton sceneId={t.sceneId} approved={t.approved} disabled={t.status === "critical" || !t.previousFrame} />
        </div>
      </footer>
    </article>
  );
}

/** The ending of a scene's continuity clip: frame candidates with the inspector's pick, each sendable to the next scene. */
export function FrameCandidates({ ending, clipId, nextNumber }: { ending: ClipEnding; clipId: string; nextNumber: number | null }) {
  return (
    <div className="grid gap-2">
      <p className="text-sm">
        <span className="font-medium">{FRAME_VERDICT_LABELS[ending.best.verdict]}</span>
        <span className="text-muted-foreground"> at {ending.best.time.toFixed(2)}s. {ending.best.reason}</span>
      </p>
      <ol className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        {ending.candidates.map((c) => {
          const best = Math.abs(c.time - ending.best.time) < 0.001;
          return (
            <li key={c.time} className={cn("grid content-start gap-1 rounded-md border p-1", best && "border-primary ring-1 ring-primary")}>
              {c.filePath ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={mediaUrl(c.filePath)} alt={`Frame at ${c.time.toFixed(2)}s`} loading="lazy" className="w-full rounded object-contain" />
              ) : (
                <div className="flex aspect-square items-center justify-center text-muted-foreground">
                  <ImageOffIcon className="size-4" />
                </div>
              )}
              <span className="text-center text-xs tabular-nums">
                {c.time.toFixed(2)}s{c.last ? " · last" : ""}
                {best ? " · best" : ""}
              </span>
              {c.blur !== null && <span className="text-center text-[11px] text-muted-foreground tabular-nums">blur {c.blur.toFixed(1)}</span>}
              {c.problems && <span className="text-[11px] text-amber-300">{c.problems}</span>}
              {nextNumber !== null && <SendFrameButton clipId={clipId} time={c.time} label={`To scene ${nextNumber}`} variant={best ? "default" : "outline"} />}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Matrix({ title, rows, sceneNumbers }: { title: string; rows: MatrixRow[]; sceneNumbers: number[] }) {
  if (!rows.length) return null;
  return (
    <div className="grid min-w-0 gap-1.5">
      <h3 className="text-sm font-medium">{title}</h3>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-xs">
          <thead className="bg-muted/40 text-muted-foreground">
            <tr>
              <th className="px-2 py-1.5 text-left font-medium" />
              {sceneNumbers.map((n) => (
                <th key={n} className="px-2 py-1.5 text-left font-medium">
                  Scene {n}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((r) => (
              <tr key={r.name}>
                <th className="px-2 py-1.5 text-left font-medium whitespace-nowrap">{r.name}</th>
                {r.cells.map((c, i) => (
                  <td
                    key={i}
                    className={cn(
                      "min-w-32 px-2 py-1.5 align-top",
                      !c && "text-muted-foreground",
                      c && !c.verified && "text-muted-foreground italic",
                      c?.changed && "bg-amber-500/10 text-amber-200",
                    )}
                    title={c ? `${c.verified ? "Seen in the clip" : "Planned (clip not analysed)"}${c.changed ? " · changed since the previous scene" : ""}` : undefined}
                  >
                    {c ? c.text || "·" : "-"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The whole story as one film: overall status, every transition, and how characters, objects and places carry over. */
export function ContinuityDashboard({ view, planId, aspectRatio }: { view: StoryContinuityView; planId: string; aspectRatio: string }) {
  const problems = view.transitions.filter((t) => t.status === "critical" || t.status === "warning");
  const sceneNumbers = view.scenes.map((s) => s.number);
  const unplanned = view.scenes.filter((s) => !s.planned).length;
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <ContinuityStatusBadge status={view.status} />
        <span className="text-xs text-muted-foreground tabular-nums">
          {view.transitions.length} transition{view.transitions.length === 1 ? "" : "s"} · {view.counts.critical} critical · {view.counts.warning} with warnings · {view.counts.approved} approved ·{" "}
          {view.scenes.filter((s) => s.analyzed).length} of {view.scenes.length} endings analysed
        </span>
      </div>
      {unplanned > 0 && (
        <p className="text-xs text-muted-foreground">
          {unplanned} scene{unplanned === 1 ? " has" : "s have"} no current continuity plan. Run the story check (Story QC below) to plan every scene&apos;s
          start, end and transition.
        </p>
      )}
      {problems.length > 0 && (
        <nav className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="Problem transitions">
          <span className="text-muted-foreground">Needs attention:</span>
          {problems.map((t) => (
            <a key={t.sceneId} href={`#transition-${t.number}`} className={cn("rounded-md px-2 py-0.5", STATUS_STYLES[t.status])}>
              {t.previousNumber} → {t.number}
            </a>
          ))}
        </nav>
      )}

      {view.transitions.length === 0 ? (
        <p className="text-sm text-muted-foreground">A single-scene story has no transitions; its scene is still checked against the story state.</p>
      ) : (
        <div className="grid gap-3">
          {view.transitions.map((t) => (
            <TransitionCard key={t.sceneId} t={t} planId={planId} aspectRatio={aspectRatio} />
          ))}
        </div>
      )}

      <Matrix title="Characters (outfit, physical state, held objects)" rows={view.characters} sceneNumbers={sceneNumbers} />
      <Matrix title="Objects" rows={view.objects} sceneNumbers={sceneNumbers} />
      <Matrix title="Environment" rows={view.environment} sceneNumbers={sceneNumbers} />
      {(view.characters.length > 0 || view.environment.length > 0) && (
        <p className="text-xs text-muted-foreground">
          Each column is where the scene ends: <span className="not-italic">upright</span> when seen in the analysed clip, <span className="italic">italic</span> when only
          planned. Highlighted cells changed since the previous scene.
        </p>
      )}

      {view.current && (
        <div className="grid gap-1 rounded-md border p-3 text-sm">
          <p className="font-medium">
            Story state after scene {view.current.afterScene} <span className="text-xs font-normal text-muted-foreground">({view.current.verified ? "seen in the clip" : "planned"})</span>
          </p>
          {view.current.state.narrative.summary && <p className="text-muted-foreground">{view.current.state.narrative.summary}</p>}
          {view.current.state.narrative.mustHappenNext.length > 0 && <p className="text-xs">Next: {view.current.state.narrative.mustHappenNext.join("; ")}</p>}
        </div>
      )}
    </div>
  );
}
