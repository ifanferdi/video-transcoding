#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
command -v ffmpeg >/dev/null || { echo 'ffmpeg is required' >&2; exit 1; }
media_dir=$(mktemp -d "${TMPDIR:-/tmp}/video-fixture.XXXXXX")
fixture_pid=
cleanup() { if [ -n "$fixture_pid" ]; then kill "$fixture_pid" 2>/dev/null || :; wait "$fixture_pid" 2>/dev/null || :; fi; rm -rf "$media_dir"; }
trap cleanup EXIT HUP INT TERM
if ffmpeg -hide_banner -encoders 2>/dev/null | grep -q libx264; then encoder=libx264
elif ffmpeg -hide_banner -encoders 2>/dev/null | grep -q h264_videotoolbox; then encoder=h264_videotoolbox
else echo 'An H.264 encoder (libx264 or h264_videotoolbox) is required' >&2; exit 1; fi
ffmpeg -hide_banner -loglevel error -f lavfi -i 'testsrc2=size=640x360:rate=24' -f lavfi -i 'sine=frequency=440:sample_rate=48000' -t 12 -c:v "$encoder" -pix_fmt yuv420p -g 48 -c:a aac -hls_time 2 -hls_list_size 0 -hls_segment_filename "$media_dir/segment%d.ts" "$media_dir/stream.m3u8"
ffmpeg -hide_banner -loglevel error -f lavfi -i 'testsrc2=size=640x360:rate=1' -frames:v 1 -update 1 "$media_dir/thumbnail.jpg"
printf '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=640x360\nstream.m3u8\n' > "$media_dir/master.m3u8"
export FIXTURE_MEDIA_DIR="$media_dir"
export FIXTURE_PORT="${FIXTURE_PORT:-18100}"
export NEXT_PUBLIC_API_URL="http://127.0.0.1:$FIXTURE_PORT"
export OPERATOR_SESSION_REDIS_REST_URL="$NEXT_PUBLIC_API_URL/redis"
export OPERATOR_SESSION_REDIS_REST_TOKEN=fixture-redis-token
export OPERATOR_TOKEN=fixture-operator-token
export UPLOAD_SECRET=fixture-key
export UPLOAD_KEY_TTL=3600
bun tests/browser-fixture/server.js &
fixture_pid=$!
printf 'Fixture app: http://127.0.0.1:%s (operator key: fixture-key)\n' "${FIXTURE_APP_PORT:-13000}"
bunx next dev --hostname 127.0.0.1 --port "${FIXTURE_APP_PORT:-13000}"
