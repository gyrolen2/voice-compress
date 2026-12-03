#!/usr/bin/env bash
#
# Build libcodec2 to WebAssembly and link it into web/vendor/.
#
# Usage:  ./build.sh [--clean]
#
# Override locations with environment variables:
#   EMSDK=/path/to/emsdk       Emscripten SDK
#   CODEC2_SRC=/path/to/codec2 codec2 source tree (cloned if unset and not found)
#   CODEC2_REF=<sha|tag>       which codec2 commit to clone (default: pinned below)
#
set -euo pipefail

# Pinned so a build today and a build next year produce the same codec. Only
# applies to the clone this script manages; an existing tree is used as it is.
CODEC2_REF="${CODEC2_REF:-310777b1c6f1af0bc7c72f5b32f80f6fd9136962}"
CODEC2_URL="https://github.com/drowe67/codec2.git"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD="$HERE/build/wasm"
VENDOR="$HERE/web/vendor"

if [ "${1:-}" = "--clean" ]; then
    echo "removing $HERE/build and $VENDOR"
    rm -rf "$HERE/build" "$VENDOR"
    exit 0
fi

# --- Emscripten ------------------------------------------------------------
if ! command -v emcc >/dev/null 2>&1; then
    for candidate in "${EMSDK:-}" "$HERE/../emsdk" "$HOME/emsdk" "/usr/local/emsdk"; do
        if [ -n "$candidate" ] && [ -f "$candidate/emsdk_env.sh" ]; then
            # shellcheck disable=SC1091
            source "$candidate/emsdk_env.sh" >/dev/null 2>&1
            break
        fi
    done
fi
if ! command -v emcc >/dev/null 2>&1; then
    echo "error: emcc not found. Install the Emscripten SDK:" >&2
    echo "  git clone https://github.com/emscripten-core/emsdk.git" >&2
    echo "  cd emsdk && ./emsdk install latest && ./emsdk activate latest" >&2
    echo "then re-run with EMSDK=/path/to/emsdk ./build.sh" >&2
    exit 1
fi
echo "==> emcc:   $(command -v emcc) ($(emcc -dumpversion))"

# --- codec2 source ---------------------------------------------------------
if [ -z "${CODEC2_SRC:-}" ]; then
    if [ -f "$HERE/../codec2/src/codec2.h" ]; then
        CODEC2_SRC="$(cd "$HERE/../codec2" && pwd)"
        PINNED=no
    else
        CODEC2_SRC="$HERE/third_party/codec2"
        PINNED=yes
        # Fetch just the pinned commit. Works for a tag or a sha, and keeps the
        # checkout to one commit instead of the whole history.
        if [ ! -d "$CODEC2_SRC/.git" ]; then
            echo "==> fetching codec2 $CODEC2_REF into $CODEC2_SRC"
            rm -rf "$CODEC2_SRC"
            git init --quiet "$CODEC2_SRC"
            git -C "$CODEC2_SRC" remote add origin "$CODEC2_URL"
        fi
        if [ "$(git -C "$CODEC2_SRC" rev-parse --verify --quiet HEAD || true)" != "$CODEC2_REF" ]; then
            git -C "$CODEC2_SRC" fetch --quiet --depth 1 origin "$CODEC2_REF"
            git -C "$CODEC2_SRC" checkout --quiet --detach FETCH_HEAD
        fi
    fi
else
    PINNED=no
fi
[ -f "$CODEC2_SRC/src/codec2.h" ] || { echo "error: no codec2 source at $CODEC2_SRC" >&2; exit 1; }
CODEC2_AT="$(git -C "$CODEC2_SRC" rev-parse --short HEAD 2>/dev/null || echo 'not a git checkout')"
if [ "$PINNED" = yes ]; then
    echo "==> codec2: $CODEC2_SRC @ $CODEC2_AT (pinned)"
else
    echo "==> codec2: $CODEC2_SRC @ $CODEC2_AT (existing tree, pin not applied)"
fi

# --- configure -------------------------------------------------------------
# emcmake puts the Emscripten toolchain file into the CMake cache, which flips
# codec2's CMAKE_CROSSCOMPILING branch on. That branch builds a *native* helper
# (generate_codebook) through ExternalProject to generate codebook .c files.
mkdir -p "$BUILD"
(cd "$BUILD" && emcmake cmake "$CODEC2_SRC" \
    -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_SHARED_LIBS=OFF \
    -DUNITTEST=OFF)

# --- compile ---------------------------------------------------------------
# NOTE: plain `make`, *not* `emmake make`. emmake exports CC=emcc into the
# environment, which the nested ExternalProject inherits -- it would then try to
# build the native generate_codebook helper with emcc and link it with wasm-ld,
# which fails. The outer build still targets wasm because the toolchain comes
# from the CMake cache, not from the environment.
JOBS="$( (command -v nproc >/dev/null && nproc) || sysctl -n hw.ncpu 2>/dev/null || echo 4)"
(cd "$BUILD" && make codec2 -j"$JOBS")

# --- link the wasm module --------------------------------------------------
mkdir -p "$VENDOR"
echo "==> linking $VENDOR/codec2.js"
emcc "$BUILD/src/libcodec2.a" \
    -I"$CODEC2_SRC/src" \
    -o "$VENDOR/codec2.js" \
    -O3 \
    -sMODULARIZE=1 \
    -sEXPORT_ES6=1 \
    -sEXPORT_NAME=createCodec2 \
    -sALLOW_MEMORY_GROWTH=1 \
    -sENVIRONMENT=web,worker,node \
    -sEXPORTED_RUNTIME_METHODS=HEAP16,HEAPU8 \
    -sEXPORTED_FUNCTIONS=_codec2_create,_codec2_destroy,_codec2_encode,_codec2_decode,_codec2_samples_per_frame,_codec2_bits_per_frame,_malloc,_free

# --- sample audio ----------------------------------------------------------
# hts1a.raw ships with codec2: 8 kHz, mono, signed 16-bit little-endian.
cp "$CODEC2_SRC/raw/hts1a.raw" "$VENDOR/hts1a.raw"

echo
echo "built:"
for f in "$VENDOR/codec2.js" "$VENDOR/codec2.wasm" "$VENDOR/hts1a.raw"; do
    printf '  %-28s %8s bytes\n' "web/vendor/$(basename "$f")" "$(wc -c < "$f" | tr -d ' ')"
done
echo
echo "now run:  node serve.mjs     then open http://localhost:8080"
