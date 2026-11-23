import type { RemoteStatus } from "./generation-jobs";
import type { HiggsfieldModel } from "./higgsfield";

// Replicate predictions API (https://replicate.com/docs/reference/http). Wan 3.0 and Kling 4.0 are used through
// it (schemas checked November 2026); their models live in HIGGSFIELD_MODELS with provider "replicate" so the
// model pickers list them alongside Higgsfield's.
export const REPLICATE_PROVIDER = "replicate";

/** Replicate deletes the outputs of API predictions an hour after they finish. */
export const REPLICATE_OUTPUT_TTL_MS = 60 * 60_000;

export type ReplicatePrediction = {
  id: string;
  status: "starting" | "processing" | "succeeded" | "failed" | "canceled" | "aborted";
  output?: string | string[] | null;
  error?: string | null;
  completed_at?: string | null;
};

const IMAGE_URL = /\.(png|jpe?g|webp|gif)(\?|#|$)/i;

/** Maps a prediction to the shared status shape so job tracking treats every provider alike. */
export function replicateToRemoteStatus(prediction: ReplicatePrediction): RemoteStatus {
  switch (prediction.status) {
    case "starting":
      return { status: "queued" };
    case "processing":
      return { status: "in_progress" };
    case "succeeded": {
      const urls = (Array.isArray(prediction.output) ? prediction.output : [prediction.output]).filter(
        (u): u is string => typeof u === "string" && u.length > 0,
      );
      // Image models (GPT Image 2) return every image; video models return a single clip.
      const images = urls.filter((u) => IMAGE_URL.test(u)).map((url) => ({ url }));
      const video = urls.find((u) => !IMAGE_URL.test(u));
      const completed = prediction.completed_at ? new Date(prediction.completed_at).getTime() : NaN;
      return {
        status: "completed",
        ...(images.length > 0 && { images }),
        video: video ? { url: video } : null,
        expires_at: Number.isNaN(completed) ? null : new Date(completed + REPLICATE_OUTPUT_TTL_MS).toISOString(),
      };
    }
    case "failed":
      // E005 is Replicate's "flagged as sensitive" moderation error.
      if (prediction.error && /E005|sensitive|nsfw/i.test(prediction.error)) return { status: "nsfw" };
      return { status: "failed", error: prediction.error || null };
    case "canceled":
    case "aborted":
      return { status: "canceled" };
  }
}

/** Replicate bills these models per second of output, so the estimate is computed locally. */
export function estimateReplicateCost(model: HiggsfieldModel, body: Record<string, unknown>) {
  if (!model.usdPerSecond || typeof body.duration !== "number") return null;
  return Math.round(model.usdPerSecond * body.duration * 10_000) / 10_000;
}
