"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { db } from "@/db";
import { productionScenes } from "@/db/schema";
import { continuityRules } from "@/lib/continuity/gate";
import { readTransitionDecision, TRANSITION_LABELS, TRANSITION_TYPES } from "@/lib/continuity/state";
import { loadSceneContinuity } from "@/server/continuity/scene";
import { updateSceneContinuity } from "@/server/qc/service";

import type { ActionResult } from "./ideas";

// Story Continuity Engine: the person's decisions about transitions. Nothing here calls a model or a provider.
// No auth yet: this app only runs locally.

const idSchema = z.uuid();
const DB_ERROR = "Could not reach the database. Is Postgres running (npm run db:up)?";

async function revalidateScene(sceneId: string) {
  const [row] = await db.select({ planId: productionScenes.planId }).from(productionScenes).where(eq(productionScenes.id, sceneId));
  if (!row) return;
  revalidatePath(`/production/${row.planId}`, "layout");
  revalidatePath("/stories", "layout");
}

/** Overrides how this scene follows the previous one; null goes back to the story check's plan. */
export async function setTransitionType(sceneId: string, type: string | null): Promise<ActionResult> {
  const id = idSchema.safeParse(sceneId);
  const parsed = z.enum(TRANSITION_TYPES).nullable().safeParse(type);
  if (!id.success || !parsed.success) return { ok: false, message: "Invalid transition" };
  try {
    const found = await updateSceneContinuity(id.data, (c) => ({
      ...c,
      // A different transition is a different decision: any earlier approval no longer applies.
      transition: { typeOverride: parsed.data, approval: null },
    }));
    if (!found) return { ok: false, message: "Scene not found" };
  } catch (error) {
    console.error("setTransitionType failed", error);
    return { ok: false, message: DB_ERROR };
  }
  await revalidateScene(id.data);
  return { ok: true, message: parsed.data ? `Transition set to "${TRANSITION_LABELS[parsed.data]}"` : "Transition follows the story check again" };
}

/** A person inspected the transition into this scene and accepts it as it is now (or withdraws that). */
export async function approveTransition(sceneId: string, approve: boolean): Promise<ActionResult> {
  const id = idSchema.safeParse(sceneId);
  if (!id.success) return { ok: false, message: "Invalid scene" };
  try {
    const continuity = await loadSceneContinuity(id.data);
    if (!continuity) return { ok: false, message: "Scene not found" };
    if (!continuity.transitionKey) return { ok: false, message: "The first scene has no transition to approve" };
    if (approve && continuity.gate.previous && !continuity.gate.previous.clip) {
      return { ok: false, message: `Scene ${continuity.gate.previous.number} has no approved clip yet` };
    }
    if (approve) {
      const start = continuity.inputs[continuity.index].startImage?.assetId ?? null;
      const critical = continuityRules(continuity.gate, start).filter((r) => r.status === "critical");
      if (critical.length) return { ok: false, message: `Resolve the critical issue first: ${critical[0].label}. ${critical[0].fix ?? ""}`.trim() };
    }
    const key = continuity.transitionKey;
    await updateSceneContinuity(id.data, (c) => ({
      ...c,
      transition: { ...readTransitionDecision(c.transition), approval: approve ? { key, approvedAt: new Date().toISOString() } : null },
    }));
  } catch (error) {
    console.error("approveTransition failed", error);
    return { ok: false, message: DB_ERROR };
  }
  await revalidateScene(id.data);
  return { ok: true, message: approve ? "Transition approved. Any change to it asks for a new approval." : "Approval withdrawn" };
}
