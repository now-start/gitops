#!/usr/bin/env bats

setup() {
  export MODULE=app RUNNER_TEMP="$BATS_TEST_TMPDIR" GITHUB_OUTPUT="$BATS_TEST_TMPDIR/output"
  export GITHUB_RUN_ID=111 GITHUB_RUN_ATTEMPT=1
  export ANDROID_HOME="$RUNNER_TEMP/sdk" TOOLS=35.0.0
  export PACKAGE=org.example.app VERSION=1.0.0 CODE=1
  cd "$RUNNER_TEMP"
  mkdir -p app/build/outputs/apk/release sdk/{build-tools/35.0.0,cmdline-tools/latest/bin}
}

step() {
  ruby -ryaml -e '
    steps = YAML.load_file(ARGV[0])["jobs"][ARGV[1]]["steps"]
    puts steps.find { |s| s["name"] == ARGV[2] }.fetch("run")
  ' "$BATS_TEST_DIRNAME/../../.github/workflows/reusable-android-$1.yaml" "$2" "$3"
}

@test "stage accepts exactly one unsigned APK" {
  script=$(step ci build 'Require a single unsigned release APK')
  run bash -eo pipefail -c "$script"
  [ "$status" -ne 0 ]
  dir=app/build/outputs/apk/release
  echo apk > "$dir/a-unsigned.apk"
  echo apk > "$dir/b-unsigned.apk"
  run bash -eo pipefail -c "$script"
  [ "$status" -ne 0 ]
  mv "$dir/b-unsigned.apk" spare
  bash -eo pipefail -c "$script"
  cmp "$dir/a-unsigned.apk" android-output/unsigned.apk
}

@test "package mismatch, version drift and debuggable builds fail before signing" {
  script=$(step release sign 'Verify package and version')
  bin=sdk/build-tools/35.0.0
  ln -s /bin/true sdk/cmdline-tools/latest/bin/sdkmanager
  ln -s /bin/true "$bin/zipalign"
  printf '#!/bin/bash\ncat fixture\n' > "$bin/aapt"
  chmod +x "$bin/aapt"
  echo "package: name='org.example.app' versionCode='1' versionName='1.0.0'" > fixture
  bash -c "$script"
  run env PACKAGE=org.example.other bash -c "$script"
  [ "$status" -ne 0 ]
  run env CODE=2 bash -c "$script"
  [ "$status" -ne 0 ]
  echo application-debuggable >> fixture
  run bash -c "$script"
  [ "$status" -ne 0 ]
}

@test "certificate must match before generating checksums" {
  script=$(step release sign 'Verify certificate and checksum')
  mkdir dist
  echo apk > dist/release.apk
  bin=sdk/build-tools/35.0.0
  ln -s /bin/true "$bin/zipalign"
  ln -s /bin/true "$bin/aapt"
  touch metadata
  printf '#!/bin/bash\necho "Signer #1 certificate SHA-256 digest: $DIGEST"\n' > "$bin/apksigner"
  chmod +x "$bin/apksigner"
  export DIGEST="$(printf '%064d' 1)"
  run env EXPECTED="$(printf '%064d' 2)" bash -c "$script"
  [ "$status" -ne 0 ]
  [ ! -f dist/SHA256SUMS ]
  EXPECTED="$DIGEST" bash -c "$script"
  cd dist
  sha256sum -c SHA256SUMS
}
