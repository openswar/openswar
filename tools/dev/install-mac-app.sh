#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Builds the desktop app and installs it to /Applications for development on this Mac.
#
# macOS ties Microphone and Accessibility permissions to an app's signature. Ad-hoc signatures
# change with every build, so permissions would be lost each time. This signs with a
# self-signed certificate instead, kept in its own keychain, created on first use. The
# certificate is trusted by nobody and is not for distribution.
set -euo pipefail

name="OpenSwar Local Development"
id="com.vumblestudios.openswar"
keychain="$HOME/Library/Keychains/openswar-dev.keychain-db"
root="$(cd "$(dirname "$0")/../.." && pwd)"
app="$root/target/release/bundle/macos/OpenSwar.app"

if [ ! -f "$keychain" ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=$name" \
    -keyout "$tmp/key.pem" -out "$tmp/cert.pem" -config <(printf '%s\n' \
    '[req]' 'distinguished_name=dn' 'x509_extensions=ext' '[dn]' '[ext]' \
    'keyUsage=critical,digitalSignature' 'extendedKeyUsage=critical,codeSigning' \
    'basicConstraints=critical,CA:false') 2>/dev/null
  # No password: the keychain is protected by your account, like any file in your home.
  security create-keychain -p "" "$keychain"
  security set-keychain-settings "$keychain"
  security import "$tmp/key.pem" -k "$keychain" -T /usr/bin/codesign >/dev/null
  security import "$tmp/cert.pem" -k "$keychain" >/dev/null
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "" "$keychain" >/dev/null
fi
security unlock-keychain -p "" "$keychain"
hash="$(security find-certificate -c "$name" -Z "$keychain" | awk '/SHA-1/ {print $NF}')"

(cd "$root/apps/desktop" && pnpm tauri build --bundles app)
codesign --force --options runtime --keychain "$keychain" --sign "$hash" \
  --entitlements "$root/apps/desktop/src-tauri/Entitlements.plist" "$app"
codesign --verify --strict "$app"

osascript -e "tell application id \"$id\" to quit" 2>/dev/null || true
for _ in $(seq 20); do pgrep -x swar-desktop >/dev/null || break; sleep 0.5; done
rm -rf /Applications/OpenSwar.app
ditto "$app" /Applications/OpenSwar.app
open /Applications/OpenSwar.app
echo "Installed and opened /Applications/OpenSwar.app"
