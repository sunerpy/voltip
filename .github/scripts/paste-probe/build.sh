#!/usr/bin/env bash
# Build after Expo has created the wrapper. No test code is added to the application project.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=${1:?usage: build.sh OUTPUT_DIRECTORY}
mobile=apps/mobile-rn
native=$mobile/modules/voltip-native/android/src/main
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -R "$here"/{settings.gradle,build.gradle,src} "$work/"
# Use the real gestures, focus lookup, service and views. The test app supplies speech
# and can omit windows or the global focus result without changing the editor.
cp "$native"/java/dev/voltip/rn/{BubbleAutoStow,BubbleFace,BubbleFocusLookup,BubbleLook,BubbleOverlay,BubblePaste*,BubblePrefs,BubbleSwipeDecision,BubbleWave}.kt "$work/src/driver/kotlin/"
cp -R "$native/res" "$work/src/driver/"
"$mobile/android/gradlew" --no-daemon --max-workers=4 -p "$work" -Pandroid.useAndroidX=true assembleDebug
mkdir -p "$out"
for role in driver receiver; do
  cp "$work/build/outputs/apk/$role/debug/paste-probe-$role-debug.apk" "$out/$role.apk"
done
