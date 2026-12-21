package dev.voltip.rn

import android.accessibilityservice.AccessibilityService
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo

/**
 * 手势粘贴 and 直接粘贴 (docs/dictation.md §20.12) share this optional service. It takes no
 * events (res/xml/voltip_bubble_accessibility.xml names none) and reads nothing on its own.
 * The bubble asks it at most twice per take, both from a background thread. Once at the start
 * for direct paste or on the first inward swipe to the paste position for gesture paste alone,
 * for the focused text field (its node, app and window). Again
 * when the result arrives: if that same field still has focus, the result goes onto the clipboard
 * and the field is asked to paste it (`ACTION_PASTE`; never `ACTION_SET_TEXT`, which would replace
 * what the field holds). Password fields and Voltip's own windows are never a target.
 */
class BubblePasteService : AccessibilityService() {
    /** The original field for this take. */
    internal class Target(val node: AccessibilityNodeInfo, val id: PasteTargetId, val connection: Any)

    @Volatile private var connection = Any()

    override fun onServiceConnected() {
        super.onServiceConnected()
        // Prefer fresh answers without prefetching or retaining a window tree.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            runCatching { setCacheEnabled(false) }
        }
        connection = Any()
        active = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit

    override fun onInterrupt() = Unit

    override fun onUnbind(intent: Intent?): Boolean {
        if (active === this) active = null
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        if (active === this) active = null
        super.onDestroy()
    }

    /** The text field with input focus in the focused app window, unless it is a password field or
     *  Voltip's own. */
    private fun focusedField(): AccessibilityNodeInfo? {
        val window = windows.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_APPLICATION && it.isFocused } ?: return null
        val field = BubblePasteDecision.focusedField(
            windowId = window.id,
            byService = { findFocus(AccessibilityNodeInfo.FOCUS_INPUT) },
            byWindow = { window.root?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) },
            idOf = { it.windowId },
        ) ?: return null
        val app = field.packageName?.toString()
        return field.takeIf { it.isEditable && !it.isPassword && !app.isNullOrBlank() && app != packageName }
    }

    private fun idOf(node: AccessibilityNodeInfo) = PasteTargetId(node.packageName.toString(), node.windowId)

    private fun capture(): Target? {
        val original = connection
        return focusedField()?.let { Target(it, idOf(it), original) }
    }

    private fun paste(text: String, target: Target?, enabled: () -> Boolean): PasteResult {
        if (target == null) return PasteResult.NO_FIELD
        fun available() = active === this && target.connection === connection && enabled()
        if (text.isBlank() || !available()) return PasteResult.UNAVAILABLE
        val current = focusedField()
        return BubblePasteDecision.finish(
            captured = target.id,
            current = current?.let(::idOf),
            sameNode = current == target.node,
            available = ::available,
            copy = {
                // Restore this result just before the paste without ever reading the clipboard.
                val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                clipboard.setPrimaryClip(ClipData.newPlainText("Voltip", text))
            },
            // An accepted request cannot confirm insertion without reading the editor.
            request = { current?.performAction(AccessibilityNodeInfo.ACTION_PASTE) == true },
        )
    }

    companion object {
        @Volatile private var active: BubblePasteService? = null

        /** The user enabled the service and the system connected it. */
        val connected: Boolean get() = active != null

        /** The focused text field, or null (no service, no field, a password field). Off the main
         *  thread: the query goes to the app the field is in. */
        internal fun captureTarget(): Target? = active?.capture()

        /** Off the main thread, as [captureTarget]. Never retry an ambiguous response. */
        internal fun pasteText(text: String, target: Target?, enabled: () -> Boolean): PasteResult =
            active?.paste(text, target, enabled) ?: PasteResult.UNAVAILABLE
    }
}
