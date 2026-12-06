"use client";

import { FilmIcon, Loader2Icon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { buildMergedPreview, type PreviewMergeResult } from "@/server/actions/preview";

type Preview = Extract<PreviewMergeResult, { ok: true }>;

/** Test button: joins the story's approved scene videos with hard cuts and plays the result. */
export function MergePreviewButton({ planId }: { planId: string }) {
  const [pending, start] = useTransition();
  const [preview, setPreview] = useState<Preview | null>(null);

  const merge = () =>
    start(async () => {
      const result = await buildMergedPreview(planId);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      setPreview(result);
    });

  return (
    <>
      <Button variant="outline" size="sm" onClick={merge} disabled={pending}>
        {pending ? <Loader2Icon className="animate-spin" /> : <FilmIcon />}
        {pending ? "Merging…" : "Test merged video"}
      </Button>
      <Dialog open={preview !== null} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Merged preview</DialogTitle>
            <DialogDescription>
              Approved videos joined in story order with hard cuts. Test file only: nothing is saved to the plan.
            </DialogDescription>
          </DialogHeader>
          {preview && (
            <div className="grid gap-3">
              <video key={preview.url} src={preview.url} controls autoPlay className="max-h-[70vh] w-full rounded-lg bg-black" />
              <ol className="grid gap-1 text-xs text-muted-foreground">
                {preview.parts.map((p) => (
                  <li key={p.number}>
                    Scene {p.number}: {p.title} · r{p.revision} · {p.seconds}s
                  </li>
                ))}
              </ol>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
