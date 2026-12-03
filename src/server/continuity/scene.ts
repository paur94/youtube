import "server-only";

import { getHiggsfieldModel } from "@/lib/higgsfield";
import { loadSceneQc } from "@/server/qc/service";

import { sceneContinuity } from "./service";

// Per-scene entry points for code that only has a scene id (actions, submissions). Kept apart from ./service so
// the QC service can use ./service without an import cycle.

export async function loadSceneContinuity(sceneId: string) {
  const loaded = await loadSceneQc(sceneId);
  return loaded ? sceneContinuity(loaded, sceneId) : null;
}

/** The continuity section of the clip prompt for this scene and model ("" when nothing applies). */
export async function continuitySectionFor(sceneId: string, modelId: string) {
  const model = getHiggsfieldModel(modelId);
  if (!model || model.output !== "video") return "";
  const continuity = await loadSceneContinuity(sceneId);
  return continuity?.section(model.input === "image") ?? "";
}
