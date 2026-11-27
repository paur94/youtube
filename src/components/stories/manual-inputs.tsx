"use client";

import { TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { Input } from "@/components/ui/input";
import { formatTimecode, parseTimecode, type TimelineWarning } from "@/lib/manual-story";
import { parseList } from "@/lib/stories";
import { cn } from "@/lib/utils";

/** "m:ss" text field committed on blur or Enter; a value it can't read snaps back. */
export function TimeInput({
  value,
  onCommit,
  label,
  invalid,
  className,
}: {
  value: number | null;
  onCommit: (seconds: number) => void;
  label: string;
  invalid?: boolean;
  className?: string;
}) {
  const shown = value === null ? "" : formatTimecode(value);
  const [text, setText] = useState(shown);
  // Adjust during render when the value changes from outside (recalculated times).
  const [synced, setSynced] = useState(shown);
  if (shown !== synced) {
    setSynced(shown);
    setText(shown);
  }
  const unreadable = text.trim() !== "" && parseTimecode(text) === null;

  function commit() {
    const seconds = parseTimecode(text);
    if (seconds === null || seconds === value) setText(shown);
    else onCommit(seconds);
  }

  return (
    <Input
      aria-label={label}
      title={label}
      inputMode="decimal"
      placeholder="m:ss"
      value={text}
      aria-invalid={unreadable || invalid || undefined}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      className={cn("h-7 w-[4.5rem] px-1.5 font-mono text-xs tabular-nums", className)}
    />
  );
}

/** Comma-separated list committed on blur, so typing a comma doesn't reformat mid-word. */
export function ListInput({
  value,
  onCommit,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "value" | "defaultValue" | "onBlur"> & {
  value: string[];
  onCommit: (items: string[]) => void;
}) {
  const joined = value.join(", ");
  return (
    <Input
      key={joined}
      defaultValue={joined}
      onBlur={(e) => {
        const next = parseList(e.target.value);
        if (next.join(", ") !== joined) onCommit(next);
      }}
      className={className}
      {...props}
    />
  );
}

export function WarningList({ warnings, className }: { warnings: TimelineWarning[]; className?: string }) {
  const [expanded, setExpanded] = useState(false);
  if (warnings.length === 0) return null;
  const shown = expanded ? warnings : warnings.slice(0, 6);
  return (
    <div
      role="status"
      className={cn("grid gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm", className)}
    >
      <p className="flex items-center gap-2 font-medium text-amber-300">
        <TriangleAlertIcon className="size-4" />
        {warnings.length} {warnings.length === 1 ? "thing" : "things"} to check
        <span className="font-normal text-muted-foreground">· these don&apos;t block saving</span>
      </p>
      <ul className="grid gap-1 pl-6 text-xs text-muted-foreground">
        {shown.map((w, i) => (
          <li key={i} className="list-disc">
            {w.message}
          </li>
        ))}
      </ul>
      {warnings.length > shown.length || expanded ? (
        <button
          type="button"
          className="justify-self-start pl-6 text-xs text-amber-300 hover:underline"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Show fewer" : `Show all ${warnings.length}`}
        </button>
      ) : null}
    </div>
  );
}
