#!/bin/sh
# Copies the Movies app from an idrive7-apps checkout into this folder: the app, the part of the MGU App Kit its
# build reads, the sound service and the sources of the native programs. BMW's oap-sdk is never copied.
#
#   sh movies/update.sh [path to idrive7-apps]     (default: ~/idrive7-apps)
#
# Then raise "version" in apps/movies/app.json there (the Store only offers a new version), run this, commit and push.
set -eu
to=$(cd "$(dirname "$0")" && pwd)
from=${1:-$HOME/idrive7-apps}
[ -f "$from/apps/movies/app.json" ] || { echo "no Movies app in $from" >&2; exit 1; }

for d in apps/movies kit/movies-audio kit/runtime kit/platform kit/tools/oapgen; do
    mkdir -p "$to/$d"
    rsync -a --delete --exclude .DS_Store --exclude __pycache__ "$from/$d/" "$to/$d/"
done
for f in LICENSE kit/tools/build.py kit/tools/pack_data.py kit/tools/localize.py kit/tools/locale-revisions.json \
    kit/tools/test_movies_speakers.js kit/tools/test_movies_player.js kit/tools/bake_fonts.py third_party/ffmpeg/build.sh \
    third_party/ffmpeg/mgu-pcm.c; do
    mkdir -p "$to/$(dirname "$f")"
    cp -p "$from/$f" "$to/$f"
done
sed -n 's/^  "version": "\(.*\)",$/Movies \1 copied/p' "$to/apps/movies/app.json"
