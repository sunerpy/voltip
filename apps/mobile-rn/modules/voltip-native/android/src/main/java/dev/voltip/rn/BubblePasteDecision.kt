package dev.voltip.rn

/**
 * The app and the window of a text field the paste gesture was armed over. With the node itself
 * (`AccessibilityNodeInfo.equals`: the same source view in the same window) it tells whether the
 * field focused when the result arrives is that one; where the field is on the screen does not
 * count, since the keyboard and the layout move it.
 */
internal data class PasteTargetId(val packageName: String, val windowId: Int)

/** What the bubble does with a finished result (docs/dictation.md §20.12). */
internal enum class PasteOutcome {
    /** Copied only: the user let go without the paste gesture. */
    COPIED,

    /** Asked the field to paste: the gesture was armed over this field and it still has focus. */
    PASTE,

    /** The gesture was asked for, but the result stays on the clipboard: no service, no field
     *  when the gesture was armed, or another field (or none) has focus now. */
    NOT_PASTED,
}

/** Only a status code crosses the bridge. No field or dictated text. */
internal enum class PasteResult(val key: String) {
    COPIED("copied"),
    LIMITED("limited"),
    UNAVAILABLE("unavailable"),
    NO_FIELD("noField"),
    FOCUS_CHANGED("focusChanged"),
    DECLINED("declined"),
    REQUESTED("requested"),
    ;

    val warning get() = this != COPIED && this != REQUESTED

    /** When the transcript is hidden the warning contains no dictated text. */
    fun showLabel(showResult: Boolean) = showResult || warning
}

internal object BubblePasteDecision {
    /** Prefer input focus from the service. Only fall back for a missing node. A
     * mismatch is not an invitation to try a different field. */
    fun <T : Any> focusedField(
        windowId: Int?,
        byService: () -> T?,
        byWindow: () -> T?,
        idOf: (T) -> Int,
    ): T? {
        if (windowId == null) return null
        return (byService() ?: byWindow())?.takeIf { idOf(it) == windowId }
    }

    fun finish(
        captured: PasteTargetId?,
        current: PasteTargetId?,
        sameNode: Boolean,
        available: () -> Boolean,
        copy: () -> Unit = {},
        request: () -> Boolean,
    ): PasteResult {
        // Synchronous window inspection can finish after the service has stopped.
        if (!available()) return PasteResult.UNAVAILABLE
        if (captured == null) return PasteResult.NO_FIELD
        if (outcome(true, true, captured, current, sameNode) != PasteOutcome.PASTE) return PasteResult.FOCUS_CHANGED
        copy()
        if (!available()) return PasteResult.UNAVAILABLE
        return if (request()) PasteResult.REQUESTED else PasteResult.DECLINED
    }

    /** The phone always copies to the clipboard first. An explicit `done.clipboard_code`
     * (notably `too_long`, §22) means the core requires the text to stay there. */
    fun shouldRequestPaste(requested: Boolean, clipboardCode: String): Boolean =
        requested && clipboardCode.isEmpty()

    /**
     * [requested]: the finger let go in the paste position; [connected]: the accessibility service
     * is connected; [captured]: the field focused when the gesture was first armed; [current]: the
     * field focused now; [sameNode]: both are the same node.
     */
    fun outcome(
        requested: Boolean,
        connected: Boolean,
        captured: PasteTargetId?,
        current: PasteTargetId?,
        sameNode: Boolean,
    ): PasteOutcome = when {
        !requested -> PasteOutcome.COPIED
        !connected || captured == null || current == null -> PasteOutcome.NOT_PASTED
        captured != current || !sameNode -> PasteOutcome.NOT_PASTED
        else -> PasteOutcome.PASTE
    }
}
