package dev.voltip.rn

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BubblePasteConsentTest {
    // PR #300: on upgrade, restoring a saved swipe switch must not grant recording-start access.
    @Test
    fun `an existing gesture survives sync without consenting to direct paste`() {
        val old = BubblePasteConsent(gesture = true, direct = false, version = 0)
        val synced = old.update(gesture = true, direct = false, agreed = false)
        assertTrue(synced.gesture)
        assertFalse(synced.accepted)
        assertFalse(synced.update(gesture = true, direct = true, agreed = false).directEnabled)
        assertTrue(synced.update(gesture = true, direct = true, agreed = true).directEnabled)
    }

    @Test
    fun `only the current disclosure allows direct paste and turning both off revokes it`() {
        val stale = BubblePasteConsent(gesture = false, direct = true, version = -1)
        assertFalse(stale.directEnabled)
        val direct = stale.update(gesture = false, direct = true, agreed = true)
        assertTrue(direct.directEnabled)
        val both = direct.update(gesture = true, direct = true, agreed = false)
        assertTrue(both.gesture)
        assertTrue(both.directEnabled)
        val off = both.update(gesture = false, direct = false, agreed = false)
        assertFalse(off.accepted)
        val replay = off.update(gesture = true, direct = true, agreed = false)
        assertFalse(replay.gesture)
        assertFalse(replay.directEnabled)
    }
}
