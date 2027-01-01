# Library Logger

A personal log of books, films and TV, games and a wishlist, as a static page
on GitHub Pages: no backend, no build step. It works on its own in one browser,
and can sync between devices through a private GitHub repository.

## What it does

- **Books, Movies & TV, Games, Wishlist, Stats** tabs, with grid, list and
  series views, filters, bulk edit, duplicate finding and merging.
- **Undo** for deletes and merges (single or bulk): a button on the banner
  that follows, and **⋯ → Undo** for the last ten this session.
- **Adding:** by hand, by search (Open Library for books, TMDb for film and
  TV), or by pointing the camera at a cover or barcode.
- **Covers:** found automatically, linked, or uploaded.
- **Import / export** as JSON; an import is a chosen file or pasted text.
  `scan_library.py` builds an import file from a
  Calibre library and/or an Audiobookshelf metadata folder.
- **Links to your own servers:** with `--abs-url` / `--calibre-url`,
  `scan_library.py` adds a "Where I own this" link to each book in
  Audiobookshelf or Calibre-Web (give `--abs-url` a token, `$ABS_TOKEN`, to read
  the API, which also finds ebooks kept in Audiobookshelf).
  `scan_jellyfin.py` does the same for films and TV from a Movies & TV export.
  Run either with `--help` for the details.
- **Checking against the server:** `scan_media.py` walks a media server's
  `audiobooks`, `ebooks`, `movies` and `shows` folders (read-only), compares
  them with your Books and Movies & TV exports, and writes the titles the app
  lacks as two import files, plus a report of copies and seasons to add by
  hand, titles not found on the server and duplicates on disk. See
  [Running the media scan on a server](#running-the-media-scan-on-a-server).

## Running the media scan on a server

Needs only `python3` (Ubuntu has it), and git to clone:

```
git clone https://github.com/rusty324/b00k4ble-l0gg3r.git
cd b00k4ble-l0gg3r
# Export Books and Movies & TV from the app (⋯ → Export) and copy them here.
python3 scan_media.py --books my-library.json --media my-media-library.json --out ~/library-scan
```

`--root` sets the media folder (default `/mnt/media`); `--ebooks`,
`--audiobooks`, `--movies`, `--shows` override one folder or skip it
(`none`). Then import `new-books.json` on the Books tab and `new-media.json`
on the Movies & TV tab, and work through `report.txt`. With a clone of the
private data repo on the server, `git pull` it and pass
`--data <clone>/<library folder>` instead of the two exports.

Nightly, from cron: `scripts/nightly-scan.sh <data repo clone>` pulls the
clone, scans, and commits the results to `<library folder>/scan/` on the data
repo's `main` (the app's own files are never touched). It commits only when
the results changed, and if the app pushed meanwhile it replays its commit on
top. The clone's deploy key needs write access for the push. `git pull`
updates the script.

In the app, **⋯ → Server scan** shows the latest results from that folder:
new books, films and shows to import with one tap, the scan's "maybe the same
book" guesses, and the ebooks, audiobooks, films and shows it did not find on
the server. Where the matching got it wrong, say so there ("Already in
library…", "Not the same", "On the server as…", "Not on the server" for a
Kindle or Audible copy, "Keep mine" for an ISBN or ASIN that differs): the
answer goes to `scan/matches.json`, which every
later scan reads, and the title stays hidden on that device until the next
one. A book's ebook and audiobook are looked for separately, and matches are
kept by the server's own ids (Calibre's uuid, Audiobookshelf's item id, read
from `absdatabase.sqlite` when the script finds it; `--abs-db` names it
otherwise), so a changed title does not lose them. You can also edit `matches.json` on GitHub; the app
merges with what is there, and the script only reads it.

The view also adds the copies, ISBNs and ASINs the server has and the library
lacks, one at a time or all at once, with Undo.

## Where the data lives

In this browser's storage. Nothing personal is in this repository.

To sync, open **⋯ → Sync & backup** and enter a **private** data repository
and a fine-grained GitHub token (Contents: read and write on that repo only).
The library is then stored there as four JSON files, encrypted if you set a
password, and uploaded covers go beside them. Each device connects the same
way. On an iPhone, Safari and a Home Screen icon have separate storage, so
connect each one you use.

The sync layer is `ghsync/` (see `ghsync/README.md`); this app's wiring for
it is `sync.js`.

## Optional keys

All are entered under **⋯**, stored only in this browser, and sent only to
the service they belong to:

- **TMDb API key** — film and TV search.
- **Image recognition key** (Google Gemini) — identifying a cover from a photo.
- **Hardcover token** — a series number for an ISBN lookup when Open Library
  has none. Hardcover's docs say personal tokens are not meant for browser use
  yet, and the token can also change your Hardcover account.

## Offline

`sw.js` keeps a copy of the app as it is fetched and serves it when there is
no connection. It is network-first, so a new deploy shows up on the next
online visit. Edits made offline queue and upload when you reconnect.

## Tests

```
cd tests && npm ci      # once
node tests/run.js       # from the repo root
```

See `CLAUDE.md` for the conventions (WebKit runs in CI).
