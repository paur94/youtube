import { describe, expect, it } from "vitest";

import { getHiggsfieldModel } from "./higgsfield";
import { estimateKieCost, KIE_OUTPUT_TTL_MS, kieToRemoteStatus } from "./kie";

describe("kieToRemoteStatus", () => {
  it("maps pending states", () => {
    expect(kieToRemoteStatus({ taskId: "t", state: "waiting" })).toEqual({ status: "queued" });
    expect(kieToRemoteStatus({ taskId: "t", state: "queuing" })).toEqual({ status: "queued" });
    expect(kieToRemoteStatus({ taskId: "t", state: "generating" })).toEqual({ status: "in_progress" });
  });

  it("reads the video from the resultJson string and expires it after 14 days", () => {
    const remote = kieToRemoteStatus({
      taskId: "t",
      state: "success",
      resultJson: JSON.stringify({ resultUrls: ["https://tempfile.kie.ai/clip.mp4"] }),
      completeTime: 1_700_000_000_000,
    });
    expect(remote).toEqual({
      status: "completed",
      video: { url: "https://tempfile.kie.ai/clip.mp4" },
      expires_at: new Date(1_700_000_000_000 + KIE_OUTPUT_TTL_MS).toISOString(),
    });
  });

  it("treats unreadable results as no output", () => {
    expect(kieToRemoteStatus({ taskId: "t", state: "success", resultJson: "not json" })).toMatchObject({ status: "completed", video: null });
  });

  it("reports failures with code and message, and moderation as nsfw", () => {
    expect(kieToRemoteStatus({ taskId: "t", state: "fail", failCode: "400", failMsg: "bad frame" })).toEqual({
      status: "failed",
      error: "400: bad frame",
    });
    expect(kieToRemoteStatus({ taskId: "t", state: "fail", failMsg: "Content flagged as sensitive" })).toEqual({ status: "nsfw" });
  });
});

describe("estimateKieCost", () => {
  it("bills Kling 4.0 Flash per second", () => {
    const flash = getHiggsfieldModel("kie-kling-4-flash-i2v")!;
    expect(estimateKieCost(flash, { duration: 10 })).toBe(0.85);
    expect(estimateKieCost(flash, {})).toBeNull();
  });
});
