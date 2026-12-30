#!/usr/bin/env bash
set -eu
cache="${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2/files-2.1"
stdlib=$(find "$cache/org.jetbrains.kotlin/kotlin-stdlib/2.0.21" -name 'kotlin-stdlib-2.0.21.jar' -print -quit)
java -ea -cp "apps/android/build/tmp/kotlin-classes/debug:$stdlib" tests/Bridge.java "$1"
java -ea -cp "apps/android/build/tmp/kotlin-classes/debug:$stdlib" tests/Phone.java "$1"
