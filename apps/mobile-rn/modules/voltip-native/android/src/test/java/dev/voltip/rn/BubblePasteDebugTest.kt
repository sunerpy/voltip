package dev.voltip.rn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BubblePasteDebugTest {
    private val debug = BubblePasteDebug()

    @Test
    fun `debug is off by default and a stopped session cannot repopulate it`() {
        assertNull(debug.begin(37, true, false, true))
        assertFalse(debug.snapshot().enabled)
        debug.configure(true)
        val pending = checkNotNull(debug.begin(37, true, false, true))
        pending.capture.begin()
        pending.capture.complete(BubbleFocusLookup.Missing(PasteResult.NO_ACTIVE_INPUT))
        debug.configure(false)
        assertNull(pending.capture.line)
        debug.configure(true)
        debug.finish(pending, PasteResult.NO_WINDOW, false)
        assertNull(debug.snapshot().log)
        val next = checkNotNull(debug.begin(37, false, true, false))
        debug.finish(next, PasteResult.UNAVAILABLE, false)
        assertTrue(debug.snapshot().log.orEmpty().contains("mode=swipe connected=false"))
        debug.configure(false)
        assertNull(debug.snapshot().log)
    }

    @Test
    fun `the report only includes bounded focus facts from the latest take`() {
        debug.configure(true)
        val old = checkNotNull(debug.begin(35, false, true, true))
        debug.finish(old, PasteResult.DECLINED, true)
        // A new recording in Feedback explicitly replaces the previous preview.
        debug.configure(true)
        assertNull(debug.snapshot().log)
        val current = checkNotNull(debug.begin(37, true, true, true))
        assertNull(debug.snapshot().log)
        val app = BubbleFocusLookup.Window(793614, true, false, true, active = true)
        val editor = BubbleFocusLookup.Input("private-field-content", app.id, true, true)
        val trace = current.capture
        trace.begin()
        trace.windows(listOf(app), true)
        trace.global(null)
        trace.activeRoot(BubbleFocusLookup.Active(app.id, editor))
        trace.owner(app.copy(focused = true))
        trace.complete(BubbleFocusLookup.Found(editor.value))
        current.check.begin()
        current.check.windows(listOf(app.copy(focused = true)), true)
        current.check.global(editor)
        current.check.complete(BubbleFocusLookup.Found(editor.value))
        current.action = BubblePasteDebug.Action.ACCEPTED
        debug.finish(current, PasteResult.REQUESTED, true)
        val log = checkNotNull(debug.snapshot().log)
        // paste-feedback.test.ts reads the same contract. Only the elapsed times vary.
        val fixture = checkNotNull(javaClass.getResource("/paste-feedback.txt")).readText().removeSuffix("\n")
        assertEquals(fixture, log.replace(Regex(" ms=[0-9]+ "), " ms=0 "))
        assertTrue(log.contains("api=37 mode=both connected=true"))
        assertTrue(log.contains("phase=capture ms="))
        assertTrue(log.contains("windows=1 apps=1 focus=none active=app cache=off"))
        assertTrue(log.contains("global=none windowRoot=skip activeRoot=ok owner=focused"))
        assertTrue(log.contains("phase=check ms="))
        assertTrue(log.contains("action=accepted"))
        assertFalse(log.contains("793614"))
        assertFalse(log.contains(editor.value))
        assertFalse(log.contains("declined"))
        assertTrue(log.length <= 1024)
        assertTrue(log.matches(Regex("[a-zA-Z0-9_= .\\n-]+")))
        debug.finish(old, PasteResult.DECLINED, true)
        assertEquals(log, debug.snapshot().log)
    }

    @Test
    fun `a failed initial query identifies the step without a second focus check`() {
        debug.configure(true)
        val take = checkNotNull(debug.begin(36, true, false, true))
        take.capture.begin()
        take.capture.windows(listOf(BubbleFocusLookup.Window(72, false, true, true, ime = true)), false)
        take.capture.complete(BubbleFocusLookup.Missing(PasteResult.IME_FOCUS))
        debug.finish(take, PasteResult.IME_FOCUS, true)
        val log = checkNotNull(debug.snapshot().log)
        assertTrue(log.contains("focus=ime"))
        assertTrue(log.contains("result=imeFocus"))
        assertTrue(log.contains("action=skip"))
        assertFalse(log.contains("phase=check"))
        assertNull(debug.begin(36, false, false, true))
        assertEquals(log, debug.snapshot().log)
        debug.configure(true)
        assertNull(debug.begin(36, false, false, true))
        assertNull(debug.snapshot().log)
    }

    // Before Feedback owned the recording, a subsequent take could erase the
    // report the user had already reviewed, even on an ordinary copy-only release.
    @Test
    fun `regression - feedback keeps one completed paste report until explicitly cleared`() {
        debug.configure(true)
        val first = checkNotNull(debug.begin(37, false, true, true))
        assertNull(debug.begin(37, true, false, true))
        debug.finish(first, PasteResult.COPIED, true)
        val preview = debug.snapshot()
        assertTrue(preview.enabled)
        assertTrue(preview.log.orEmpty().contains("result=copied action=skip"))
        assertNull(debug.begin(37, true, false, true))
        debug.finish(first, PasteResult.REQUESTED, true)
        debug.finish(null, PasteResult.DECLINED, true)
        assertEquals(preview, debug.snapshot())
        debug.configure(false)
        assertFalse(debug.snapshot().enabled)
        assertNull(debug.snapshot().log)
    }

    // Recording again must discard an old worker before the new take even starts.
    @Test
    fun `regression - recording again invalidates an unfinished take`() {
        debug.configure(true)
        val old = checkNotNull(debug.begin(37, true, false, true))
        old.capture.begin()
        debug.configure(true)
        old.capture.complete(BubbleFocusLookup.Missing(PasteResult.NO_WINDOW))
        debug.finish(old, PasteResult.NO_WINDOW, false)
        assertNull(old.capture.line)
        assertNull(debug.snapshot().log)
        val next = checkNotNull(debug.begin(37, false, true, true))
        debug.finish(next, PasteResult.DECLINED, true)
        assertTrue(debug.snapshot().log.orEmpty().contains("result=declined"))
    }

    @Test
    fun `regression - a cancelled take drops partial facts and ignores a late worker`() {
        debug.configure(true)
        val abandoned = checkNotNull(debug.begin(37, true, false, true))
        abandoned.capture.begin()
        debug.abandon(abandoned)
        abandoned.capture.complete(BubbleFocusLookup.Missing(PasteResult.NO_WINDOW))
        debug.finish(abandoned, PasteResult.NO_WINDOW, true)
        assertNull(abandoned.capture.line)
        assertNull(debug.snapshot().log)
        val next = checkNotNull(debug.begin(37, true, false, true))
        debug.abandon(abandoned)
        debug.finish(next, PasteResult.REQUESTED, true)
        assertTrue(debug.snapshot().log.orEmpty().contains("result=requested"))
    }
}
