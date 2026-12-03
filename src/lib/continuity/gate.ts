import { type ContinuityFinding, FINDING_AREA_LABELS } from "./compare";
import { type FrameVerdict, requiresVisualMatch, TRANSITION_LABELS, type TransitionType } from "./state";

// Continuity checks of the pre-generation gate (group "continuity"). Free and instant: they read stored states and
// the chosen start image, and never call a model. The gate's AI review adds a visual comparison on top.

export type TransitionSource = "override" | "plan" | "default";

/** Serialisable: computed on the server once per scene, evaluated per start-image pick in the browser too. */
export type ContinuityGateContext = {
  sceneNumber: number;
  sceneCount: number;
  /** Effective transition into this scene; null for the first scene. */
  transition: { type: TransitionType; source: TransitionSource } | null;
  /** The story check planned this scene's start, end and transition against the current script. */
  planCurrent: boolean;
  previous: {
    number: number;
    /** The clip the story continues from (the scene's final clip, else its newest approved clip). */
    clip: {
      assetId: string;
      revision: number;
      analyzed: boolean;
      verdict: FrameVerdict | null;
      bestTime: number | null;
      matchesPlan: boolean | null;
    } | null;
  } | null;
  /** Start images saved from a scene clip's frame: image id → the clip and the time it was taken at. */
  lastFrames: Record<string, { clipId: string; sceneNumber: number; time: number | null }>;
  /** Previous ending (actual when analysed, else planned) against this scene's planned start. */
  startFindings: ContinuityFinding[];
  startFindingsSource: "clip" | "plan" | null;
  /** This scene's planned ending against the next scene's planned start. */
  endFindings: ContinuityFinding[];
  nextNumber: number | null;
  /** Linked characters with no approved reference image. */
  missingReferences: string[];
};

export type ContinuityRule = {
  status: "critical" | "warning" | "passed";
  label: string;
  detail: string;
  fix?: string;
};

/** Frames this close are the same frame (one frame at 24 fps is ~0.04 s). */
const SAME_FRAME_SECONDS = 0.06;

export function continuityRules(ctx: ContinuityGateContext, startAssetId: string | null): ContinuityRule[] {
  const out: ContinuityRule[] = [];
  const add = (status: ContinuityRule["status"], label: string, detail: string, fix?: string) => out.push({ status, label, detail, ...(fix ? { fix } : {}) });

  if (!ctx.transition || !ctx.previous) {
    add("passed", ctx.sceneCount > 1 ? "Opening scene" : "Single-scene story", "No previous clip to continue from.");
  } else {
    const { type, source } = ctx.transition;
    const prev = ctx.previous;
    const matched = requiresVisualMatch(type);
    const label = TRANSITION_LABELS[type];
    const from = startAssetId ? ctx.lastFrames[startAssetId] : undefined;

    if (!ctx.planCurrent && source !== "override") {
      add(
        "warning",
        "No continuity plan",
        `The story check hasn't planned scene ${ctx.sceneNumber}'s start, end and transition against the current script, so "${label}" is a guess.`,
        "Run the story check on the plan page, or choose the transition type yourself.",
      );
    }

    // 1. Is the starting frame appropriate for this kind of transition?
    if (matched) {
      if (!prev.clip) {
        add("warning", `Scene ${prev.number} has no clip yet`, `A ${label.toLowerCase()} starts on scene ${prev.number}'s last frame, which doesn't exist yet.`, `Generate and approve scene ${prev.number} first.`);
      } else if (!prev.clip.analyzed) {
        add(
          "critical",
          `Scene ${prev.number}'s ending not analysed`,
          `Clip r${prev.clip.revision} of scene ${prev.number} was never inspected, so its actual ending, best start frame and states are unknown. Its prompt may not have been followed.`,
          `Inspect clip r${prev.clip.revision} of scene ${prev.number} ("Inspect vs story"), or dismiss to continue from the planned state.`,
        );
      } else {
        if (prev.clip.verdict === "needs_transition_image") {
          add(
            "warning",
            "No clean frame to continue from",
            `None of the last frames of scene ${prev.number} is a good start (blur, occlusion or wrong positions).`,
            "Generate a corrected transition image from the suggested prompt on the Continuity card and use it as the start image.",
          );
        }
        if (prev.clip.matchesPlan === false) {
          add(
            "warning",
            `Scene ${prev.number} ended differently than planned`,
            "Its actual ending differs from the planned one; this scene's prompt now continues from what the clip really shows.",
            "Check that this scene's action still makes sense from the actual ending.",
          );
        }
      }

      if (!from) {
        add(
          "warning",
          "Doesn't start on the previous frame",
          `The transition is "${label}", but the start image isn't a frame of scene ${prev.number}'s clip, so positions and lighting may jump.`,
          `Send a frame of scene ${prev.number}'s clip here ("Use recommended frame"), or change the transition type if a cut is intended.`,
        );
      } else if (prev.clip && from.clipId !== prev.clip.assetId) {
        add(
          "critical",
          "Start frame is from an older clip",
          `The start image comes from a clip of scene ${from.sceneNumber} that is no longer the one the story continues from (r${prev.clip.revision}).`,
          `Send the frame of clip r${prev.clip.revision} to this scene again.`,
        );
      } else if (
        prev.clip?.verdict === "use_nearby" &&
        prev.clip.bestTime !== null &&
        from.time !== null &&
        Math.abs(from.time - prev.clip.bestTime) > SAME_FRAME_SECONDS
      ) {
        add("warning", "Not the recommended frame", `The inspection recommends the frame at ${prev.clip.bestTime.toFixed(2)}s.`, "Send the recommended frame instead.");
      } else {
        add("passed", "Starts on the previous clip's frame", `Continues scene ${prev.number} seamlessly (${label}).`);
      }
    } else if (from) {
      add(
        "warning",
        "Starts on the previous frame across a cut",
        `The transition is "${label}", but the clip starts on scene ${prev.number}'s last frame, so the change of ${type === "time_skip" ? "time" : type === "location_change" ? "place" : "shot"} won't show.`,
        "Use this scene's own keyframe, or set the transition to a continuous type.",
      );
    } else {
      add("passed", label, "No visual matching with the previous frame is needed; identity, outfits and story state still carry over.");
    }

    // 2-3. Character and object states against the previous ending.
    if (ctx.startFindingsSource) {
      const planned = ctx.startFindingsSource === "plan";
      for (const f of ctx.startFindings) {
        add(
          // Two plans disagreeing is a risk, not a fact: only the clip's real ending can be critical.
          planned && f.status === "critical" ? "warning" : f.status,
          `${FINDING_AREA_LABELS[f.area]}: ${f.label}`,
          `${f.detail}${planned ? ` (planned ending; scene ${prev.number}'s clip isn't analysed)` : ""}`,
          f.fix,
        );
      }
      if (!ctx.startFindings.length) {
        add("passed", "States carry over", `Characters, objects and physical state match scene ${prev.number}'s ${planned ? "planned" : "actual"} ending.`);
      }
    }
  }

  // 5. Does this scene's planned ending lead into the next scene?
  if (ctx.nextNumber !== null) {
    for (const f of ctx.endFindings) {
      add("warning", `Ending vs scene ${ctx.nextNumber}: ${f.label}`, f.detail, f.fix);
    }
    if (!ctx.endFindings.length && ctx.planCurrent) add("passed", `Ending leads into scene ${ctx.nextNumber}`, "The planned ending matches the next scene's planned start.");
  }

  // 7. Required references.
  if (ctx.missingReferences.length) {
    add(
      "warning",
      "Missing character references",
      `No approved reference image for ${ctx.missingReferences.join(", ")}, so their identity can drift between scenes.`,
      "Approve a reference image for each character on the Characters page.",
    );
  }
  return out;
}
