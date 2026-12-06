"use server";

import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";

import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { assets, productionScenes } from "@/db/schema";
import { mediaUrl } from "@/lib/production";
import { FfmpegError, getFfmpegVersion, joinClips, probeMedia } from "@/server/media/ffmpeg";
import { resolveMediaPath } from "@/server/media/storage";

// No auth yet: this app only runs locally. Add an auth check before deploying anywhere reachable.

export type PreviewMergeResult =
  | { ok: true; message: string; url: string; parts: { number: number; title: string; revision: number; seconds: number }[] }
  | { ok: false; message: string };

/**
 * Test-only: joins every scene's approved video in story order (the scene's final pick when it is an
 * approved video, otherwise its newest approved video) with hard cuts into a throwaway preview file.
 * Scenes without an approved video are skipped. Nothing is recorded in the database and the source
 * clips are only read; the previous preview for the plan is deleted.
 */
export async function buildMergedPreview(planId: string): Promise<PreviewMergeResult> {
  const id = z.uuid().safeParse(planId);
  if (!id.success) return { ok: false, message: "Invalid plan" };
  if (!(await getFfmpegVersion())) {
    return { ok: false, message: "FFmpeg isn't installed. Install it or set FFMPEG_PATH and FFPROBE_PATH in .env.local, then restart." };
  }

  let picks: { number: number; title: string; asset: typeof assets.$inferSelect }[];
  try {
    const scenes = await db
      .select()
      .from(productionScenes)
      .where(eq(productionScenes.planId, id.data))
      .orderBy(asc(productionScenes.position), asc(productionScenes.createdAt));
    picks = [];
    for (const scene of scenes) {
      const videos = await db
        .select()
        .from(assets)
        .where(and(eq(assets.sceneId, scene.id), eq(assets.kind, "video"), eq(assets.status, "approved")))
        .orderBy(desc(assets.revision), desc(assets.createdAt));
      const asset = videos.find((v) => v.id === scene.selectedAssetId) ?? videos[0];
      if (asset?.filePath) picks.push({ number: scene.position + 1, title: scene.title, asset });
    }
  } catch (error) {
    console.error("buildMergedPreview: lookup failed", error);
    return { ok: false, message: "Could not reach the database. Is Postgres running (npm run db:up)?" };
  }
  if (picks.length < 2) {
    return { ok: false, message: `Need approved videos in at least two scenes to merge (found ${picks.length}).` };
  }

  try {
    const probes: (Awaited<ReturnType<typeof probeMedia>> & { durationSeconds: number })[] = [];
    for (const { number, asset } of picks) {
      const probe = await probeMedia(asset.filePath!);
      if (!probe.width || !probe.height || !probe.durationSeconds) {
        return { ok: false, message: `Scene ${number}: the clip has no measurable video stream` };
      }
      probes.push({ ...probe, durationSeconds: probe.durationSeconds });
    }

    const folder = `previews/${id.data}`;
    const dir = resolveMediaPath(folder);
    if (dir) {
      const old = await readdir(dir).catch(() => [] as string[]);
      await Promise.all(old.map((f) => rm(`${dir}/${f}`, { force: true })));
    }
    const filePath = await joinClips({
      clips: picks.map(({ asset }, i) => ({
        filePath: asset.filePath!,
        durationSeconds: probes[i].durationSeconds,
        hasAudio: probes[i].hasAudio,
        fps: probes[i].fps,
      })),
      width: probes[0].width!,
      height: probes[0].height!,
      folder,
      fileName: `merged-${randomUUID()}.mp4`,
    });
    const parts = picks.map((p, i) => ({
      number: p.number,
      title: p.title,
      revision: p.asset.revision,
      seconds: Math.round(probes[i].durationSeconds * 10) / 10,
    }));
    return { ok: true, message: `Merged ${parts.length} scenes`, url: mediaUrl(filePath), parts };
  } catch (error) {
    console.error("buildMergedPreview failed", error);
    return { ok: false, message: error instanceof FfmpegError ? error.message : "Could not merge the clips" };
  }
}
