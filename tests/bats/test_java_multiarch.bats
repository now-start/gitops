#!/usr/bin/env bats

setup() {
  WORKFLOW="$BATS_TEST_DIRNAME/../../.github/workflows/reusable-java-docker.yaml"
  export PATH="$BATS_TEST_DIRNAME/../fixtures/multiarch:$PATH"
  export MOCK_LOG="$BATS_TEST_TMPDIR/docker.log" MOCK_CREATED="$BATS_TEST_TMPDIR/created"
  export MODULE='' VERSION=1.2.3
  export SOURCE_SHA=0123456789abcdef TAG_EXISTS=false REGISTRY_USER=bot REGISTRY_PASSWORD=test
  export IMAGE_NAME=ghcr.io/example/app ARCH=arm64 SOURCE_URL=https://github.com/example/app
  export GITHUB_STEP_SUMMARY="$BATS_TEST_TMPDIR/summary"
  export RUNNER_TEMP="$BATS_TEST_TMPDIR"
  cd "$BATS_TEST_TMPDIR"
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" > gradle-call\n' > gradlew
  chmod +x gradlew
}

run_step() {
  ruby -ryaml -e 'puts YAML.load_file(ARGV[0])["jobs"][ARGV[1]]["steps"].find { |s| s["name"] == ARGV[2] }["run"]' \
    "$WORKFLOW" "$1" "$2" > "$BATS_TEST_TMPDIR/step.sh"
  run bash -e -o pipefail "$BATS_TEST_TMPDIR/step.sh"
}

publish() { run_step publish 'Publish and verify multi-platform image'; }
job_env() {
  ruby -ryaml -e 'puts YAML.load_file(ARGV[0]).fetch("jobs").fetch("docker").fetch("env").fetch(ARGV[1])' "$WORKFLOW" "$1"
}

build() {
  HEALTH_CHECKER_IMAGE=$(job_env HEALTH_CHECKER_IMAGE)
  export HEALTH_CHECKER_IMAGE
  run_step docker 'Build and push architecture image'
}

@test "publish combines verified digest-pinned architectures then verifies final index" {
  publish
  [ "$status" -eq 0 ]
  grep -F 'create --tag ghcr.io/example/app:1.2.3 ghcr.io/example/app@sha256:amd64 ghcr.io/example/app@sha256:arm64' "$MOCK_LOG"
  [ -f "$MOCK_CREATED" ]
}

@test "existing multiarch tag is reused without publishing" {
  export FINAL_EXISTS=true
  publish
  [ "$status" -eq 0 ]
  [ ! -f "$MOCK_CREATED" ]
}

@test "existing single-architecture tag is rejected without overwrite" {
  export FINAL_EXISTS=true SINGLE_ARCH=true
  publish
  [ "$status" -ne 0 ]
  [ ! -f "$MOCK_CREATED" ]
}

@test "existing index without arm64 is rejected" {
  export FINAL_EXISTS=true INDEX_ARCH=amd64
  publish
  [ "$status" -ne 0 ]
  [ ! -f "$MOCK_CREATED" ]
}

@test "existing final tag from another source commit is rejected" {
  export FINAL_EXISTS=true REMOTE_SHA=another-commit
  publish
  [ "$status" -ne 0 ]
  [ ! -f "$MOCK_CREATED" ]
}

@test "architecture source with wrong revision cannot be published" {
  export REMOTE_SHA=another-commit
  publish
  [ "$status" -ne 0 ]
  [ ! -f "$MOCK_CREATED" ]
}

@test "missing ARM image prevents partial final publication" {
  export MISSING_ARCH=arm64
  publish
  [ "$status" -ne 0 ]
  [ ! -f "$MOCK_CREATED" ]
}

@test "registry authentication failure is not treated as missing image" {
  export API_ERROR=true
  publish
  [ "$status" -ne 0 ]
  [ ! -f "$MOCK_CREATED" ]
}

@test "existing Git tag with missing final image blocks publication" {
  export TAG_EXISTS=true
  publish
  [ "$status" -ne 0 ]
  [ ! -f "$MOCK_CREATED" ]
}

@test "ARM build explicitly requests ARM and pushes only staging tag" {
  build
  [ "$status" -eq 0 ]
  grep -F -- '--imagePlatform=linux/arm64' gradle-call
  grep -F 'push ghcr.io/example/app:build-0123456789abcdef-arm64' "$MOCK_LOG"
  ! grep -F 'push ghcr.io/example/app:1.2.3' "$MOCK_LOG"
}

@test "wrong local architecture is rejected before push" {
  export LOCAL_ARCH=amd64
  build
  [ "$status" -ne 0 ]
  ! grep -q '^push ' "$MOCK_LOG"
}

@test "retry reuses matching architecture image without rebuilding" {
  export STAGE_EXISTS=true
  build
  [ "$status" -eq 0 ]
  [ ! -f gradle-call ]
}

@test "tagged release recovery validates both architectures without publication" {
  export FINAL_EXISTS=true TAG_EXISTS=true
  build
  [ "$status" -eq 0 ]
  [ ! -f gradle-call ]
  publish
  [ "$status" -eq 0 ]
  grep -F 'inspect ghcr.io/example/app@sha256:amd64' "$MOCK_LOG"
  grep -F 'inspect ghcr.io/example/app@sha256:arm64' "$MOCK_LOG"
  [ ! -f "$MOCK_CREATED" ]
  ! grep -q '^push ' "$MOCK_LOG"
}

@test "tagged release with missing image cannot rebuild architecture" {
  export TAG_EXISTS=true
  build
  [ "$status" -ne 0 ]
  [[ "$output" == *'Git tag exists but immutable image is missing'* ]]
  [ ! -f gradle-call ]
  ! grep -q '^push ' "$MOCK_LOG"
}

@test "Gradle build failure prevents architecture push" {
  printf '#!/usr/bin/env bash
exit 42
' > gradlew
  build
  [ "$status" -eq 42 ]
  ! grep -q '^push ' "$MOCK_LOG"
}

@test "wrong local revision is rejected before architecture push" {
  export LOCAL_SHA=wrong
  build
  [ "$status" -ne 0 ]
  ! grep -q '^push ' "$MOCK_LOG"
}

@test "Java build passes OCI metadata through Gradle init script" {
  build
  [ "$status" -eq 0 ]
  grep -F -- '--init-script ' gradle-call
  grep -Fq "'BP_OCI_REVISION': System.getenv('SOURCE_SHA')" "$RUNNER_TEMP/boot-image.init.gradle"
  ! grep -q -- '--environment' gradle-call
}

@test "Java Docker checkout uses the supplied source SHA" {
  run ruby -ryaml -e '
    steps = YAML.load_file(ARGV[0])["jobs"]["docker"]["steps"]
    abort unless steps.find { |s| s["name"] == "Checkout repository" }["with"]["ref"] == "${{ inputs.source-sha }}"
  ' "$WORKFLOW"
  [ "$status" -eq 0 ]
}

@test "AMD64 build leaves the builder to Spring Boot's default" {
  export ARCH=amd64
  build
  [ "$status" -eq 0 ]
  grep -F -- '--imagePlatform=linux/amd64' gradle-call
  ! grep -q -- '--builder' gradle-call
  ! grep -Eq '(^|[[:space:]])builder(\.set\(| *=)' "$RUNNER_TEMP/boot-image.init.gradle"
  grep -F 'push ghcr.io/example/app:build-0123456789abcdef-amd64' "$MOCK_LOG"
}

@test "Java Docker job does not pin a builder image" {
  run job_env BUILDER_IMAGE
  [ "$status" -ne 0 ]
}

@test "health-checker buildpack tracks the latest tag" {
  run job_env HEALTH_CHECKER_IMAGE
  [ "$status" -eq 0 ]
  [ "$output" = 'docker.io/paketobuildpacks/health-checker:latest' ]
}

@test "Java build defaults buildpacks to builder java plus health-checker without overriding apps" {
  build
  [ "$status" -eq 0 ]
  INIT_SCRIPT="$RUNNER_TEMP/boot-image.init.gradle"
  grep -Fq "'BP_HEALTH_CHECKER_ENABLED': 'true'" "$INIT_SCRIPT"
  grep -Fq 'buildpacks.convention([' "$INIT_SCRIPT"
  grep -Fq "'urn:cnb:builder:paketo-buildpacks/java'" "$INIT_SCRIPT"
  grep -Fq "System.getenv('HEALTH_CHECKER_IMAGE')" "$INIT_SCRIPT"
  ! grep -Eq 'buildpacks(\.set\(| *=)' "$INIT_SCRIPT"
  ! grep -q -- '--buildpack' gradle-call
}

@test "image without health-checker is rejected before architecture push" {
  export MISSING_HEALTH_CHECKER=true
  build
  [ "$status" -ne 0 ]
  ! grep -q '^push ' "$MOCK_LOG"
}

mock_push_error() {
  export PUSH_ERROR="$1" FAIL_COUNT="$2"
  export DOCKER_FIXTURE="$BATS_TEST_DIRNAME/../fixtures/multiarch/docker"
  cat > "$BATS_TEST_TMPDIR/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
if [[ "$1" == push ]]; then
  echo "$2" >> attempts
  if (( $(wc -l < attempts) <= FAIL_COUNT )); then
    echo "$PUSH_ERROR" >&2
    exit 17
  fi
fi
exec "$DOCKER_FIXTURE" "$@"
MOCK
  printf '#!/usr/bin/env bash\necho "$1" >> delays\n' > "$BATS_TEST_TMPDIR/sleep"
  chmod +x "$BATS_TEST_TMPDIR/docker" "$BATS_TEST_TMPDIR/sleep"
  export PATH="$BATS_TEST_TMPDIR:$PATH"
}

@test "unknown blob retries only the same staging image" {
  mock_push_error 'unknown blob' 2
  build
  [ "$status" -eq 0 ]
  [ "$(grep -cFx 'ghcr.io/example/app:build-0123456789abcdef-arm64' attempts)" -eq 3 ]
  [ "$(cat delays)" = $'10\n20' ]
}

@test "persistent unknown blob fails after three pushes" {
  mock_push_error 'unknown blob' 3
  build
  [ "$status" -eq 17 ]
  [ "$(wc -l < attempts)" -eq 3 ]
  [ "$(wc -l < delays)" -eq 2 ]
}

@test "push permission errors are not retried" {
  mock_push_error 'denied' 1
  build
  [ "$status" -eq 17 ]
  [ "$(wc -l < attempts)" -eq 1 ]
  [ ! -e delays ]
}
