package dev.voltip.rn

import dev.voltip.rn.BubbleFocusLookup.Found
import dev.voltip.rn.BubbleFocusLookup.Input
import dev.voltip.rn.BubbleFocusLookup.Missing
import dev.voltip.rn.BubbleFocusLookup.Window
import org.junit.Assert.assertEquals
import org.junit.Test

class BubbleFocusLookupTest {
    private val app = Window(7, application = true, focused = true, defaultDisplay = true)
    private val editor = Input("editor", 7, eligible = true, focusedAndEnabled = true)
    private var rootQueries = 0
    private var ownerQueries = 0

    private fun find(
        windows: List<Window> = emptyList(),
        direct: Input<String>? = editor,
        root: Input<String>? = null,
        owner: Window? = app,
        uncached: Boolean = true,
    ) = BubbleFocusLookup.find(
        windows,
        uncached,
        byService = { direct },
        byWindow = { rootQueries++; root },
        owner = { ownerQueries++; owner },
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
        assertEquals(Missing(PasteResult.NO_WINDOW), find(listOf(app.copy(application = false))))
        assertEquals(Missing(PasteResult.NO_WINDOW), find(listOf(app.copy(focused = false)), direct = null))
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
}
