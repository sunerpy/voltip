package dev.voltip.rn

/** One input-focus check at the original capture point or at completion. Only a
 * [Found] from the first check can authorize a second check. Never retry an action. */
internal object BubbleFocusLookup {
    data class Window(val id: Int, val application: Boolean, val focused: Boolean, val defaultDisplay: Boolean)
    data class Input<T : Any>(val value: T, val windowId: Int, val eligible: Boolean, val focusedAndEnabled: Boolean) {
        val usable get() = eligible && focusedAndEnabled && windowId >= 0
    }

    sealed interface Result<out T>
    data class Found<T : Any>(val value: T) : Result<T>
    data class Missing(val reason: PasteResult) : Result<Nothing>

    fun <T : Any> find(
        windows: List<Window>,
        uncached: Boolean,
        byService: () -> Input<T>?,
        byWindow: (Int) -> Input<T>?,
        owner: (T) -> Window?,
    ): Result<T> {
        val focused = windows.filter { it.focused }
        if (focused.size > 1) return Missing(PasteResult.WINDOW_MISMATCH)
        val window = focused.singleOrNull()
        if (window != null) {
            if (!window.application || !window.defaultDisplay || window.id < 0) return Missing(PasteResult.NO_WINDOW)
            val input = byService() ?: byWindow(window.id) ?: return Missing(PasteResult.NO_INPUT)
            if (input.windowId != window.id) return Missing(PasteResult.WINDOW_MISMATCH)
            return if (input.usable) Found(input.value) else Missing(PasteResult.NO_FIELD)
        }

        // The window list can omit the owner of the input focus. Only accept fresh
        // system focus AND positive proof from that exact node's own window. An
        // explicit conflict or an unverified owner always leaves the text copied.
        val absent = Missing(if (windows.isEmpty()) PasteResult.NO_WINDOWS else PasteResult.NO_WINDOW)
        if (!uncached) return absent
        val input = byService() ?: return absent
        if (!input.usable) return Missing(PasteResult.NO_FIELD)
        if (windows.any { it.id == input.windowId }) return Missing(PasteResult.WINDOW_MISMATCH)
        val actual = owner(input.value) ?: return absent
        if (actual.id != input.windowId || !actual.application || !actual.defaultDisplay || !actual.focused) {
            return Missing(PasteResult.WINDOW_MISMATCH)
        }
        return Found(input.value)
    }
}
