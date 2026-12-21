package dev.voltip.rn

import android.content.Context
import org.json.JSONObject

/** Older installs agreed to look up focus on an inward swipe only. The first versioned
 * disclosure also covers the lookup at recording start. Only a confirmation upgrades it. */
internal data class BubblePasteConsent(val gesture: Boolean, private val direct: Boolean, val version: Int) {
    val accepted: Boolean get() = version == CURRENT_VERSION
    val directEnabled: Boolean get() = direct && accepted

    fun update(gesture: Boolean? = null, direct: Boolean? = null, agreed: Boolean): BubblePasteConsent {
        val nextGesture = gesture ?: this.gesture
        // Never restore a raw direct flag that lacks the current disclosure.
        val nextDirect = direct ?: directEnabled
        val confirmed = agreed && (gesture == true || direct == true)
        val consent = (nextGesture || nextDirect) && (confirmed || accepted)
        return BubblePasteConsent(
            gesture = nextGesture && (this.gesture || consent),
            direct = nextDirect && consent,
            version = if (consent) CURRENT_VERSION else 0,
        )
    }

    private companion object {
        const val CURRENT_VERSION = 1
    }
}

/**
 * The floating bubble's options (docs/dictation.md §20.12), kept in the app's SharedPreferences:
 * whether the user switched it on, how to talk, 手势粘贴、直接粘贴 and 空闲时自动收起, whether the result
 * shows and with 不复制, where on the screen it sits and whether it is tucked into the edge, and the
 * texts it shows in the app's language (the app hands them over from its dictionaries with every
 * change, `BubbleConfig.strings` in src/backend/bubble.tsx).
 */
class BubblePrefs(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    val enabled: Boolean
        get() = prefs.getBoolean(KEY_ENABLED, false)

    /** `hold` (hold to talk, slide away to cancel) or `tap` (tap to start, tap again to finish). */
    val mode: String
        get() = prefs.getString(KEY_MODE, MODE_HOLD).takeIf { it == MODE_TAP } ?: MODE_HOLD

    private val pasteConsent: BubblePasteConsent
        get() = BubblePasteConsent(
            gesture = pasteEnabled,
            direct = prefs.getBoolean(KEY_DIRECT_PASTE_ENABLED, false),
            version = prefs.getInt(KEY_PASTE_DISCLOSURE_VERSION, 0),
        )

    val pasteDisclosureAccepted: Boolean get() = pasteConsent.accepted

    /** 手势粘贴 (off unless the user agreed to it); it also needs [BubblePasteService] connected. */
    val pasteEnabled: Boolean
        get() = prefs.getBoolean(KEY_PASTE_ENABLED, false)

    /** 直接粘贴: finish without the inward swipe and paste (off by default). Independent of
     *  [pasteEnabled]: either setting can be on without the other. */
    val directPasteEnabled: Boolean
        get() = pasteConsent.directEnabled

    /** 空闲时自动收起 after this many seconds; 0 (the default) never. */
    val autoStowSeconds: Int
        get() = prefs.getInt(KEY_AUTO_STOW_SECONDS, 0).takeIf { it in BubbleAutoStow.CHOICES } ?: 0

    val showResult: Boolean
        get() = prefs.getBoolean(KEY_SHOW_RESULT, true)

    /** The result's card has 不复制 too (off unless the user asks for it, 2026-10-28). */
    val showDiscard: Boolean
        get() = prefs.getBoolean(KEY_SHOW_DISCARD, false)

    /** Tucked into its edge: only the handle shows. Cleared when the bubble is switched off, so
     *  switching it on shows the bubble itself. */
    var stowed: Boolean
        get() = prefs.getBoolean(KEY_STOWED, false)
        set(value) {
            prefs.edit().putBoolean(KEY_STOWED, value).apply()
        }

    /** The bubble's edge (left or right) and its height on the screen (0…1), where it was let go. */
    var dock: Pair<Boolean, Float>
        get() = Pair(prefs.getBoolean(KEY_DOCK_RIGHT, true), prefs.getFloat(KEY_DOCK_Y, 0.62f))
        set(value) {
            prefs.edit().putBoolean(KEY_DOCK_RIGHT, value.first).putFloat(KEY_DOCK_Y, value.second).apply()
        }

    /** The text `key` in the app's language, `fallback` before the app handed any over. */
    fun string(key: String, fallback: String): String =
        prefs.getString(STRING_PREFIX + key, null)?.takeIf { it.isNotEmpty() } ?: fallback

    /** Merge only changed options. The app's startup and language sync send just strings. */
    fun save(config: JSONObject) = synchronized(saveLock) {
        val edit = prefs.edit()
        if (config.has("enabled")) {
            val enabled = config.getBoolean("enabled")
            edit.putBoolean(KEY_ENABLED, enabled)
            if (!enabled) edit.putBoolean(KEY_STOWED, false)
        }
        if (config.has("mode")) edit.putString(KEY_MODE, if (config.optString("mode") == MODE_TAP) MODE_TAP else MODE_HOLD)
        if (config.has("showResult")) edit.putBoolean(KEY_SHOW_RESULT, config.getBoolean("showResult"))
        val gesture = config.opt("pasteEnabled") as? Boolean
        val direct = config.opt("directPasteEnabled") as? Boolean
        if (gesture != null || direct != null) {
            val paste = pasteConsent.update(gesture, direct, agreed = config.opt("acceptPasteDisclosure") == true)
            edit.putBoolean(KEY_PASTE_ENABLED, paste.gesture)
            edit.putBoolean(KEY_DIRECT_PASTE_ENABLED, paste.directEnabled)
            edit.putInt(KEY_PASTE_DISCLOSURE_VERSION, paste.version)
        }
        if (config.has("autoStowSeconds")) {
            edit.putInt(KEY_AUTO_STOW_SECONDS, config.optInt("autoStowSeconds", 0).takeIf { it in BubbleAutoStow.CHOICES } ?: 0)
        }
        if (config.has("showDiscard")) edit.putBoolean(KEY_SHOW_DISCARD, config.getBoolean("showDiscard"))
        config.optJSONObject("strings")?.let { strings ->
            for (key in strings.keys()) edit.putString(STRING_PREFIX + key, strings.optString(key))
        }
        edit.apply()
        // Never persist the troubleshooting switch or its report in SharedPreferences.
        // Keep it while changing between swipe-only and direct-only. A take with
        // neither mode enabled never starts a debug report.
        val debug = config.opt("pasteDebugEnabled") as? Boolean
        if (!enabled || debug == false) {
            BubblePasteDebug.session.configure(false)
        } else if (debug == true && (pasteEnabled || directPasteEnabled)) {
            BubblePasteDebug.session.configure(true)
        }
    }

    /** Switched off from the notification's 关闭: it stays off until the user switches it on. */
    fun disable() = synchronized(saveLock) {
        BubblePasteDebug.session.configure(false)
        prefs.edit().putBoolean(KEY_ENABLED, false).putBoolean(KEY_STOWED, false).apply()
    }

    companion object {
        // Each configure call opens a BubblePrefs. Keep both switches and their shared
        // disclosure version in one read-modify-write across all instances.
        private val saveLock = Any()
        const val MODE_HOLD = "hold"
        const val MODE_TAP = "tap"
        private const val NAME = "voltip-bubble"
        private const val KEY_ENABLED = "enabled"
        private const val KEY_MODE = "mode"
        private const val KEY_SHOW_RESULT = "show_result"
        private const val KEY_PASTE_ENABLED = "paste_enabled"
        private const val KEY_DIRECT_PASTE_ENABLED = "direct_paste_enabled"
        private const val KEY_PASTE_DISCLOSURE_VERSION = "paste_disclosure_version"
        private const val KEY_AUTO_STOW_SECONDS = "auto_stow_seconds"
        private const val KEY_SHOW_DISCARD = "show_discard"
        private const val KEY_STOWED = "stowed"
        private const val KEY_DOCK_RIGHT = "dock_right"
        private const val KEY_DOCK_Y = "dock_y"
        private const val STRING_PREFIX = "s."
    }
}
