import "server-only";

import { z } from "zod";

import type { KieTask } from "@/lib/kie";
import { getHiggsfieldClient } from "@/server/providers/higgsfield";

// kie.ai Market API (https://docs.kie.ai). Everything here follows the published docs:
// - Auth: `Authorization: Bearer {KIE_API_KEY}`
// - Submit: POST /api/v1/jobs/createTask { model, input } -> { code, msg, data: { taskId } }
// - Status: GET /api/v1/jobs/recordInfo?taskId= -> { code, msg, data: { state, resultJson, failCode, failMsg, ... } }
// - Errors: the body's `code` carries the status (401 key, 402 credits, 422 validation, 429 rate limit), and the
//   HTTP status can be 200 even then, so both are checked.
// There is no documented cancel endpoint or upload API: start images are hosted elsewhere and passed as public
// URLs. Callbacks are not used: they need a public HTTPS endpoint and this app runs locally.

export const KIE_API_URL = "https://api.kie.ai";

export const KIE_NOT_CONFIGURED_MESSAGE =
  "kie.ai API is not configured. Add KIE_API_KEY (from kie.ai/api-key) to .env.local and restart the server.";

export function getKieConfig() {
  const apiKey = process.env.KIE_API_KEY?.trim() ?? "";
  return { apiKey, configured: Boolean(apiKey) };
}

const envelopeSchema = z.object({ code: z.number(), msg: z.string().nullish(), data: z.unknown().nullish() });

const taskSchema = z.object({
  taskId: z.string(),
  state: z.enum(["waiting", "queuing", "generating", "success", "fail"]),
  resultJson: z.string().nullish(),
  failCode: z.union([z.string(), z.number()]).nullish(),
  failMsg: z.string().nullish(),
  completeTime: z.number().nullish(),
});

export class KieError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "KieError";
  }
}

/** Maps a status code (null for network errors) to a user-facing message. */
export function describeKieError(status: number | null, detail?: string) {
  const suffix = detail ? ` (${detail})` : "";
  switch (status) {
    case null:
      return "Could not reach the kie.ai API. Check your connection and retry.";
    case 400:
    case 422:
      return `kie.ai rejected the request${suffix}. Adjust the prompt or settings.`;
    case 401:
      return "kie.ai rejected the API key. Check KIE_API_KEY.";
    case 402:
      return "Your kie.ai account doesn't have enough credits. Top up at kie.ai, then retry.";
    case 404:
      return `kie.ai could not find this task or model${suffix}.`;
    case 429:
      return "kie.ai is rate limiting this account. Retry in a moment.";
    default:
      return status >= 500 ? `kie.ai had a server error (${status})${suffix}. Retry later.` : `kie.ai returned ${status}${suffix}.`;
  }
}

function isRetryable(status: number | null) {
  return status === null || status === 429 || status >= 500;
}

export type KieClientOptions = {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  timeoutMs?: number;
};

export function createKieClient(options: KieClientOptions) {
  const baseUrl = options.baseUrl ?? KIE_API_URL;
  const fetchImpl = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const maxAttempts = options.maxAttempts ?? 3;
  const timeoutMs = options.timeoutMs ?? 30_000;

  /** Returns the envelope's data. `retry: "rejected"` only retries a 429, so a submit never runs twice. */
  async function request(method: "GET" | "POST", path: string, init: { body?: unknown; retry?: "all" | "rejected" } = {}) {
    const retry = init.retry ?? "all";
    for (let attempt = 1; ; attempt++) {
      let status: number | null = null;
      let detail: string | undefined;
      try {
        const response = await fetchImpl(`${baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            Accept: "application/json",
            ...(init.body !== undefined && { "Content-Type": "application/json" }),
          },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
          signal: AbortSignal.timeout(timeoutMs),
          cache: "no-store",
        });
        const envelope = envelopeSchema.safeParse(await response.json().catch(() => null));
        if (response.ok && envelope.success && envelope.data.code === 200) return envelope.data.data;
        status = envelope.success ? envelope.data.code : response.status;
        if (status === 200) status = response.status === 200 ? 502 : response.status; // unrecognised body
        detail = envelope.success ? envelope.data.msg?.slice(0, 300) || undefined : undefined;
      } catch {
        if (retry === "all" && attempt < maxAttempts) {
          await sleep(backoff(attempt));
          continue;
        }
        throw new KieError(describeKieError(null), null, true);
      }
      const canRetry = retry === "all" ? isRetryable(status) : status === 429;
      if (canRetry && attempt < maxAttempts) {
        await sleep(backoff(attempt));
        continue;
      }
      throw new KieError(describeKieError(status, detail), status, isRetryable(status));
    }
  }

  return {
    /** Creates a task for a Market model, e.g. "kling-4.0/flash-keyframe-to-video". Returns the task id. */
    async createTask(model: string, input: Record<string, unknown>) {
      const data = z.object({ taskId: z.string().min(1) }).safeParse(await request("POST", "/api/v1/jobs/createTask", { body: { model, input }, retry: "rejected" }));
      if (!data.success) throw new KieError("kie.ai returned a response this app doesn't recognise.", null, false);
      return data.data.taskId;
    },

    async getTask(taskId: string): Promise<KieTask> {
      const data = taskSchema.safeParse(await request("GET", `/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`));
      if (!data.success) throw new KieError("kie.ai returned a task this app doesn't recognise.", null, false);
      const { failCode, ...rest } = data.data;
      return { ...rest, failCode: failCode == null || failCode === "" ? null : String(failCode) };
    },
  };
}

export type KieClient = ReturnType<typeof createKieClient>;

export function getKieClient(): KieClient | null {
  const config = getKieConfig();
  if (!config.configured) return null;
  return createKieClient({ apiKey: config.apiKey });
}

/**
 * kie.ai only takes images as public URLs and documents no upload API, so local start images are hosted
 * through Higgsfield's presigned upload, which returns a public URL.
 */
export async function uploadForKie(bytes: Uint8Array, contentType: string) {
  const higgsfield = getHiggsfieldClient();
  if (!higgsfield) {
    throw new KieError(
      "kie.ai needs the start image at a public URL, and this app hosts it through Higgsfield's upload. Add HF_API_KEY_ID and HF_API_KEY_SECRET to .env.local.",
      null,
      false,
    );
  }
  return higgsfield.uploadFile(bytes, contentType);
}

function backoff(attempt: number) {
  return Math.min(8000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
}
