#!/usr/bin/env bash
# Disposable API 35 and 37 emulators only. UiAutomation can suppress accessibility services,
# so each Activity reports its own visible state through Activity.dump instead.
set -euo pipefail
apks=${1:?usage: run.sh APK_DIRECTORY}
driver=dev.voltip.paste.driver
receiver=dev.voltip.paste.receiver
control=$driver/dev.voltip.rn.Driver
field=$receiver/dev.voltip.rn.Receiver
if [[ $(adb shell getprop ro.kernel.qemu | tr -d '\r') != 1 && $(adb shell getprop ro.boot.qemu | tr -d '\r') != 1 ]]; then
  echo "paste probe requires an emulator" >&2
  exit 1
fi

get_setting() { adb shell settings get secure "$1" | tr -d '\r'; }
restore_setting() {
  if [[ $2 == null || -z $2 ]]; then
    adb shell settings delete secure "$1"
  else
    adb shell settings put secure "$1" "$2"
  fi
}
services=$(get_setting enabled_accessibility_services)
enabled=$(get_setting accessibility_enabled)
cleanup() {
  restore_setting enabled_accessibility_services "$services" || true
  restore_setting accessibility_enabled "$enabled" || true
  adb uninstall "$receiver" || true
  adb uninstall "$driver" || true
}
trap cleanup EXIT
adb install -t "$apks/driver.apk"
adb install -t "$apks/receiver.apk"
adb shell appops set "$driver" SYSTEM_ALERT_WINDOW allow
adb shell pm grant "$driver" android.permission.RECORD_AUDIO

wait_for() {
  local deadline=$((SECONDS + 15)) state
  while ((SECONDS < deadline)); do
    state=$(adb shell dumpsys activity "$1" | tr -d '\r' | sed -nE 's/^[[:space:]]*((FIELD|PROBE) .*)$/\1/p')
    if [[ $state =~ $2 ]]; then
      echo "$state"
      return
    fi
    sleep 0.2
  done
  # A foreground Activity can lack input focus (e.g. a system dialog covers it).
  # Never include a UI dump or clipboard contents in the failure log.
  local focus
  focus=$(adb shell dumpsys activity "$field" | tr -d '\r' |
    sed -nE 's/^[[:space:]]*(FOCUS window=(true|false) editor=(true|false))$/\1/p' || true)
  echo "Timed out waiting for $1 ($2), ${focus:-focus unavailable}" >&2
  return 1
}

exercise() {
  local number=$1 swipe=$2 reject=$3 preview=$4 password=${5:-false} emptyWindows=${6:-false}
  local unfocused=${7:-false} card=ProbePasted result=requested
  local before="" after=""
  if [[ $unfocused == true ]]; then
    before=" returnedUnfocused=false hiddenInput=false usedActiveRoot=false"
    after=" returnedUnfocused=true hiddenInput=true usedActiveRoot=true debugVerified=true"
  fi
  local position x y dx
  echo "Paste probe $number: swipe=$swipe reject=$reject preview=$preview password=$password emptyWindows=$emptyWindows unfocused=$unfocused"
  # Start fresh tasks without force-stopping the service. Each take uses a new marker.
  adb shell am start -W -f 0x10008000 -n "$control" --ei number "$number" --ez swipe "$swipe" --ez preview "$preview" \
    --ez emptyWindows "$emptyWindows" --ez unfocused "$unfocused"
  if [[ $number == 1 ]]; then
    local service=$driver/dev.voltip.rn.ProbePasteService
    if [[ $services != null && -n $services ]]; then service="$services:$service"; fi
    adb shell settings put secure enabled_accessibility_services "$service"
    adb shell settings put secure accessibility_enabled 1
  fi
  adb shell am start -W -f 0x10008000 -n "$field" --ei number "$number" --ez reject "$reject" --ez password "$password"
  wait_for "$field" '^FIELD requests=0 accepted=0 replaced=0 inserted=false unchanged=true copied=false$'
  position=$(wait_for "$control" "^PROBE true [1-9][0-9]* [1-9][0-9]* [1-9][0-9]* null preview=$preview body=false result=null returnedEmpty=false$before$")
  read -r _ _ x y dx _ <<<"$position"
  if [[ $swipe == true ]]; then
    # draganddrop waits the platform long-press delay before moving (the bubble arms in 180 ms).
    adb shell input draganddrop "$x" "$y" "$((x - dx))" "$y" 1200
  else
    adb shell input swipe "$x" "$y" "$x" "$y" 700
  fi

  if [[ $password == true ]]; then
    card=ProbeNoField
    result=noField
  elif [[ $reject == true ]]; then
    card=ProbeFallback
    result=declined
  fi
  wait_for "$control" "^PROBE true .* $card preview=$preview body=$preview result=$result returnedEmpty=$emptyWindows$after$"
  if [[ $password == true ]]; then
    wait_for "$field" '^FIELD requests=0 accepted=0 replaced=0 inserted=false unchanged=true copied=true$'
  elif [[ $reject == true ]]; then
    wait_for "$field" '^FIELD requests=1 accepted=0 replaced=0 inserted=false unchanged=true copied=true$'
  else
    wait_for "$field" '^FIELD requests=1 accepted=1 replaced=0 inserted=true unchanged=false copied=true$'
  fi
}

exercise 1 false false true
exercise 2 true false true
exercise 3 false true true
# A hidden transcript must not hide the paste warning or leak its text.
exercise 4 false true false
# A focused password field must not receive even a paste request.
exercise 5 false false true true
# Xiaomi regression: a missing window list can still leave a verifiable input focus.
# Both modes must insert exactly once. The password field remains off limits.
exercise 6 false false true false true
exercise 7 true false true false true
exercise 8 false false true true true
# Xiaomi 17 Pro Max: NO_WINDOW with a nonempty list, a visible keyboard and no
# focused window marker. Only the active root can supply the actual editor.
exercise 9 false false true false false true
exercise 10 true false true false false true
exercise 11 false false true true false true
