package dev.voltip.rn

import dev.voltip.rn.BubbleFocusLookup.Active
import dev.voltip.rn.BubbleFocusLookup.Found
import dev.voltip.rn.BubbleFocusLookup.Input
import dev.voltip.rn.BubbleFocusLookup.Missing
import dev.voltip.rn.BubbleFocusLookup.Window
import org.junit.Assert.assertEquals
import org.junit.Test

class BubbleFocusLookupTest {
    private val app = Window(7, application = true, focused = true, defaultDisplay = true)
    private val editor = Input("editor", 7, eligible = true, focusedAndEnabled = true)
    private var activeQueries = 0
    private var rootQueries = 0
    private var ownerQueries = 0

    private fun find(
        windows: List<Window> = emptyList(),
        direct: Input<String>? = editor,
        root: Input<String>? = null,
        owner: Window? = app,
        uncached: Boolean = true,
        active: Active<String>? = null,
    ) = BubbleFocusLookup.find(
        windows,
        uncached,
        byService = { direct },
        byWindow = { rootQueries++; root },
        owner = { ownerQueries++; owner },
        byActive = { activeQueries++; active },
    )

    // On a Xiaomi 17 Pro Max even gesture-only reported NO_FIELD in two apps while
    // the keyboard stayed up. Model the early return when the list omits the window.
    @Test
    fun `regression - a missing window list still allows an independently verified editor`() {
        assertEquals(Found("editor"), find())
        assertEquals(Found("editor"), find(listOf(app.copy(id = 10, focused = false))))
        assertEquals(2, ownerQueries)
        assertEquals(0, rootQueries)
    }

    @Test
    fun `missing or conflicting proof never authorizes another window`() {
        val conflict = Missing(PasteResult.WINDOW_MISMATCH)
        assertEquals(conflict, find(listOf(app.copy(id = 8))))
        assertEquals(conflict, find(listOf(app, app.copy(id = 8))))
        assertEquals(conflict, find(listOf(app.copy(focused = false))))
        assertEquals(0, ownerQueries)
        assertEquals(0, rootQueries)
        assertEquals(conflict, find(owner = app.copy(id = 10)))
        assertEquals(conflict, find(owner = app.copy(defaultDisplay = false)))
        assertEquals(conflict, find(owner = app.copy(focused = false)))
        assertEquals(conflict, find(owner = app.copy(application = false)))
        assertEquals(Missing(PasteResult.NO_WINDOWS), find(owner = null))
    }

    @Test
    fun `an empty list does not override field protections`() {
        assertEquals(Missing(PasteResult.NO_WINDOWS), find(uncached = false))
        assertEquals(Missing(PasteResult.NO_FIELD), find(direct = editor.copy(eligible = false)))
        assertEquals(Missing(PasteResult.NO_FIELD), find(direct = editor.copy(focusedAndEnabled = false)))
        assertEquals(Missing(PasteResult.NO_FIELD), find(direct = editor.copy(windowId = -1)))
        assertEquals(0, ownerQueries)
        assertEquals(0, rootQueries)
    }

    @Test
    fun `missing results identify the first failed check without field metadata`() {
        assertEquals(Missing(PasteResult.NO_WINDOWS), find(direct = null))
        assertEquals(Missing(PasteResult.SYSTEM_FOCUS), find(listOf(app.copy(application = false))))
        assertEquals(Missing(PasteResult.NO_ACTIVE_INPUT), find(listOf(app.copy(focused = false)), direct = null))
        assertEquals(Missing(PasteResult.NO_INPUT), find(listOf(app), direct = null))
        assertEquals(Missing(PasteResult.NO_FIELD), find(listOf(app), direct = editor.copy(eligible = false)))
        assertEquals(1, rootQueries)
        assertEquals(0, ownerQueries)
    }

    // The list may recover by completion. That must not make a stale virtual
    // editor eligible after the editor itself reports it lost focus or was disabled.
    @Test
    fun `regression - a returning window list cannot override a stale editor`() {
        assertEquals(Found("editor"), find())
        val stale = editor.copy(focusedAndEnabled = false)
        assertEquals(Missing(PasteResult.NO_FIELD), find(listOf(app), direct = stale))
        assertEquals(Missing(PasteResult.NO_FIELD), find(listOf(app), direct = null, root = stale))
    }

    @Test
    fun `ordinary lookups keep the window fallback and never retry a disallowed field`() {
        assertEquals(Found("editor"), find(listOf(app), direct = null, root = editor))
        assertEquals(Found("editor"), find(listOf(app), uncached = false))
        assertEquals(Missing(PasteResult.NO_FIELD), find(listOf(app), editor.copy(eligible = false), root = editor))
        assertEquals(Missing(PasteResult.WINDOW_MISMATCH), find(listOf(app), direct = null, root = editor.copy(windowId = 8)))
        assertEquals(2, rootQueries)
        assertEquals(0, ownerQueries)
    }

    // HyperOS 4.0.8.0: NO_WINDOW while the keyboard was visible, in both paste modes.
    // The previous test with an empty list only simulated NO_WINDOWS.
    @Test
    fun `regression - a nonempty list with no focus marker can confirm the active editor`() {
        val unmarked = listOf(app.copy(focused = false))
        val active = Active(7, editor)
        assertEquals(Found("editor"), find(unmarked, direct = null, active = active))
        assertEquals(Found("editor"), find(unmarked, direct = editor, active = active))
        assertEquals(Found("editor"), find(listOf(app.copy(id = 9, focused = false)), direct = null, active = active))
        assertEquals(3, activeQueries)
        assertEquals(3, ownerQueries)
        assertEquals(0, rootQueries)
    }

    // In the v0.3.3 / 0.3.4 comparison the global editor was present but its
    // owner and the active root were both unavailable. There was no conflicting ID.
    @Test
    fun `regression - missing owner proof is not reported as a conflicting window`() {
        val other = listOf(app.copy(id = 9, focused = false))
        assertEquals(Missing(PasteResult.UNCONFIRMED_OWNER), find(other, owner = null))
        assertEquals(1, ownerQueries)
        assertEquals(1, activeQueries)
    }

    @Test
    fun `an active window alone never proves input focus`() {
        val unmarked = listOf(app.copy(focused = false))
        val active = Active(7, editor)
        val refused = Missing(PasteResult.UNCONFIRMED_OWNER)
        assertEquals(refused, find(unmarked, direct = null, active = active, owner = null))
        assertEquals(refused, find(unmarked, direct = null, active = active, owner = unmarked.single()))
        assertEquals(Missing(PasteResult.NO_ACTIVE_INPUT), find(unmarked, direct = null, active = Active(7, null)))
        assertEquals(Missing(PasteResult.WINDOW_MISMATCH), find(unmarked, direct = null, active = Active(8, editor)))
        assertEquals(Missing(PasteResult.WINDOW_MISMATCH), find(unmarked, direct = null, active = active, owner = app.copy(id = 8)))
        assertEquals(Missing(PasteResult.OTHER_DISPLAY), find(unmarked, direct = null, active = active, owner = app.copy(defaultDisplay = false)))
    }

    @Test
    fun `a keyboard or system focus is not an app fallback`() {
        val ime = app.copy(application = false, ime = true)
        val active = Active(7, editor)
        assertEquals(Missing(PasteResult.IME_FOCUS), find(listOf(ime), direct = null, active = active))
        assertEquals(Missing(PasteResult.SYSTEM_FOCUS), find(listOf(ime.copy(ime = false)), active = active))
        assertEquals(Missing(PasteResult.OTHER_DISPLAY), find(listOf(app.copy(defaultDisplay = false)), active = active))
        assertEquals(Missing(PasteResult.NO_WINDOW), find(listOf(app.copy(id = -1)), active = active))
        assertEquals(Missing(PasteResult.NO_WINDOW), find(listOf(app.copy(focused = false)), uncached = false, active = active))
        assertEquals(Missing(PasteResult.NO_WINDOWS), find(direct = null, active = active))
        assertEquals(0, activeQueries)
        assertEquals(0, ownerQueries)
    }

    @Test
    fun `an active root cannot replace the system editor or select a protected field`() {
        val unmarked = listOf(app.copy(focused = false))
        val conflict = Missing(PasteResult.WINDOW_MISMATCH)
        val unsafe = Missing(PasteResult.NO_FIELD)
        assertEquals(conflict, find(unmarked, active = Active(7, editor.copy(value = "another"))))
        assertEquals(conflict, find(unmarked, active = Active(9, editor.copy(windowId = 9))))
        assertEquals(unsafe, find(unmarked, direct = null, active = Active(7, editor.copy(eligible = false))))
        assertEquals(unsafe, find(unmarked, direct = null, active = Active(7, editor.copy(focusedAndEnabled = false))))
        assertEquals(unsafe, find(unmarked, direct = null, active = Active(7, editor.copy(visible = false))))
        assertEquals(0, ownerQueries)
    }

    @Test
    fun `normal and empty lists do not query the active root`() {
        assertEquals(Found("editor"), find(listOf(app)))
        assertEquals(Found("editor"), find(listOf(app), direct = null, root = editor))
        assertEquals(Found("editor"), find())
        assertEquals(0, activeQueries)
    }
}
