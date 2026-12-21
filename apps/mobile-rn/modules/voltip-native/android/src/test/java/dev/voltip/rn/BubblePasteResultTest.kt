package dev.voltip.rn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BubblePasteResultTest {
    private val target = PasteTargetId("test.editor", 7)
    private var attempts = 0

    private fun finish(
        captured: PasteTargetId? = target,
        current: PasteTargetId? = target,
        sameNode: Boolean = true,
        accepted: Boolean = true,
        available: () -> Boolean = { true },
    ) = BubblePasteDecision.finish(captured, current, sameNode, available) {
        attempts++
        accepted
    }

    // Xiaomi 0.3.4: only the one-second check after releasing, manual paste worked.
    @Test
    fun `regression - a missed field a changed focus and a declined paste never look like success`() {
        assertEquals(PasteResult.NO_FIELD, finish(captured = null))
        assertEquals(PasteResult.FOCUS_CHANGED, finish(current = null))
        assertEquals(PasteResult.FOCUS_CHANGED, finish(current = target.copy(windowId = 9)))
        assertEquals(PasteResult.FOCUS_CHANGED, finish(current = target.copy(packageName = "other")))
        assertEquals(PasteResult.FOCUS_CHANGED, finish(sameNode = false))
        assertEquals(0, attempts)
        assertEquals(PasteResult.DECLINED, finish(accepted = false))
        assertEquals(1, attempts)
        assertEquals(PasteResult.REQUESTED, finish())
        assertEquals(2, attempts)
    }

    // A synchronous input-focus lookup can outlive the foreground service that started it.
    @Test
    fun `regression - disabling paste during the final focus query stops both writes`() {
        var enabled = true
        val lookup = { enabled = false; target }
        assertEquals(PasteResult.UNAVAILABLE, finish(current = lookup(), available = { enabled }))
        assertEquals(0, attempts)
    }

    @Test
    fun `regression - a disconnect while refreshing the clipboard is not a rejection by the app`() {
        var enabled = true
        val status = BubblePasteDecision.finish(target, target, true, { enabled }, { enabled = false }) {
            attempts++
            true
        }
        assertEquals(PasteResult.UNAVAILABLE, status)
        assertEquals(0, attempts)
    }

    @Test
    fun `regression - hiding the transcript must not hide an unsuccessful paste`() {
        assertEquals(false, PasteResult.COPIED.showLabel(false))
        assertEquals(false, PasteResult.REQUESTED.showLabel(false))
        for (result in PasteResult.entries) {
            assertEquals(true, result.showLabel(true))
            if (result != PasteResult.COPIED && result != PasteResult.REQUESTED) {
                assertEquals(true, result.showLabel(false))
            }
        }
    }

    // A window can report input focus even when its root is absent. Only a focused
    // application window may supply a field, and the alternate query must match it too.
    @Test
    fun `regression - an unavailable window root still allows a verified focused editor`() {
        var lookups = 0
        fun input(id: Int) = BubbleFocusLookup.Input(id, id, eligible = true, focusedAndEnabled = true)
        fun find(window: Int?, direct: Int?, root: Int?): Int? {
            val windows = listOfNotNull(window?.let {
                BubbleFocusLookup.Window(it, application = true, focused = true, defaultDisplay = true)
            })
            val result = BubbleFocusLookup.find(
                windows,
                uncached = false,
                byService = { direct?.let(::input) },
                byWindow = { lookups++; root?.let(::input) },
                owner = { error("no uncached window lookup on this path") },
            )
            return (result as? BubbleFocusLookup.Found)?.value
        }
        assertEquals(7, find(7, 7, null))
        assertNull(find(7, 8, 7))
        assertNull(find(null, 7, 7))
        assertEquals(0, lookups)
        assertEquals(7, find(7, null, 7))
        assertNull(find(7, null, 9))
        assertNull(find(7, null, null))
        assertEquals(3, lookups)
    }
}
