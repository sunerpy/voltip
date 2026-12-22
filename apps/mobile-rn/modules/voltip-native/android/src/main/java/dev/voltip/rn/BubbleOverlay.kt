package dev.voltip.rn

import android.Manifest
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.TextUtils
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import dev.voltip.rn.uniffi.ShellException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The floating bubble itself (docs/dictation.md §20.12): a round
 * talk button docked at an edge of the screen over other apps, and beside it a card for the take
 * it started: the recording with its level and time, the recognition, the copied result with
 * 再说一次 (and 不复制 when the user asked for it; shown [RESULT_MS]), or why it did not finish. Its
 * takes are the phone's own (`dictation_start`), recognised as the 说话 tab's are and copied to the
 * clipboard by the shell's injector; the card follows the core's dictation events for the take the
 * bubble started, and the bubble waits while a take started elsewhere runs.
 *
 * Holding (`mode` hold): a press that stays put for [HOLD_DELAY_MS] starts the take, releasing
 * finishes it, and a release [cancelDistance] away from the press cancels it; a press that moves
 * first drags the bubble, which docks at the nearer edge when let go. Tapping (`mode` tap): a tap
 * starts, the next finishes, the card's 取消 discards. The texts are the app's (`BubblePrefs`).
 *
 * Tucked away (2026-10-28): a drag let go with the finger within [EDGE_ZONE_DP] of an edge tucks
 * the bubble into that edge, where only a small handle shows; on the way the bubble sinks half into
 * the edge, faded, so the release is announced. A tap on the handle, or a pull inward, brings the
 * bubble back; dragged up or down, the handle moves along its edge. With 空闲时自动收起 chosen
 * ([BubbleAutoStow]) the bubble tucks itself in after sitting idle that long.
 *
 * 手势粘贴 and 直接粘贴 are independent optional settings ([BubblePasteService]). Gesture paste
 * arms on a swipe toward the middle and looks up the focused field when that position is first
 * reached. Direct paste looks it up as the take begins and requests a paste when the take simply
 * finishes, whether or not gesture paste is on. Either way, recognition first copies the result
 * to the clipboard and then pastes it if the same field still has focus
 * ([BubblePasteDecision]); sliding into the cancel area still cancels, apart from the gesture
 * paste position. Without the service connected, the result is only copied.
 */
@SuppressLint("ClickableViewAccessibility", "SetTextI18n")
internal class BubbleOverlay(
    private val context: Context,
    private val prefs: BubblePrefs,
    private val scope: CoroutineScope,
) : VoltipRuntime.Listener {
    private enum class Phase { IDLE, LISTENING, PROCESSING, RESULT, MESSAGE }

    private val main = Handler(Looper.getMainLooper())
    private val windows = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private val density = context.resources.displayMetrics.density
    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private val cancelDistance = dp(88)

    private val root = LinearLayout(context)
    private val bubble = FrameLayout(context)
    private val bubbleFace = BubbleFace(density)
    private val icon = ImageView(context)
    private val card = LinearLayout(context)
    private val cardFace = GradientDrawable()
    /** What shows of a tucked-away bubble: a tab on the edge, in a larger touch area. */
    private val handle = FrameLayout(context)
    private val handleTab = FrameLayout(context)
    private val handleFace = GradientDrawable()
    private val handleGrip = GradientDrawable()
    /** By day or by night, as the system is. */
    private var look = BubbleLook.of(night = false)
    private val params = WindowManager.LayoutParams(
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT,
    ).apply {
        // The window's name in `dumpsys window`, where the device acceptance reads its frame
        // (apps/mobile-rn/devicefarm/acceptance.sh); users never see it.
        title = WINDOW_TITLE
    }
    private var shown = false

    private var phase = Phase.IDLE
    /** The take running is the bubble's own. */
    private var own = false
    /** A take started elsewhere (the app's 说话 tab) runs: the bubble waits. */
    private var elsewhere = false
    /** The take ends with a tap on the bubble (tap mode, or 再说一次). */
    private var tapTake = false
    /** A held take: the finger that started it is still down. */
    private var holding = false
    private var pasteTake: BubblePasteTake? = null
    private var debugTake: BubblePasteDebug.Take? = null
    private val slidAway get() = pasteTake?.cancel == true
    private val pasteArmed get() = pasteTake?.armed == true
    /** The take was let go in the paste position, or finished with direct paste on. */
    private var pasteRequested = false
    /** The focused text field: at take start for direct paste, or when the gesture first arms. */
    private var pasteTarget: Deferred<BubbleFocusLookup.Result<BubblePasteService.Target>>? = null
    /** A transcript hidden at completion stays hidden for the rest of the take. */
    private var showTranscript = false
    /** A finger is on the bubble, from its press to its release. */
    private var pressed = false
    private val autoStow = BubbleAutoStow(
        object : BubbleAutoStow.Scheduler {
            override fun postDelayed(task: Runnable, delayMs: Long) {
                main.postDelayed(task, delayMs)
            }

            override fun remove(task: Runnable) {
                main.removeCallbacks(task)
            }
        },
        seconds = { prefs.autoStowSeconds },
        state = { BubbleAutoStow.State(shown, stowed, phase == Phase.IDLE, own, elsewhere, pressed, dragging) },
        stow = { stow(dockRight) },
    )
    private var startedAt = 0L
    private var stage = ""
    private var resultText = ""
    private var message = ""
    private var meter: Long? = null
    /** The last seconds of the take's level, for the wave. */
    private val levels = ArrayList<BubbleWave.Sample>()
    /** The arc or the band around the bubble while it works on a take. */
    private val turning = ValueAnimator.ofFloat(0f, 360f).apply {
        duration = TURN_MS
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener { bubbleFace.turn = it.animatedValue as Float }
    }

    /** The edge the bubble is docked at, and the one its card was last arranged for. */
    private var dockRight = true
    private var arrangedRight: Boolean? = null
    /** Tucked into [dockRight]'s edge: only [handle] shows. */
    private var stowed = false
    /** Let go now, the drag going on tucks the bubble into [stowRight]'s edge. */
    private var stowArmed = false
    private var stowRight = true
    /** The screen reader's action that tucks the bubble away. */
    private var stowAction: Int? = null

    private var downX = 0f
    private var downY = 0f
    private var dragging = false
    private var dragOffsetX = 0f
    private var dragOffsetY = 0f
    private var handleDownX = 0f
    private var handleDownY = 0f
    private var handleStartY = 0
    private var handleMoved = false
    /** The handle's drag goes up or down its edge, not out of it. */
    private var handleAlong = false
    private val press = Runnable { startTake(tap = false, held = true) }
    /** The recording's time, counted on its card in place: the card is rebuilt only when what it
     *  says changes, so a finger on 取消 never loses the chip under it. */
    private val tick = object : Runnable {
        override fun run() {
            if (phase != Phase.LISTENING) return
            timer?.text = elapsed(if (startedAt > 0) System.currentTimeMillis() - startedAt else 0L)
            main.postDelayed(this, TICK_MS)
        }
    }
    private val settle = Runnable { toIdle() }

    /** Put the bubble on the screen where it was last let go. */
    fun show() {
        if (shown) return
        buildViews()
        val (right, y) = prefs.dock
        dockRight = right
        stowed = prefs.stowed
        params.gravity = Gravity.TOP or if (right) Gravity.END else Gravity.START
        val top = (y * screenHeight()).roundToInt().coerceIn(0, max(0, screenHeight() - dp(BUBBLE_DP)))
        if (stowed) {
            padForHandle()
            params.x = 0
            params.y = handleTop(top)
        } else {
            padForBubble()
            params.x = dp(EDGE_MARGIN_DP)
            params.y = top
        }
        try {
            windows.addView(root, params)
            shown = true
        } catch (e: RuntimeException) {
            // No permission any more (revoked while it ran): nothing to show.
            Log.w(TAG, "the bubble could not be shown: ${e.message}")
        }
        VoltipRuntime.addListener(this)
        render()
        autoStow.restart()
    }

    /** The options or texts changed. */
    fun refresh() {
        main.post {
            bubble.contentDescription = prefs.string("label", "")
            handle.contentDescription = prefs.string("expand", "")
            offerStow()
            paint()
            // Another screen size: the window stays on the screen.
            params.y = params.y.coerceIn(0, max(0, screenHeight() - dp(if (stowed) HANDLE_H_DP else BUBBLE_DP)))
            render()
            autoStow.restart()
        }
    }

    /** Take the bubble off the screen; a take it started is cancelled. */
    fun close() {
        BubblePasteDebug.session.configure(false)
        debugTake = null
        lastPasteResult = null
        VoltipRuntime.removeListener(this)
        main.removeCallbacksAndMessages(null)
        bubble.animate().cancel()
        turning.cancel()
        if (own) invoke("dictation_cancel")
        stopMeter()
        if (shown) {
            try {
                windows.removeView(root)
            } catch (_: RuntimeException) {
                // Already gone.
            }
            shown = false
        }
    }

    // ---- the core's events (on the shell's threads) ----

    override fun onEvent(json: String) {
        if (!json.contains("\"type\":\"dictation\"")) return
        val event = try {
            JSONObject(json)
        } catch (_: Exception) {
            return
        }
        if (event.optString("type") != "dictation") return
        val state = event.optJSONObject("phase") ?: return
        main.post { onPhase(state) }
    }

    override fun onChannel(channel: ULong, json: String) {
        if (channel != CHANNEL) return
        val rms = try {
            JSONObject(json).optDouble("rms_dbfs", -60.0)
        } catch (_: Exception) {
            return
        }
        main.post {
            val now = SystemClock.uptimeMillis()
            val level = ((rms + 60.0) / 60.0).coerceIn(0.0, 1.0)
            levels.removeAll { it.t < now - BubbleWave.MEMORY_MS }
            levels += BubbleWave.Sample(now, level)
            // Halfway at each step: the rings follow the voice without a jump.
            if (moves()) bubbleFace.level += (level.toFloat() - bubbleFace.level) / 2
        }
    }

    private fun onPhase(state: JSONObject) {
        val name = state.optString("phase")
        if (!own) {
            val before = elsewhere
            elsewhere = name == "listening" || name == "processing"
            render()
            // The take started elsewhere ended: the idle time counts from now.
            if (before && !elsewhere) autoStow.restart()
            return
        }
        when (name) {
            "listening" -> {
                phase = Phase.LISTENING
                if (state.optBoolean("ready")) startedAt = state.optLong("started_at")
                startMeter()
                main.removeCallbacks(tick)
                main.post(tick)
            }
            "processing" -> {
                stopMeter()
                phase = Phase.PROCESSING
                stage = state.optString("stage")
            }
            "done" -> {
                stopMeter()
                own = false
                val text = state.optString("text")
                val intended = pasteRequested
                val requested = BubblePasteDecision.shouldRequestPaste(intended, state.optString("clipboard_code", ""))
                val take = pasteTake
                val target = pasteTarget.takeIf { requested }
                // Handed over to the paste below; otherwise the lookup is no longer needed.
                if (requested) pasteTarget = null
                clearPaste()
                if (!requested) {
                    showResult(text, if (intended) PasteResult.LIMITED else PasteResult.COPIED)
                    return
                }
                if (target == null || take == null) {
                    showResult(text, PasteResult.UNAVAILABLE)
                    return
                }
                // Both focus lookup and the paste request can block on the other app.
                val debug = debugTake
                scope.launch {
                    val result = try {
                        val field = target.await()
                        BubblePasteService.pasteText(text, field, debug) { isActive && prefs.enabled && take.available }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: RuntimeException) {
                        PasteResult.UNAVAILABLE
                    }
                    Log.i(TAG, if (result == PasteResult.REQUESTED) "paste requested in the original field" else "not pasted; the result stays on the clipboard")
                    main.post { if (shown) showResult(text, result) }
                }
                return
            }
            "failed" -> {
                stopMeter()
                own = false
                clearPaste(abandonDebug = true)
                showMessage(
                    when (state.optString("code")) {
                        "no_speech" -> prefs.string("noSpeech", "")
                        "quota" -> prefs.string("quota", "")
                        else -> failed(state.optString("message"))
                    },
                )
                return
            }
            "cancelled" -> {
                stopMeter()
                own = false
                clearPaste(abandonDebug = true)
                toIdle()
                return
            }
            else -> return
        }
        render()
    }

    /** Keep only the status code for Settings. If the user hid the transcript, the
     *  fallback must still be visible without exposing any text or actions. */
    private fun showResult(text: String, result: PasteResult) {
        BubblePasteDebug.session.finish(debugTake, result, BubblePasteService.connected)
        debugTake = null
        lastPasteResult = result
        showTranscript = prefs.showResult
        resultText = if (showTranscript) text else ""
        haptic(confirm = !result.warning)
        phase = Phase.RESULT
        settleIn(
            when {
                showTranscript -> RESULT_MS
                result.warning -> MESSAGE_MS
                else -> CHECK_MS
            },
        )
        render()
    }

    /** No paste for this take: a failure, a cancel, a refusal, or the paste was handed over. */
    private fun clearPaste(abandonDebug: Boolean = false) {
        if (abandonDebug) {
            BubblePasteDebug.session.abandon(debugTake)
            debugTake = null
        }
        pasteTarget?.cancel()
        pasteTarget = null
        pasteRequested = false
        pasteTake = null
    }

    // ---- takes ----

    private fun startTake(tap: Boolean, held: Boolean) {
        if (own || elsewhere || phase == Phase.PROCESSING) return
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            showMessage(prefs.string("microphone", ""))
            return
        }
        main.removeCallbacks(settle)
        autoStow.cancel()
        clearPaste()
        val debug = BubblePasteDebug.session.begin(
            Build.VERSION.SDK_INT, prefs.directPasteEnabled, prefs.pasteEnabled, BubblePasteService.connected,
        )
        debugTake = debug
        pasteTake = BubblePasteTake(
            gestureEnabled = { prefs.pasteEnabled },
            directEnabled = { prefs.directPasteEnabled },
            dockRight = dockRight,
            density = density,
            cancelDistancePx = cancelDistance.toFloat(),
            connected = { BubblePasteService.connected },
            capture = { pasteTarget = scope.async { BubblePasteService.captureTarget(debug?.capture) } },
        )
        lastPasteResult = null
        resultText = ""
        own = true
        tapTake = tap
        holding = held
        startedAt = 0L
        levels.clear()
        bubbleFace.level = if (moves()) 0f else STILL_LEVEL
        phase = Phase.LISTENING
        haptic(confirm = false)
        render()
        main.removeCallbacks(tick)
        main.post(tick)
        scope.launch {
            val shell = VoltipRuntime.shell
            if (shell == null) {
                main.post { refuse("") }
                return@launch
            }
            try {
                shell.invoke("dictation_start", "")
            } catch (e: ShellException) {
                main.post { refuse(e.message ?: "") }
            }
        }
    }

    /** The core refused the take before it began. */
    private fun refuse(reason: String) {
        own = false
        holding = false
        clearPaste(abandonDebug = true)
        showMessage(failed(reason))
    }

    private fun stopTake(choice: BubbleSwipeDecision) {
        if (choice == BubbleSwipeDecision.CANCEL) return cancelTake()
        holding = false
        // A disconnected release must not paste even if the service returns before the result.
        if (choice != BubbleSwipeDecision.PASTE) clearPaste()
        pasteRequested = choice != BubbleSwipeDecision.COPY
        invoke("dictation_stop")
    }

    private fun cancelTake() {
        holding = false
        clearPaste(abandonDebug = true)
        haptic(confirm = false)
        invoke("dictation_cancel")
    }

    /** `command` without waiting for its answer; it reaches the shell even as the bubble closes. */
    private fun invoke(command: String, args: String = "") {
        VoltipRuntime.fire(command, args)
    }

    /** The take's level, from its own capture (the meter never opens the microphone). */
    private fun startMeter() {
        if (meter != null) return
        meter = -1L
        scope.launch {
            try {
                val answer = VoltipRuntime.shell?.invoke(
                    "audio_meter_start",
                    JSONObject().put("onFrame", JSONObject().put(CHANNEL_KEY, CHANNEL.toLong())).toString(),
                ) ?: return@launch
                val id = answer.trim().toLongOrNull() ?: return@launch
                main.post {
                    if (meter == -1L) meter = id else stopMeterId(id)
                }
            } catch (e: ShellException) {
                Log.w(TAG, "no level for the bubble: ${e.message}")
            }
        }
    }

    private fun stopMeter() {
        val id = meter ?: return
        meter = null
        if (id >= 0) stopMeterId(id)
    }

    private fun stopMeterId(id: Long) {
        invoke("audio_meter_stop", JSONObject().put("id", id).toString())
    }

    // ---- the card's states ----

    private fun showMessage(text: String) {
        phase = Phase.MESSAGE
        message = text
        render()
        settleIn(MESSAGE_MS)
    }

    private fun settleIn(ms: Long) {
        main.removeCallbacks(settle)
        main.postDelayed(settle, ms)
    }

    private fun toIdle() {
        main.removeCallbacks(settle)
        phase = Phase.IDLE
        resultText = ""
        card.removeAllViews()
        holding = false
        render()
        autoStow.restart()
    }

    /** 不复制: the result leaves the clipboard (API 28 clears it; before that it is replaced by
     *  nothing). */
    private fun discard() {
        val manager = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                manager.clearPrimaryClip()
            } else {
                manager.setPrimaryClip(ClipData.newPlainText("", ""))
            }
        } catch (e: RuntimeException) {
            Log.w(TAG, "the clipboard was not cleared: ${e.message}")
        }
        toIdle()
    }

    private fun failed(reason: String): String =
        prefs.string("failed", "{message}").replace("{message}", reason.replace(MACHINE_PREFIX, ""))

    // ---- touch ----

    private val touch = View.OnTouchListener { _, e ->
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                pressed = true
                autoStow.cancel()
                downX = e.rawX
                downY = e.rawY
                dragging = false
                main.removeCallbacks(press)
                if (prefs.mode != BubblePrefs.MODE_TAP && !own && !elsewhere && phase != Phase.PROCESSING) {
                    main.postDelayed(press, HOLD_DELAY_MS)
                }
            }
            MotionEvent.ACTION_MOVE -> {
                val dx = e.rawX - downX
                val dy = e.rawY - downY
                if (holding) {
                    val wasArmed = pasteArmed
                    val wasAway = slidAway
                    pasteTake?.move(dx, dy)
                    if (pasteArmed && !wasArmed) haptic(confirm = true)
                    if (pasteArmed != wasArmed || slidAway != wasAway) render()
                } else if (!dragging && hypot(dx, dy) > touchSlop && !(own && phase == Phase.LISTENING)) {
                    main.removeCallbacks(press)
                    beginDrag(e)
                }
                if (dragging) {
                    dragTo(e)
                    armStow(e.rawX)
                }
            }
            MotionEvent.ACTION_UP -> {
                pressed = false
                main.removeCallbacks(press)
                when {
                    dragging -> if (stowArmed) stow(stowRight) else dock()
                    holding -> pasteTake?.let { stopTake(it.release(e.rawX - downX, e.rawY - downY)) }
                    else -> tapped()
                }
                dragging = false
                autoStow.restart()
            }
            MotionEvent.ACTION_CANCEL -> {
                pressed = false
                main.removeCallbacks(press)
                if (dragging) dock()
                if (holding) cancelTake()
                dragging = false
                autoStow.restart()
            }
        }
        true
    }

    private fun tapped() {
        when {
            own && phase == Phase.LISTENING && tapTake -> pasteTake?.let { stopTake(it.tap()) }
            own || elsewhere || phase == Phase.PROCESSING -> Unit
            prefs.mode == BubblePrefs.MODE_TAP -> startTake(tap = true, held = false)
            else -> showMessage(prefs.string("holdHint", ""))
        }
    }

    /** From here the window follows the finger by its top-left corner. */
    private fun beginDrag(e: MotionEvent) {
        dragging = true
        val location = IntArray(2)
        root.getLocationOnScreen(location)
        val bubbleAt = IntArray(2)
        bubble.getLocationOnScreen(bubbleAt)
        dragOffsetX = e.rawX - bubbleAt[0] + root.paddingLeft
        dragOffsetY = e.rawY - location[1]
        // While dragged the card is out of the way and the window is the bubble alone.
        if (phase == Phase.RESULT || phase == Phase.MESSAGE) toIdle() else render()
        params.gravity = Gravity.TOP or Gravity.START
    }

    private fun dragTo(e: MotionEvent) {
        params.x = (e.rawX - dragOffsetX).roundToInt().coerceIn(0, max(0, screenWidth() - dp(BUBBLE_DP)))
        params.y = (e.rawY - dragOffsetY).roundToInt().coerceIn(0, max(0, screenHeight() - dp(BUBBLE_DP)))
        update()
    }

    /** Let go: to the nearer edge, where it stays (also across starts). The card moves to the
     *  inner side once this touch is over. */
    private fun dock() {
        disarmStow()
        val right = params.x + dp(BUBBLE_DP) / 2 > screenWidth() / 2
        dockRight = right
        params.gravity = Gravity.TOP or if (right) Gravity.END else Gravity.START
        params.x = dp(EDGE_MARGIN_DP)
        update()
        prefs.dock = Pair(right, params.y.toFloat() / max(1, screenHeight()))
        main.post {
            render()
            autoStow.restart()
        }
    }

    /** While dragged: with the finger within [EDGE_ZONE_DP] of an edge the bubble sinks half into
     *  it, faded, with a tick, and letting go there tucks it away. Not while its own take runs. */
    private fun armStow(fingerX: Float) {
        val zone = dp(EDGE_ZONE_DP)
        val side = when {
            own -> null
            fingerX <= zone -> false
            fingerX >= screenWidth() - zone -> true
            else -> null
        }
        if ((side != null) == stowArmed && (side == null || side == stowRight)) return
        stowArmed = side != null
        if (side != null) stowRight = side
        bubble.translationX = when {
            !stowArmed -> 0f
            stowRight -> tuckOffset()
            else -> -tuckOffset()
        }
        if (stowArmed) bubble.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
        render()
    }

    private fun disarmStow() {
        stowArmed = false
        bubble.translationX = 0f
    }

    /** How far the bubble moves to sink half into the edge beside it; the window's bound, at the
     *  edge, cuts it off there. */
    private fun tuckOffset(): Float = dp(BUBBLE_DP) / 2f + dp(PAD_H_DP)

    /** Into the edge `right` says: the handle where the bubble was, its middle level with the
     *  bubble's (also across starts). The window changes once this touch is over. */
    private fun stow(right: Boolean) {
        autoStow.cancel()
        disarmStow()
        val top = params.y.coerceIn(0, max(0, screenHeight() - dp(BUBBLE_DP)))
        stowed = true
        dockRight = right
        prefs.dock = Pair(right, top.toFloat() / max(1, screenHeight()))
        prefs.stowed = true
        main.post {
            padForHandle()
            params.gravity = Gravity.TOP or if (right) Gravity.END else Gravity.START
            params.x = 0
            params.y = handleTop(top)
            render()
        }
    }

    /** Out of the edge again, level with the handle, sliding out as it comes. */
    private fun unstow() {
        if (!stowed) return
        val top = bubbleTop(params.y)
        stowed = false
        prefs.stowed = false
        prefs.dock = Pair(dockRight, top.toFloat() / max(1, screenHeight()))
        padForBubble()
        params.gravity = Gravity.TOP or if (dockRight) Gravity.END else Gravity.START
        params.x = dp(EDGE_MARGIN_DP)
        params.y = top
        render()
        bubble.translationX = if (dockRight) tuckOffset() else -tuckOffset()
        bubble.animate().translationX(0f).setDuration(SLIDE_MS).start()
        autoStow.restart()
    }

    /** The handle: a tap, or a pull inward past [PULL_DP], brings the bubble back; dragged up or
     *  down it moves along its edge. Once the bubble is back the rest of the touch is ignored. */
    private val handleTouch = View.OnTouchListener { view, e ->
        if (!stowed) return@OnTouchListener true
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                handleDownX = e.rawX
                handleDownY = e.rawY
                handleStartY = params.y
                handleMoved = false
                handleAlong = false
            }
            MotionEvent.ACTION_MOVE -> {
                val dx = e.rawX - handleDownX
                val dy = e.rawY - handleDownY
                if (!handleMoved && hypot(dx, dy) > touchSlop) {
                    handleMoved = true
                    handleAlong = abs(dy) > abs(dx)
                }
                when {
                    !handleMoved -> Unit
                    handleAlong -> {
                        params.y = (handleStartY + dy).roundToInt().coerceIn(0, max(0, screenHeight() - dp(HANDLE_H_DP)))
                        update()
                    }
                    (if (dockRight) -dx else dx) >= dp(PULL_DP) -> unstow()
                }
            }
            MotionEvent.ACTION_UP -> when {
                !handleMoved -> view.performClick()
                handleAlong -> keepHandle()
            }
            MotionEvent.ACTION_CANCEL -> if (handleMoved && handleAlong) keepHandle()
        }
        true
    }

    /** The handle moved along its edge: the bubble comes back there (also across starts). */
    private fun keepHandle() {
        prefs.dock = Pair(dockRight, bubbleTop(params.y).toFloat() / max(1, screenHeight()))
    }

    /** Screen readers tuck the bubble away with an action of its own; the handle's click brings
     *  it back. */
    private fun offerStow() {
        stowAction?.let { ViewCompat.removeAccessibilityAction(bubble, it) }
        stowAction = ViewCompat.addAccessibilityAction(bubble, prefs.string("stow", "")) { _, _ ->
            if (own || stowed) {
                false
            } else {
                stow(dockRight)
                true
            }
        }
    }

    private fun padForBubble() = root.setPadding(dp(PAD_H_DP), dp(PAD_V_DP), dp(PAD_H_DP), dp(PAD_V_DP))

    private fun padForHandle() = root.setPadding(0, 0, 0, 0)

    /** The handle's window top for a bubble window at [top]: its middle level with the bubble's. */
    private fun handleTop(top: Int): Int =
        (top + dp(PAD_V_DP) + (dp(BUBBLE_DP) - dp(HANDLE_H_DP)) / 2).coerceIn(0, max(0, screenHeight() - dp(HANDLE_H_DP)))

    /** The bubble window's top for a handle at [top]. */
    private fun bubbleTop(top: Int): Int =
        (top - dp(PAD_V_DP) - (dp(BUBBLE_DP) - dp(HANDLE_H_DP)) / 2).coerceIn(0, max(0, screenHeight() - dp(BUBBLE_DP)))

    // ---- views ----

    private var wave: WaveView? = null
    private var timer: TextView? = null
    /** What the card shows now; it is rebuilt when this changes. */
    private var cardKey: String? = null

    private fun buildViews() {
        root.orientation = LinearLayout.HORIZONTAL
        root.gravity = Gravity.CENTER_VERTICAL
        root.clipChildren = false
        // The bubble sinks into the edge through the padding (armStow).
        root.clipToPadding = false

        bubble.background = bubbleFace
        bubble.elevation = dp(6).toFloat()
        tintShadow(bubble)
        bubble.isClickable = true
        bubble.contentDescription = prefs.string("label", "")
        bubble.setOnTouchListener(touch)
        icon.scaleType = ImageView.ScaleType.CENTER_INSIDE
        bubble.addView(icon, FrameLayout.LayoutParams(dp(26), dp(26), Gravity.CENTER))

        card.orientation = LinearLayout.VERTICAL
        card.setPadding(dp(14), dp(10), dp(14), dp(10))
        cardFace.cornerRadius = dp(CARD_RADIUS_DP).toFloat()
        card.background = cardFace
        card.elevation = dp(4).toFloat()
        tintShadow(card)

        handleTab.background = handleFace
        handleGrip.cornerRadius = dp(1).toFloat()
        handleTab.addView(
            View(context).apply { background = handleGrip },
            FrameLayout.LayoutParams(dp(2), dp(18), Gravity.CENTER),
        )
        handle.isClickable = true
        handle.contentDescription = prefs.string("expand", "")
        handle.setOnTouchListener(handleTouch)
        handle.setOnClickListener { unstow() }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // Out of the way of the system's back gesture, which starts at the same edge.
            handle.addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
                v.systemGestureExclusionRects = listOf(Rect(0, 0, v.width, v.height))
            }
        }
        offerStow()
        paint()
    }

    /** The colours that stay while the state changes. */
    private fun paint() {
        look = BubbleLook.of(
            context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES,
        )
        cardFace.setColor(look.card)
        cardFace.setStroke(dp(1), look.cardEdge)
        handleFace.setColor(look.card)
        // The tab is all that shows of the bubble: its edge is stronger than a card's.
        val talk = look.shades(BubbleHue.TALK).mark
        handleFace.setStroke(dp(1), fade(talk, 0.5f))
        handleGrip.setColor(talk)
        cardKey = null
    }

    private fun tintShadow(view: View) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
        view.outlineAmbientShadowColor = BubbleLook.SHADOW
        view.outlineSpotShadowColor = BubbleLook.SHADOW
    }

    /** Whether things may move by themselves: not where the system has animations off. */
    private fun moves() = ValueAnimator.areAnimatorsEnabled()

    /** The card on the inner side of the bubble. The bubble is never taken out of the window
     *  while a finger is on it (that would cancel the gesture): the order changes only once the
     *  bubble docked at the other edge, after the finger let go. */
    private fun arrange() {
        if (arrangedRight == dockRight) return
        arrangedRight = dockRight
        root.removeAllViews()
        val bubbleParams = LinearLayout.LayoutParams(dp(BUBBLE_DP), dp(BUBBLE_DP))
        val cardParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        if (dockRight) {
            cardParams.marginEnd = dp(10)
            root.addView(card, cardParams)
            root.addView(bubble, bubbleParams)
        } else {
            cardParams.marginStart = dp(10)
            root.addView(bubble, bubbleParams)
            root.addView(card, cardParams)
        }
        // The handle on the edge itself, rounded on the inner side.
        root.addView(handle, LinearLayout.LayoutParams(dp(HANDLE_W_DP), dp(HANDLE_H_DP)))
        handle.removeAllViews()
        handle.addView(
            handleTab,
            FrameLayout.LayoutParams(dp(HANDLE_TAB_W_DP), dp(HANDLE_TAB_H_DP), Gravity.CENTER_VERTICAL or if (dockRight) Gravity.END else Gravity.START),
        )
        val r = dp(HANDLE_TAB_W_DP / 2).toFloat()
        handleFace.cornerRadii = if (dockRight) floatArrayOf(r, r, 0f, 0f, 0f, 0f, r, r) else floatArrayOf(0f, 0f, r, r, r, r, 0f, 0f)
    }

    /** Lay the bubble and its card out for the current state. */
    private fun render() {
        if (!shown) return
        arrange()
        if (stowed) {
            cardKey = null
            card.visibility = View.GONE
            bubble.visibility = View.GONE
            handle.visibility = View.VISIBLE
            handleTab.alpha = if (elsewhere) 0.5f else 0.92f
            update()
            return
        }
        handle.visibility = View.GONE
        bubble.visibility = View.VISIBLE
        val result = lastPasteResult ?: PasteResult.COPIED
        val warning = phase == Phase.RESULT && result.warning
        if (phase == Phase.RESULT && showTranscript && !prefs.showResult) {
            showTranscript = false
            resultText = ""
            card.removeAllViews()
        }
        val transcript = phase == Phase.RESULT && showTranscript
        val showCard = phase != Phase.IDLE && !dragging && (phase != Phase.RESULT || result.showLabel(transcript))
        if (showCard) {
            val key = listOf(phase, slidAway, pasteArmed, pasteRequested, tapTake, stage, message, result, transcript, prefs.showDiscard, screenWidth()).joinToString("|")
            if (key != cardKey) {
                fillCard(result, transcript)
                cardKey = key
            }
        } else {
            cardKey = null
        }
        card.visibility = if (showCard) View.VISIBLE else View.GONE
        val active = own && (phase == Phase.LISTENING || phase == Phase.PROCESSING)
        showFace(active, warning)
        // Drawn by the face and the glyph: a view that is transparent as a whole is cut at its bounds,
        // and the ring reaches past them.
        val opacity = when {
            stowArmed -> 153
            elsewhere && !own -> 115
            active || phase != Phase.IDLE -> 255
            else -> 230
        }
        bubbleFace.alpha = opacity
        icon.imageAlpha = opacity
        bubble.invalidateOutline()
        update()
    }

    /** The ball, what is around it and its glyph: glass in the colour of what the take is at,
     *  solid while it records or a release would cancel it. */
    private fun showFace(active: Boolean, warning: Boolean) {
        val polishing = active && phase == Phase.PROCESSING && stage == "refining"
        val ball = when {
            warning -> look.ball(BubbleHue.WARN)
            active && slidAway -> look.solid(BubbleHue.DANGER)
            active && phase == Phase.LISTENING -> look.solid(BubbleHue.TALK)
            polishing -> look.ball(BubbleHue.POLISH)
            phase == Phase.RESULT -> look.ball(BubbleHue.OK)
            else -> look.ball(BubbleHue.TALK)
        }
        val around = when {
            polishing -> BubbleFace.Around.BAND
            active && phase == Phase.PROCESSING -> BubbleFace.Around.ARC
            active -> BubbleFace.Around.VOICE
            else -> BubbleFace.Around.RING
        }
        val polish = look.shades(BubbleHue.POLISH).mark
        bubbleFace.show(ball, around, intArrayOf(polish, look.shades(BubbleHue.TRANSLATE).mark, mix(ball.top, polish, 0.6f), polish))
        val turns = around == BubbleFace.Around.ARC || around == BubbleFace.Around.BAND
        if (turns && moves()) {
            if (!turning.isStarted) turning.start()
        } else {
            turning.cancel()
        }
        icon.setImageResource(
            when {
                warning -> R.drawable.voltip_bubble_warning
                active && slidAway -> R.drawable.voltip_bubble_close
                polishing -> R.drawable.voltip_bubble_polish
                phase == Phase.RESULT -> R.drawable.voltip_bubble_check
                else -> R.drawable.voltip_bubble_mic
            },
        )
        icon.setColorFilter(ball.glyph)
    }

    private fun fillCard(result: PasteResult, transcript: Boolean) {
        card.removeAllViews()
        wave = null
        timer = null
        val cardWidth = min(dp(CARD_MAX_DP), screenWidth() - dp(BUBBLE_DP + EDGE_MARGIN_DP + 28))
        when (phase) {
            Phase.LISTENING -> {
                val row = LinearLayout(context).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                }
                row.addView(dot(look.shades(if (slidAway) BubbleHue.DANGER else BubbleHue.TALK).mark))
                val waveView = WaveView(context)
                wave = waveView
                row.addView(waveView, LinearLayout.LayoutParams(dp(WAVE_W_DP), dp(WAVE_H_DP)).apply { marginStart = dp(8) })
                val since = if (startedAt > 0) System.currentTimeMillis() - startedAt else 0L
                val time = text(elapsed(since), 13f, look.ink, mono = true).apply { setPadding(dp(10), 0, 0, 0) }
                timer = time
                row.addView(time)
                addLine(row)
                val hint = when {
                    pasteArmed -> prefs.string("releasePaste", "")
                    slidAway -> prefs.string("releaseCancel", "")
                    tapTake -> prefs.string("recordingTap", "")
                    else -> prefs.string(pasteTake?.holdHint ?: "recordingHold", prefs.string("recordingHold", ""))
                }
                addLine(text(hint, 12f, if (slidAway) look.alert else look.muted).apply { setPadding(0, dp(4), 0, 0) })
                if (tapTake) {
                    card.addView(
                        chips(listOf(prefs.string("cancel", "") to { cancelTake() })),
                        chipRow(gap = 8),
                    )
                }
            }
            Phase.PROCESSING -> {
                val row = LinearLayout(context).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                }
                row.addView(dot(look.shades(if (stage == "refining") BubbleHue.POLISH else BubbleHue.TALK).mark))
                row.addView(
                    text(
                        if (stage == "refining") prefs.string("refining", "") else prefs.string("processing", ""),
                        13f,
                        look.ink,
                    ).apply { setPadding(dp(8), 0, 0, 0) },
                )
                addLine(row)
            }
            Phase.RESULT -> {
                val row = LinearLayout(context).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                }
                val label = when (result) {
                    PasteResult.COPIED -> "copied"
                    PasteResult.REQUESTED -> "pasted"
                    PasteResult.NO_WINDOWS -> "pasteNoWindows"
                    PasteResult.NO_WINDOW -> "pasteNoWindow"
                    PasteResult.IME_FOCUS -> "pasteImeFocus"
                    PasteResult.SYSTEM_FOCUS -> "pasteSystemFocus"
                    PasteResult.OTHER_DISPLAY -> "pasteOtherDisplay"
                    PasteResult.NO_ACTIVE_INPUT -> "pasteNoActiveInput"
                    PasteResult.UNCONFIRMED_OWNER -> "pasteUnconfirmedOwner"
                    PasteResult.NO_INPUT -> "pasteNoInput"
                    PasteResult.WINDOW_MISMATCH -> "pasteWindowMismatch"
                    PasteResult.NO_FIELD -> "pasteNoField"
                    else -> "pasteFallback"
                }
                row.addView(resultBadge(result.warning))
                val fallback = if (result.warning) prefs.string("pasteFallback", "") else ""
                row.addView(text(prefs.string(label, fallback), 13f, look.ink, bold = true).apply {
                    setPadding(dp(8), 0, 0, 0)
                    setMaxWidth(cardWidth - dp(46))
                })
                addLine(row)
                if (!transcript) return
                addLine(
                    text(resultText, 14f, look.ink).apply {
                        maxLines = 3
                        ellipsize = TextUtils.TruncateAt.END
                        setMaxWidth(cardWidth - dp(28))
                        setPadding(0, dp(8), 0, 0)
                    },
                )
                val actions = mutableListOf<Pair<String, () -> Unit>>(prefs.string("again", "") to { startTake(tap = true, held = false) })
                if (prefs.showDiscard) actions += prefs.string("discard", "") to { discard() }
                card.addView(
                    chips(actions),
                    chipRow(gap = 10),
                )
            }
            Phase.MESSAGE -> {
                addLine(
                    text(message, 13f, look.ink).apply {
                        maxLines = 3
                        ellipsize = TextUtils.TruncateAt.END
                        setMaxWidth(cardWidth - dp(28))
                    },
                )
            }
            Phase.IDLE -> Unit
        }
    }

    /** As wide as it asks for. Left to itself a line fills the card, and a card with chips under its
     *  lines is then as narrow as the chips. */
    private fun addLine(view: View) = card.addView(
        view,
        LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT),
    )

    private fun text(value: String, sizeSp: Float, color: Int, bold: Boolean = false, mono: Boolean = false) =
        TextView(context).apply {
            text = value
            setTextColor(color)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
            if (bold) setTypeface(typeface, Typeface.BOLD)
            if (mono) typeface = Typeface.MONOSPACE
            includeFontPadding = false
        }

    private fun dot(color: Int) = View(context).apply {
        background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(color)
        }
        layoutParams = LinearLayout.LayoutParams(dp(8), dp(8))
    }

    private fun resultBadge(warning: Boolean) = FrameLayout(context).apply {
        val hue = if (warning) BubbleHue.WARN else BubbleHue.OK
        background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(look.shades(hue).soft)
        }
        layoutParams = LinearLayout.LayoutParams(dp(18), dp(18))
        addView(
            ImageView(context).apply {
                setImageResource(if (warning) R.drawable.voltip_bubble_warning else R.drawable.voltip_bubble_check)
                setColorFilter(look.shades(hue).icon)
            },
            FrameLayout.LayoutParams(dp(12), dp(12), Gravity.CENTER),
        )
    }

    private fun chips(actions: List<Pair<String, () -> Unit>>) = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        for ((index, action) in actions.withIndex()) {
            val chip = text(action.first, 12f, look.chipInk).apply {
                val face = GradientDrawable().apply {
                    cornerRadius = dp(11).toFloat()
                    setColor(look.chip)
                }
                background = InsetDrawable(face, 0, dp(CHIP_SPARE_DP), 0, dp(CHIP_SPARE_DP))
                gravity = Gravity.CENTER
                minHeight = dp(TOUCH_DP)
                setPadding(dp(12), 0, dp(12), 0)
                isClickable = true
                setOnClickListener { action.second() }
            }
            addView(
                chip,
                LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                    if (index > 0) marginStart = dp(8)
                },
            )
        }
    }

    /** The chips' place under the text, [gap] dp from it to the eye: what a finger may touch above
     *  and below a chip lies over that gap and the card's padding. */
    private fun chipRow(gap: Int) =
        LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(gap - CHIP_SPARE_DP)
            bottomMargin = -dp(CHIP_SPARE_DP)
        }

    /** The recording's wave ([BubbleWave]), drawn on its own clock while it is on the screen. */
    private inner class WaveView(context: Context) : View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val bar = RectF()
        /** The wave's full height fits the view's. */
        private val unit = dp(WAVE_H_DP) / (BubbleWave.HIGH + 1).toFloat()

        override fun onDraw(canvas: Canvas) {
            val moving = moves()
            val bars = if (moving) BubbleWave.bars(levels, SystemClock.uptimeMillis(), look.night) else BubbleWave.still(look.night)
            val w = BubbleWave.WIDTH.toFloat() * unit
            val step = w + BubbleWave.GAP.toFloat() * unit
            var x = (width - (bars.size - 1) * step - w) / 2
            val mid = height / 2f
            for ((h, color) in bars) {
                val half = h.toFloat() * unit / 2
                bar.set(x, mid - half, x + w, mid + half)
                paint.color = color
                canvas.drawRoundRect(bar, w / 2, w / 2, paint)
                x += step
            }
            if (moving) postInvalidateDelayed(FRAME_MS)
        }
    }

    private fun haptic(confirm: Boolean) {
        val constant = when {
            confirm && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R -> HapticFeedbackConstants.CONFIRM
            confirm -> HapticFeedbackConstants.KEYBOARD_TAP
            else -> HapticFeedbackConstants.LONG_PRESS
        }
        bubble.performHapticFeedback(constant)
    }

    private fun update() {
        if (!shown) return
        try {
            windows.updateViewLayout(root, params)
        } catch (e: RuntimeException) {
            Log.w(TAG, "the bubble did not move: ${e.message}")
        }
    }

    private fun screenWidth(): Int = context.resources.displayMetrics.widthPixels

    private fun screenHeight(): Int = context.resources.displayMetrics.heightPixels

    private fun dp(value: Int): Int = (value * density).roundToInt()

    companion object {
        /** Read by the settings bridge. Never retain a transcript, node or app identifier here. */
        @Volatile var lastPasteResult: PasteResult? = null
            private set(value) {
                field = value
                VoltipRuntime.bubbleChanged()
            }

        /** The bubble's stream id for the level meter: far above the ids the app's JavaScript
         *  numbers its own from (src/backend/transport.ts), so neither reads the other's frames. */
        val CHANNEL: ULong = 1uL shl 40
        private const val CHANNEL_KEY = "__voltipChannel"
        const val HOLD_DELAY_MS = 180L
        const val RESULT_MS = 5_000L
        private const val CHECK_MS = 1_200L
        private const val MESSAGE_MS = 3_000L
        private const val TICK_MS = 250L
        private const val WAVE_W_DP = 96
        private const val WAVE_H_DP = 24
        /** The wave's frames: as often as the level comes. */
        private const val FRAME_MS = 33L
        /** Once around for the arc or the band. */
        private const val TURN_MS = 1_600L
        /** Where the rings stand when nothing may move. */
        private const val STILL_LEVEL = 0.5f
        private const val BUBBLE_DP = 56
        private const val EDGE_MARGIN_DP = 8
        /** The window's padding around the bubble, room for its shadow. */
        private const val PAD_H_DP = 4
        private const val PAD_V_DP = 8
        /** A drag let go with the finger this close to an edge tucks the bubble into it. */
        const val EDGE_ZONE_DP = 24
        /** A pull on the handle this far inward brings the bubble back. */
        private const val PULL_DP = 16
        /** The handle's touch area, and the tab that shows of it. */
        private const val HANDLE_W_DP = 32
        private const val HANDLE_H_DP = 80
        private const val HANDLE_TAB_W_DP = 12
        private const val HANDLE_TAB_H_DP = 56
        private const val SLIDE_MS = 180L
        private const val CARD_MAX_DP = 300
        private const val CARD_RADIUS_DP = 20
        /** A chip's touch area, and how much of it above and below the chip is not drawn. */
        private const val TOUCH_DP = 44
        private const val CHIP_SPARE_DP = 8
        /** A core message's machine prefix (`asr: `), as `coreMessageText` drops it. */
        private val MACHINE_PREFIX = Regex("^[a-z][a-z_]*(?:\\.[a-z_]+)*(?: [a-z]+)?: ")
        private const val TAG = "VoltipBubble"
        private const val WINDOW_TITLE = "VoltipBubble"

        /** `00:04`. */
        fun elapsed(ms: Long): String {
            val s = max(0L, ms) / 1000
            return "%02d:%02d".format(s / 60, s % 60)
        }
    }
}
