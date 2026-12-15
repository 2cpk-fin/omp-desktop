#!/bin/sh
# Installs OMP Desktop on macOS or Linux, and omp itself when it is missing.
#   curl -fsSL https://raw.githubusercontent.com/2cpk-fin/omp-desktop/main/install.sh | sh
# Environment:
#   OMP_DESKTOP_DIR  where the macOS app or the AppImage goes (default /Applications, ~/.local/bin)
set -eu

REPO="2cpk-fin/omp-desktop"
# The omp release this app was tested with. An omp that is already installed is left alone.
OMP_VERSION="19.6.1"

say() { printf '%s\n' "$*"; }
die() { say "install: $*" >&2; exit 1; }

command -v curl >/dev/null 2>&1 || die "curl is required"

os=$(uname -s)
arch=$(uname -m)
case "$os/$arch" in
  Darwin/arm64) pattern='_aarch64\.dmg$' ;;
  Darwin/x86_64) pattern='_x64\.dmg$' ;;
  Linux/x86_64)
    if command -v apt-get >/dev/null 2>&1; then pattern='_amd64\.deb$'
    elif command -v dnf >/dev/null 2>&1; then pattern='\.x86_64\.rpm$'
    else pattern='_amd64\.AppImage$'
    fi ;;
  *) die "no build for $os $arch. Build from source: https://github.com/$REPO#build-from-source" ;;
esac

if command -v omp >/dev/null 2>&1 || [ -x "$HOME/.local/bin/omp" ]; then
  say "omp is already installed. Leaving it as it is."
else
  say "Installing omp $OMP_VERSION with its official installer..."
  curl -fsSL https://omp.sh/install | sh -s -- --binary --ref "v$OMP_VERSION"
fi

url=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" |
  sed -n 's/.*"browser_download_url": *"\([^"]*\)".*/\1/p' | grep -E "$pattern" | head -n 1) || true
[ -n "$url" ] || die "the latest release has no installer for $os $arch"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
file="$tmp/${url##*/}"
say "Downloading ${url##*/}..."
curl -fL --progress-bar -o "$file" "$url"

case "$file" in
  *.dmg)
    dest="${OMP_DESKTOP_DIR:-/Applications}"
    mnt="$tmp/mnt"
    hdiutil attach "$file" -nobrowse -quiet -mountpoint "$mnt"
    rm -rf "$dest/OMP Desktop.app"
    cp -R "$mnt/OMP Desktop.app" "$dest/"
    hdiutil detach "$mnt" -quiet
    # The app is not signed; without this macOS refuses the first launch.
    xattr -dr com.apple.quarantine "$dest/OMP Desktop.app" 2>/dev/null || true
    say "Installed $dest/OMP Desktop.app"
    say "Start it:  open \"$dest/OMP Desktop.app\""
    ;;
  *.deb)
    sudo apt-get install -y "$file"
    say "Installed. Start OMP Desktop from your application menu."
    ;;
  *.rpm)
    sudo dnf install -y "$file"
    say "Installed. Start OMP Desktop from your application menu."
    ;;
  *.AppImage)
    dest="${OMP_DESKTOP_DIR:-$HOME/.local/bin}"
    mkdir -p "$dest"
    install -m 755 "$file" "$dest/omp-desktop"
    say "Installed $dest/omp-desktop"
    say "Start it:  $dest/omp-desktop"
    ;;
esac

say "First time with omp? Open Settings, then Accounts, and sign in to a model provider."
