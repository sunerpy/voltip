package dev.voltip.rn

/**
 * Optional, process-local paste diagnostics. Accept typed facts only. Neither an Android
 * node nor a package, window identifier, transcript or exception is kept in a report.
 * Each lookup is produced by a single worker. Feedback can preview one completed report.
 */
internal class BubblePasteDebug {
    data class State(val enabled: Boolean, val log: String?)
    enum class Action(val code: String) {
        SKIP("skip"), PENDING("pending"), ACCEPTED("accepted"), UNCONFIRMED("unconfirmed")
    }

    class Lookup {
        private class Facts {
            var start = 0L
            var summary = ""
            var global = "skip"
            var windowRoot = "skip"
            var activeRoot = "skip"
            var owner = "skip"
            @Volatile var line: String? = null
        }

        @Volatile private var facts: Facts? = Facts()
        val line: String? get() = facts?.line

        // A blocking Android call can return after the user switches diagnostics off.
        // Detach its buffer so a late callback cannot restore any facts.
        fun discard() { facts = null }

        fun begin() {
            val f = facts ?: return
            f.start = System.nanoTime()
            f.line = "result=incomplete"
        }

        private fun kind(items: List<BubbleFocusLookup.Window>): String {
            if (items.size > 1) return "multiple"
            val window = items.singleOrNull() ?: return "none"
            return when {
                !window.defaultDisplay -> "otherDisplay"
                window.id < 0 -> "invalid"
                window.application -> "app"
                window.ime -> "ime"
                else -> "system"
            }
        }

        fun windows(items: List<BubbleFocusLookup.Window>, uncached: Boolean) {
            val focus = kind(items.filter { it.focused })
            val active = kind(items.filter { it.active })
            val cache = if (uncached) "off" else "default"
            facts?.summary = "windows=${items.size} apps=${items.count { it.application }} focus=$focus active=$active cache=$cache"
        }

        private fun field(value: BubbleFocusLookup.Input<*>?): String = when {
            value == null -> "none"
            !value.eligible -> "blocked"
            !value.focusedAndEnabled -> "inactive"
            !value.visible -> "hidden"
            else -> "ok"
        }

        fun global(value: BubbleFocusLookup.Input<*>?) {
            facts?.global = field(value)
        }

        fun windowRoot(value: BubbleFocusLookup.Input<*>?) {
            facts?.windowRoot = field(value)
        }

        fun activeRoot(value: BubbleFocusLookup.Active<*>?) {
            facts?.activeRoot = if (value == null) "noRoot" else field(value.input)
        }

        fun owner(value: BubbleFocusLookup.Window?) {
            facts?.owner = when {
                value == null -> "none"
                !value.application || !value.defaultDisplay -> kind(listOf(value))
                value.focused -> "focused"
                else -> "unfocused"
            }
        }

        fun complete(result: BubbleFocusLookup.Result<*>) {
            val f = facts ?: return
            val ms = (System.nanoTime() - f.start).coerceAtLeast(0) / 1_000_000
            val status = (result as? BubbleFocusLookup.Missing)?.reason?.key ?: "found"
            f.line = "ms=$ms result=$status\n${f.summary}\n" +
                "global=${f.global} windowRoot=${f.windowRoot} activeRoot=${f.activeRoot} owner=${f.owner}"
        }
    }

    class Take(private val api: Int, private val direct: Boolean, private val swipe: Boolean, private val connected: Boolean) {
        val capture = Lookup()
        val check = Lookup()
        @Volatile var action = Action.SKIP

        fun report(result: PasteResult, endConnected: Boolean): String = buildString {
            val mode = when {
                direct && swipe -> "both"
                direct -> "direct"
                else -> "swipe"
            }
            append("api=$api mode=$mode connected=$connected")
            capture.line?.let { append("\nphase=capture $it") }
            check.line?.let { append("\nphase=check $it") }
            append("\nresult=${result.key} action=${action.code} connected=$endConnected")
        }
    }

    private var enabled = false
    private var current: Take? = null
    private var log: String? = null

    // Only an explicit request from Feedback starts or replaces a session.
    // Both starting again and stopping invalidate any outstanding worker.
    @Synchronized fun configure(value: Boolean) {
        abandon(current)
        log = null
        enabled = value
    }

    @Synchronized fun snapshot() = State(enabled, log)

    @Synchronized fun begin(api: Int, direct: Boolean, swipe: Boolean, connected: Boolean): Take? {
        // A cancellation leaves the session waiting. Once a report is ready,
        // keep the exact preview and stop collecting, even while the form is open.
        if (!enabled || current != null || log != null || (!direct && !swipe)) return null
        return Take(api, direct, swipe, connected).also { current = it }
    }

    @Synchronized fun abandon(take: Take?) {
        if (take == null || take !== current) return
        take.capture.discard()
        take.check.discard()
        current = null
    }

    @Synchronized fun finish(take: Take?, result: PasteResult, connected: Boolean) {
        if (take == null || take !== current || !enabled) return
        log = take.report(result, connected)
        abandon(take)
    }

    companion object {
        val session = BubblePasteDebug()
    }
}
