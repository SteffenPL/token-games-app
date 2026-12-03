#!/usr/bin/env bash
set -eo pipefail
cd -- "$(dirname -- "$0")"
ready() { command -v npm >/dev/null && node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; }
if [[ "$(uname -s)" == Linux ]]; then
  packages=()
  atomic=libatomic1
  if command -v apt-get >/dev/null; then manager=apt
  elif command -v dnf >/dev/null; then manager=dnf; atomic=libatomic
  elif command -v pacman >/dev/null; then manager=pacman; atomic=gcc-libs
  elif command -v zypper >/dev/null; then manager=zypper
  else manager=manual
  fi
  command -v git >/dev/null || packages+=(git)
  command -v curl >/dev/null || packages+=(curl ca-certificates)
  if ! ready && ! /sbin/ldconfig -p 2>/dev/null | grep 'libatomic.so.1' >/dev/null; then packages+=("$atomic"); fi
  if (( ${#packages[@]} )); then
    elevate=()
    if [[ $EUID -ne 0 ]]; then elevate=(sudo); fi
    case "$manager" in
      apt) "${elevate[@]}" apt-get update; "${elevate[@]}" apt-get install -y "${packages[@]}" ;;
      dnf) "${elevate[@]}" dnf install -y "${packages[@]}" ;;
      pacman) "${elevate[@]}" pacman -S --needed --noconfirm "${packages[@]}" ;;
      zypper) "${elevate[@]}" zypper --non-interactive install "${packages[@]}" ;;
      manual) echo "Install ${packages[*]} with your package manager and rerun." >&2; exit 1 ;;
    esac
  fi
elif ! git --version >/dev/null 2>&1; then
  if command -v brew >/dev/null; then brew install git
  else
    xcode-select --install
    echo 'Finish installing Command Line Tools, then run bash start.sh again.'
    exit 1
  fi
fi
if ! ready; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [[ ! -s "$NVM_DIR/nvm.sh" ]]; then
    curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.41.0/install.sh | bash
  fi
  . "$NVM_DIR/nvm.sh"
  if ! ready; then nvm install --lts; fi
fi
node bootstrap.js
exec npm run start
