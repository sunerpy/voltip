package dev.voltip.rn

import dev.voltip.rn.BubbleSwipeDecision.CANCEL
import dev.voltip.rn.BubbleSwipeDecision.FALLBACK
import dev.voltip.rn.BubbleSwipeDecision.PASTE

/** Paste options and focus lookup for one recording. Only the overlay holds the actual field. */
internal class BubblePasteTake(
    private val gestureEnabled: () -> Boolean,
    private val directEnabled: () -> Boolean,
    private val dockRight: Boolean,
    private val density: Float,
    private val cancelDistancePx: Float,
    private val connected: () -> Boolean,
    private val capture: () -> Unit,
) {
    private val gesture = gestureEnabled()
    private val direct = directEnabled()
    private var captured = false
    private var missed = false
    var armed = false
        private set
    var cancel = false
        private set

    init {
        if (direct) {
            if (connected()) captureOnce() else missed = true
        }
    }

    // Recheck the original mode before pasting. Reconnecting after a missed capture or
    // enabling the other mode cannot select a different target.
    val available get() = !missed && connected() && (if (direct) directEnabled() else gesture && gestureEnabled())

    val holdHint: String
        get() = when {
            !available -> "recordingHold"
            direct && gesture && gestureEnabled() -> "recordingHoldBothPaste"
            direct -> "recordingHoldDirectPaste"
            gesture -> "recordingHoldPaste"
            else -> "recordingHold"
        }

    private fun captureOnce() {
        if (captured) return
        captured = true
        capture()
    }

    private fun at(dx: Float, dy: Float): BubbleSwipeDecision {
        val choice = BubbleSwipeDecision.decide(
            dx, dy, dockRight, gesture && gestureEnabled(), direct, density, cancelDistancePx, available,
        )
        if (choice == PASTE) captureOnce()
        if (choice == FALLBACK) missed = true
        return choice
    }

    /** The preview changes only on entering or leaving the cancel or swipe-to-paste area.
     * Direct paste keeps its cancellation hint even when the finger shifts a little. */
    fun move(dx: Float, dy: Float) {
        val choice = at(dx, dy)
        armed = !direct && choice == PASTE
        cancel = choice == CANCEL
    }

    /** ACTION_UP supplies the final position, which may differ from the last MOVE. */
    fun release(dx: Float, dy: Float) = at(dx, dy)

    fun tap() = at(0f, 0f)
}
