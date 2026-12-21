package dev.voltip.rn

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.graphics.Rect
import android.os.Bundle
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.view.inspector.WindowInspector
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.json.JSONObject
import java.io.FileDescriptor
import java.io.PrintWriter

/** Simulate missing answers, never a synthetic target. The active root, editor and
 * its owner must still come from Android, as must the actual cross-app paste. */
class ProbePasteService : BubblePasteService() {
    override fun getWindows(): MutableList<AccessibilityWindowInfo> {
        if (emptyWindows) {
            returnedEmpty = true
            return mutableListOf()
        }
        val all = super.getWindows()
        if (!unfocused) return all
        val retained = all.filterNot { it.isFocused }.toMutableList()
        // Fail if the real editor window wasn't removed or no other windows
        // remained. In either case this would test a different condition.
        check(retained.isNotEmpty() && retained.size < all.size && retained.none { it.isFocused })
        returnedUnfocused = true
        return retained
    }

    override fun findFocus(focus: Int): AccessibilityNodeInfo? {
        if (!unfocused || focus != AccessibilityNodeInfo.FOCUS_INPUT) return super.findFocus(focus)
        hiddenInput = true
        return null
    }

    override fun getRootInActiveWindow(prefetchingStrategy: Int): AccessibilityNodeInfo? {
        val root = super.getRootInActiveWindow(prefetchingStrategy)
        if (unfocused && prefetchingStrategy == 0 && root != null) usedActiveRoot = true
        return root
    }

    companion object {
        @Volatile private var emptyWindows = false
        @Volatile private var unfocused = false
        @Volatile private var returnedUnfocused = false
        @Volatile private var hiddenInput = false
        @Volatile private var usedActiveRoot = false
        @Volatile var returnedEmpty = false
            private set

        fun beginCase(empty: Boolean, hideFocus: Boolean) {
            returnedEmpty = false
            returnedUnfocused = false
            hiddenInput = false
            usedActiveRoot = false
            emptyWindows = empty
            unfocused = hideFocus
        }

        fun evidence() = if (unfocused) {
            " returnedUnfocused=$returnedUnfocused hiddenInput=$hiddenInput usedActiveRoot=$usedActiveRoot"
        } else ""
    }
}

/** Replay a local take with a unique marker, preserving the app's copy-before-done order. */
object VoltipRuntime {
    interface Listener {
        fun onEvent(json: String)
        fun onChannel(channel: ULong, json: String)
    }

    @Volatile private var listener: Listener? = null
    lateinit var clipboard: ClipboardManager
    lateinit var payload: String
    val shell: VoltipRuntime? get() = this

    fun addListener(value: Listener) { listener = value }
    fun removeListener(value: Listener) { if (listener === value) listener = null }
    fun bubbleChanged() = Unit

    fun invoke(command: String, args: String): String {
        if (command == "dictation_start") {
            listener?.onEvent("""{"type":"dictation","phase":{"phase":"listening","ready":true}}""")
        }
        return "1"
    }

    fun fire(command: String, args: String) {
        if (command != "dictation_stop") return
        listener?.onEvent("""{"type":"dictation","phase":{"phase":"processing"}}""")
        clipboard.setPrimaryClip(ClipData.newPlainText("Test", payload))
        listener?.onEvent("""{"type":"dictation","phase":{"phase":"done","text":"$payload"}}""")
    }
}

class Driver : Activity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var bubble: BubbleOverlay
    private lateinit var prefs: BubblePrefs
    private val labels = mapOf(
        "pasted" to "ProbePasted",
        "copied" to "ProbeCopied",
        "pasteFallback" to "ProbeFallback",
        "pasteNoField" to "ProbeNoField",
        "pasteNoWindows" to "ProbeNoWindows",
        "pasteNoWindow" to "ProbeNoWindow",
        "pasteNoInput" to "ProbeNoInput",
        "pasteWindowMismatch" to "ProbeWindowMismatch",
        "pasteImeFocus" to "ProbeImeFocus",
        "pasteSystemFocus" to "ProbeSystemFocus",
        "pasteOtherDisplay" to "ProbeOtherDisplay",
        "pasteNoActiveInput" to "ProbeNoActiveInput",
        "pasteUnconfirmedOwner" to "ProbeUnconfirmedOwner",
    )

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val swipe = intent.getBooleanExtra("swipe", false)
        ProbePasteService.beginCase(
            intent.getBooleanExtra("emptyWindows", false),
            intent.getBooleanExtra("unfocused", false),
        )
        prefs = BubblePrefs(this)
        prefs.dock = true to 0.25f // Stay above the third-party keyboard.
        prefs.save(JSONObject().apply {
            put("enabled", true)
            put("acceptPasteDisclosure", true)
            put("directPasteEnabled", !swipe)
            put("pasteEnabled", swipe)
            put("showResult", intent.getBooleanExtra("preview", true))
            put("pasteDebugEnabled", intent.getBooleanExtra("unfocused", false))
        })
        // A language refresh must not undo the switches or reveal a hidden transcript.
        prefs.save(JSONObject().apply {
            put("strings", JSONObject(labels).put("label", "ProbeBubble"))
        })
        VoltipRuntime.payload = "VoltipProbe${intent.getIntExtra("number", 0)}"
        VoltipRuntime.clipboard = getSystemService(ClipboardManager::class.java)!!
        bubble = BubbleOverlay(applicationContext, prefs, scope)
        bubble.show()
    }

    override fun onDestroy() {
        bubble.close()
        scope.cancel()
        super.onDestroy()
    }

    // Only emit the verdict, never the report. The real preference, query and
    // action must all be wired up for these three scenarios.
    private fun debugEvidence(): String {
        val result = BubbleOverlay.lastPasteResult
        if (!intent.getBooleanExtra("unfocused", false) || result == null) return ""
        val state = BubblePasteDebug.session.snapshot()
        val log = state.log.orEmpty()
        val expected = when (result) {
            PasteResult.REQUESTED -> "phase=check " in log && "action=accepted" in log
            PasteResult.NO_FIELD -> "phase=check " !in log && "action=skip" in log
            else -> false
        }
        val valid = state.enabled && expected && "phase=capture " in log && "focus=none" in log &&
            "global=none" in log && VoltipRuntime.payload !in log && "dev.voltip" !in log
        return " debugVerified=$valid"
    }

    // Inspect our own views. UiAutomation would suppress the accessibility service.
    override fun dump(prefix: String, fd: FileDescriptor?, out: PrintWriter, args: Array<out String>?) {
        fun visible(label: String): View? {
            val matches = ArrayList<View>()
            for (root in WindowInspector.getGlobalWindowViews()) {
                root.findViewsWithText(matches, label, View.FIND_VIEWS_WITH_TEXT or View.FIND_VIEWS_WITH_CONTENT_DESCRIPTION)
            }
            return matches.firstOrNull { it.isShown && it.getGlobalVisibleRect(Rect()) }
        }
        val button = visible("ProbeBubble") ?: return
        val point = IntArray(2)
        button.getLocationOnScreen(point)
        val x = point[0] + button.width / 2
        val y = point[1] + button.height / 2
        val dx = (72 * resources.displayMetrics.density).toInt()
        val result = labels.values.find { visible(it) != null }
        val body = visible(VoltipRuntime.payload) != null
        out.println("PROBE ${BubblePasteService.connected} $x $y $dx $result preview=${prefs.showResult} " +
            "body=$body result=${BubbleOverlay.lastPasteResult?.key} returnedEmpty=${ProbePasteService.returnedEmpty}" +
            ProbePasteService.evidence() + debugEvidence())
    }
}
