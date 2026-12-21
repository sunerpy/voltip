package dev.voltip.rn

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BubblePasteConsentTest {
    // On Xiaomi 0.3.4, a second settings update could replace the previous switch. An
    // omitted mode must keep its current value and cannot grant consent to the other.
    @Test
    fun `one switch does not undo another and stale writes cannot restore consent`() {
        val off = BubblePasteConsent(gesture = false, direct = false, version = 0)
        val direct = off.update(direct = true, agreed = true)
        val both = direct.update(gesture = true, agreed = false)
        assertTrue(both.gesture)
        assertTrue(both.directEnabled)
        val remaining = both.update(gesture = false, agreed = false)
        assertTrue(remaining.directEnabled)
        assertFalse(remaining.gesture)
        val revoked = remaining.update(direct = false, agreed = false)
        assertFalse(revoked.accepted)
        assertFalse(revoked.update(gesture = true, agreed = false).gesture)
        assertFalse(revoked.update(direct = true, agreed = false).directEnabled)
    }

    @Test
    fun `confirming a gesture never reactivates a stale direct switch`() {
        val stale = BubblePasteConsent(gesture = false, direct = true, version = -1)
        val gesture = stale.update(gesture = true, agreed = true)
        assertTrue(gesture.gesture)
        assertFalse(gesture.directEnabled)
    }

    @Test
    fun `a patch must enable a mode to grant the new disclosure`() {
        val old = BubblePasteConsent(gesture = true, direct = false, version = 0)
        assertFalse(old.update(direct = false, agreed = true).accepted)
        assertFalse(old.update(agreed = true).accepted)
    }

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
