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
  command -v curl >/dev/null || packages+=(curl ca-certificates)
  if ! ready && ! /sbin/ldconfig -p 2>/dev/null | grep 'libatomic.so.1' >/dev/null; then packages+=("$atomic"); fi
  install_packages() {
    local elevate=()
    if [[ $EUID -ne 0 ]]; then elevate=(sudo); fi
    case "$manager" in
      apt) "${elevate[@]}" apt-get update && "${elevate[@]}" apt-get install -y "$@" ;;
      dnf) "${elevate[@]}" dnf install -y "$@" ;;
      pacman) "${elevate[@]}" pacman -S --needed --noconfirm "$@" ;;
      zypper) "${elevate[@]}" zypper --non-interactive install "$@" ;;
      manual) echo "Install $* with your package manager." >&2; return 1 ;;
    esac
  }
  if (( ${#packages[@]} )); then install_packages "${packages[@]}"; fi
  if ! command -v git >/dev/null; then
    install_packages git || echo 'Continuing without Git. Project exports need Git.' >&2
  fi
elif ! git --version >/dev/null 2>&1; then
  if command -v brew >/dev/null; then brew install git || echo 'Project exports need Git.' >&2
  else xcode-select --install || true; echo 'Finish installing Command Line Tools to enable project exports.'
  fi
fi
if ! ready; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [[ ! -s "$NVM_DIR/nvm.sh" ]]; then
    curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.41.0/install.sh | METHOD=script bash
  fi
  . "$NVM_DIR/nvm.sh"
  if ! ready; then nvm install --lts; fi
fi
node install-cli.js
node bootstrap.js
exec npm run start
