package dev.voltip.rn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/** The bubble floats over any app (docs/mobile-rn.md §11): its glyph reads on every ball, and its
 *  card's text on the card whatever lies under it, by day and by night. */
class BubbleLookTest {
    private val looks = listOf(BubbleLook.of(night = false), BubbleLook.of(night = true))

    private fun luminance(color: Int): Double {
        fun channel(shift: Int): Double {
            val c = (color shr shift and 0xff) / 255.0
            return if (c <= 0.03928) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4)
        }
        return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
    }

    private fun contrast(a: Int, b: Int): Double {
        val (la, lb) = Pair(luminance(a), luminance(b))
        return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)
    }

    /** `color`, translucent, over an opaque ground. */
    private fun over(color: Int, ground: Int) = mix(ground, color, (color ushr 24) / 255f)

    @Test
    fun `the glyph reads on every ball it can be on`() {
        for (look in looks) {
            val balls = BubbleHue.entries.map(look::ball) + listOf(BubbleHue.TALK, BubbleHue.DANGER).map(look::solid)
            for (ball in balls) assertTrue(contrast(ball.glyph, ball.mid) >= 3)
        }
    }

    @Test
    fun `the text on the card reads over a white app and a black one`() {
        for (look in looks) for (ground in listOf(0xffffffff.toInt(), 0xff000000.toInt())) {
            val card = over(look.card, ground)
            for (text in listOf(look.ink, look.muted, look.alert)) assertTrue(contrast(text, card) >= 4.5)
            assertTrue(contrast(look.chipInk, look.chip) >= 4.5)
            for (hue in BubbleHue.entries) assertTrue(contrast(look.shades(hue).icon, look.shades(hue).soft) >= 3)
        }
    }

    @Test
    fun `recording and cancelling are solid balls of their own`() {
        for (look in looks) {
            val recording = look.solid(BubbleHue.TALK)
            val cancelling = look.solid(BubbleHue.DANGER)
            assertNotEquals(look.ball(BubbleHue.TALK).mid, recording.mid)
            assertNotEquals(recording.mid, cancelling.mid)
            assertEquals(0f, recording.shine)
        }
    }

    @Test
    fun `colours mix and fade by channel`() {
        assertEquals(0xff808080.toInt(), mix(0xffffffff.toInt(), 0xff000000.toInt(), 0.5f))
        assertEquals(0x402583ff, fade(0xff2583ff.toInt(), 0.25f))
    }
}
