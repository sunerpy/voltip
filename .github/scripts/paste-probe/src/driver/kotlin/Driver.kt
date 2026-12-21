package dev.voltip.rn

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.graphics.Rect
import android.os.Bundle
import android.view.View
import android.view.accessibility.AccessibilityWindowInfo
import android.view.inspector.WindowInspector
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.json.JSONObject
import java.io.FileDescriptor
import java.io.PrintWriter

/** Only window enumeration is simulated. Android still supplies the focused node, its
 * window and the real cross-app paste action. Record that the override actually ran. */
class ProbePasteService : BubblePasteService() {
    override fun getWindows(): MutableList<AccessibilityWindowInfo> {
        if (!emptyWindows) return super.getWindows()
        returnedEmpty = true
        return mutableListOf()
    }

    companion object {
        @Volatile private var emptyWindows = false
        @Volatile var returnedEmpty = false
            private set

        fun beginCase(empty: Boolean) {
            returnedEmpty = false
            emptyWindows = empty
        }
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
    )

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val swipe = intent.getBooleanExtra("swipe", false)
        ProbePasteService.beginCase(intent.getBooleanExtra("emptyWindows", false))
        prefs = BubblePrefs(this)
        prefs.dock = true to 0.25f // Stay above the third-party keyboard.
        prefs.save(JSONObject().apply {
            put("enabled", true)
            put("acceptPasteDisclosure", true)
            put("directPasteEnabled", !swipe)
            put("pasteEnabled", swipe)
            put("showResult", intent.getBooleanExtra("preview", true))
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
            "body=$body result=${BubbleOverlay.lastPasteResult?.key} returnedEmpty=${ProbePasteService.returnedEmpty}")
    }
}
