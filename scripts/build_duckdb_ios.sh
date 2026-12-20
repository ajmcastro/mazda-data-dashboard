#!/bin/bash
# Builds the released DuckDB as ios/CarEngine/Frameworks/DuckDB.xcframework (iPhone/iPad and the simulator), once.
#
# Why not the duckdb-swift package: it publishes only development versions, and Swift packages compile it without
# NDEBUG, so its internal assertions stay on (and its newest version does not compile at all). See PLAN.md M86.
# Needs Xcode, git and uv (CMake and Ninja run through uvx, nothing is installed).
set -euo pipefail

VERSION=v2.0.0 # keep it equal to the DuckDB of backend/uv.lock, then run make ios-test
COMMIT=d54cbbe3df17e8e5ce68312f483b4155836112aa
TARGET_IOS=27.0

root="$(cd "$(dirname "$0")/.." && pwd)"
work="$root/ios/.build/duckdb"
source="$work/source-$VERSION"
out="$root/ios/CarEngine/Frameworks/DuckDB.xcframework"
run() { uvx --quiet --from cmake --with ninja "$@"; }

mkdir -p "$work" "$(dirname "$out")"
if [ ! -d "$source/.git" ]; then
  rm -rf "$source"
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$VERSION" https://github.com/duckdb/duckdb "$source"
fi
[ "$(git -C "$source" rev-parse HEAD)" = "$COMMIT" ] || { echo "$VERSION is not commit $COMMIT"; exit 1; }

# icu: time zones, parquet: the pack's tables. Both are inside the app (Database.swift registers them), and DuckDB's
# HTTP client and extension downloader are left out: the app makes no network request.
slice() { # <sdk> <platform name>
  local build="$work/$VERSION-$1"
  rm -rf "$build" # the archives found below must all come from these options
  run cmake -S "$source" -B "$build" -G Ninja \
    -DCMAKE_SYSTEM_NAME=iOS -DCMAKE_OSX_SYSROOT="$1" -DCMAKE_OSX_ARCHITECTURES=arm64 \
    -DCMAKE_OSX_DEPLOYMENT_TARGET="$TARGET_IOS" -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_EXTENSIONS="core_functions;icu;parquet" -DEXTENSION_STATIC_BUILD=1 \
    -DENABLE_BUILTIN_HTTPLIB=0 -DENABLE_EXTENSION_LOAD=0 \
    -DBUILD_SHELL=0 -DBUILD_UNITTESTS=0 -DENABLE_SANITIZER=0 -DENABLE_UBSAN=0 \
    -DDUCKDB_EXPLICIT_PLATFORM="$2" -DOVERRIDE_GIT_DESCRIBE="$VERSION-0-g${COMMIT:0:10}" >"$build.log" 2>&1 ||
    { tail -30 "$build.log"; exit 1; }
  run cmake --build "$build" >>"$build.log" 2>&1 || { grep -E "error|FAILED" "$build.log" | head -20; exit 1; }
  # one archive with DuckDB, its extensions and the libraries it carries (json is always built, and not needed)
  find "$build" -name '*.a' ! -name 'libduckdb_bundle.a' ! -name 'libjson_*' ! -name 'libduckdb_cpp_api*' -print0 |
    xargs -0 xcrun libtool -static -no_warning_for_no_symbols -o "$build/libduckdb_bundle.a" 2>/dev/null
}
slice iphoneos ios_arm64
slice iphonesimulator ios_arm64_simulator

headers="$work/headers"
rm -rf "$headers" "$out"
mkdir -p "$headers"
cp "$source/src/include/duckdb.h" "$source/src/include/duckdb_static_extension.h" "$headers/"
cat >"$headers/duckdb_linked.h" <<'H'
// The extensions inside this build; hand each to duckdb_register_static_extension before opening a database.
#pragma once
#include "duckdb_static_extension.h"
int32_t duckdb_extension_core_functions_describe(duckdb_extension_descriptor *descriptor);
int32_t duckdb_extension_icu_describe(duckdb_extension_descriptor *descriptor);
int32_t duckdb_extension_parquet_describe(duckdb_extension_descriptor *descriptor);
H
cat >"$headers/module.modulemap" <<'M'
module CDuckDB {
  header "duckdb.h"
  header "duckdb_linked.h"
  link "c++"
  export *
}
M
xcodebuild -create-xcframework \
  -library "$work/$VERSION-iphoneos/libduckdb_bundle.a" -headers "$headers" \
  -library "$work/$VERSION-iphonesimulator/libduckdb_bundle.a" -headers "$headers" \
  -output "$out" >/dev/null
echo "$out: DuckDB $VERSION ($(du -sh "$out" | cut -f1))"
