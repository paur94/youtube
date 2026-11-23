import { describe, expect, it } from "vitest";

import {
  aspectLabel,
  buildAssFile,
  buildJoinArgs,
  buildFilterGraph,
  buildRenderArgs,
  computeFraming,
  escapeAssText,
  isVertical916,
  parseLoudness,
  parseProbe,
} from "./short-video";

const settings = { zoom: 1, focusX: 50, focusY: 50 };

describe("computeFraming", () => {
  it("keeps the whole 16:9 frame at zoom 1", () => {
    const f = computeFraming(1280, 720, settings);
    expect(f).toMatchObject({ scaledW: 1080, scaledH: 608, visibleW: 1080, visibleH: 608, cropX: 0, cropY: 0, offsetX: 0, offsetY: 656, fillsFrame: false });
    expect(f.croppedFraction).toBe(0);
    expect(f.maxZoom).toBeCloseTo(3.16, 2);
  });

  it("fills the frame at max zoom and crops around the focus point", () => {
    const center = computeFraming(1280, 720, { ...settings, zoom: 10 });
    expect(center.fillsFrame).toBe(true);
    expect(center.visibleW).toBe(1080);
    expect(center.visibleH).toBe(1920);
    expect(center.croppedFraction).toBeGreaterThan(0.6);
    const left = computeFraming(1280, 720, { ...settings, zoom: 10, focusX: 0 });
    const right = computeFraming(1280, 720, { ...settings, zoom: 10, focusX: 100 });
    expect(left.cropX).toBe(0);
    expect(right.cropX).toBe(right.scaledW - 1080);
    expect(center.cropX).toBeGreaterThan(left.cropX);
    expect(center.cropX % 2).toBe(0);
  });

  it("treats a 9:16 source as already filling the frame", () => {
    const f = computeFraming(720, 1280, settings);
    expect(f.fillsFrame).toBe(true);
    expect(f.croppedFraction).toBe(0);
    expect(f.scale).toBeCloseTo(1.5);
  });
});

describe("FFmpeg command", () => {
  it("letterboxes on a blurred copy and burns in subtitles", () => {
    const graph = buildFilterGraph(computeFraming(1280, 720, settings), "overlay.ass");
    expect(graph).toContain("split=2[bgsrc][fgsrc]");
    expect(graph).toContain("gblur");
    expect(graph).toContain("overlay=0:656");
    expect(graph).toContain("[base]ass=overlay.ass,format=yuv420p[v]");
  });

  it("skips the background when the picture fills the frame", () => {
    const graph = buildFilterGraph(computeFraming(1280, 720, { ...settings, zoom: 10 }), null);
    expect(graph).not.toContain("gblur");
    expect(graph).toContain("crop=1080:1920:");
    expect(graph.endsWith("[base]format=yuv420p[v]")).toBe(true);
  });

  it("writes to the output path only and normalises loudness on request", () => {
    const args = buildRenderArgs({
      inputPath: "C:/media/scenes/a/clip.mp4",
      outputPath: "C:/media/shorts/b/out.mp4",
      framing: computeFraming(1280, 720, settings),
      subtitlesFile: null,
      normalizeAudio: true,
    });
    expect(args[args.indexOf("-i") + 1]).toBe("C:/media/scenes/a/clip.mp4");
    expect(args.at(-1)).toBe("C:/media/shorts/b/out.mp4");
    expect(args).toContain("0:a:0?");
    expect(args[args.indexOf("-af") + 1]).toMatch(/^loudnorm=I=-14/);
    const quiet = buildRenderArgs({ inputPath: "a", outputPath: "b", framing: computeFraming(1280, 720, settings), subtitlesFile: null, normalizeAudio: false });
    expect(quiet).not.toContain("-af");
  });
});

describe("audio edits", () => {
  const base = { inputPath: "clip.mp4", outputPath: "out.mp4", framing: computeFraming(1280, 720, settings), subtitlesFile: null };
  const music = { inputPath: "song.mp3", volume: 0.3, duck: true };
  const graphOf = (args: string[]) => args[args.indexOf("-filter_complex") + 1];

  it("drops the audio track when the clip is muted and there is no music", () => {
    const args = buildRenderArgs({ ...base, normalizeAudio: true, audio: { muteOriginal: true, sourceHasAudio: true, music: null, durationSeconds: 8 } });
    expect(args).toContain("-an");
    expect(args).not.toContain("0:a:0?");
    expect(args).not.toContain("-af");
  });

  it("loops the music, cuts it to the clip and ducks it under the voices", () => {
    const args = buildRenderArgs({ ...base, normalizeAudio: true, audio: { muteOriginal: false, sourceHasAudio: true, music, durationSeconds: 8 } });
    expect(args.slice(args.indexOf("-stream_loop"), args.indexOf("-stream_loop") + 4)).toEqual(["-stream_loop", "-1", "-i", "song.mp3"]);
    const graph = graphOf(args);
    expect(graph).toContain("[1:a]");
    expect(graph).toContain("volume=0.3,atrim=duration=8");
    expect(graph).toContain("afade=t=out:st=6.5:d=1.5");
    expect(graph).toContain("sidechaincompress");
    expect(graph).toMatch(/amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14.*\[a\]$/);
    expect(args[args.indexOf("[a]") - 1]).toBe("-map");
  });

  it("uses only the music when the clip is muted", () => {
    const args = buildRenderArgs({ ...base, normalizeAudio: false, audio: { muteOriginal: true, sourceHasAudio: true, music, durationSeconds: 8 } });
    const graph = graphOf(args);
    expect(graph).not.toContain("[0:a:0]");
    expect(graph).toContain("[music]alimiter=limit=0.95[a]");
  });

  it("numbers the music input after the overlay images", () => {
    const args = buildRenderArgs({
      ...base,
      normalizeAudio: false,
      overlays: { placements: [{ imagePath: "overlay-0.png", x: 0, y: 0, start: 0, end: 2, fadeIn: 0, fadeOut: 0 }], durationSeconds: 8, fps: 30 },
      audio: { muteOriginal: false, sourceHasAudio: true, music: { ...music, duck: false }, durationSeconds: 8 },
    });
    expect(graphOf(args)).toContain("[2:a]");
    expect(graphOf(args)).not.toContain("sidechaincompress");
  });

  it("keeps the old command when nothing is edited", () => {
    const plain = buildRenderArgs({ ...base, normalizeAudio: true });
    const unedited = buildRenderArgs({ ...base, normalizeAudio: true, audio: { muteOriginal: false, sourceHasAudio: true, music: null, durationSeconds: 8 } });
    expect(unedited).toEqual(plain);
  });
});

describe("joining scene clips", () => {
  it("fits every clip into the first frame, fills missing audio and cuts to exact lengths", () => {
    const args = buildJoinArgs({
      clips: [
        { inputPath: "a.mp4", durationSeconds: 8, hasAudio: true },
        { inputPath: "b.mp4", durationSeconds: 6.5, hasAudio: false },
      ],
      width: 1279,
      height: 720,
      fps: 24,
      outputPath: "out.mp4",
    });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(args.filter((a) => a === "-i")).toHaveLength(3);
    expect(args).toContain("anullsrc=r=48000:cl=stereo");
    expect(graph).toContain("scale=1280:720:force_original_aspect_ratio=decrease");
    expect(graph).toContain("trim=duration=6.5");
    expect(graph).toContain("[2:a]aformat");
    expect(graph).toContain("[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]");
    expect(args.at(-1)).toBe("out.mp4");
  });

  it("crossfades or dips between clips, overlapping them by the transition length", () => {
    const clips = [
      { inputPath: "a.mp4", durationSeconds: 8, hasAudio: true },
      { inputPath: "b.mp4", durationSeconds: 6, hasAudio: true },
      { inputPath: "c.mp4", durationSeconds: 5, hasAudio: true },
    ];
    const graphOf = (args: string[]) => args[args.indexOf("-filter_complex") + 1];
    const fade = graphOf(
      buildJoinArgs({
        clips,
        width: 1280,
        height: 720,
        fps: 24,
        outputPath: "o",
        transition: { transition: "crossfade", transitionSeconds: 0.8 },
      }),
    );
    expect(fade).not.toContain("concat=");
    expect(fade).toContain("[v0][v1]xfade=transition=fade:duration=0.8:offset=7.2[vx1]");
    expect(fade).toContain("[vx1][v2]xfade=transition=fade:duration=0.8:offset=12.4[v]");
    expect(fade).toContain("[ax1][a2]acrossfade=d=0.8:c1=tri:c2=tri[a]");
    const dip = graphOf(
      buildJoinArgs({
        clips,
        width: 1280,
        height: 720,
        fps: 24,
        outputPath: "o",
        transition: { transition: "dip", transitionSeconds: 1 },
      }),
    );
    expect(dip).toContain("xfade=transition=fadeblack:duration=1:offset=7");
    const cut = graphOf(
      buildJoinArgs({
        clips,
        width: 1280,
        height: 720,
        fps: 24,
        outputPath: "o",
        transition: { transition: "cut", transitionSeconds: 1 },
      }),
    );
    expect(cut).toContain("concat=n=3:v=1:a=1[v][a]");
  });

  it("needs at least two clips", () => {
    expect(() => buildJoinArgs({ clips: [{ inputPath: "a", durationSeconds: 1, hasAudio: true }], width: 2, height: 2, fps: 30, outputPath: "o" })).toThrow();
  });
});

describe("ASS subtitles", () => {
  it("escapes override braces and line breaks", () => {
    expect(escapeAssText("Hi {there}\nfriend \\N")).toBe("Hi (there)\\Nfriend /N");
  });

  it("contains the hook and timed captions", () => {
    const ass = buildAssFile({
      cues: [{ start: 1.5, end: 3.25, text: "A rectangle!" }],
      hook: "Can Mila make a rocket?",
      hookSeconds: 2.5,
      framing: computeFraming(1280, 720, settings),
    });
    expect(ass).toContain("PlayResX: 1080");
    expect(ass).toContain("Dialogue: 1,0:00:00.00,0:00:02.50,Hook,,0,0,0,,{\\fad(150,300)}Can Mila make a rocket?");
    expect(ass).toContain("Dialogue: 0,0:00:01.50,0:00:03.25,Caption,,0,0,0,,A rectangle!");
  });
});

describe("probe parsing", () => {
  it("reads video and audio streams", () => {
    const probe = parseProbe(
      JSON.stringify({
        streams: [
          { codec_type: "video", codec_name: "h264", width: 1280, height: 720, avg_frame_rate: "24/1" },
          { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2 },
        ],
        format: { duration: "15.041667", size: "5242880" },
      }),
    );
    expect(probe).toEqual({
      durationSeconds: 15.04,
      width: 1280,
      height: 720,
      fps: 24,
      videoCodec: "h264",
      hasAudio: true,
      audioCodec: "aac",
      sampleRate: 48000,
      channels: 2,
      sizeBytes: 5242880,
    });
  });

  it("swaps dimensions for rotated phone videos and handles no audio", () => {
    const probe = parseProbe(
      JSON.stringify({ streams: [{ codec_type: "video", width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }], format: {} }),
    );
    expect([probe.width, probe.height, probe.hasAudio, probe.durationSeconds]).toEqual([1080, 1920, false, null]);
  });

  it("labels aspect ratios", () => {
    expect(aspectLabel(1280, 720)).toBe("16:9");
    expect(aspectLabel(1080, 1920)).toBe("9:16");
    expect(isVertical916(1080, 1920)).toBe(true);
    expect(isVertical916(1280, 720)).toBe(false);
  });
});

describe("loudness parsing", () => {
  const summary = `[Parsed_ebur128_0 @ 000001] Summary:

  Integrated loudness:
    I:         -16.4 LUFS
    Threshold: -26.7 LUFS

  Loudness range:
    LRA:         4.1 LU
    Threshold: -36.8 LUFS

  True peak:
    Peak:       -1.2 dBFS`;

  it("reads the ebur128 summary", () => {
    expect(parseLoudness(`frame lines...\n${summary}`)).toEqual({ integratedLufs: -16.4, truePeakDbfs: -1.2, loudnessRangeLu: 4.1, silent: false });
  });

  it("detects silence and missing output", () => {
    expect(parseLoudness(summary.replace("-16.4 LUFS", "-inf LUFS"))?.silent).toBe(true);
    expect(parseLoudness("no summary here")).toBeNull();
  });
});
