#!/usr/bin/env bash
# nightly-scan.sh — run scan_media.py against the data repo and commit the
# results into a folder of their own on its main branch, for cron.
#
#   scripts/nightly-scan.sh <data repo clone>
#
# <data repo clone> is a clone of the private data repo, on main. The app's
# files in it are only read; the results go to <library folder>/scan/
# (new-books.json, maybe-books.json, new-media.json, links.json, report.json, report.txt),
# a folder nothing else writes, so the app and this script never edit the same
# file. matches.json in that folder holds your answers about close matches:
# edit it on GitHub, and the next run reads it.
#
# A commit is made only when the results changed, so main's history shows the
# days something on the server or in the app did. If the app pushed in the
# meantime, the commit is replayed on top of its (it touches other files) and
# pushed again.
#
# Environment: MEDIA_ROOT (default /mnt/media), LIBRARY_FOLDER (default
# mediaLibrarySaveData), SCAN_FOLDER (default <library folder>/scan). The
# clone's own git settings (core.sshCommand for a deploy key) are used, so the
# key needs write access.
set -euo pipefail

DATA=${1:?usage: nightly-scan.sh <data repo clone>}
DATA=$(cd "$DATA" && pwd)
SCANNER="$(cd "$(dirname "$0")/.." && pwd)/scan_media.py"
MEDIA_ROOT=${MEDIA_ROOT:-/mnt/media}
FOLDER=${LIBRARY_FOLDER:-mediaLibrarySaveData}
SCAN=${SCAN_FOLDER:-$FOLDER/scan}
OUT="$DATA/$SCAN"
g() { git -C "$DATA" "$@"; }

for k in user.name user.email; do
  g config "$k" >/dev/null || g config "$k" "${USER:-scan}@$(hostname)"
done

g pull -q --rebase origin main

# Answers kept on the old scan-reports branch come along once.
if [ ! -f "$OUT/matches.json" ] && g fetch -q origin scan-reports 2>/dev/null &&
   g cat-file -e FETCH_HEAD:matches.json 2>/dev/null; then
  mkdir -p "$OUT"
  g show FETCH_HEAD:matches.json > "$OUT/matches.json"
  echo "Brought matches.json over from the scan-reports branch."
fi

python3 "$SCANNER" --root "$MEDIA_ROOT" --data "$DATA/$FOLDER" --out "$OUT"

g add -A -- "$SCAN"
# The report's time, and the ids given to new records (taken from the clock),
# change on every run; anything else is news.
if g rev-parse -q --verify "HEAD:$SCAN/report.json" >/dev/null &&
   g diff --cached --quiet -I '"scannedAt"' -I '^Scan of ' -I '^ *"id": [0-9]+,?$' -- "$SCAN"; then
  g reset -q -- "$SCAN"
  g checkout -q -- "$SCAN" 2>/dev/null || true
  echo "No change since the last scan."
  exit 0
fi
g commit -q -m "Media scan $(date +%Y-%m-%d)" -- "$SCAN"

for try in 1 2 3; do
  if g push -q origin HEAD:main; then
    echo "Committed and pushed to main ($SCAN)."
    exit 0
  fi
  sleep $((try * 5))
  g pull -q --rebase origin main
done
echo "Could not push after three tries; the commit stays in $DATA and goes up with the next run." >&2
exit 1
