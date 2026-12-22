package dev.voltip.rn

import kotlin.math.roundToInt

/** What the bubble says with its colour: the app's function colours (src/theme/functions.ts), light
 *  and dark. `soft` is a block in the colour, `icon` a glyph on that block or on a card. */
internal enum class BubbleHue(private val light: Shades, private val dark: Shades) {
    TALK(Shades(0x2583ff, 0xdfecfe, 0x2583ff), Shades(0x5d9ffe, 0x283959, 0x5d9ffe)),
    TRANSLATE(Shades(0x8758f5, 0xece7fd, 0x8758f5), Shades(0xa68efd, 0x373659, 0xa68efd)),
    POLISH(Shades(0x6366f1, 0xe7e9fc, 0x6366f1), Shades(0x8b96fe, 0x313859, 0x8b96fe)),
    OK(Shades(0x22c55e, 0xdff5e9, 0x026b2e), Shades(0x22c55e, 0x1c4139, 0x22c55e)),
    WARN(Shades(0xf59e0b, 0xfaf0de, 0x835100), Shades(0xf59e0b, 0x473929, 0xf59e0b)),
    DANGER(Shades(0xe5484d, 0xf8e5e7, 0xe5484d), Shades(0xfd7372, 0x48313d, 0xfd7372));

    fun shades(night: Boolean) = if (night) dark else light

    internal class Shades(mark: Int, soft: Int, icon: Int) {
        val mark = opaque(mark)
        val soft = opaque(soft)
        val icon = opaque(icon)
    }
}

/** The bubble as a ball: its colour from top to bottom, the light on it, its edge and its glyph. */
internal class BubbleBall(
    val top: Int,
    val mid: Int,
    val bottom: Int,
    val shine: Float,
    val edge: Int,
    val mark: Int,
    val glyph: Int,
)

/**
 * How the floating bubble looks (docs/mobile-rn.md §11): the app's glass pair, 澄空 by day and 夜空
 * while the system is dark, since the bubble floats over other apps. Its ball is the talk button of
 * the 说话 tab (src/ui/mic.ts mixes the same shades): glass in the colour of what the take is at,
 * and solid while it records or a release would cancel it. Colours are ARGB ints and nothing here
 * needs Android, so the JVM tests measure them.
 */
internal class BubbleLook private constructor(val night: Boolean) {
    /** The card, its edge, and the text on it. */
    val card = if (night) 0xf5202434.toInt() else 0xf7ffffff.toInt()
    val cardEdge = if (night) 0x33c4d0ff else 0x292583ff
    val ink = opaque(if (night) 0xeef1fa else 0x181d36)
    val muted = opaque(if (night) 0xb2bdd8 else 0x4f5e74)
    /** A line that says a release cancels. */
    val alert = opaque(if (night) 0xfea6a1 else 0xb91329)
    /** An action on the card. */
    val chip = opaque(if (night) 0x283959 else 0xe1edfe)
    val chipInk = opaque(if (night) 0x94bffd else 0x0058be)

    fun shades(hue: BubbleHue) = hue.shades(night)

    /** The ball at rest, or at work, in `hue`. */
    fun ball(hue: BubbleHue): BubbleBall {
        val shades = shades(hue)
        val base = if (night) NIGHT else WHITE
        val (top, mid, bottom) = if (night) GLASS_NIGHT else GLASS_DAY
        return BubbleBall(
            top = mix(base, shades.mark, top),
            mid = mix(base, shades.mark, mid),
            bottom = mix(base, shades.mark, bottom),
            shine = if (night) 0.22f else 0.9f,
            edge = fade(shades.mark, 0.62f),
            mark = shades.mark,
            glyph = if (night) WHITE else shades.icon,
        )
    }

    /** The solid ball: recording, or (`DANGER`) letting go cancels. */
    fun solid(hue: BubbleHue): BubbleBall {
        // White has to read on it by night too, where the marks themselves are pale.
        val mark = if (hue == BubbleHue.TALK) shades(hue).mark else hue.shades(night = false).mark
        val mid = if (hue == BubbleHue.TALK) mix(DEEP, mark, if (night) 0.58f else 0.82f) else mark
        return BubbleBall(
            top = mix(WHITE, mark, 0.68f),
            mid = mid,
            bottom = mix(BLACK, mid, 0.78f),
            shine = 0f,
            edge = 0,
            mark = mark,
            glyph = WHITE,
        )
    }

    companion object {
        private val DAY = BubbleLook(night = false)
        private val DARK = BubbleLook(night = true)

        fun of(night: Boolean) = if (night) DARK else DAY

        /** Under everything: a tinted shadow, not a black one. */
        val SHADOW = opaque(0x16376b)
        private val WHITE = opaque(0xffffff)
        private val BLACK = opaque(0x000000)
        private val NIGHT = opaque(0x1b2030)
        private val DEEP = opaque(0x0a3fb0)
        private val GLASS_DAY = Triple(0f, 0.06f, 0.24f)
        private val GLASS_NIGHT = Triple(0.42f, 0.55f, 0.72f)
    }
}

private fun opaque(rgb: Int): Int = 0xff000000.toInt() or rgb

/** `a` with `t` of `b` mixed in; opaque. */
internal fun mix(a: Int, b: Int, t: Float): Int {
    fun channel(shift: Int): Int {
        val (x, y) = Pair(a shr shift and 0xff, b shr shift and 0xff)
        return (x + (y - x) * t).roundToInt() shl shift
    }
    return opaque(channel(16) or channel(8) or channel(0))
}

/** `color` at `alpha` (0 to 1). */
internal fun fade(color: Int, alpha: Float): Int =
    ((alpha.coerceIn(0f, 1f) * 255).roundToInt() shl 24) or (color and 0xffffff)
