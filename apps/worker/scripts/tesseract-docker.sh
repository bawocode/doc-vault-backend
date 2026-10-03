#!/usr/bin/env sh
# Local-dev stand-in for a native `tesseract` (no Intel Homebrew bottle): runs it in Docker.
# Usage matches the CLI: tesseract-docker.sh <image> stdout [options...]. Set TESSERACT_CMD to this path.
set -eu
image="$1"; shift
dir=$(cd "$(dirname "$image")" && pwd)
exec docker run --rm --network none -v "$dir:/w:ro" --entrypoint tesseract \
  "${TESSERACT_IMAGE:-jitesoft/tesseract-ocr:5-5.5.2}" "/w/$(basename "$image")" "$@"
