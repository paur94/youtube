import type { RemoteStatus } from "./generation-jobs";
import type { HiggsfieldModel } from "./higgsfield";

// kie.ai Market API (https://docs.kie.ai, checked 29 November 2026), used for Kling 4.0 Flash. Its models live in
// HIGGSFIELD_MODELS with provider "kie", and their path is kie.ai's model string
// (e.g. "kling-4.0/flash-keyframe-to-video").
export const KIE_PROVIDER = "kie";

/** kie.ai keeps generated media for 14 days, then deletes it. */
export const KIE_OUTPUT_TTL_MS = 14 * 24 * 60 * 60_000;

export type KieTask = {
  taskId: string;
  state: "waiting" | "queuing" | "generating" | "success" | "fail";
  /** A JSON string: {"resultUrls": [...]} on success, empty or null otherwise. */
  resultJson?: string | null;
  failCode?: string | null;
  failMsg?: string | null;
  /** Unix milliseconds. */
  completeTime?: number | null;
};

const IMAGE_URL = /\.(png|jpe?g|webp|gif)(\?|#|$)/i;

function resultUrls(resultJson: string | null | undefined) {
  if (!resultJson) return [];
  try {
    const parsed = JSON.parse(resultJson) as { resultUrls?: unknown };
    return Array.isArray(parsed.resultUrls) ? parsed.resultUrls.filter((u): u is string => typeof u === "string" && u.length > 0) : [];
  } catch {
    return [];
  }
}

/** Maps a task to the shared status shape so job tracking treats every provider alike. */
export function kieToRemoteStatus(task: KieTask): RemoteStatus {
  switch (task.state) {
    case "waiting":
    case "queuing":
      return { status: "queued" };
    case "generating":
      return { status: "in_progress" };
    case "success": {
      const urls = resultUrls(task.resultJson);
      const images = urls.filter((u) => IMAGE_URL.test(u)).map((url) => ({ url }));
      const video = urls.find((u) => !IMAGE_URL.test(u));
      const completed = typeof task.completeTime === "number" ? task.completeTime : NaN;
      return {
        status: "completed",
        ...(images.length > 0 && { images }),
        video: video ? { url: video } : null,
        expires_at: Number.isNaN(completed) ? null : new Date(completed + KIE_OUTPUT_TTL_MS).toISOString(),
      };
    }
    case "fail": {
      const error = [task.failCode, task.failMsg].filter(Boolean).join(": ") || null;
      if (error && /sensitive|nsfw|moderation|content polic/i.test(error)) return { status: "nsfw" };
      return { status: "failed", error };
    }
  }
}

/** kie.ai bills per second of output, so the estimate is computed locally from the published price. */
export function estimateKieCost(model: HiggsfieldModel, body: Record<string, unknown>) {
  if (!model.usdPerSecond || typeof body.duration !== "number") return null;
  return Math.round(model.usdPerSecond * body.duration * 10_000) / 10_000;
}
