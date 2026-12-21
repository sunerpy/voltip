package dev.voltip.rn

import android.app.Activity
import android.content.ClipboardManager
import android.os.Bundle
import android.text.InputType
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.EditText
import java.io.FileDescriptor
import java.io.PrintWriter

/** A separate app and window. Only counts and booleans leave the receiver. */
class Receiver : Activity() {
    private lateinit var editor: EditText
    private var requested = 0
    private var accepted = 0
    private var replaced = 0

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        editor = object : EditText(this) {
            override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean {
                when (action) {
                    AccessibilityNodeInfo.ACTION_PASTE -> {
                        requested++
                        if (intent.getBooleanExtra("reject", false)) return false
                        val ok = super.performAccessibilityAction(action, arguments)
                        if (ok) accepted++
                        return ok
                    }
                    AccessibilityNodeInfo.ACTION_SET_TEXT -> replaced++
                }
                return super.performAccessibilityAction(action, arguments)
            }
        }
        if (intent.getBooleanExtra("password", false)) {
            editor.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        setContentView(editor)
        editor.setText("AB")
        editor.requestFocus()
        editor.setSelection(1)
    }

    override fun dump(prefix: String, fd: FileDescriptor?, out: PrintWriter, args: Array<out String>?) {
        val windowFocused = hasWindowFocus()
        val editorFocused = ::editor.isInitialized && editor.hasFocus()
        out.println("FOCUS window=$windowFocused editor=$editorFocused")
        if (!windowFocused || !editorFocused) return
        val payload = "VoltipProbe${intent.getIntExtra("number", 0)}"
        val clipboard = getSystemService(ClipboardManager::class.java)!!.primaryClip
        val copied = clipboard?.getItemAt(0)?.text?.toString() == payload
        val inserted = editor.text.toString() == "A${payload}B"
        val unchanged = editor.text.toString() == "AB"
        out.println("FIELD requests=$requested accepted=$accepted replaced=$replaced inserted=$inserted unchanged=$unchanged copied=$copied")
    }
}
