// Picking the frame the next scene starts from. FFmpeg measures blur on every frame of the clip's last second
// (free, local); these helpers turn that into a handful of candidates for the inspector to judge visually.

export type MeasuredFrame = { time: number; blur: number | null };

/** Seconds at the end of a clip that are searched for a continuity frame. */
export const TAIL_SECONDS = 1.2;
/** Candidates sent to the inspector: enough to skip a blurred or occluded frame, few enough to stay cheap. */
export const TAIL_CANDIDATES = 5;

/**
 * Parses `blurdetect,metadata=print:file=-` output into frame times (relative to where decoding started) and
 * blur scores. Lines come in pairs: "frame:N pts:P pts_time:T" then "lavfi.blur=B".
 */
export function parseBlurdetect(output: string): MeasuredFrame[] {
  const frames: MeasuredFrame[] = [];
  for (const line of output.split(/\r?\n/)) {
    const time = /pts_time:(-?[\d.]+)/.exec(line);
    if (time) {
      frames.push({ time: Number(time[1]), blur: null });
      continue;
    }
    const blur = /lavfi\.blur=([\d.]+)/.exec(line);
    if (blur && frames.length) frames[frames.length - 1].blur = Number(blur[1]);
  }
  return frames.filter((f) => Number.isFinite(f.time));
}

/**
 * The true last frame plus the sharpest frame of each earlier window, newest first in priority but returned in
 * time order. `frames` carry absolute clip times.
 */
export function pickTailCandidates(frames: MeasuredFrame[], count = TAIL_CANDIDATES): (MeasuredFrame & { last: boolean })[] {
  if (!frames.length) return [];
  const sorted = [...frames].sort((a, b) => a.time - b.time);
  const last = sorted[sorted.length - 1];
  const rest = sorted.slice(0, -1);
  const picked: (MeasuredFrame & { last: boolean })[] = [{ ...last, last: true }];
  if (rest.length && count > 1) {
    const span = last.time - rest[0].time;
    const windows = count - 1;
    for (let w = 0; w < windows; w++) {
      // Windows walk back from the end: [end - (w+1)·step, end - w·step).
      const hi = last.time - (span * w) / windows;
      const lo = last.time - (span * (w + 1)) / windows;
      const inWindow = rest.filter((f) => f.time < hi && f.time >= lo - 1e-6 && !picked.some((p) => p.time === f.time));
      if (!inWindow.length) continue;
      const sharpest = inWindow.reduce((best, f) => ((f.blur ?? Infinity) < (best.blur ?? Infinity) ? f : best));
      picked.push({ ...sharpest, last: false });
    }
  }
  return picked.sort((a, b) => a.time - b.time);
}

/** Rounded so the same frame keeps the same id across runs and JSON round-trips. */
export function roundTime(t: number) {
  return Math.round(t * 1000) / 1000;
}
