#!/usr/bin/env bash
# Makes the fixed signing identity the Mac build uses, once per build Mac.
#
# macOS remembers Accessibility and Screen Recording by the app's signature. An
# ad hoc signature changes with every build, so each update looked like a new
# app and users had to turn both permissions on again. A self-signed identity
# that stays the same keeps them across updates. It does not replace Apple's
# notarization: the first open still needs Open Anyway, as before.
#
# Keep a copy of the exported .p12 this prints: a build signed with a new
# identity makes every user grant the permissions once more.

set -euo pipefail

NAME="HORMACHUELOS Signing"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: run this on the Mac that builds HORMACHUELOS." >&2
  exit 1
fi

if security find-identity -p codesigning "$KEYCHAIN" | grep -q "\"$NAME\""; then
  echo "\"$NAME\" is already in the login keychain. Nothing to do."
  exit 0
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PASS="$(/usr/bin/openssl rand -hex 12)"

cat >"$WORK/cert.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
basicConstraints = critical, CA:false
EOF

# macOS's own openssl (LibreSSL) writes a .p12 the keychain accepts.
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 7300 \
  -keyout "$WORK/key.pem" -out "$WORK/cert.pem" -config "$WORK/cert.cnf" 2>/dev/null
/usr/bin/openssl pkcs12 -export -inkey "$WORK/key.pem" -in "$WORK/cert.pem" \
  -name "$NAME" -out "$WORK/identity.p12" -passout "pass:$PASS"

security import "$WORK/identity.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign
# Trusted for code signing only; macOS asks for your login password here.
security add-trusted-cert -p codeSign -k "$KEYCHAIN" "$WORK/cert.pem" || \
  echo "Note: the trust step was skipped; signing still works."

BACKUP="$HOME/Desktop/HORMACHUELOS-signing-identity.p12"
cp "$WORK/identity.p12" "$BACKUP"
echo ""
echo "Done: \"$NAME\" is in the login keychain."
echo "Backup: $BACKUP (password: $PASS)"
echo "Keep the backup and its password somewhere safe, then delete it from the Desktop."
