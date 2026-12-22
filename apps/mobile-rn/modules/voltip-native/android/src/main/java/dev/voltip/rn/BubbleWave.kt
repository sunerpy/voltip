package dev.voltip.rn

import kotlin.math.PI
import kotlin.math.cbrt
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * The recording's wave on the bubble's card: the bars of the 说话 tab's (src/ui/waveBars.ts, which
 * explains the picture), computed the same way. `wave-bars.txt` holds both to the same bars,
 * and to the ones the desktop draws. The bubble draws it over other apps for as long as a take
 * lasts, so a frame allocates nothing: a level is followed once, as it comes, and the bars are
 * written into the same two arrays.
 */
internal class BubbleWave {
    /** The bars as last drawn: how high each is, in the units of [WIDTH], and its colour. */
    val heights = FloatArray(BARS)
    val colors = IntArray(BARS)

    /** The last [KEPT] levels, one after the other around the arrays: when each was heard, how loud
     *  it was, and what the height and the colour had come to by then. */
    private val times = LongArray(KEPT)
    private val goals = DoubleArray(KEPT)
    private val loud = DoubleArray(KEPT)
    private val warm = DoubleArray(KEPT)
    private var count = 0
    private var newest = 0

    /** How loud the microphone is, 0 to 1, at `now` (ms). The first level is where the wave starts. */
    fun hear(now: Long, level: Double) {
        val goal = ((level - 0.14) / 0.66).coerceIn(0.0, 1.0).pow(1.15)
        val next = (newest + 1) % KEPT
        loud[next] = if (count == 0) goal else after(loud, newest, now.toDouble(), LOUD_ATTACK, LOUD_RELEASE)
        warm[next] = if (count == 0) goal else after(warm, newest, now.toDouble(), WARM_ATTACK, WARM_RELEASE)
        times[next] = now
        goals[next] = goal
        newest = next
        count = min(count + 1, KEPT)
    }

    /** Before the next take. */
    fun clear() {
        count = 0
    }

    /** The bars at `now`. */
    fun draw(now: Long, night: Boolean) {
        for (d in 0..MIDDLE) {
            val time = now - d * 20.0
            val sway = 1 + 0.06 * sin(now / 210.0 + d * 1.9)
            put(d, at(loud, time, LOUD_ATTACK, LOUD_RELEASE) * sway, at(warm, time, WARM_ATTACK, WARM_RELEASE), night)
        }
    }

    /** The bars where the system has animations off: they stand at speech, in the talking blue. */
    fun rest(night: Boolean) {
        for (d in 0..MIDDLE) put(d, 0.6, 0.0, night)
    }

    /** What `past` had come to at `time`: from the newest level heard by then, nearly always one of
     *  the last few, on towards how loud that one was. */
    private fun at(past: DoubleArray, time: Double, attack: Double, release: Double): Double {
        if (count == 0) return 0.0
        for (back in 0 until count) {
            val i = (newest - back + KEPT) % KEPT
            if (times[i] <= time) return after(past, i, time, attack, release)
        }
        return past[(newest - count + 1 + KEPT) % KEPT]
    }

    /** What `past[i]` becomes by `time`: it rises in `attack` and falls in `release` ms. */
    private fun after(past: DoubleArray, i: Int, time: Double, attack: Double, release: Double): Double {
        val from = past[i]
        val to = goals[i]
        return to + (from - to) * exp(-max(0.0, time - times[i]) / (if (to > from) attack else release))
    }

    /** The two bars `d` from the middle. */
    private fun put(d: Int, loud: Double, warm: Double, night: Boolean) {
        val height = (LOW + (HIGH - LOW) * (loud * SHAPE[d]).coerceIn(0.0, 1.0)).toFloat()
        val color = warmth(if (night) NIGHT else DAY, (warm * (0.72 + 0.28 * SHAPE[d])).pow(1.2))
        heights[MIDDLE - d] = height
        heights[MIDDLE + d] = height
        colors[MIDDLE - d] = color
        colors[MIDDLE + d] = color
    }

    companion object {
        const val BARS = 15
        /** The bars at their full size; the card draws them a little smaller. */
        const val WIDTH = 4.0
        const val GAP = 3.0
        const val LOW = 4.0
        const val HIGH = 29.0

        private const val LOUD_ATTACK = 50.0
        private const val LOUD_RELEASE = 180.0
        private const val WARM_ATTACK = 90.0
        private const val WARM_RELEASE = 480.0
        private const val MIDDLE = (BARS - 1) / 2
        /** Far more than the last bar looks back: it is [MIDDLE] × 20 ms behind the middle one. */
        private const val KEPT = 64
        private val GRAIN = doubleArrayOf(1.0, 0.7, 0.92, 0.58, 0.86, 0.66, 0.96, 0.54)
        /** How long the bars `d` from the middle are next to the others. */
        private val SHAPE = DoubleArray(MIDDLE + 1) { d ->
            val dome = 0.36 + 0.64 * cos(d.toDouble() / MIDDLE * (PI / 2)).coerceAtLeast(0.0).pow(0.7)
            dome * (1 - (1 - GRAIN[d]) * 0.85)
        }
        private val DAY = stops(0x2583ff, 0x5b6bf3, 0x8758f5, 0xc04bb4, 0xdc3a78)
        private val NIGHT = stops(0x5d9ffe, 0x8b96fe, 0xae8bfb, 0xe07bd0, 0xff75a8)

        private fun stops(vararg rgb: Int) = Array(rgb.size) { lab(rgb[it]) }

        private fun warmth(stops: Array<DoubleArray>, t: Double): Int {
            val at = t.coerceIn(0.0, 1.0) * (stops.size - 1)
            val i = min(stops.size - 2, at.toInt())
            val from = stops[i]
            val to = stops[i + 1]
            val part = at - i
            return srgb(from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part, from[2] + (to[2] - from[2]) * part)
        }

        /** `rgb` in OKLab, where the colours between two others do not turn grey. */
        private fun lab(rgb: Int): DoubleArray {
            fun linear(shift: Int): Double {
                val c = (rgb shr shift and 0xff) / 255.0
                return if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4)
            }
            val (r, g, b) = Triple(linear(16), linear(8), linear(0))
            val l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
            val m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
            val s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
            return doubleArrayOf(
                0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
                1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
                0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
            )
        }

        private fun srgb(lightness: Double, a: Double, b: Double): Int {
            val l = (lightness + 0.3963377774 * a + 0.2158037573 * b).pow(3)
            val m = (lightness - 0.1055613458 * a - 0.0638541728 * b).pow(3)
            val s = (lightness - 0.0894841775 * a - 1.291485548 * b).pow(3)
            fun channel(linear: Double, shift: Int): Int {
                val c = linear.coerceIn(0.0, 1.0)
                val gamma = if (c <= 0.0031308) c * 12.92 else 1.055 * c.pow(1 / 2.4) - 0.055
                return (gamma.coerceIn(0.0, 1.0) * 255).roundToInt() shl shift
            }
            return 0xff000000.toInt() or
                channel(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, 16) or
                channel(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, 8) or
                channel(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s, 0)
        }
    }
}
