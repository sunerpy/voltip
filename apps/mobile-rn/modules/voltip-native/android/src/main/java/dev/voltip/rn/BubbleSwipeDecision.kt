package dev.voltip.rn

import kotlin.math.abs
import kotlin.math.hypot

/**
 * What letting go of a held take does, from how far the finger that started it moved
 * (docs/dictation.md §20.12): it copies the result by default. Gesture paste and direct paste
 * are independent settings, each also needing its accessibility service connected. Gesture
 * paste pastes after moving at least [PASTE_INWARD_DP] toward the middle while staying within
 * [PASTE_SLACK_DP] of the press's height, even beyond the cancel distance. Direct paste pastes
 * on simply letting go within the cancel distance, without needing gesture paste. Sliding
 * farther than the cancel distance otherwise cancels.
 */
internal enum class BubbleSwipeDecision {
    COPY,
    PASTE,
    CANCEL,
    ;

    companion object {
        const val PASTE_INWARD_DP = 64f
        const val PASTE_SLACK_DP = 48f

        fun decide(
            dx: Float,
            dy: Float,
            dockRight: Boolean,
            gesturePasteAvailable: Boolean,
            directPasteAvailable: Boolean = false,
            density: Float,
            cancelDistancePx: Float,
        ): BubbleSwipeDecision {
            val inward = if (dockRight) -dx else dx
            val inwardPastePosition =
                inward >= PASTE_INWARD_DP * density && abs(dy) <= PASTE_SLACK_DP * density
            if ((gesturePasteAvailable && inwardPastePosition) ||
                (directPasteAvailable && hypot(dx, dy) <= cancelDistancePx)
            ) {
                return PASTE
            }
            return if (hypot(dx, dy) > cancelDistancePx) CANCEL else COPY
        }
    }
}
