"use client";

import { CheckCircle2Icon, Loader2Icon, SkipForwardIcon, Undo2Icon } from "lucide-react";
import { useId } from "react";

import { useAction } from "@/components/production/use-action";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TRANSITION_LABELS, TRANSITION_TYPES, type TransitionType } from "@/lib/continuity/state";
import { approveTransition, setTransitionType } from "@/server/actions/continuity";
import { sendLastFrameToNextScene } from "@/server/actions/production";

const PLANNED = "__planned";

/** How the scene follows the previous one: the story check's plan, or the person's override. */
export function TransitionTypeSelect({ sceneId, value, source }: { sceneId: string; value: TransitionType; source: "override" | "plan" | "default" }) {
  const overridden = source === "override";
  const id = useId();
  const [pending, run] = useAction();
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        Transition
      </label>
      <Select
        value={overridden ? value : PLANNED}
        disabled={pending}
        onValueChange={(v) => run(() => setTransitionType(sceneId, v === PLANNED ? null : v))}
      >
        <SelectTrigger id={id} size="sm" className="min-w-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={PLANNED}>
            {source === "default" ? "Guessed" : "Planned"}: {overridden ? "from the story check" : TRANSITION_LABELS[value]}
          </SelectItem>
          {TRANSITION_TYPES.map((t) => (
            <SelectItem key={t} value={t}>
              {TRANSITION_LABELS[t]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function ApproveTransitionButton({ sceneId, approved, disabled }: { sceneId: string; approved: boolean; disabled?: boolean }) {
  const [pending, run] = useAction();
  if (approved) {
    return (
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => approveTransition(sceneId, false))}>
        <Undo2Icon />
        Withdraw approval
      </Button>
    );
  }
  return (
    <Button size="sm" disabled={pending || disabled} onClick={() => run(() => approveTransition(sceneId, true))}>
      {pending ? <Loader2Icon className="animate-spin" /> : <CheckCircle2Icon />}
      Approve transition
    </Button>
  );
}

/** Saves the frame at `time` (or the true last frame when null) of an approved clip as the next scene's start image. */
export function SendFrameButton({ clipId, time, label, variant = "outline" }: { clipId: string; time: number | null; label: string; variant?: "outline" | "default" }) {
  const [pending, run] = useAction();
  return (
    <Button size="sm" variant={variant} disabled={pending} onClick={() => run(() => sendLastFrameToNextScene(clipId, time))}>
      {pending ? <Loader2Icon className="animate-spin" /> : <SkipForwardIcon />}
      {label}
    </Button>
  );
}
