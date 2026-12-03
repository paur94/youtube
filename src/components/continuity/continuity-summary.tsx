import { ArrowRightIcon } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getStoryContinuity } from "@/server/continuity/service";
import { loadPlanQc } from "@/server/qc/service";

import { ContinuityStatusBadge } from "./continuity-dashboard";

/** Story Workshop: how continuous the produced film is so far, with a link to the full dashboard on the plan page. */
export async function ContinuitySummaryCard({ planId }: { planId: string }) {
  const loaded = await loadPlanQc(planId);
  if (!loaded?.scenes.length) return null;
  const { view } = await getStoryContinuity(loaded);
  const problems = view.transitions.filter((t) => t.status === "critical" || t.status === "warning");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Story continuity</CardTitle>
        <CardDescription>The scenes of the production plan as one continuous film.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <ContinuityStatusBadge status={view.status} />
          <span className="text-xs text-muted-foreground tabular-nums">
            {view.counts.approved} of {view.transitions.length} transitions approved
          </span>
        </div>
        {problems.length > 0 ? (
          <ul className="grid gap-1 text-xs">
            {problems.slice(0, 5).map((t) => (
              <li key={t.sceneId}>
                <Link href={`/production/${planId}#transition-${t.number}`} className={t.status === "critical" ? "text-rose-300 hover:underline" : "text-amber-300 hover:underline"}>
                  Scene {t.previousNumber} → {t.number}: {t.checks.find((c) => c.status === t.status)?.label}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            {view.transitions.length ? "No open continuity problems between scenes." : "A single scene: nothing to connect."}
          </p>
        )}
        <Button asChild variant="outline" size="sm" className="w-fit">
          <Link href={`/production/${planId}#continuity`}>
            Open continuity dashboard
            <ArrowRightIcon />
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}
