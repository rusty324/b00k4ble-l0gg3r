#!/usr/bin/env bash
# nightly-scan.sh — run scan_media.py against the data repo and commit the
# results to a branch of their own in that repo, for cron.
#
#   scripts/nightly-scan.sh <data repo clone> [branch]
#
# <data repo clone> is a clone of the private data repo, on main. It is only
# pulled and read: the app is the one writer of its files. The results go to
# <branch> (default scan-reports), an orphan branch holding nothing but them,
# kept in a second clone beside the first (<clone>-scan-reports). A commit
# is made only when the results changed, so the branch's history is the list
# of days something on the server or in the app changed.
#
# Environment: MEDIA_ROOT (default /mnt/media), LIBRARY_FOLDER (default
# mediaLibrarySaveData). The clone's own git settings (core.sshCommand for a
# deploy key) are reused for the push, so the key needs write access.
set -euo pipefail

DATA=${1:?usage: nightly-scan.sh <data repo clone> [branch]}
BRANCH=${2:-scan-reports}
DATA=$(cd "$DATA" && pwd)
OUT="$DATA-$BRANCH"
SCANNER="$(cd "$(dirname "$0")/.." && pwd)/scan_media.py"
MEDIA_ROOT=${MEDIA_ROOT:-/mnt/media}
FOLDER=${LIBRARY_FOLDER:-mediaLibrarySaveData}

git -C "$DATA" pull -q --ff-only

if [ ! -d "$OUT/.git" ]; then
  URL=$(git -C "$DATA" remote get-url origin)
  SSH=$(git -C "$DATA" config --get core.sshCommand || true)
  if git -C "$DATA" ls-remote --exit-code --heads origin "$BRANCH" >/dev/null; then
    GIT_SSH_COMMAND=${SSH:-ssh} git clone -q --single-branch -b "$BRANCH" "$URL" "$OUT"
  else
    # A first run: an empty branch with no history from main.
    git init -q -b "$BRANCH" "$OUT"
    git -C "$OUT" remote add origin "$URL"
  fi
  [ -n "$SSH" ] && git -C "$OUT" config core.sshCommand "$SSH"
  for k in user.name user.email; do
    git -C "$OUT" config "$k" >/dev/null || git -C "$OUT" config "$k" "$(git -C "$DATA" config "$k" || echo "${USER:-scan}@$(hostname)")"
  done
else
  git -C "$OUT" pull -q --ff-only origin "$BRANCH" || true
fi

python3 "$SCANNER" --root "$MEDIA_ROOT" --data "$DATA/$FOLDER" --out "$OUT"

git -C "$OUT" add -A
# The report's time, and the ids given to new records (taken from the clock),
# change on every run; anything else is news.
if git -C "$OUT" rev-parse -q --verify HEAD >/dev/null &&
   git -C "$OUT" diff --cached --quiet -I '"scannedAt"' -I '^Scan of ' -I '^ *"id": [0-9]+,?$'; then
  git -C "$OUT" reset -q
  echo "No change since the last scan."
  exit 0
fi
git -C "$OUT" commit -q -m "Media scan $(date +%Y-%m-%d)"
git -C "$OUT" push -q -u origin "$BRANCH"
echo "Committed and pushed to $BRANCH."
