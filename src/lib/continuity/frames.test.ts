import { describe, expect, it } from "vitest";

import { parseBlurdetect, pickTailCandidates } from "./frames";

describe("parseBlurdetect", () => {
  it("pairs frame times with blur scores", () => {
    const out = "frame:0    pts:0       pts_time:0\nlavfi.blur=5.911230\r\nframe:1    pts:512     pts_time:0.0416667\nlavfi.blur=5.937952\n";
    expect(parseBlurdetect(out)).toEqual([
      { time: 0, blur: 5.91123 },
      { time: 0.0416667, blur: 5.937952 },
    ]);
  });

  it("keeps frames without a score", () => {
    expect(parseBlurdetect("frame:0 pts:0 pts_time:1.5\n")).toEqual([{ time: 1.5, blur: null }]);
  });
});

describe("pickTailCandidates", () => {
  const frames = Array.from({ length: 25 }, (_, i) => ({ time: 4 + i * 0.04, blur: i === 20 ? 1 : 5 + (i % 3) }));

  it("always includes the true last frame and the sharpest frame of each window", () => {
    const picked = pickTailCandidates(frames, 5);
    expect(picked).toHaveLength(5);
    expect(picked.at(-1)).toMatchObject({ time: frames.at(-1)!.time, last: true });
    expect(picked.some((p) => p.time === frames[20].time)).toBe(true);
    expect(picked.map((p) => p.time)).toEqual([...picked.map((p) => p.time)].sort((a, b) => a - b));
  });

  it("handles very short tails", () => {
    expect(pickTailCandidates([])).toEqual([]);
    expect(pickTailCandidates([{ time: 2, blur: 3 }])).toEqual([{ time: 2, blur: 3, last: true }]);
  });
});
