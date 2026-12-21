package dev.voltip.rn

/** One input-focus check at the original capture point or at completion. Only a
 * [Found] from the first check can authorize a second check. Never retry an action. */
internal object BubbleFocusLookup {
    data class Window(
        val id: Int,
        val application: Boolean,
        val focused: Boolean,
        val defaultDisplay: Boolean,
        val ime: Boolean = false,
        val active: Boolean = false,
    ) {
        fun invalidOwner(): PasteResult? = when {
            id < 0 -> PasteResult.NO_WINDOW
            !defaultDisplay -> PasteResult.OTHER_DISPLAY
            ime -> PasteResult.IME_FOCUS
            !application -> PasteResult.SYSTEM_FOCUS
            else -> null
        }
    }

    data class Input<T : Any>(
        val value: T,
        val windowId: Int,
        val eligible: Boolean,
        val focusedAndEnabled: Boolean,
        val visible: Boolean = true,
    ) {
        val usable get() = eligible && focusedAndEnabled && windowId >= 0
    }

    data class Active<T : Any>(val rootId: Int, val input: Input<T>?)

    sealed interface Result<out T>
    data class Found<T : Any>(val value: T) : Result<T>
    data class Missing(val reason: PasteResult) : Result<Nothing>

    fun <T : Any> find(
        windows: List<Window>,
        uncached: Boolean,
        byService: () -> Input<T>?,
        byWindow: (Int) -> Input<T>?,
        owner: (T) -> Window?,
        byActive: () -> Active<T>? = { null },
        same: (T, T) -> Boolean = { a, b -> a == b },
    ): Result<T> {
        val focused = windows.filter { it.focused }
        if (focused.size > 1) return Missing(PasteResult.WINDOW_MISMATCH)
        val window = focused.singleOrNull()
        if (window != null) {
            window.invalidOwner()?.let { return Missing(it) }
            val input = byService() ?: byWindow(window.id) ?: return Missing(PasteResult.NO_INPUT)
            if (input.windowId != window.id) return Missing(PasteResult.WINDOW_MISMATCH)
            return if (input.usable) Found(input.value) else Missing(PasteResult.NO_FIELD)
        }

        val absent = if (windows.isEmpty()) PasteResult.NO_WINDOWS else PasteResult.NO_WINDOW
        if (!uncached) return Missing(absent)
        val input = byService()
        if (input != null && !input.usable) return Missing(PasteResult.NO_FIELD)

        val ownerListed = input != null && windows.any { it.id == input.windowId }
        if (input != null && !ownerListed) {
            // The owner may be missing from the list entirely. Keep the verified
            // node path even when the active window is the bubble being touched.
            val actual = owner(input.value)
            if (actual != null) {
                if (actual.id != input.windowId || actual.invalidOwner() != null || !actual.focused) {
                    return Missing(PasteResult.WINDOW_MISMATCH)
                }
                return Found(input.value)
            }
        }
        if (windows.isEmpty()) return Missing(absent)

        // A nonempty snapshot can have no focus marker, and the system-wide
        // FOCUS_INPUT query can also miss. The active root may only nominate an
        // editor. It cannot prove focus: a touch can make any window active.
        val active = byActive()
        val local = active?.input ?: return when {
            input == null -> Missing(PasteResult.NO_ACTIVE_INPUT)
            ownerListed || (active != null && active.rootId != input.windowId) -> Missing(PasteResult.WINDOW_MISMATCH)
            else -> Missing(PasteResult.UNCONFIRMED_OWNER)
        }
        if (!local.usable || !local.visible) return Missing(PasteResult.NO_FIELD)
        if (active.rootId != local.windowId) return Missing(PasteResult.WINDOW_MISMATCH)
        if (input != null && (input.windowId != local.windowId || !same(input.value, local.value))) {
            return Missing(PasteResult.WINDOW_MISMATCH)
        }
        // An absent marker may recover. An explicit conflict in the snapshot
        // (another type or display with this ID) must never be overridden.
        if (windows.any { it.id == local.windowId && it.invalidOwner() != null }) {
            return Missing(PasteResult.WINDOW_MISMATCH)
        }
        val fresh = owner(local.value) ?: return Missing(PasteResult.UNCONFIRMED_OWNER)
        if (fresh.id != local.windowId) return Missing(PasteResult.WINDOW_MISMATCH)
        fresh.invalidOwner()?.let { return Missing(it) }
        if (!fresh.focused) return Missing(PasteResult.UNCONFIRMED_OWNER)
        return Found(local.value)
    }
}
