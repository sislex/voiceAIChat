#!/bin/sh
set -eu

demuxers=$(ffmpeg -hide_banner -demuxers)
for format in mov matroska; do
  if ! printf '%s\n' "$demuxers" | grep -Eq "^[[:space:]]*D[[:space:]]+([^,[:space:]]+,)*$format(,|[[:space:]])"; then
    echo "Core requires the ffmpeg $format demuxer" >&2
    exit 1
  fi
done
