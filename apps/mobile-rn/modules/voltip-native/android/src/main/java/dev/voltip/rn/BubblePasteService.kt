package dev.voltip.rn

import android.accessibilityservice.AccessibilityService
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.view.Display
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
 * The separate emulator test app subclasses this service to simulate a missing window list.
 */
open class BubblePasteService : AccessibilityService() {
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

    private fun windowInfo(window: AccessibilityWindowInfo) = BubbleFocusLookup.Window(
        id = window.id,
        application = window.type == AccessibilityWindowInfo.TYPE_APPLICATION,
        ime = window.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD,
        focused = window.isFocused,
        active = window.isActive,
        defaultDisplay = Build.VERSION.SDK_INT < Build.VERSION_CODES.R || window.displayId == Display.DEFAULT_DISPLAY,
    )

    /** Bind both the window proof and the node to this service connection. No node
     * or text is retained on a failed lookup. Never enumerate the editor's children. */
    private fun focusedField(trace: BubblePasteDebug.Lookup?): BubbleFocusLookup.Result<Target> {
        trace?.begin()
        val original = connection
        val listed = windows
        val snapshot = listed.map(::windowInfo)
        val uncached = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !isCacheEnabled
        trace?.windows(snapshot, uncached)
        fun input(node: AccessibilityNodeInfo): BubbleFocusLookup.Input<Target> {
            val app = node.packageName?.toString().orEmpty()
            return BubbleFocusLookup.Input(
                value = Target(node, PasteTargetId(app, node.windowId), original),
                windowId = node.windowId,
                eligible = node.isEditable && !node.isPassword && app.isNotBlank() && app != packageName,
                focusedAndEnabled = node.isFocused && node.isEnabled,
                visible = node.isVisibleToUser,
            )
        }

        val result = BubbleFocusLookup.find(
            windows = snapshot,
            uncached = uncached,
            byService = {
                findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.let(::input).also { trace?.global(it) }
            },
            byWindow = { id ->
                listed.firstOrNull { it.id == id }?.root?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
                    ?.let(::input).also { trace?.windowRoot(it) }
            },
            owner = { target ->
                target.node.window?.let(::windowInfo).also { trace?.owner(it) }
            },
            byActive = {
                // API 33+ lets us request just the root, with no descendant prefetch.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    getRootInActiveWindow(0)?.let { root ->
                        val field = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
                        BubbleFocusLookup.Active(root.windowId, field?.let(::input))
                    }.also { trace?.activeRoot(it) }
                } else {
                    null
                }
            },
            same = { first, second -> first.id == second.id && first.node == second.node },
        )
        val final = if (active === this && original === connection) result else BubbleFocusLookup.Missing(PasteResult.UNAVAILABLE)
        trace?.complete(final)
        return final
    }

    private fun paste(
        text: String,
        original: BubbleFocusLookup.Result<Target>,
        debug: BubblePasteDebug.Take?,
        enabled: () -> Boolean,
    ): PasteResult {
        if (text.isBlank() || !enabled()) return PasteResult.UNAVAILABLE
        val target = when (original) {
            is BubbleFocusLookup.Missing -> return original.reason
            is BubbleFocusLookup.Found -> original.value
        }
        fun available() = active === this && target.connection === connection && enabled()
        if (!available()) return PasteResult.UNAVAILABLE
        val current = (focusedField(debug?.check) as? BubbleFocusLookup.Found)?.value
        return BubblePasteDecision.finish(
            captured = target.id,
            current = current?.id,
            sameNode = current?.node == target.node,
            available = ::available,
            copy = {
                // Restore this result just before the paste without ever reading the clipboard.
                val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                clipboard.setPrimaryClip(ClipData.newPlainText("Voltip", text))
            },
            // An accepted request cannot confirm insertion without reading the editor.
            request = {
                debug?.action = BubblePasteDebug.Action.PENDING
                val accepted = current?.node?.performAction(AccessibilityNodeInfo.ACTION_PASTE) == true
                debug?.action = if (accepted) BubblePasteDebug.Action.ACCEPTED else BubblePasteDebug.Action.UNCONFIRMED
                accepted
            },
        )
    }

    companion object {
        @Volatile private var active: BubblePasteService? = null

        /** The user enabled the service and the system connected it. */
        val connected: Boolean get() = active != null

        /** Off the main thread. A failed capture carries its reason until completion. */
        internal fun captureTarget(trace: BubblePasteDebug.Lookup?): BubbleFocusLookup.Result<Target> =
            active?.focusedField(trace) ?: BubbleFocusLookup.Missing(PasteResult.UNAVAILABLE)

        /** Off the main thread, as [captureTarget]. Never retry an ambiguous response. */
        internal fun pasteText(
            text: String,
            original: BubbleFocusLookup.Result<Target>,
            debug: BubblePasteDebug.Take?,
            enabled: () -> Boolean,
        ): PasteResult = active?.paste(text, original, debug, enabled) ?: PasteResult.UNAVAILABLE
    }
}
