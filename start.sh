#!/usr/bin/env bash
set -eo pipefail
cd -- "$(dirname -- "$0")"
ready() { command -v npm >/dev/null && node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; }
if ! ready; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [[ ! -s "$NVM_DIR/nvm.sh" ]]; then
    curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.41.0/install.sh | bash
  fi
  . "$NVM_DIR/nvm.sh"
  if ! ready; then nvm install --lts; fi
fi
if ! git --version >/dev/null 2>&1; then
  if command -v brew >/dev/null; then brew install git
  elif [[ "$(uname -s)" == Darwin ]]; then
    xcode-select --install
    echo 'Finish installing Command Line Tools, then run bash start.sh again.'
    exit 1
  else
    elevate=()
    if [[ $EUID -ne 0 ]]; then elevate=(sudo); fi
    if command -v apt-get >/dev/null; then "${elevate[@]}" apt-get update && "${elevate[@]}" apt-get install -y git
    elif command -v dnf >/dev/null; then "${elevate[@]}" dnf install -y git
    elif command -v pacman >/dev/null; then "${elevate[@]}" pacman -S --needed --noconfirm git
    elif command -v zypper >/dev/null; then "${elevate[@]}" zypper --non-interactive install git
    else echo 'Install Git with your package manager and rerun this script.' >&2; exit 1
    fi
  fi
fi
node bootstrap.js
exec npm run start
