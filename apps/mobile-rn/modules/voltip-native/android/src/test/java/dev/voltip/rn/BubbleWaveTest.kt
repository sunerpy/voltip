package dev.voltip.rn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The wave on the bubble's card (docs/mobile-rn.md §11) is the 说话 tab's. */
class BubbleWaveTest {
    private val lines = checkNotNull(javaClass.getResource("/wave-bars.txt")).readText().trim().lines()
        .filterNot { it.startsWith("#") }
    private val levels = lines.first().split(" ").map {
        val (t, level) = it.split(":")
        t.toLong() to level.toDouble()
    }

    /** What the wave has heard by `now`. */
    private fun heard(now: Long, all: List<Pair<Long, Double>> = levels) = BubbleWave().apply {
        for ((t, level) in all) if (t <= now) hear(t, level)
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
            val wave = when (parts[1]) {
                "still" -> BubbleWave().apply { rest(night) }
                else -> parts[1].toLong().let { now -> heard(now).apply { draw(now, night) } }
            }
            assertEquals(BubbleWave.BARS, parts.size - 2)
            for ((i, expected) in parts.drop(2).withIndex()) {
                val (height, color) = expected.split("#")
                assertEquals("$line: height", height.toDouble(), wave.heights[i].toDouble(), 0.001)
                assertEquals("$line: colour", color, "%06x".format(wave.colors[i] and 0xffffff))
            }
        }
    }

    @Test
    fun `it starts at the first loudness it hears, every bar of it, and so does the next take`() {
        val wave = BubbleWave()
        for (start in listOf(1_000L, 60_000L)) {
            wave.hear(start, 0.8)
            wave.draw(start, night = false)
            assertTrue(wave.heights[BubbleWave.BARS / 2] > BubbleWave.HIGH * 0.9)
            assertTrue(wave.heights.all { it > BubbleWave.LOW + 3 })
            wave.hear(start + 1_000, 0.0)
            wave.clear()
            wave.draw(start + 1_000, night = false)
            assertTrue(wave.heights.all { it == BubbleWave.LOW.toFloat() })
        }
    }

    @Test
    fun `it lies low before anything is heard and stays inside its height`() {
        BubbleWave().run {
            draw(0, night = false)
            assertTrue(heights.all { it == BubbleWave.LOW.toFloat() })
        }
        val loud = List(90) { it * 33L to 1.0 }
        for (now in 0L..3_000L step 100) {
            val wave = heard(now, loud).apply { draw(now, night = true) }
            assertTrue(wave.heights.all { it in BubbleWave.LOW.toFloat()..BubbleWave.HIGH.toFloat() })
        }
    }

    // Each frame made 8.6 KB of lists and bars once compiled and 12.4 KB interpreted, thirty times a
    // second for as long as the bubble records over another app.
    @Test
    fun `regression - a frame leaves nothing for the garbage collector`() {
        val wave = BubbleWave()
        fun frames(count: Int) {
            for (frame in 0 until count) {
                val now = 3_000L + frame * 33L
                wave.hear(now, 0.3 + (frame % 7) / 10.0)
                wave.draw(now, night = frame % 2 == 0)
            }
        }
        frames(200)
        val before = allocated()
        frames(1_000)
        val each = (allocated() - before) / 1_000
        assertTrue("$each bytes a frame", each < 64)
    }

    /** What this thread has allocated so far. The bean is the JVM's, not Android's: by name. */
    private fun allocated(): Long {
        val bean = Class.forName("java.lang.management.ManagementFactory").getMethod("getThreadMXBean").invoke(null)
        @Suppress("DEPRECATION")
        return Class.forName("com.sun.management.ThreadMXBean")
            .getMethod("getThreadAllocatedBytes", Long::class.javaPrimitiveType)
            .invoke(bean, Thread.currentThread().id) as Long
    }
}
