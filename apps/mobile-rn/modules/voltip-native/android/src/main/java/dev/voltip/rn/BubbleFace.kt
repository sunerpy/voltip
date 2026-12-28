package dev.voltip.rn

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.SweepGradient
import android.graphics.drawable.Drawable
import kotlin.math.min

/**
 * The bubble's face: the ball of [BubbleLook], and around it a quiet ring at rest, two rings that
 * grow with the voice while it records, or a turning band while the take is recognised or polished,
 * as around the talk button of the 说话 tab. The ball fills the bounds; what is around it reaches at
 * most [REACH_DP] past them, the room the window leaves beside the bubble.
 */
internal class BubbleFace(private val density: Float) : Drawable() {
    /** What is drawn around the ball. */
    enum class Around { RING, VOICE, ARC, BAND }

    private var ball = BubbleLook.of(night = false).ball(BubbleHue.TALK)
    private var around = Around.RING
    /** The colours the band runs through and back. */
    private var band = intArrayOf()
    private var opacity = 255

    /** How loud the microphone is, 0 to 1. */
    var level = 0f
        set(value) {
            field = value
            if (around == Around.VOICE) invalidateSelf()
        }

    /** How far the arc or the band has turned, in degrees. */
    var turn = 0f
        set(value) {
            field = value
            if (around == Around.ARC || around == Around.BAND) invalidateSelf()
        }

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val box = RectF()
    private val matrix = Matrix()
    private var body: Shader? = null
    private var light: Shader? = null
    private var sweep: Shader? = null

    fun show(ball: BubbleBall, around: Around, band: IntArray = intArrayOf()) {
        this.ball = ball
        this.around = around
        this.band = band
        body = null
        invalidateSelf()
    }

    override fun draw(canvas: Canvas) {
        val r = min(bounds.width(), bounds.height()) / 2f
        if (r <= 0f) return
        val cx = bounds.exactCenterX()
        val cy = bounds.exactCenterY()
        if (opacity == 255) return draw(canvas, cx, cy, r)
        val out = r + dp(REACH_DP)
        val layer = canvas.saveLayerAlpha(cx - out, cy - out, cx + out, cy + out, opacity)
        draw(canvas, cx, cy, r)
        canvas.restoreToCount(layer)
    }

    private fun draw(canvas: Canvas, cx: Float, cy: Float, r: Float) {
        if (body == null) shade(cx, cy, r)
        when (around) {
            Around.RING -> ring(canvas, cx, cy, r + dp(3f), 0.1f, 0.24f)
            Around.VOICE -> {
                ring(canvas, cx, cy, r + dp(1.6f + (REACH_DP - 1.6f) * level), 0.24f, 0.4f)
                ring(canvas, cx, cy, r + dp(0.8f + 1.4f * level), 0.34f, 0f)
            }
            Around.ARC, Around.BAND -> {
                ring(canvas, cx, cy, r + dp(REACH_DP), 0.12f, 0f)
                val stroke = dp(2.2f)
                val at = r + dp(REACH_DP) - stroke / 2
                box.set(cx - at, cy - at, cx + at, cy + at)
                paint.style = Paint.Style.STROKE
                paint.strokeWidth = stroke
                paint.strokeCap = Paint.Cap.ROUND
                paint.color = ball.mark
                if (around == Around.BAND) {
                    matrix.setRotate(turn, cx, cy)
                    sweep?.setLocalMatrix(matrix)
                    paint.shader = sweep
                    canvas.drawCircle(cx, cy, at, paint)
                } else {
                    canvas.drawArc(box, turn - 90f, ARC_DEGREES, false, paint)
                }
                paint.shader = null
            }
        }
        paint.style = Paint.Style.FILL
        paint.color = OPAQUE
        paint.shader = body
        canvas.drawCircle(cx, cy, r, paint)
        if (ball.shine > 0f) {
            paint.shader = light
            canvas.drawCircle(cx, cy, r, paint)
        }
        paint.shader = null
        if (ball.edge != 0) {
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = dp(1f)
            paint.color = ball.edge
            canvas.drawCircle(cx, cy, r - dp(0.5f), paint)
        }
    }

    private fun ring(canvas: Canvas, cx: Float, cy: Float, r: Float, fill: Float, edge: Float) {
        paint.style = Paint.Style.FILL
        paint.color = fade(ball.mark, fill)
        canvas.drawCircle(cx, cy, r, paint)
        if (edge <= 0f) return
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = dp(0.75f)
        paint.color = fade(ball.mark, edge)
        canvas.drawCircle(cx, cy, r - dp(0.375f), paint)
    }

    private fun shade(cx: Float, cy: Float, r: Float) {
        body = LinearGradient(
            cx, cy - r, cx, cy + r,
            intArrayOf(ball.top, ball.mid, ball.bottom), floatArrayOf(0f, 0.44f, 1f), Shader.TileMode.CLAMP,
        )
        // A light near the top, wider than high.
        light = RadialGradient(
            0f, 0f, 1f, fade(0xffffff, ball.shine), fade(0xffffff, 0f), Shader.TileMode.CLAMP,
        ).apply {
            setLocalMatrix(
                Matrix().apply {
                    setScale(r * 0.64f, r * 0.36f)
                    postTranslate(cx, cy - r * 0.6f)
                },
            )
        }
        sweep = if (band.size >= 2) SweepGradient(cx, cy, band, null) else null
    }

    override fun onBoundsChange(bounds: Rect) {
        body = null
    }

    /** The shadow under the bubble is the ball's. */
    override fun getOutline(outline: Outline) {
        outline.setOval(bounds)
        outline.alpha = opacity / 255f
    }

    override fun setAlpha(alpha: Int) {
        opacity = alpha
        invalidateSelf()
    }

    override fun getAlpha(): Int = opacity

    override fun setColorFilter(filter: ColorFilter?) = Unit

    @Deprecated("Android ignores it", ReplaceWith("PixelFormat.TRANSLUCENT"))
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT

    private fun dp(value: Float): Float = value * density

    companion object {
        /** The window's padding beside the bubble. */
        const val REACH_DP = 4f
        private const val ARC_DEGREES = 122f
        private const val OPAQUE = 0xff000000.toInt()
    }
}
