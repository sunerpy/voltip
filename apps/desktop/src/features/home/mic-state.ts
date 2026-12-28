import { type DictationPhase, type HomeOutcome, homeAnswerOutcome } from "@voltip/shared";
import type { MicButtonState } from "@voltip/ui";

/** Home Assistant did a part of it or none: the alert, never the check. It asked something back: the
 *  microphone, for the answer. */
const HOME_BUTTON: Readonly<Record<HomeOutcome, MicButtonState>> = {
  done: "done",
  partial: "error",
  asking: "idle",
  failed: "error",
};

/** The microphone button for where a take is; `blocked` when none can start. */
export function micButtonState(phase: DictationPhase, blocked: boolean): MicButtonState {
  switch (phase.phase) {
    case "listening":
      return "recording";
    case "processing":
      return phase.stage === "refining" ? "polishing" : "transcribing";
    case "done":
      return "done";
    case "answered":
      return HOME_BUTTON[homeAnswerOutcome(phase.answer)];
    case "failed":
      return "error";
    default:
      return blocked ? "error" : "idle";
  }
}
