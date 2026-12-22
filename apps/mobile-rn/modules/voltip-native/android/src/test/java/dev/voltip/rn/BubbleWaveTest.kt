package dev.voltip.rn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The wave on the bubble's card (docs/mobile-rn.md §11) is the 说话 tab's. */
class BubbleWaveTest {
    private val lines = checkNotNull(javaClass.getResource("/wave-bars.txt")).readText().trim().lines()
        .filterNot { it.startsWith("#") }
    private val samples = lines.first().split(" ").map {
        val (t, level) = it.split(":")
        BubbleWave.Sample(t.toLong(), level.toDouble())
    }

    // waveBars.test.ts checks the same lines against the page's own computation, and values.test.ts in
    // packages/ui against the desktop's.
    @Test
    fun `it has the heights and the colours of the page's wave`() {
        val cases = lines.drop(1)
        assertEquals(20, cases.size)
        for (line in cases) {
            val parts = line.split(" ")
            val night = parts[0] == "night"
            val drawn = when (parts[1]) {
                "still" -> BubbleWave.still(night)
                else -> parts[1].toLong().let { now -> BubbleWave.bars(samples.filter { it.t <= now }, now, night) }
            }
            assertEquals(BubbleWave.BARS, drawn.size)
            for ((bar, expected) in drawn.zip(parts.drop(2))) {
                val (height, color) = expected.split("#")
                assertEquals("$line: height", height.toDouble(), bar.height, 0.001)
                assertEquals("$line: colour", color, "%06x".format(bar.color and 0xffffff))
            }
        }
    }

    @Test
    fun `it starts at the first loudness it hears, every bar of it`() {
        val first = BubbleWave.bars(listOf(BubbleWave.Sample(1_000, 0.8)), 1_000, night = false)
        assertTrue(first[BubbleWave.BARS / 2].height > BubbleWave.HIGH * 0.9)
        assertTrue(first.all { it.height > BubbleWave.LOW + 3 })
    }

    @Test
    fun `it lies low before anything is heard and stays inside its height`() {
        assertTrue(BubbleWave.bars(emptyList(), 0, night = false).all { it.height == BubbleWave.LOW })
        val loud = List(90) { BubbleWave.Sample(it * 33L, 1.0) }
        for (now in 0L..3_000L step 100) {
            val bars = BubbleWave.bars(loud.filter { it.t <= now }, now, night = true)
            assertTrue(bars.all { it.height in BubbleWave.LOW..BubbleWave.HIGH })
        }
    }
}
