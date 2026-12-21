package dev.voltip.rn

import dev.voltip.rn.BubbleSwipeDecision.CANCEL
import dev.voltip.rn.BubbleSwipeDecision.COPY
import dev.voltip.rn.BubbleSwipeDecision.FALLBACK
import dev.voltip.rn.BubbleSwipeDecision.PASTE
import org.junit.Assert.assertEquals
import org.junit.Test

class BubblePasteTakeTest {
    private var connected = true
    private var captures = 0
    private var directOn = true
    private var gestureOn = true

    private fun take(gesture: Boolean = false, direct: Boolean = true) = BubblePasteTake(
        gestureEnabled = { gesture && gestureOn }, directEnabled = { direct && directOn },
        dockRight = true, density = 1f, cancelDistancePx = 88f,
        connected = { connected }, capture = { captures++ },
    )

    // PR #300: in a replay of MOVE 87 dp, UP 89 dp, the overlay stopped and pasted.
    @Test
    fun `regression - release checks the final coordinates across the cancel boundary`() {
        for (gesture in listOf(false, true)) {
            val outward = take(gesture)
            outward.move(0f, 87f)
            assertEquals(CANCEL, outward.release(0f, 89f))
            val back = take(gesture)
            back.move(0f, 89f)
            assertEquals(PASTE, back.release(0f, 87f))
        }
        assertEquals(CANCEL, take().release(-120f, 0f))
        assertEquals(PASTE, take(gesture = true).release(-120f, 0f))
    }

    // PR #300: disconnecting before release or the second tap showed the ordinary copy label.
    @Test
    fun `regression - direct paste falls back on disconnect for both hold and tap`() {
        val hold = take()
        val tap = take()
        hold.move(0f, 3f)
        connected = false
        assertEquals(FALLBACK, hold.release(0f, 3f))
        assertEquals(FALLBACK, tap.tap())
        assertEquals(FALLBACK, take().tap())
        assertEquals(FALLBACK, take().release(0f, 0f))
        assertEquals(CANCEL, take(gesture = true).release(-120f, 0f))
        val late = take(gesture = true)
        connected = true
        assertEquals(FALLBACK, late.release(-70f, 0f))
        assertEquals(2, captures)
    }

    @Test
    fun `gesture alone uses the first paste position even if it is the release`() {
        val held = take(gesture = true, direct = false)
        held.move(-63f, 0f)
        assertEquals(0, captures)
        assertEquals(PASTE, held.release(-64f, 0f))
        assertEquals(1, captures)
        val back = take(gesture = true, direct = false)
        back.move(-70f, 0f)
        back.move(0f, 0f)
        back.move(-70f, 0f)
        assertEquals(COPY, back.release(0f, 0f))
        assertEquals(COPY, take(gesture = true, direct = false).tap())
        assertEquals(2, captures)
    }

    @Test
    fun `gesture disconnect distinguishes missed paste from copy and cancel`() {
        val held = take(gesture = true, direct = false)
        held.move(-70f, 0f)
        connected = false
        assertEquals(FALLBACK, held.release(-70f, 0f))
        assertEquals(COPY, take(gesture = true, direct = false).release(0f, 0f))
        assertEquals(CANCEL, take(gesture = true, direct = false).release(-120f, 0f))
        // If the first swipe could not capture a field, reconnecting must not select a later one.
        val late = take(gesture = true, direct = false)
        late.move(-70f, 0f)
        connected = true
        assertEquals(FALLBACK, late.release(-70f, 0f))
        assertEquals(1, captures)
    }

    @Test
    fun `switching off the original mode revokes its pending paste`() {
        val tap = take(gesture = true)
        val held = take(gesture = true, direct = false)
        assertEquals(PASTE, held.release(-70f, 0f))
        directOn = false
        assertEquals(FALLBACK, tap.tap())
        assertEquals(true, held.available)
        gestureOn = false
        assertEquals(false, held.available)
    }

    // PR #300: the generic "slide away to cancel" is incorrect for a long inward swipe with both on.
    @Test
    fun `regression - both modes use the combined hint and one capture at start`() {
        val both = take(gesture = true)
        assertEquals("recordingHoldBothPaste", both.holdHint)
        assertEquals(1, captures)
        both.move(-64f, 0f)
        assertEquals(PASTE, both.release(-120f, 0f))
        assertEquals(1, captures)
        assertEquals("recordingHoldDirectPaste", take().holdHint)
        assertEquals("recordingHoldPaste", take(gesture = true, direct = false).holdHint)
        assertEquals("recordingHold", take(direct = false).holdHint)
    }
}
