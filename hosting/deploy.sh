#!/bin/bash
# Publishes the website from an approved commit on main. Run the copy that is on main:
#   cd ~/literacyarcade && git fetch -q origin main && git show origin/main:hosting/deploy.sh | bash -s -- preview
# Modes: check (build only, publishes nothing) | preview | live [older commit on main, for rollback]
set -euo pipefail
MODE="${1:-check}"
WANT="${2:-}"
REPO="${LA_REPO:-$HOME/literacyarcade}"
FIREBASE="firebase-tools@15.37.0"
case "$MODE" in check|preview|live) ;; *) echo "usage: check | preview | live [commit]"; exit 2;; esac

git -C "$REPO" fetch -q origin main || { echo "Cannot reach GitHub; not publishing possibly old code."; exit 1; }
SHA=$(git -C "$REPO" rev-parse --verify "${WANT:-origin/main}^{commit}")
if ! git -C "$REPO" merge-base --is-ancestor "$SHA" origin/main; then
  [ "$MODE" = check ] || { echo "REFUSED: $SHA is not on main."; exit 1; }
fi
SUBJECT=$(git -C "$REPO" log -1 --format=%s "$SHA")
echo "Commit ${SHA:0:7}: $SUBJECT"
if [ "$MODE" != check ]; then
  case "$SUBJECT" in "Merge pull request #"*) ;; *) echo "REFUSED: not a pull request merge."; exit 1;; esac
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/la-hosting.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
git -C "$REPO" archive "$SHA" hosting | tar -x -C "$TMP"
python3 -I "$TMP/hosting/build.py" --repo "$REPO" --commit "$SHA" --out "$TMP"
[ "$MODE" = check ] && { echo "Check only: nothing published."; exit 0; }

printf 'Type %s to publish to %s: ' "${SHA:0:7}" "$MODE" >/dev/tty
read -r OK </dev/tty
[ "$OK" = "${SHA:0:7}" ] || { echo "Cancelled."; exit 1; }
cd "$TMP"
if [ "$MODE" = preview ]; then
  # --no-authorized-domains: do not change Firebase Authentication settings.
  npx -y "$FIREBASE" hosting:channel:deploy preview --expires 7d --no-authorized-domains --project literacy-arcade
else
  npx -y "$FIREBASE" deploy --only hosting --project literacy-arcade --message "main ${SHA:0:7}"
fi
[ -d "$REPO/local-config" ] && echo "$(date -u +%FT%TZ) $MODE $SHA" >> "$REPO/local-config/hosting-deploys.log"
echo "Published ${SHA:0:7} ($MODE)."
