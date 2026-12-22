package dev.voltip.rn

import kotlin.math.PI
import kotlin.math.abs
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
 * and to the ones the desktop draws.
 */
internal object BubbleWave {
    /** How loud the microphone was, 0 to 1, and when (ms). */
    class Sample(val t: Long, val level: Double)

    data class Bar(val height: Double, val color: Int)

    const val BARS = 15
    /** The bars at their full size; the card draws them a little smaller. */
    const val WIDTH = 4.0
    const val GAP = 3.0
    const val LOW = 4.0
    const val HIGH = 29.0
    /** How long a sample can still be seen. */
    const val MEMORY_MS = 3000L

    private const val MIDDLE = (BARS - 1) / 2
    private val GRAIN = doubleArrayOf(1.0, 0.7, 0.92, 0.58, 0.86, 0.66, 0.96, 0.54)
    private val DAY = stops(0x2583ff, 0x5b6bf3, 0x8758f5, 0xc04bb4, 0xdc3a78)
    private val NIGHT = stops(0x5d9ffe, 0x8b96fe, 0xae8bfb, 0xe07bd0, 0xff75a8)

    /** The bars at `now`. */
    fun bars(samples: List<Sample>, now: Long, night: Boolean): List<Bar> {
        val loud = follow(samples, attack = 50.0, release = 180.0)
        val warm = follow(samples, attack = 90.0, release = 480.0)
        return draw(night, { d -> loud(now - d * 20.0) * (1 + 0.06 * sin(now / 210.0 + d * 1.9)) }, { d -> warm(now - d * 20.0) })
    }

    /** The bars where the system has animations off: they stand at speech, in the talking blue. */
    fun still(night: Boolean): List<Bar> = draw(night, { 0.6 }, { 0.0 })

    private fun loudness(level: Double) = ((level - 0.14) / 0.66).coerceIn(0.0, 1.0).pow(1.15)

    private class Point(val t: Double, val at: Double, val goal: Double)

    private fun follow(samples: List<Sample>, attack: Double, release: Double): (Double) -> Double {
        fun step(from: Double, to: Double, ms: Double) = to + (from - to) * exp(-max(0.0, ms) / (if (to > from) attack else release))
        val points = ArrayList<Point>(samples.size)
        for (sample in samples) {
            val last = points.lastOrNull()
            val t = sample.t.toDouble()
            val goal = loudness(sample.level)
            points += Point(t, if (last == null) goal else step(last.at, last.goal, t - last.t), goal)
        }
        return { time ->
            val last = points.lastOrNull { it.t <= time }
            if (last == null) points.firstOrNull()?.at ?: 0.0 else step(last.at, last.goal, time - last.t)
        }
    }

    private fun shape(d: Int): Double {
        val dome = 0.36 + 0.64 * cos(d.toDouble() / MIDDLE * (PI / 2)).coerceAtLeast(0.0).pow(0.7)
        return dome * (1 - (1 - GRAIN[d]) * 0.85)
    }

    private fun draw(night: Boolean, loud: (Int) -> Double, warm: (Int) -> Double): List<Bar> {
        val stops = if (night) NIGHT else DAY
        return List(BARS) { i ->
            val d = abs(i - MIDDLE)
            val high = (loud(d) * shape(d)).coerceIn(0.0, 1.0)
            Bar(LOW + (HIGH - LOW) * high, warmth(stops, (warm(d) * (0.72 + 0.28 * shape(d))).pow(1.2)))
        }
    }

    private fun stops(vararg rgb: Int) = rgb.map(::lab)

    private fun warmth(stops: List<DoubleArray>, t: Double): Int {
        val at = t.coerceIn(0.0, 1.0) * (stops.size - 1)
        val i = min(stops.size - 2, at.toInt())
        return srgb(DoubleArray(3) { c -> stops[i][c] + (stops[i + 1][c] - stops[i][c]) * (at - i) })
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

    private fun srgb(lab: DoubleArray): Int {
        val (lightness, a, b) = lab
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
