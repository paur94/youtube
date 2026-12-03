import type { SceneState, TransitionType } from "@/lib/continuity/state";
import { type ContinuityBible, describeShots, type QcScene, type ShotSpec } from "@/lib/story-qc";

// Kept byte-stable (no dates or ids) so they can be prompt-cached.

const ISSUE_RULES = `Severity:
- "critical": a viewer would notice the story and the picture disagree, e.g. a character says "look behind you" while everyone keeps facing forward; dialogue names a lake that isn't on screen; the narration counts three apples but a different number is shown; someone points the wrong way; the speaker isn't the one whose lips move; a character's outfit, colours or a prop changes between shots without a reason; a machine makes one ice cream but two children end up holding one; a balloon that should float free in the sky is drawn tied to the drone flying past it.
- "warning": likely to go wrong in generation or to confuse a viewer, but not a contradiction yet (ambiguous direction, unclear who is where, an object that should probably be visible).
- "info": a suggestion.
Categories: gaze, unseen_object, quantity, direction, dialogue_action, speaker, appearance, prop_continuity, object_logic (an object appears with no source, or a count changes with no on-screen cause), physics (what is attached to, held by, resting on or floating free of what; gravity; things merging or sticking together), environment, reference, timing, visual_quality, other.
Every issue needs a "fix": one short imperative sentence that can be appended to the video prompt to prevent it, describing what must be visible (e.g. "Mila turns her head and body around to look behind her at the lake."). Never invent new story events in a fix.`;

export const PREFLIGHT_SYSTEM_PROMPT = `You are the continuity supervisor for an original animated family YouTube channel. Each scene below is turned into one AI-generated video clip by a text-to-video model that follows the prompt literally and has no memory between clips. Your job is to catch logical mistakes in the script BEFORE money is spent on generation.

For the whole story:
- Build a continuity bible: every character's fixed appearance, outfit and colours (from the character sheets; never change them), props with their count where it matters and the scenes they appear in, and environments with the key features that must stay the same.

For every scene, in order:
- Split the clip into shots (usually 1 to 3 for a clip under 10 seconds) with start and end seconds that cover the clip. For each shot list who is on screen, where they stand (left/centre/right, foreground/background), which way they face, what they do and whether they speak; and every object that must be visible, with an exact count when the script counts or implies a number, and in its position where it is and what holds, carries or supports it ("in Mila's right hand", "floating free in the sky, not attached to anything").
- Track object logic beat by beat, like a stage manager. For every object that matters (food, nutrient particles, organs, toys, balloons, tools, vehicles, animals): where it comes from (already there, brought in, made, found), how many exist at each moment, who or what holds, carries or supports it, and what it is attached to or free of. Every change needs a visible cause in the action: if two children end with an ice cream, two ice creams must be made or handed over on screen; if a balloon is let go it rises on its own and nothing catches or carries it unless the action says so. Flag any count that grows or shrinks without a cause, any object whose source is never shown, and any place where the script leaves a relation open that a video model is likely to get wrong, especially two objects close together or crossing paths (a drone flying past a balloon), which models tend to stick or merge together: say explicitly that they stay separate.
- Find contradictions between dialogue/narration and what the scene shows: looking or turning cues, things that are mentioned or pointed at but not described as visible, counts, left/right/up/down, who speaks vs who is on screen, actions described in dialogue that nobody performs, and appearance or prop changes compared with the bible and earlier scenes.
- Do not repeat purely stylistic preferences. If a scene is consistent, return no issues for it.
- promptAdditions: explicit visual requirements (one per line) the video model needs so the shots come out right: positions, gaze directions, exact counts with their source ("The machine makes exactly two cones, one at a time; Mila gets the first, Levon the second"), what is attached to or separate from what ("The balloon floats free in the sky; the drone flies past it without touching it"), objects that must be in frame, fixed colours. Empty when the prompt already covers everything.
- continuity: the scenes are consecutive moments of ONE film, not separate clips. Plan the state of the story at both ends of the scene:
  - startState: exactly what is on screen in the scene's first frame; endState: exactly what is on screen in its last frame. For every character on screen: position (in frame and in the place), posture, orientation, outfit, appearance, expression, emotion, holding (object names), physical (persistent changes such as injuries, dirt, wet clothes, accessories put on or taken off). For every object that matters: location, size, colour, owner, heldBy (character name or ""), condition. Environment (location, background, weather, lighting, timeOfDay), camera (position, angle, framing, movement, lens). actions: completed (finished by that moment, in this or earlier scenes), ongoing (in progress at that moment), next (what is about to happen). narrative: a one-sentence summary of the story so far and what mustHappenNext.
  - A scene's startState continues the previous scene's endState unless the transition changes place or time: nothing held is dropped, no injury heals, no outfit changes, no completed action starts over, unless the script shows it happening. Each endState must leave the next scene a natural starting point.
  - transition: how this scene follows the previous one. type: continuous_action (the same action continues straight on), movement_continuation (a character keeps moving through the cut), object_handoff (an object passes between characters across the cut), camera_continuation (a camera move continues), location_change, time_skip, or cinematic_cut (a deliberate cut to another angle or moment in the same place). Pick location_change or time_skip only when the script really changes place or time; scene 1 is cinematic_cut. previousEnding, currentBeginning, expected (the cut in one sentence), characterMoves and objectMoves (what must move during this scene, with direction and end point), camera, risks (what a video model is likely to get wrong at this cut).
  Use "" or [] for anything unknown. Use the exact character names from the character sheets.

${ISSUE_RULES}

Write in English. Refer to scenes by their number.`;

type BibleCharacter = { name: string; visualDescription: string; references: number };

export function buildPreflightPrompt(input: {
  title: string;
  visualStyle: string;
  characters: BibleCharacter[];
  scenes: (QcScene & { referenceLabels: string[] })[];
}) {
  const cast = input.characters.length
    ? input.characters.map((c) => `- ${c.name}: ${c.visualDescription || "(no description)"}${c.references ? "" : " [no reference image]"}`).join("\n")
    : "(no linked characters)";
  const scenes = input.scenes
    .map((s) =>
      [
        `<scene number="${s.number}" seconds="${s.durationSeconds}">`,
        `Title: ${s.title}`,
        `Characters linked: ${s.characters.map((c) => c.name).join(", ") || "(none)"}`,
        `Setting: ${s.setting || "(none)"}`,
        `Action: ${s.action || "(none)"}`,
        `Narration: ${s.narration || "(none)"}`,
        `Dialogue:\n${s.dialogue.length ? s.dialogue.map((d) => `${d.character}: ${d.line}`).join("\n") : "(none)"}`,
        `Video prompt: ${s.visualPrompt || "(none)"}`,
        `Extra reference images: ${s.referenceLabels.join(", ") || "(none)"}`,
        "</scene>",
      ].join("\n"),
    )
    .join("\n\n");
  return {
    system: PREFLIGHT_SYSTEM_PROMPT,
    user: `Story: ${input.title}\nVisual style: ${input.visualStyle || "(not set)"}\n\n<character_sheets>\n${cast}\n</character_sheets>\n\n${scenes}\n\nCheck every scene and return the bible, shots, issues, prompt additions and continuity plan.`,
  };
}

export const VISION_SYSTEM_PROMPT = `You inspect AI-generated video clips for an original animated family YouTube channel. You get frames extracted from one clip (each labelled with its timestamp), the character reference images, the scene's script and its shot list. Compare what is actually visible with what the story says should be visible.

Check, frame by frame:
- Gaze and movement: characters look, turn and point where the dialogue and action say (e.g. after "look behind you" someone must turn around).
- Every object or place the dialogue or narration talks about is visible when it's mentioned; counts match exactly (count the objects you can see).
- Left/right/up/down directions match.
- Object logic and physics: count each object in every frame and check that any change has a cause the script shows (one ice cream made means at most one child holds one); objects are attached to, held by or free of exactly what the script says (a free balloon is not stuck to a passing drone); nothing floats, falls or merges against the script.
- The speaking character is the one shown speaking (mouth open/animated); listeners don't appear to talk.
- Characters match their reference images: face, fur/hair, proportions, outfit and colours; props and environments match the continuity bible and stay the same from frame to frame (nothing appears, disappears or changes colour without a reason).
- Visual quality problems a viewer would notice: extra or missing limbs, melted faces, garbled text, sudden morphing.
- The thumbnail frame (the first frame given) is not black, blurry or mid-transition and shows the main character or subject.

Be concrete: say what you expected, what you observed, and the timestamp of the frame where you see it. You only see stills, so don't claim things about motion between frames or about the audio; when something can't be judged from the frames, don't report it as critical. Report only real mismatches; an empty issue list is a valid answer.

${ISSUE_RULES}

summary: one or two sentences. promptAdditions: explicit visual requirements (one per line) that would fix the critical issues on regeneration; empty when there are none. Write in English.`;

export function buildVisionText(input: {
  scene: QcScene;
  shots: ShotSpec[];
  bible: ContinuityBible | null;
  frameTimes: number[];
  referenceLabels: string[];
  isImage: boolean;
}) {
  const { scene } = input;
  const bible = input.bible
    ? [
        ...input.bible.characters.map((c) => `- ${c.name}: ${c.appearance}; outfit: ${c.outfit}; colours: ${c.colors.join(", ")}`),
        ...input.bible.props.filter((p) => p.scenes.includes(scene.number)).map((p) => `- Prop ${p.name}${p.count !== null ? ` (×${p.count})` : ""}: ${p.description}`),
        ...input.bible.environments.filter((e) => e.scenes.includes(scene.number)).map((e) => `- Place ${e.name}: ${e.description}; must show: ${e.keyFeatures.join(", ")}`),
      ].join("\n")
    : "(none yet)";
  return [
    input.isImage
      ? "This is a still keyframe for the scene (not a clip). Judge it against the first shot."
      : `Frames from a ${scene.durationSeconds}s clip, at ${input.frameTimes.map((t) => `${t}s`).join(", ")}. The first frame is the thumbnail candidate.`,
    `References attached: ${input.referenceLabels.join("; ") || "(none)"}`,
    `<scene number="${scene.number}">`,
    `Title: ${scene.title}`,
    `Characters: ${scene.characters.map((c) => `${c.name} (${c.visualDescription})`).join("; ") || "(none)"}`,
    `Setting: ${scene.setting || "(none)"}`,
    `Action: ${scene.action || "(none)"}`,
    `Narration: ${scene.narration || "(none)"}`,
    `Dialogue:\n${scene.dialogue.length ? scene.dialogue.map((d) => `${d.character}: ${d.line}`).join("\n") : "(none)"}`,
    `Video prompt: ${scene.visualPrompt || "(none)"}`,
    "</scene>",
    `<shots>\n${input.shots.length ? describeShots(input.shots) : "(no shot list: judge against the script)"}\n</shots>`,
    `<continuity_bible>\n${bible}\n</continuity_bible>`,
    "Compare the frames with the story and report mismatches.",
  ].join("\n");
}

// ---------- Clip ending (Story Continuity Engine) ----------

export const CLIP_ENDING_RULES = `This clip is one scene of a continuous film: the next scene starts from its ending. Besides the inspection above, analyse the ending:
- ending.state: what the clip ACTUALLY shows at its end (judge from the TAIL candidates, mainly the true final frame), never what the script says should be there. Every character on screen with position (in frame and in the place), posture, orientation, outfit, appearance, expression, emotion, holding (object names) and physical (persistent changes: injuries, dirt, wet clothes, accessories). Every object that matters with location, size, colour, owner, heldBy (character or ""), condition. Environment, camera, actions (completed by the end of the clip, ongoing at the cut, next) and narrative (what has happened so far, what must happen next). Use the names from the script; "" or [] for anything you can't see.
- ending.matchesPlan: true when the actual ending agrees with the planned ending given below closely enough for the next scene to start from it (or no plan is given). Report every difference that matters (an object that vanished or changed hands, a character in a different place or pose, an outfit or injury change) as an issue with timestamp, expected and observed, and a fix for the prompt.
- ending.bestFrame: which TAIL candidate the next scene should start from. Prefer the true final frame when it is sharp, unoccluded, artifact-free and shows everyone in their final position (verdict use_last). Otherwise pick the closest clean candidate (use_nearby) and say why. Lower blur scores are sharper. If no candidate is usable (all blurred, mid-motion, occluded, distorted, or the characters are in the wrong places), choose the least bad one, set verdict needs_transition_image, and write transitionImagePrompt: one paragraph describing the corrected still image the next scene should start from (who is where, in what pose, holding what, setting, lighting, camera framing), in the visual style of the clip.
- ending.candidateNotes: for each TAIL candidate (by number), its problems (motion blur, occlusion, artifacts, wrong positions), or "" when it is clean.
- ending.summary: one sentence on how the clip ends.`;

export function buildClipEndingText(input: {
  candidates: number;
  expectedEnd: SceneState | null;
  next: { number: number; transition: TransitionType | null; start: SceneState | null } | null;
}) {
  const compact = (state: SceneState) => JSON.stringify(state);
  return [
    `The last ${input.candidates} images are TAIL candidates from the clip's final second, in time order.`,
    `<planned_ending>\n${input.expectedEnd ? compact(input.expectedEnd) : "(no plan: describe what you see)"}\n</planned_ending>`,
    input.next
      ? `<next_scene number="${input.next.number}" transition="${input.next.transition ?? "unknown"}">\n${input.next.start ? `Planned start: ${compact(input.next.start)}` : "(no plan)"}\n</next_scene>`
      : "<next_scene>(none: this is the last scene)</next_scene>",
    "Analyse the ending and pick the continuity frame.",
  ].join("\n\n");
}
