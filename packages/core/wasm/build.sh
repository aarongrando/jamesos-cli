#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Build dist/session-codec.wasm and dist/project-codec.wasm from the firmware's own codecs. The built files
# are kept in the repo, so building the JavaScript needs no compiler. Needs LLVM with the wasm32 target and
# wasm-ld:
#   FIRMWARE=/path/to/firmware/tree sh wasm/build.sh
# On macOS with Homebrew: llvm@22 and lld@22 (keg-only; found below).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
: "${FIRMWARE:?set FIRMWARE to the firmware tree (the folder that holds firmware/src)}"
CLANG=${CLANG:-$( [ -x /usr/local/opt/llvm@22/bin/clang ] && echo /usr/local/opt/llvm@22/bin/clang || echo clang )}
WASM_LD=${WASM_LD:-$( [ -x /usr/local/opt/lld@22/bin/wasm-ld ] && echo /usr/local/opt/lld@22/bin/wasm-ld || echo wasm-ld )}
out="$here/../dist"
obj=$(mktemp -d)
trap 'rm -rf "$obj"' EXIT
mkdir -p "$out"
src="$FIRMWARE/firmware/src"
cc() { # cc OUTPUT SOURCE
  "$CLANG" --target=wasm32 -std=c11 -Oz -ffreestanding -nostdlib -fno-builtin -w \
    -DBR_ENABLE_PLAITS=1 -DBR_PATTERN_BANK=1 -DBR_PATTERN_SONG=1 \
    -DFM1_PATTERN_TARGET=1 -DFM1_PATTERN_PROJECT_TARGET=1 \
    -I"$here/include" -I"$src" -c "$2" -o "$1"
}
link() { # link NAME OBJECTS...
  name=$1; shift
  "$WASM_LD" --no-entry --strip-all --gc-sections -z stack-size=131072 "$@" -o "$out/$name.wasm"
}
cc "$obj/libc.o" "$here/libc.c"

cc "$obj/session.o" "$here/session_codec.c"
link session-codec "$obj/session.o" "$obj/libc.o"

project=""
for f in pattern_compressed_project pattern_project pattern_storage_codec pattern_bank pattern_song; do
  cc "$obj/$f.o" "$src/$f.c"
  project="$project $obj/$f.o"
done
cc "$obj/project.o" "$here/project_codec.c"
# shellcheck disable=SC2086
link project-codec "$obj/project.o" $project "$obj/libc.o"

commit=$(git -C "$FIRMWARE" rev-parse --short HEAD 2>/dev/null || echo unknown)
printf '{"firmware_commit": "%s", "sources": "firmware/src: instrument_session_v17.h, pattern_compressed_project.c, pattern_project.c, pattern_storage_codec.c, pattern_bank.c, pattern_song.c"}\n' "$commit" > "$out/codecs.json"
rm -f "$out/session-codec.json"
cp "$here/../../../registry/session-schema.draft.json" "$out/session-schema.json"
ls -l "$out"/*.wasm
