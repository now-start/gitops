#!/bin/sh
# Run in a disposable checkout of ws-scrcpy-web v0.5.13. No image push or server access.
set -eu
here=$(CDPATH='' cd "$(dirname "$0")" && pwd)
test "$(git rev-parse HEAD)" = e5eb76e10194aa6396a6b250169e3bad283a9abc
test -z "$(git status --porcelain)"
git apply --check "$here/first-frame.patch"
git apply "$here/first-frame.patch"
npm ci --ignore-scripts --no-audit --no-fund --maxsockets=2
node_modules/.bin/tsc --noEmit

# These protocol tests need no terminal binary. Keep the isolated data roots
# from the upstream test setup and skip its unrelated node-pty download.
cat > media-tests.mjs <<'JS'
export default {
    define: { __PATHNAME__: '""' },
    test: { setupFiles: ['./vitest.setup.ts'], testTimeout: 20000, hookTimeout: 20000 },
};
JS
node_modules/.bin/vitest run --config media-tests.mjs --no-file-parallelism --maxWorkers=1 \
    scrcpyConnectionClose scrcpyConnectionStartRelease scrcpyTunnelSockets frameReader \
    streamCongestion streamDiagnostics scrcpyOptionsFromQuery scrcpyCodecOptions \
    scrcpyOptions.test liveStreams scrcpyServerAsset streamUrlParams webCodecsPlayer \
    scrcpyDemuxer scrcpyEncoderList scrcpyServerVersion

# Build only the upstream server target. Check the output and all lazy chunks.
node -r tsx/cjs <<'JS'
const webpack = require('webpack');
const { backend } = require('./webpack/ws-scrcpy-web.common.ts');
webpack({ ...backend(), mode: 'production', parallelism: 2 }, (error, stats) => {
    if (error) throw error;
    if (stats.hasErrors()) throw new Error(stats.toString({ all: false, errors: true }));
});
JS
sha256sum -c "$here/server.sha256"
test "$(wc -c < dist/index.js)" -lt 512000
