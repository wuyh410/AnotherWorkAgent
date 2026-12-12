#!/usr/bin/env sh
set -eu

SOURCE="${AWA_INSTALL_SOURCE:-}"
DATA_DIR="${AWA_DATA_DIR:-$HOME/.another-work-agent}"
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
    --no-setup)
      RUN_SETUP=0
      ;;
    -y|--yes)
      AUTO_YES=1
      ;;
    -h|--help)
      echo "Usage: install.sh [--source <dir|archive|url>] [--data-dir <dir>] [--yes] [--no-setup]"
      exit 0
      ;;
    *)
      echo "[AnotherWorkAgent] Unknown option: $1" >&2
      exit 1
      ;;
  esac
  shift
done

if ! command -v node >/dev/null 2>&1; then
  echo "[AnotherWorkAgent] Node.js (>= 20) is required but not installed." >&2
  echo "Please install Node.js LTS first, for example:" >&2
  echo "  Ubuntu/Debian: curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash - && sudo apt-get install -y nodejs" >&2
  echo "  Fedora/RHEL  : sudo dnf install -y nodejs" >&2
  echo "  nvm          : nvm install 20 && nvm use 20" >&2
  exit 1
fi

NODE_BIN=$(command -v node)
NODE_MAJOR=$("$NODE_BIN" -p "parseInt(process.versions.node.split('.')[0], 10)" 2>/dev/null || echo 0)
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "[AnotherWorkAgent] Node.js >= 20 is required (found $("$NODE_BIN" -v)). Please upgrade Node.js first." >&2
  exit 1
fi

APP_DIR="$DATA_DIR/app"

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
  if [ -f "$SCRIPT_DIR/awa.mjs" ]; then
    SOURCE="$SCRIPT_DIR"
  else
    SOURCE=$(dirname "$SCRIPT_DIR")
  fi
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

# Only v0.6.0 supports authenticated shutdown. Never signal a PID from disk.
if [ -f "$DATA_DIR/ui-daemon.json" ]; then
  if [ ! -f "$APP_DIR/awa.mjs" ] || [ "$("$NODE_BIN" "$APP_DIR/awa.mjs" --version)" != "0.6.0" ]; then
    echo "Cannot verify the legacy monitor. Close it and check its state before upgrading." >&2
    exit 1
  fi
  if ! "$NODE_BIN" "$APP_DIR/awa.mjs" stop --json --data-dir "$DATA_DIR" || [ -f "$DATA_DIR/ui-daemon.json" ]; then
    echo "Legacy monitor shutdown failed. Runtime left intact." >&2
    exit 1
  fi
fi

mkdir -p "$APP_DIR"
cp "$SRC_BUNDLE" "$APP_DIR/awa.mjs"
chmod +x "$APP_DIR/awa.mjs"
rm -rf "$APP_DIR/plugins"
cp -R "$SRC_PLUGINS" "$APP_DIR/plugins"

DEPLOYED_CLI="$APP_DIR/awa.mjs"
"$NODE_BIN" "$DEPLOYED_CLI" sync --data-dir "$DATA_DIR"
VER=$("$NODE_BIN" "$DEPLOYED_CLI" --version)
echo "[AnotherWorkAgent] Deployed standalone bundle v$VER to $APP_DIR (zero npm, PATH untouched)."

cleanup
trap - EXIT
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
