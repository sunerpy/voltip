#!/usr/bin/env bash
# shellcheck disable=SC2016  # the `sh -c '…'` wait loops read their arguments as $1 / $2 inside the child shell
# Headless smoke run of the real Tauri desktop app on Linux: build (debug), start it under Xvfb
# with the debug-only in-memory secret store, wait for the window, screenshot the WebView, exit.
# Evidence that the shell builds, starts the core and renders — on a machine with no display and
# no keychain (CI runner, container). The hotkey take runs to the injector (docs/dictation.md §14):
# a private PulseAudio null sink is the microphone, a local mock stands in for the ASR, and the
# X11 clipboard must hold a sentinel again after the paste. Then 从选中文字学习 (docs/dictation.md
# §35): a Tk entry holds the take as the user corrected it, selected; the learn shortcut copies the
# selection, the correction is kept with the take, the pill shows the notice and the clipboard holds
# the sentinel again. Last, a new install (§15.1): on an empty data directory the app opens the setup
# guide by itself, and the home page once the guide was left.
# Usage: scripts/smoke-desktop-linux.sh [out.png]
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib/build-env.sh && voltip_load_build_env
. scripts/lib/smoke-dictation.sh
out=${1:-docs/acceptance/screens/tauri/desktop-linux-xvfb.png}
# Another display when :99 is taken on this machine (VOLTIP_SMOKE_DISPLAY=:197).
display=${VOLTIP_SMOKE_DISPLAY:-:99}
screen=1280x800x24
window_timeout=90

for tool in Xvfb xdotool scrot xclip pulseaudio pactl paplay; do
  command -v "$tool" >/dev/null || { echo "smoke-desktop-linux: $tool not installed"; exit 2; }
done
# The crop step needs Pillow. On some CI images `python3` is a pyenv interpreter without the apt
# `python3-pil` package, so prefer whichever interpreter can import PIL.
PY=""
for c in python3 /usr/bin/python3; do
  if command -v "$c" >/dev/null && "$c" -c "import PIL" >/dev/null 2>&1; then PY=$c; break; fi
done
[ -n "$PY" ] || { echo "smoke-desktop-linux: no python3 with Pillow (apt install python3-pil)"; exit 2; }
# The corrected text sits in a Tk entry: an X11 text widget that takes Ctrl+Insert as copy.
TK_PY=""
for c in python3 /usr/bin/python3; do
  if command -v "$c" >/dev/null && "$c" -c "import tkinter" >/dev/null 2>&1; then TK_PY=$c; break; fi
done
[ -n "$TK_PY" ] || { echo "smoke-desktop-linux: no python3 with tkinter (apt install python3-tk)"; exit 2; }
# The debug binary embeds apps/desktop/dist (custom-protocol); rebuild it first or the window shows
# whatever the last `vite build` produced.
pnpm --filter @voltip/desktop run build >/dev/null
cargo build -q -p voltip-desktop --features custom-protocol
mkdir -p "$(dirname "$out")"
data=$(mktemp -d)
app_pid=""
xvfb_pid=""
tk_pid=""
cleanup() {
  voltip_smoke_stop "$tk_pid" "$app_pid" "$xvfb_pid" "${VOLTIP_SMOKE_ASR_PID:-}"
  voltip_smoke_pulse_mic_stop
  # Keep the app log next to the screenshots (CI uploads it; git ignores it).
  [ -f "$data/app.log" ] && sed -E 's/\x1b\[[0-9;]*m//g' "$data/app.log" > "${out%.png}-app.log" 2>/dev/null || true
  rm -rf "$data"
}
trap cleanup EXIT

Xvfb "$display" -screen 0 "$screen" >/dev/null 2>&1 &
xvfb_pid=$!
timeout 20 sh -c "until DISPLAY=$display xdpyinfo >/dev/null 2>&1; do sleep 0.5; done"
# The take must reach the injector: a tone into a private PulseAudio null sink (the default source),
# the mock ASR answering with $spoken, paste injection, no refine. Everything else stays default.
spoken="Voltip 冒烟注入"
sentinel="voltip-smoke-sentinel-$$"
voltip_smoke_tone_wav "$data/tone.wav" 8
voltip_smoke_mock_asr_start "$data" "$spoken"
voltip_smoke_pulse_mic_start "$data" "voltip_smoke_$$"
learn_hotkey="Ctrl+Alt+L"
voltip_smoke_settings "$data/data/voltip/settings.json" "$VOLTIP_SMOKE_ASR_URL" paste true "$learn_hotkey"
voltip_smoke_prompts "$data/data/voltip"

# VOLTIP_DEV_OPAQUE_OVERLAY: Xvfb has no compositor, so an RGBA (transparent) window renders as a
# black rectangle; the debug-only knob draws the pill window opaque so the capture shows the pill.
DISPLAY=$display VOLTIP_DEV_SECRET_STORE=memory VOLTIP_DEV_OPAQUE_OVERLAY=1 XDG_DATA_HOME=$data/data XDG_CONFIG_HOME=$data/config \
  RUST_LOG=voltip=info,voltip_inject=debug,voltip_desktop_lib::overlay=debug ./target/debug/voltip-desktop >"$data/app.log" 2>&1 &
app_pid=$!

ui_guard_ok='the window runs the interface the program carries window='
# Wait for the main window of the app that writes <log>, its page included; sets win and geometry.
wait_main_window() { # <log>
  # The window appears once the WebView is up; the core is already running by then (setup hook).
  if ! timeout "$window_timeout" sh -c "until DISPLAY=$display xdotool search --onlyvisible --name '^Voltip$' >/dev/null 2>&1; do sleep 1; done"; then
    echo "smoke-desktop-linux: window did not appear within ${window_timeout}s"; cat "$1"; exit 1
  fi
  # The interface check (docs/dictation.md §33.4) ran in the main window and found the program's
  # interface: its report is in the log once the document is parsed.
  if ! timeout 30 sh -c 'until sed -E "s/\x1b\[[0-9;]*m//g" "$1" | grep -qF "$2\"main\""; do sleep 0.5; done' _ "$1" "$ui_guard_ok"; then
    echo "smoke-desktop-linux: the main window's interface check reported no program interface"; voltip_smoke_plain "$1" | grep -F 'ui_guard' | tail -6; exit 1
  fi
  # Let the opening animation settle. The home page also waits for its sidebar below.
  sleep 3
  win=$(DISPLAY=$display xdotool search --onlyvisible --name '^Voltip$' | head -1)
  geometry=$(DISPLAY=$display xwininfo -id "$win" | awk '/Absolute upper-left X/ {x=$4} /Absolute upper-left Y/ {y=$4} /Width/ {w=$2} /Height/ {h=$2} END {printf "%dx%d+%d+%d", w, h, x, y}')
}
wait_main_window "$data/app.log"
shoot() { DISPLAY=$display scrot --overwrite "$1" && "$PY" - "$1" "$geometry" <<'PYCROP'
import sys, re
from PIL import Image
path, geo = sys.argv[1], sys.argv[2]
w, h, x, y = map(int, re.match(r"(\d+)x(\d+)\+(\d+)\+(\d+)", geo).groups())
Image.open(path).crop((x, y, x + w, y + h)).save(path)
PYCROP
}
# The settings written above make this an install that was used before: it opens on the home page.
# The tall sidebar at 1280×800 uses 44 px buttons. The last row (手机) spans y = 366…409.
# At the former centre (366), the check below sampled the row's text instead of empty space
# (Xvfb, 2026-12-29: contrast 47). Click and sample the centre of the new row.
devices_y=388
# CI 2026-12-29: the interface check passed but both screenshots were plain white.
# Wait for the row's ink before the one click and after it. A blank frame on just one
# side would otherwise count as a change with empty space below it.
wait_devices_row() { # <capture> [<before>]
  local deadline=$((SECONDS + 15)) reason
  while true; do
    shoot "$1" || return 1
    if reason=$("$PY" - "$1" "$devices_y" "${2:-}" <<'PYROW'
import sys
from PIL import Image, ImageChops
path, y, before = sys.argv[1], int(sys.argv[2]), sys.argv[3]
frame = Image.open(path).convert("L")
row, below = ((30, top, 200, top + 24) for top in (y - 12, y + 30))
low, high = frame.crop(row).getextrema()
if high - low < 24:
    print(f"row not drawn (contrast {high - low})")
    sys.exit(1)
if before:
    lit = ImageChops.difference(Image.open(before).convert("L").crop(row), frame.crop(row)).getextrema()[1]
    low, high = frame.crop(below).getextrema()
    if lit <= 8 or high - low >= 24:
        print(f"row changed by {lit}, contrast below it {high - low}")
        sys.exit(1)
PYROW
    ); then return 0; fi
    if (( SECONDS >= deadline )); then
      echo "smoke-desktop-linux: $reason (see $1)"
      DISPLAY=$display xwininfo -id "$win" | grep 'Map State' || true
      return 1
    fi
    sleep 0.25
  done
}
open_devices() { # <before> <after>
  wait_devices_row "$1" || return 1
  # The pointer leaves the row at once: its tooltip would cover what is below it.
  DISPLAY=$display xdotool mousemove --window "$win" 85 "$devices_y" click 1 mousemove --window "$win" 260 700 || return 1
  sleep 2
  wait_devices_row "$2" "$1"
}
if ! open_devices "$out" "${out%.png}-devices.png"; then
  echo "smoke-desktop-linux: could not open 手机, the sidebar's last row at y = $devices_y"; exit 1
fi
# Global hotkey → prewarmed overlay pill: press Ctrl+Alt+Space and let it go (XTEST goes through the
# X server, so the XGrabKey registration fires), screenshot the whole screen with the pill at the
# bottom centre, then press it again and confirm the pill window is hidden again. The settings above
# name no way to record, as an earlier version's do for holding: the start changed it to a press
# (docs/dictation.md §39.5). The sentinel goes on the clipboard first (xclip keeps serving it until
# the injector takes the selection over).
if ! timeout 10 sh -c 'until grep -qE "\"activation\": *\"toggle\"" "$1"; do sleep 0.2; done' _ "$data/data/voltip/settings.json"; then
  echo "smoke-desktop-linux: the update did not make a press start and end a take"; exit 1
fi
press_hotkey() {
  DISPLAY=$display xdotool keydown ctrl+alt+space
  # A finger's press, well over the 30 ms within which two edges count as one.
  sleep 0.1
  DISPLAY=$display xdotool keyup ctrl+alt+space
}
printf '%s' "$sentinel" | DISPLAY=$display xclip -selection clipboard -i
press_hotkey
voltip_smoke_speak "$data/tone.wav"
# Poll for the pill instead of sleeping: on a host without a sound card the take fails within
# milliseconds and the failure pill hides again after its 2.5 s dwell, so a fixed 3 s wait would
# miss a perfectly working hotkey. Screenshot at first sight, keep recording for a realistic take.
overlay_visible=0
pressed_at=$(date +%s%N)
while [ $(( ($(date +%s%N) - pressed_at) / 1000000 )) -lt 3000 ]; do
  if [ "$( (DISPLAY=$display xdotool search --onlyvisible --name '^Voltip Overlay$' || true) | wc -l)" != "0" ]; then
    overlay_visible=1
    DISPLAY=$display scrot --overwrite "${out%.png}-hotkey-overlay.png"
    break
  fi
  sleep 0.1
done
while [ $(( ($(date +%s%N) - pressed_at) / 1000000 )) -lt 3000 ]; do sleep 0.1; done
# With a real capture the pill is still up after 3 s and fully painted: prefer that frame.
if [ "$( (DISPLAY=$display xdotool search --onlyvisible --name '^Voltip Overlay$' || true) | wc -l)" != "0" ]; then
  overlay_visible=1
  DISPLAY=$display scrot --overwrite "${out%.png}-hotkey-overlay.png"
fi
[ -f "${out%.png}-hotkey-overlay.png" ] || DISPLAY=$display scrot --overwrite "${out%.png}-hotkey-overlay.png"
if voltip_smoke_plain "$data/app.log" | grep -qE 'phase="(processing|transcribing|done)"'; then
  echo "smoke-desktop-linux: letting go of the hotkey ended the take"; exit 1
fi
press_hotkey
# The second press runs the real pipeline: the recorder hands the tone take to the core, the
# mock ASR answers with $spoken, and the injector pastes it (docs/dictation.md §14: X11 → enigo
# XTEST first). The pill shows the result and the core returns to idle afterwards.
if ! timeout 20 sh -c 'until sed -E "s/\x1b\[[0-9;]*m//g" "$1" | grep -qE "phase=\"(done|failed)\""; do sleep 0.5; done' _ "$data/app.log"; then
  echo "smoke-desktop-linux: the second press of the hotkey produced no dictation outcome"; grep -iE "dictation|record|asr" "$data/app.log" | sed -E 's/\x1b\[[0-9;]*m//g' | tail -8; exit 1
fi
DISPLAY=$display scrot --overwrite "${out%.png}-dictation-outcome.png"
# Injection: the take is recorded as pasted with the ASR text, and after the restore delay the
# clipboard holds the sentinel again (the injector saved it, pasted ours, put it back).
outcome=$(voltip_smoke_last_history "$data/data/voltip/history.sqlite3")
echo "smoke-desktop-linux: history → ${outcome:-<none>}; $(voltip_smoke_plain "$data/app.log" | grep -oE 'text injection backend backend=[^=]*' | head -1)"
if [ "$outcome" != "$(printf 'inserted\tpaste\t%s' "$spoken")" ]; then
  echo "smoke-desktop-linux: the take was not pasted (mock ASR requests: $(wc -l <"$data/asr.log" 2>/dev/null || echo 0))"
  voltip_smoke_plain "$data/app.log" | grep -E "inject|delivered|phase=\"failed|capture|asr" | tail -8; exit 1
fi
# docs/dictation.md §26: the take's recording is kept, linked to the entry the paste recorded.
kept=$(voltip_smoke_kept_recording "$data/data/voltip")
echo "smoke-desktop-linux: recording cache → ${kept:-<none>}"
if [ "$(printf '%s' "$kept" | cut -f1,3)" != "$(printf 'recognized\twav')" ] || [ "$(printf '%s' "$kept" | cut -f2)" != "$(voltip_smoke_last_entry_id "$data/data/voltip/history.sqlite3")" ]; then
  echo "smoke-desktop-linux: the take's recording was not kept with its entry"; voltip_smoke_plain "$data/app.log" | grep -iE "record|cache" | tail -6; exit 1
fi
if ! timeout 5 sh -c 'until [ "$(DISPLAY=$2 xclip -o -selection clipboard 2>/dev/null)" = "$1" ]; do sleep 0.1; done' _ "$sentinel" "$display"; then
  echo "smoke-desktop-linux: clipboard not restored after the paste: $(DISPLAY=$display xclip -o -selection clipboard 2>/dev/null | head -c 80)"; exit 1
fi
echo "smoke-desktop-linux: pasted via $(voltip_smoke_plain "$data/app.log" | grep -oE 'pasted .*tool=[a-z0-9-]+' | grep -oE 'tool=[a-z0-9-]+' | head -1 || echo 'tool=?'), clipboard restored to the sentinel"
# The outcome dwells 1.5 s (a failure 2.5 s, one that keeps its text 6 s), then the core goes idle
# and the pill hides.
if ! timeout 15 sh -c 'until [ "$( (DISPLAY=$1 xdotool search --onlyvisible --name "^Voltip Overlay$" || true) | wc -l)" = "0" ]; do sleep 0.5; done' _ "$display"; then
  echo "smoke-desktop-linux: pill did not hide after the outcome dwell"; exit 1
fi
echo "smoke-desktop-linux: overlay visible while recording=$overlay_visible, hidden after outcome=yes"
if [ "$overlay_visible" != "1" ]; then
  echo "smoke-desktop-linux: hotkey did not drive the overlay window"
  echo "--- app.log (full) ---"; sed -E 's/\x1b\[[0-9;]*m//g' "$data/app.log"
  echo "--- X windows ---"; DISPLAY=$display xdotool search --name 'Voltip' 2>/dev/null | while read -r w; do DISPLAY=$display xwininfo -id "$w" | grep -E "Window id|Map State|geometry"; done
  echo "--- keymap ---"; DISPLAY=$display setxkbmap -print 2>&1 | head -8; DISPLAY=$display xmodmap -pke 2>/dev/null | grep -E " (space|Control_L|Alt_L)( |$)" | head -3
  exit 1
fi
# Esc cancels a running take (docs/dictation.md §5): hold the hotkey until the take listens and
# the cancel key is registered, press Escape, release. The core reports `cancelled`, the recording
# never reaches the ASR, and Esc goes back to the other applications once the take is over.
asr_before=$(wc -l <"$data/asr.log" 2>/dev/null || echo 0)
cancels_before=$(voltip_smoke_plain "$data/app.log" | grep -c 'phase="cancelled"' || true)
releases_before=$(voltip_smoke_plain "$data/app.log" | grep -c 'cancel key released' || true)
registers_before=$(voltip_smoke_plain "$data/app.log" | grep -c 'cancel key registered for the take' || true)
DISPLAY=$display xdotool keydown ctrl+alt+space
if ! timeout 10 sh -c 'until [ "$(sed -E "s/\x1b\[[0-9;]*m//g" "$1" | grep -c "cancel key registered for the take")" -gt "$2" ]; do sleep 0.1; done' _ "$data/app.log" "$registers_before"; then
  DISPLAY=$display xdotool keyup ctrl+alt+space
  echo "smoke-desktop-linux: the second take never registered the cancel key"; voltip_smoke_plain "$data/app.log" | grep -iE "cancel key|dictation phase" | tail -6; exit 1
fi
DISPLAY=$display xdotool key Escape
if ! timeout 10 sh -c 'until [ "$(sed -E "s/\x1b\[[0-9;]*m//g" "$1" | grep -c "phase=\"cancelled\"")" -gt "$2" ]; do sleep 0.1; done' _ "$data/app.log" "$cancels_before"; then
  DISPLAY=$display xdotool keyup ctrl+alt+space
  echo "smoke-desktop-linux: Escape did not cancel the take"; voltip_smoke_plain "$data/app.log" | grep -iE "cancel|dictation phase" | tail -6; exit 1
fi
DISPLAY=$display xdotool keyup ctrl+alt+space
if ! timeout 10 sh -c 'until [ "$(sed -E "s/\x1b\[[0-9;]*m//g" "$1" | grep -c "cancel key released")" -gt "$2" ]; do sleep 0.1; done' _ "$data/app.log" "$releases_before"; then
  echo "smoke-desktop-linux: the cancel key stayed registered after the take"; exit 1
fi
asr_after=$(wc -l <"$data/asr.log" 2>/dev/null || echo 0)
if [ "$asr_after" != "$asr_before" ]; then
  echo "smoke-desktop-linux: a cancelled take still reached the ASR ($asr_before → $asr_after requests)"; exit 1
fi
echo "smoke-desktop-linux: Escape cancelled the take, nothing sent, cancel key released"
# 从选中文字学习 (docs/dictation.md §35): the user corrected the take in the application — a Tk
# entry holds it corrected, selected and focused — and presses the learn shortcut. On X11 it fires
# once the key is up (a grabbed key swallows the copy chord, §19); the copy chord reads the
# selection, the take it corrects keeps the correction, the pill shows the notice, and the
# clipboard holds the sentinel again.
corrected="Voltip 冒烟测试"
# Counted, not `grep -q`: under pipefail a reader that stops at its first match ends the writer of a
# long log with SIGPIPE, and the line that is there reads as missing.
if [ "$(voltip_smoke_plain "$data/app.log" | grep -c 'learn hotkey registered' || true)" = 0 ]; then
  echo "smoke-desktop-linux: the learn shortcut was not registered"; voltip_smoke_plain "$data/app.log" | grep -iE "hotkey" | tail -6; exit 1
fi
if ! timeout 15 sh -c 'until [ "$( (DISPLAY=$1 xdotool search --onlyvisible --name "^Voltip Overlay$" || true) | wc -l)" = "0" ]; do sleep 0.5; done' _ "$display"; then
  echo "smoke-desktop-linux: the pill did not hide after the cancelled take"; exit 1
fi
DISPLAY=$display "$TK_PY" - "$corrected" >"$data/tk.log" 2>&1 <<'PYTK' &
import sys, tkinter as tk
root = tk.Tk()
root.title("voltip-learn-target")
root.geometry("+640+160")
entry = tk.Entry(root, width=40)
entry.insert(0, sys.argv[1])
entry.pack()
def ready():
    entry.focus_force()
    entry.select_range(0, "end")
    print("ready", flush=True)
root.after(200, ready)
root.mainloop()
PYTK
tk_pid=$!
if ! timeout 15 sh -c 'until grep -q "^ready" "$1"; do sleep 0.2; done' _ "$data/tk.log"; then
  echo "smoke-desktop-linux: the Tk entry did not come up"; cat "$data/tk.log"; exit 1
fi
learned_before=$(voltip_smoke_plain "$data/app.log" | grep -c 'learn selection outcome=' || true)
DISPLAY=$display xdotool key ctrl+alt+l
if ! timeout 15 sh -c 'until [ "$(sed -E "s/\x1b\[[0-9;]*m//g" "$1" | grep -c "learn selection outcome=")" -gt "$2" ]; do sleep 0.2; done' _ "$data/app.log" "$learned_before"; then
  echo "smoke-desktop-linux: the learn shortcut had no outcome"; voltip_smoke_plain "$data/app.log" | grep -iE "learn|selection|copy" | tail -8; exit 1
fi
learned=$(voltip_smoke_plain "$data/app.log" | grep -oE 'learn selection outcome="[a-z_]+"' | tail -1)
if [ "$learned" != 'learn selection outcome="learned"' ]; then
  echo "smoke-desktop-linux: nothing learned from the selection ($learned)"; voltip_smoke_plain "$data/app.log" | grep -iE "learn|selection" | tail -8; exit 1
fi
fixed=$(voltip_smoke_last_corrected "$data/data/voltip/history.sqlite3")
if [ "$fixed" != "$(printf '%s\t%s\tselection' "$spoken" "$corrected")" ]; then
  echo "smoke-desktop-linux: the take does not keep the correction: ${fixed:-<none>}"; exit 1
fi
if ! timeout 5 sh -c 'until [ "$(DISPLAY=$2 xclip -o -selection clipboard 2>/dev/null)" = "$1" ]; do sleep 0.1; done' _ "$sentinel" "$display"; then
  echo "smoke-desktop-linux: clipboard not restored after the selection copy: $(DISPLAY=$display xclip -o -selection clipboard 2>/dev/null | head -c 80)"; exit 1
fi
if ! timeout 10 sh -c 'until [ "$( (DISPLAY=$1 xdotool search --onlyvisible --name "^Voltip Overlay$" || true) | wc -l)" != "0" ]; do sleep 0.2; done' _ "$display"; then
  echo "smoke-desktop-linux: the pill did not show the learn notice"; exit 1
fi
# The pill's first paint after it maps; the WebView gives no event we can wait on.
sleep 1
DISPLAY=$display scrot --overwrite "${out%.png}-learn-notice.png"
echo "smoke-desktop-linux: learned from the selection, the take keeps \"$corrected\", clipboard restored to the sentinel, the pill shows the notice"
voltip_smoke_stop "$tk_pid"
tk_pid=""
# Drag the pill (docs/dictation.md §38), after the last screenshot so that none of them changes. X11
# can place windows, so the shell offers the drag; a take's capsule is pressed on its middle, moved
# 200 px left and 150 px up and let go, and the take is cancelled with Esc (nothing is pasted).
if [ "$(voltip_smoke_plain "$data/app.log" | grep -cF 'overlay drag availability movable=true reason="x11"' || true)" = 0 ]; then
  echo "smoke-desktop-linux: the shell does not offer the pill's drag on X11"; voltip_smoke_plain "$data/app.log" | grep -F 'overlay drag' || true; exit 1
fi
# The learn notice may still be on the pill, and goes as this take begins. The take's own pill comes
# once the key was held for a moment (docs/dictation.md §13.1): the press waits for that one.
takes=$(voltip_smoke_plain "$data/app.log" | grep -c 'phase="listening"' || true)
pills=$(voltip_smoke_plain "$data/app.log" | grep -c 'overlay window shown kind="listening"' || true)
DISPLAY=$display xdotool keydown ctrl+alt+space
voltip_smoke_speak "$data/tone.wav"
if ! timeout 10 sh -c 'until [ "$(sed -E "s/\x1b\[[0-9;]*m//g" "$1" | grep -c "phase=\"listening\"")" -gt "$2" ]; do sleep 0.1; done' _ "$data/app.log" "$takes"; then
  DISPLAY=$display xdotool keyup ctrl+alt+space
  echo "smoke-desktop-linux: the take to drag the pill of did not start"; voltip_smoke_plain "$data/app.log" | tail -5; exit 1
fi
if ! timeout 10 sh -c 'until [ "$(sed -E "s/\x1b\[[0-9;]*m//g" "$1" | grep -c "overlay window shown kind=\"listening\"")" -gt "$2" ]; do sleep 0.1; done' _ "$data/app.log" "$pills" \
  || ! timeout 10 sh -c 'until [ "$( (DISPLAY=$1 xdotool search --onlyvisible --name "^Voltip Overlay$" || true) | wc -l)" != "0" ]; do sleep 0.1; done' _ "$display"; then
  DISPLAY=$display xdotool keyup ctrl+alt+space
  echo "smoke-desktop-linux: no pill to drag"; voltip_smoke_plain "$data/app.log" | grep -F 'overlay window' | tail -5 || true; exit 1
fi
pill=$(DISPLAY=$display xdotool search --onlyvisible --name '^Voltip Overlay$' | head -1)
eval "$(DISPLAY=$display xdotool getwindowgeometry --shell "$pill")"
from_x=$X from_y=$Y
# The capsule is centred in the 64 px at the window's lower edge, with the room for the text box over
# it (docs/dictation.md §39.10): the press is on its waveform.
grip_x=$((X + WIDTH / 2)) grip_y=$((Y + HEIGHT - 32))
DISPLAY=$display xdotool mousemove "$grip_x" "$grip_y" mousedown 1
for step in 1 2 3 4 5 6 7 8 9 10; do
  DISPLAY=$display xdotool mousemove "$((grip_x - 20 * step))" "$((grip_y - 15 * step))"
  # A hand's pace, about two frames between moves: the pill's page sends one move a frame.
  sleep 0.03
done
DISPLAY=$display xdotool mouseup 1
moved=$(timeout 5 sh -c 'until eval "$(DISPLAY=$1 xdotool getwindowgeometry --shell "$2")" && [ "$X" -le $(($3 - 190)) ] && [ "$Y" -le $(($4 - 140)) ]; do sleep 0.1; done; echo yes' _ "$display" "$pill" "$from_x" "$from_y" || true)
eval "$(DISPLAY=$display xdotool getwindowgeometry --shell "$pill")"
DISPLAY=$display xdotool key Escape
DISPLAY=$display xdotool keyup ctrl+alt+space
if [ "$moved" != "yes" ]; then
  echo "smoke-desktop-linux: the dragged pill is at $X,$Y; it was at $from_x,$from_y"; voltip_smoke_plain "$data/app.log" | grep -E 'overlay drag|phase=' | tail -8; exit 1
fi
if ! timeout 10 sh -c 'until grep -q overlay_position "$1"; do sleep 0.2; done' _ "$data/data/voltip/settings.json"; then
  echo "smoke-desktop-linux: the place the pill was dragged to was not saved"; exit 1
fi
echo "smoke-desktop-linux: the pill was dragged from $from_x,$from_y to $X,$Y and its place saved"
grep -iE "dictation" "$data/app.log" | sed -E 's/\x1b\[[0-9;]*m//g' | tail -4
# 设置 in a window of its own (docs/frontend.md §4), user request 2026-12-02: 「让设置框可以拖拽移动，
# 不能再与主窗口一起移动。」 Ctrl+, in the main window opens it; a drag of its corner makes it smaller,
# a drag of its title row moves it and leaves the main window where it is; Esc closes it, and it
# opens again as it was left. (Before, the settings were a dialog
# in the main window whose header dragged the main window along.) Without a window manager the
# keyboard goes to the window under the pointer: the pointer goes over the main window's page, with
# no click (a click there can land on one of the 手机 page's controls).
eval "$(DISPLAY=$display xdotool getwindowgeometry --shell "$win")"
main_x=$X main_y=$Y
main_middle="$((WIDTH / 2)) $((HEIGHT / 2))"
settings_name='^(设置|Settings) - Voltip$'
settings_geometry() {
  local bounds
  bounds=$(DISPLAY=$display xdotool getwindowgeometry --shell "$settings") || return 1
  eval "$bounds"
}
# Opens the settings from the main window; sets settings, X, Y, WIDTH and HEIGHT to the new window's.
open_settings() {
  # The fallback can show a window before its page accepts input. Wait for this
  # opening's own ready signal, including when checking the saved position.
  local ready
  ready=$(grep -cF 'settings window ready' "$data/app.log" || true)
  # shellcheck disable=SC2086  # two numbers
  DISPLAY=$display xdotool mousemove --window "$win" $main_middle
  DISPLAY=$display xdotool key ctrl+comma
  if ! settings=$(timeout 20 sh -c '
    until [ "$(grep -cF "settings window ready" "$3")" -gt "$4" ] &&
          ids=$(DISPLAY=$1 xdotool search --onlyvisible --name "$2"); do sleep 0.2; done
    printf "%s\n" "$ids" | head -1
  ' _ "$display" "$settings_name" "$data/app.log" "$ready"); then
    echo "smoke-desktop-linux: the settings window did not become ready after Ctrl+,"
    voltip_smoke_plain "$data/app.log" | grep -E 'settings window|ui_guard' | tail -6; exit 1
  fi
  settings_geometry
}
close_settings() {
  DISPLAY=$display xdotool key Escape
  # A title search can return nothing on BadWindow while GTK tears down a child.
  # Wait for the settings window itself to go away before opening it again.
  if ! timeout 10 sh -c '
    while DISPLAY=$1 xdotool getwindowgeometry "$2" >/dev/null 2>&1 ||
          DISPLAY=$1 xdotool search --name "$3" >/dev/null; do sleep 0.2; done
  ' _ "$display" "$settings" "$settings_name"; then
    echo "smoke-desktop-linux: Esc did not close the settings window"; exit 1
  fi
}
# On a slow runner GTK took the grab after mouseup. Returning for another try
# dragged the window to (-70,-10), and xdotool took -10 for an option (CI 52128658320).
# Hold the button and move one pixel at a time until the window follows the pointer.
# The 50 probes fit in the old three attempts and use less than half of either drag.
drag() { # <x> <y> <dx> <dy> <corner|title>
  local x=$1 y=$2 dx=$3 dy=$4 step direction=1 follows="X > $X"
  if [ "$5" = corner ]; then
    direction=-1
    follows="WIDTH < $WIDTH"
  fi
  DISPLAY=$display xdotool mousemove "$x" "$y"
  sleep 0.3
  DISPLAY=$display xdotool mousedown 1
  sleep 0.3
  for step in $(seq 50); do
    DISPLAY=$display xdotool mousemove "$((x + direction * step))" "$y"
    sleep 0.25
    settings_geometry
    if ((follows)); then break; fi
  done
  if ((!follows)); then
    DISPLAY=$display xdotool mouseup 1
    echo "smoke-desktop-linux: the settings window did not follow its $5 drag at $X,$Y"; exit 1
  fi
  # Only the final move changes Y. An intermediate frame cannot pass the distance
  # check and be mistaken for the place the window should open at next time.
  DISPLAY=$display xdotool mousemove "$((x + dx))" "$((y + dy))"
  DISPLAY=$display xdotool mouseup 1
}
# Until the settings window meets <condition> (on X, Y, WIDTH, HEIGHT), at most three seconds.
settings_are() { # <condition>
  local _
  for _ in $(seq 30); do
    settings_geometry || return 1
    if (($1)); then return 0; fi
    sleep 0.1
  done
  return 1
}
open_settings
settings_x=$X settings_y=$Y settings_width=$WIDTH settings_height=$HEIGHT
echo "smoke-desktop-linux: the settings window is up at $settings_x,$settings_y (${WIDTH}x$HEIGHT); the main window is at $main_x,$main_y"
# Smaller by its bottom right corner, then moved by its title row: 设置 at the top of the groups'
# column (16 px in, 12 px down, 14 px text), right and down, because the window opens near the
# screen's top-left here.
drag $((X + WIDTH - 3)) $((Y + HEIGHT - 3)) -200 -100 corner
if ! settings_are "WIDTH <= settings_width - 100 && HEIGHT <= settings_height - 50"; then
  echo "smoke-desktop-linux: the settings window is ${WIDTH}x$HEIGHT after its corner was dragged; it was ${settings_width}x$settings_height"; exit 1
fi
drag $((X + 60)) $((Y + 20)) 150 80 title
if ! settings_are "X >= settings_x + 75 && Y >= settings_y + 40"; then
  echo "smoke-desktop-linux: the dragged settings window is at $X,$Y; it was at $settings_x,$settings_y"; exit 1
fi
settings_to="$X,$Y"
settings_left="${WIDTH}x$HEIGHT at $settings_to"
eval "$(DISPLAY=$display xdotool getwindowgeometry --shell "$win")"
if [ "$X" != "$main_x" ] || [ "$Y" != "$main_y" ]; then
  echo "smoke-desktop-linux: dragging the settings window moved the main window from $main_x,$main_y to $X,$Y"; exit 1
fi
# It opens again where and as large as the user left it (docs/frontend.md §4).
close_settings
open_settings
if [ "${WIDTH}x$HEIGHT at $X,$Y" != "$settings_left" ]; then
  echo "smoke-desktop-linux: the settings window opened again ${WIDTH}x$HEIGHT at $X,$Y; the user had left it $settings_left"; exit 1
fi
close_settings
echo "smoke-desktop-linux: the settings window was dragged from $settings_x,$settings_y to $settings_to, the main window stayed at $main_x,$main_y, and Esc closed it"
echo "smoke-desktop-linux: made smaller by its corner, it opened again as the user had left it, $settings_left"
if ! kill -0 "$app_pid" 2>/dev/null; then
  echo "smoke-desktop-linux: app exited early"; cat "$data/app.log"; exit 1
fi
echo "smoke-desktop-linux: window $geometry"
grep -E "identity|error" "$data/app.log" | sed -E 's/\x1b\[[0-9;]*m//g' | head -3 || true
grep -iE "global hotkey registered|overlay window prewarmed" "$data/app.log" | sed -E 's/\x1b\[[0-9;]*m//g' | head -2 || true
# Both windows ran the interface check and neither was replaced: every report is the one above.
ui_guard=$(voltip_smoke_plain "$data/app.log" | grep -F 'ui_guard: ' || true)
if ! grep -qF "${ui_guard_ok}\"overlay\"" <<<"$ui_guard" || grep -vF "$ui_guard_ok" <<<"$ui_guard" | grep -q .; then
  echo "smoke-desktop-linux: the interface check reported:"; echo "$ui_guard"; exit 1
fi
echo "smoke-desktop-linux: the interface check found the program's interface in both windows, none replaced"
# This existing Linux installation has settings but no close preference. Its × still quits
# (§15.4). The prewarmed pill must not keep the process alive after the main window closes.
# The close button is the right-most 46 px of the 40 px title bar. `ps` sees an exited child as a
# zombie (stat Z) until it is reaped, so the wait ends on either.
win_width=${geometry%%x*}
DISPLAY=$display xdotool mousemove --window "$win" $((win_width - 20)) 20 click 1
if ! timeout 20 sh -c 'while ps -o stat= -p "$1" | grep -qv "^Z"; do sleep 0.2; done' _ "$app_pid"; then
  echo "smoke-desktop-linux: the window's close button did not quit the app"; voltip_smoke_plain "$data/app.log" | tail -5; exit 1
fi
close_status=0
wait "$app_pid" || close_status=$?
app_pid=""
[ "$close_status" = 0 ] || { echo "smoke-desktop-linux: closing the window exited with $close_status"; exit 1; }
echo "smoke-desktop-linux: the close button quit the app (exit 0)"
# A new install (docs/dictation.md §15.1), on a directory of its own that nobody used. In the C
# locale, as the AppImage catalogue starts the app: it reads the words of this first screen.
fresh=$data/fresh
fresh_settings=$fresh/data/voltip/settings.json
start_fresh() { # <log>
  DISPLAY=$display LC_ALL=C LANGUAGE='' VOLTIP_DEV_SECRET_STORE=memory XDG_DATA_HOME=$fresh/data XDG_CONFIG_HOME=$fresh/config \
    RUST_LOG=voltip=info ./target/debug/voltip-desktop >"$1" 2>&1 &
  app_pid=$!
  wait_main_window "$1"
}
guide_pending() { grep -qE '"setup_guide_pending": *true' "$fresh_settings"; }
start_fresh "$data/first-start.log"
shoot "${out%.png}-first-start.png"
if ! guide_pending; then
  echo "smoke-desktop-linux: a new install's settings do not say that the setup guide is still to open"; cat "$fresh_settings" || true; exit 1
fi
# Esc is the guide's 稍后设置, and leaving the guide clears the mark. The home page has no use for
# Esc: that the mark goes says that the guide was on screen. (The keyboard goes to the window under
# the pointer.) Esc again until the page takes it: it may not have drawn yet.
DISPLAY=$display xdotool mousemove --window "$win" 600 400
if ! timeout 20 sh -c 'while grep -qE "\"setup_guide_pending\": *true" "$2"; do DISPLAY=$1 xdotool key Escape; sleep 0.5; done' _ "$display" "$fresh_settings"; then
  echo "smoke-desktop-linux: Esc left no setup guide on a new install's first start (see ${out%.png}-first-start.png)"; voltip_smoke_plain "$data/first-start.log" | tail -8; exit 1
fi
voltip_smoke_stop "$app_pid"
app_pid=""
start_fresh "$data/second-start.log"
if guide_pending; then
  shoot "${out%.png}-second-start.png"
  echo "smoke-desktop-linux: the setup guide was still pending on the second start"; exit 1
fi
if ! open_devices "${out%.png}-second-start.png" "$data/second-start-devices.png"; then
  echo "smoke-desktop-linux: the second start of a new install did not open the home page (see ${out%.png}-second-start.png)"; exit 1
fi
voltip_smoke_stop "$app_pid"
app_pid=""
echo "smoke-desktop-linux: a new install's first start opened the setup guide, Esc left it, the second start opened the home page"
echo "smoke-desktop-linux: OK → $out, ${out%.png}-devices.png, ${out%.png}-hotkey-overlay.png, ${out%.png}-dictation-outcome.png, ${out%.png}-first-start.png, ${out%.png}-second-start.png"
