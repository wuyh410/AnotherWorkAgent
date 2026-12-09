#!/usr/bin/env sh
set -eu

SOURCE="${AWA_INSTALL_SOURCE:-}"
DATA_DIR="${AWA_DATA_DIR:-$HOME/.another-work-agent}"
NODE_VERSION="v22.15.0"
NODE_MIRROR="${AWA_NODE_MIRROR:-https://nodejs.org/dist}"
NODE_ARCHIVE="${AWA_NODE_ARCHIVE:-}"
RUN_SETUP=1
AUTO_YES=0

while [ $# -gt 0 ]; do
  case "$1" in
    --source)
      shift
      SOURCE="${1:-}"
      ;;
    --data-dir)
      shift
      DATA_DIR="${1:-}"
      ;;
    --node-mirror)
      shift
      NODE_MIRROR="${1:-}"
      ;;
    --node-archive)
      shift
      NODE_ARCHIVE="${1:-}"
      ;;
    --no-setup|--no-ui)
      RUN_SETUP=0
      ;;
    -y|--yes)
      AUTO_YES=1
      ;;
    -h|--help)
      echo "Usage: install.sh [--source <dir|archive|url>] [--data-dir <dir>] [--node-mirror <url>] [--node-archive <file>] [--yes] [--no-setup]"
      exit 0
      ;;
    *)
      echo "[AnotherWorkAgent] Unknown option: $1" >&2
      exit 1
      ;;
  esac
  shift
done

APP_DIR="$DATA_DIR/app"
RUNTIME_DIR="$DATA_DIR/runtime"

download_file() {
  url="$1"
  dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$dest"
  elif command -v wget >/dev/null 2>&1; then
    wget -q "$url" -O "$dest"
  else
    echo "[AnotherWorkAgent] Neither curl nor wget is available for downloading: $url" >&2
    exit 1
  fi
}

sha256_file() {
  file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    echo "[AnotherWorkAgent] Neither sha256sum nor shasum is available to verify download." >&2
    exit 1
  fi
}

is_node_valid() {
  bin="$1"
  if [ -z "$bin" ] || [ ! -x "$bin" ]; then
    return 1
  fi
  major=$("$bin" -p "parseInt(process.versions.node.split('.')[0], 10)" 2>/dev/null || echo 0)
  [ "$major" -ge 20 ] 2>/dev/null
}

resolve_or_bootstrap_node() {
  # 1. Reuse system node >= 20
  if command -v node >/dev/null 2>&1; then
    sys_node=$(command -v node)
    if is_node_valid "$sys_node"; then
      echo "[AnotherWorkAgent] Using system Node.js: $sys_node" >&2
      printf '%s' "$sys_node"
      return 0
    fi
  fi

  os_raw=$(uname -s)
  arch_raw=$(uname -m)
  case "$os_raw" in
    Linux) os_name="linux" ;;
    Darwin) os_name="darwin" ;;
    *)
      echo "[AnotherWorkAgent] Unsupported OS for portable Node bootstrap: $os_raw" >&2
      exit 1
      ;;
  esac
  case "$arch_raw" in
    x86_64|amd64) arch_name="x64" ;;
    aarch64|arm64) arch_name="arm64" ;;
    *)
      echo "[AnotherWorkAgent] Unsupported CPU arch for portable Node bootstrap: $arch_raw" >&2
      exit 1
      ;;
  esac

  dist_name="node-${NODE_VERSION}-${os_name}-${arch_name}"
  portable_dir="$RUNTIME_DIR/$dist_name"
  portable_node="$portable_dir/bin/node"

  # 2. Reuse existing portable Node in ~/.another-work-agent/runtime
  if is_node_valid "$portable_node"; then
    echo "[AnotherWorkAgent] Using portable Node.js: $portable_node" >&2
    printf '%s' "$portable_node"
    return 0
  fi

  # 3. Download & SHA-256 verify Node 22 LTS portable tarball (never touches system PATH)
  mkdir -p "$RUNTIME_DIR"
  tmp_node=$(mktemp -d)
  tar_name="${dist_name}.tar.gz"
  tar_path="$tmp_node/$tar_name"

  if [ -n "$NODE_ARCHIVE" ]; then
    if [ ! -f "$NODE_ARCHIVE" ]; then
      rm -rf "$tmp_node"
      echo "[AnotherWorkAgent] Offline Node archive not found: $NODE_ARCHIVE" >&2
      exit 1
    fi
    echo "[AnotherWorkAgent] Extracting offline portable Node archive: $NODE_ARCHIVE" >&2
    cp "$NODE_ARCHIVE" "$tar_path"
  else
    mirror_base="${NODE_MIRROR%/}"
    tar_url="$mirror_base/$NODE_VERSION/$tar_name"
    shasums_url="$mirror_base/$NODE_VERSION/SHASUMS256.txt"
    shasums_path="$tmp_node/SHASUMS256.txt"

    echo "[AnotherWorkAgent] No global Node >= 20 found. Bootstrapping portable Node $NODE_VERSION ($os_name-$arch_name)..." >&2
    echo "  Mirror: $tar_url" >&2
    download_file "$tar_url" "$tar_path"
    download_file "$shasums_url" "$shasums_path"

    expected_hash=$(awk -v f="$tar_name" '$2 == f {print $1; exit}' "$shasums_path")
    if [ -z "$expected_hash" ]; then
      rm -rf "$tmp_node"
      echo "[AnotherWorkAgent] Could not find SHA-256 entry for $tar_name in SHASUMS256.txt" >&2
      exit 1
    fi
    actual_hash=$(sha256_file "$tar_path")
    if [ "$actual_hash" != "$expected_hash" ]; then
      rm -rf "$tmp_node"
      echo "[AnotherWorkAgent] SHA-256 verification failed for $tar_name (expected $expected_hash, got $actual_hash)" >&2
      exit 1
    fi
    echo "[AnotherWorkAgent] SHA-256 verified." >&2
  fi

  rm -rf "$portable_dir"
  tar -xzf "$tar_path" -C "$RUNTIME_DIR"
  rm -rf "$tmp_node"

  if ! is_node_valid "$portable_node"; then
    echo "[AnotherWorkAgent] Portable Node extracted but binary is invalid: $portable_node" >&2
    exit 1
  fi
  printf '%s' "$portable_node"
}

find_bundle_dir() {
  base="$1"
  if [ -f "$base/awa.mjs" ] && [ -d "$base/plugins" ]; then
    printf '%s|%s' "$base/awa.mjs" "$base/plugins"
    return 0
  fi
  if [ -f "$base/dist/awa.mjs" ] && [ -d "$base/plugins" ]; then
    printf '%s|%s' "$base/dist/awa.mjs" "$base/plugins"
    return 0
  fi
  if [ -f "$base/runtime/awa.mjs" ] && [ -d "$base/runtime/plugins" ]; then
    printf '%s|%s' "$base/runtime/awa.mjs" "$base/runtime/plugins"
    return 0
  fi
  for sub in "$base"/*; do
    if [ -d "$sub" ]; then
      if [ -f "$sub/awa.mjs" ] && [ -d "$sub/plugins" ]; then
        printf '%s|%s' "$sub/awa.mjs" "$sub/plugins"
        return 0
      fi
      if [ -f "$sub/dist/awa.mjs" ] && [ -d "$sub/plugins" ]; then
        printf '%s|%s' "$sub/dist/awa.mjs" "$sub/plugins"
        return 0
      fi
    fi
  done
  return 1
}

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd || pwd)
if [ -z "$SOURCE" ]; then
  SOURCE=$(dirname "$SCRIPT_DIR")
fi

TMP_SRC=""
cleanup() {
  if [ -n "$TMP_SRC" ] && [ -d "$TMP_SRC" ]; then
    rm -rf "$TMP_SRC"
  fi
}
trap cleanup EXIT

BUNDLE_PAIR=""
case "$SOURCE" in
  http://*|https://*)
    TMP_SRC=$(mktemp -d)
    dl_file="$TMP_SRC/bundle"
    extract_dir="$TMP_SRC/extracted"
    mkdir -p "$extract_dir"
    echo "[AnotherWorkAgent] Downloading portable bundle from: $SOURCE"
    download_file "$SOURCE" "$dl_file"
    case "$SOURCE" in
      *.zip) unzip -q "$dl_file" -d "$extract_dir" ;;
      *) tar -xzf "$dl_file" -C "$extract_dir" ;;
    esac
    BUNDLE_PAIR=$(find_bundle_dir "$extract_dir" || true)
    ;;
  *)
    if [ -f "$SOURCE" ]; then
      TMP_SRC=$(mktemp -d)
      case "$SOURCE" in
        *.zip) unzip -q "$SOURCE" -d "$TMP_SRC" ;;
        *) tar -xzf "$SOURCE" -C "$TMP_SRC" ;;
      esac
      BUNDLE_PAIR=$(find_bundle_dir "$TMP_SRC" || true)
    elif [ -d "$SOURCE" ]; then
      BUNDLE_PAIR=$(find_bundle_dir "$SOURCE" || true)
    else
      echo "[AnotherWorkAgent] Install source not found: $SOURCE" >&2
      exit 1
    fi
    ;;
esac

if [ -z "$BUNDLE_PAIR" ]; then
  echo "[AnotherWorkAgent] Could not locate awa.mjs and plugins/ in: $SOURCE" >&2
  exit 1
fi

SRC_BUNDLE="${BUNDLE_PAIR%%|*}"
SRC_PLUGINS="${BUNDLE_PAIR#*|}"

NODE_BIN=$(resolve_or_bootstrap_node)

mkdir -p "$APP_DIR"
cp "$SRC_BUNDLE" "$APP_DIR/awa.mjs"
chmod +x "$APP_DIR/awa.mjs"
rm -rf "$APP_DIR/plugins"
cp -R "$SRC_PLUGINS" "$APP_DIR/plugins"

DEPLOYED_CLI="$APP_DIR/awa.mjs"
"$NODE_BIN" "$DEPLOYED_CLI" sync --data-dir "$DATA_DIR"
VER=$("$NODE_BIN" "$DEPLOYED_CLI" --version)
echo "[AnotherWorkAgent] Deployed standalone bundle v$VER to $APP_DIR (zero npm, PATH untouched)."

if [ "$RUN_SETUP" -eq 1 ]; then
  if [ "$AUTO_YES" -eq 1 ]; then
    exec "$NODE_BIN" "$DEPLOYED_CLI" setup --yes --data-dir "$DATA_DIR"
  elif [ -t 0 ] && [ -t 1 ]; then
    exec "$NODE_BIN" "$DEPLOYED_CLI" setup --data-dir "$DATA_DIR"
  elif [ -r /dev/tty ] && [ -w /dev/tty ]; then
    exec "$NODE_BIN" "$DEPLOYED_CLI" setup --data-dir "$DATA_DIR" </dev/tty >/dev/tty
  else
    exec "$NODE_BIN" "$DEPLOYED_CLI" setup --yes --data-dir "$DATA_DIR"
  fi
fi
