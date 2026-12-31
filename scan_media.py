#!/usr/bin/env python3
r"""
scan_media.py — Check the app against what is on the media server.

Walks the server's audiobooks, ebooks, movies and shows folders, compares
what it finds with the app's exports, and writes the difference for you to
review. It only reads the media folders: nothing in them is created, changed
or moved, and your exports are never overwritten.

Usage (on the server, from wherever this repo is cloned):

    python3 scan_media.py \
        --books my-library.json \
        --media my-media-library.json \
        --out ~/library-scan

    # Or with no exports at all: everything found counts as new.
    python3 scan_media.py --out ~/library-scan

Export the two files from the app first (Books tab → ⋯ → Export, then the
Movies & TV tab → ⋯ → Export). Or skip that: with a clone of the private
data repo on the server, `git pull` it and pass its library folder,

    python3 scan_media.py --data ~/data-repo/mediaLibrarySaveData --out ~/library-scan

which reads books.json and media.json from it. That needs no sync password
set (the files are encrypted otherwise). The data repo is only read: the
app stays the one writer of its files.

What it writes, in --out:

    new-books.json   Books on the server that the app does not have.
    maybe-books.json Books whose title is close to one the app has (by the
                     same author) without being sure: listed in the report
                     beside the book they resemble, and left out of
                     new-books.json. Import it only if they are new.

Answers you give about those, kept in matches.json in --out (or --matches),
are read on every scan, so a book you have settled is not asked about again:

    {"same":      {"The Old Guard (2017), Book 2": 11083343145},
     "different": ["Rivers of London: Here Be Dragons (2023), Issue 1"]}

"same" maps a title as the scan shows it to the app book it is (its id, or
its title); "different" marks a title as not the book it resembles, so it
counts as new; "sameMedia" does what "same" does for films and shows. The
app's Server scan view (⋯ → Server scan) writes these answers for you.
    new-media.json   Films and shows on the server that the app does not have.
                     Import each in the app on its tab (⋯ → Import). Import
                     only ever adds: it never changes a record you have.
    report.json      Everything below, in full, with the paths on disk.
    report.txt       The same, readable.

The report also lists what import cannot do for you, to fix by hand:
    - copies to add: a book you have whose ebook or audiobook is on the
      server but not recorded in the app; a show with seasons on the server
      that its copies do not list.
    - ISBN / ASIN to add: a copy the app holds without the identifier the
      server knows for it.

Identifiers, per copy: an ebook's ISBN from Calibre (or the epub's own
metadata) and its Kindle ASIN from Calibre's "amazon" identifier; an
audiobook's ISBN and ASIN from Audiobookshelf: a metadata.json beside the
audio ("Store metadata with item"), else its metadata folder
(--abs-metadata, default /mnt/docker-data/audiobookshelf/metadata), else an
"[ASIN]" in the folder name.
    - not on the server: a book recorded as an ebook or audiobook, or a film
      or show, that the scan did not find. Often fine (a Kindle or Audible
      copy), sometimes a sign a file went missing.
    - duplicates on disk: the same book in two Calibre entries or two
      audiobook folders.
    - needs a look: files whose name did not say enough to match them.

Folder layout it expects (the usual Calibre / Audiobookshelf / Jellyfin ones):

    ebooks/      a Calibre library (found by its metadata.db; every format of
                 a book is one title, so an epub and a mobi are one ebook)
                 and/or loose files: "Author - Title.epub", or
                 Author/Title.epub. Files with the same name and different
                 extensions are one book.
    audiobooks/  Author/Title/…, Author/Series/1 - Title/…, with
                 "{Narrator}" and "[ASIN]" in a folder name understood.
                 CD1 / Disc 2 / Part 3 subfolders belong to the book above.
    movies/      Title (Year)/… or Title (Year).mkv, "[tmdbid-603]" understood.
    shows/       Show (Year)/Season 01/…, or SxxEyy in the file names.

Only the Python standard library is needed (python3 is on Ubuntu already).
"""

import argparse
import json
import os
import re
import sqlite3
import sys
import time
import unicodedata
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

AUDIO_EXTS = {'.mp3', '.m4b', '.m4a', '.flac', '.ogg', '.opus', '.aac', '.wma', '.wav'}
EBOOK_EXTS = {'.epub', '.mobi', '.azw', '.azw3', '.kfx', '.pdf', '.cbz', '.cbr', '.fb2', '.djvu', '.lit'}
VIDEO_EXTS = {'.mkv', '.mp4', '.m4v', '.avi', '.mov', '.wmv', '.ts', '.m2ts', '.webm', '.mpg', '.mpeg', '.iso', '.vob'}

# A folder that is part of the book or film above it, not one of its own.
DISC_DIR = re.compile(r'^(cd|disc|disk|part|pt)[\s._-]*\d+\b', re.I)
EXTRAS_DIR = re.compile(r'^(extras?|featurettes?|behind the scenes|deleted scenes|interviews?|scenes|shorts|trailers?|'
                        r'samples?|other|bonus|specials? features)$', re.I)
SEASON_DIR = re.compile(r'^(?:season|series|s)[\s._-]*(\d{1,3})\b', re.I)
EPISODE = re.compile(r'\bs(\d{1,3})[\s._-]*e\d{1,4}', re.I)
YEAR = r'(1[89]\d\d|20\d\d)'
ASIN = re.compile(r'\[(B0[A-Z0-9]{8}|\d{9}[\dX])\]', re.I)


# ─── Names ─────────────────────────────────────────────────────────────────

def fold(s):
    """Lower case, accents and punctuation gone, '&' as 'and', one space."""
    s = unicodedata.normalize('NFKD', str(s or '')).encode('ascii', 'ignore').decode()
    s = s.lower().replace('&', ' and ')
    s = re.sub(r"['’`]", '', s)
    s = re.sub(r'[^a-z0-9]+', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


VOLUME_WORD = re.compile(r'\b(?:volume|vol|book|bk|issue|part|pt|no|number)\s+(?=\d|[ivx]+\b)')


def title_key(title):
    """
    A title as compared: folded, a leading 'The', 'A' or 'An' dropped, and
    'Volume 2', 'Vol. 2', 'Book 2', 'Issue 2' all read as 'vol 2'.
    """
    return VOLUME_WORD.sub('vol ', re.sub(r'^(the|a|an) ', '', fold(title)))


def contains_phrase(longer, shorter):
    """Whether the words of `shorter` appear, in order and together, in `longer`."""
    return bool(shorter) and f' {shorter} ' in f' {longer} '


def surnames_from_list(a):
    out = set()
    for name in re.split(r'\s*(?:&|;|,| and )\s*', a):
        words = [w for w in fold(name).split() if w not in SUFFIX and w not in ('translator', 'narrator', 'editor')]
        if words:
            out.add(words[-1])
    return out


def short_title_key(title):
    """The title before a subtitle ("Dune: Deluxe Edition" → "dune")."""
    head = re.split(r'\s*[:(\[]\s*|\s+-\s+', str(title or ''), maxsplit=1)[0]
    return title_key(head)


def tail_title_key(title):
    """The title after a series name and colon ("Thrawn Ascendancy I: Chaos Rising" → "chaos rising"), or ''."""
    if ':' not in str(title or ''):
        return ''
    return title_key(re.sub(r'\s*\((?:1[89]|20)\d\d\)\s*', ' ', str(title).split(':', 1)[1]))


def digits(s):
    return re.findall(r'\d+', fold(s))


SUFFIX = {'jr', 'sr', 'ii', 'iii', 'iv', 'phd', 'md', 'dr'}


def surnames(author):
    """
    Every author's surname: 'Brandon Sanderson & Mary Robinette Kowal' →
    {'sanderson', 'kowal'}. 'Herbert, Frank' (Calibre's sort order) is read
    as one person.
    """
    a = str(author or '').strip()
    if not a or fold(a) in ('unknown', 'various', 'various authors', 'anonymous'):
        return set()
    out = surnames_from_list(a)
    # "Herbert, Frank" is one person; "Bob Brier, The Great Courses" is two.
    # Not knowing which, both readings count.
    if a.count(',') == 1 and not re.search(r'&|;| and ', a):
        last, first = (p.strip() for p in a.split(','))
        if last and first and len(last.split()) <= 2 and fold(first) not in SUFFIX and fold(last):
            out.add(fold(last).split()[-1])
    return out


# ─── Matching ──────────────────────────────────────────────────────────────

class BookIndex:
    """
    Finds the book a record is, among those added so far:
      1. a shared ISBN or ASIN;
      2. the same title, and a shared author surname (or no author on one side);
      3. the same title before any subtitle, a shared surname, and the same
         numbers in both full titles ("Vol. 1" is never "Vol. 2");
      4. a "Series: Title" whose title, of two words or more, is the other's
         whole title, and a shared surname.
    Those are sure. maybe() goes further, for a match to show you rather than
    act on, always with a shared surname: the same title before a subtitle
    where only one side has a number ("The Annotated Sword of Shannara" and
    "…: 35th Anniversary Edition"), or one title holding the other's
    ("Star Wars From a Certain Point of View" and "From a Certain Point of
    View: A New Hope") with the same numbers. "Dune" and "Dune Messiah"
    meet that too, which is why it is only a maybe.
    """
    def __init__(self):
        self.by_id, self.by_title, self.by_short, self.all = {}, {}, {}, []

    def add(self, rec, ids, title, author):
        for i in ids:
            self.by_id.setdefault(i, rec)
        entry = (rec, surnames(author), title)
        self.by_title.setdefault(title_key(title), []).append(entry)
        self.by_short.setdefault(short_title_key(title), []).append(entry)
        self.all.append(entry)

    def find(self, ids, title, author):
        for i in ids:
            if i in self.by_id:
                return self.by_id[i]
        names = surnames(author)
        for rec, other, _ in self.by_title.get(title_key(title), []):
            if not names or not other or names & other:
                return rec
        for rec, other, full in self.by_short.get(short_title_key(title), []):
            if names and other and names & other and digits(full) == digits(title):
                return rec
        # "Series Name: Title" on one side, the bare title on the other.
        tail = tail_title_key(title)
        for rec, other, full in self.by_title.get(tail, []) if len(tail.split()) >= 2 else []:
            if names and other and names & other:
                return rec
        return None

    def maybe(self, title, author):
        names = surnames(author)
        if not names:
            return None
        mine, my_short, my_digits = title_key(title), short_title_key(title), digits(title)
        for rec, other, full in self.by_short.get(my_short, []):
            if names & other and (not my_digits or not digits(full)):
                return rec
        if len(my_short.split()) < 2:
            return None
        for rec, other, full in self.all:
            if not names & other or digits(full) != my_digits:
                continue
            theirs, their_short = title_key(full), short_title_key(full)
            if (len(their_short.split()) >= 2 and contains_phrase(mine, their_short)) or contains_phrase(theirs, my_short):
                return rec
        return None


def clean_isbn(v):
    """An ISBN-10 or -13, digits only, or ''."""
    v = re.sub(r'[^0-9X]', '', str(v or '').upper())
    return v if len(v) in (10, 13) else ''


def clean_asin(v):
    v = re.sub(r'[^0-9A-Z]', '', str(v or '').upper())
    return v if len(v) == 10 else ''


def add_ids(rec, fmt, isbn='', asin=''):
    """Records an ISBN / ASIN for one format of a scanned book, unless it has one."""
    ids = rec.setdefault('ids', {}).setdefault(fmt, {})
    if clean_isbn(isbn) and not ids.get('isbn'):
        ids['isbn'] = clean_isbn(isbn)
    if clean_asin(asin) and not ids.get('asin'):
        ids['asin'] = clean_asin(asin)


def book_ids(rec):
    """Every ISBN / ASIN a record (app or scanned) holds, as 'isbn:…' / 'asin:…'."""
    out = set()
    for c in list(rec.get('copies') or []) + list((rec.get('ids') or {}).values()) + [rec]:
        if not isinstance(c, dict):
            continue
        isbn = re.sub(r'[^0-9X]', '', str(c.get('isbn') or '').upper())
        asin = re.sub(r'[^0-9A-Z]', '', str(c.get('asin') or '').upper())
        if len(isbn) in (10, 13):
            out.add('isbn:' + isbn)
        if asin:
            out.add('asin:' + asin)
    return out


def app_book_formats(b):
    """What the app holds a book as, read the way the app reads it."""
    if isinstance(b.get('copies'), list):
        return {str(c.get('format', '')).lower() for c in b['copies'] if isinstance(c, dict)}
    f = b.get('formats') or b.get('format') or ['physical']
    f = f if isinstance(f, list) else [f]
    alias = {'audiobook': 'audio', 'e-book': 'ebook', 'kindle': 'ebook', 'epub': 'ebook'}
    return {alias.get(str(x).lower(), str(x).lower()) for x in f}


# ─── Ebooks: Calibre ───────────────────────────────────────────────────────

def find_calibre_libraries(ebooks):
    """Every folder under ebooks/ holding a metadata.db, skipping dot-folders."""
    found = []
    for dirpath, dirnames, filenames in os.walk(ebooks):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith('.'))
        if 'metadata.db' in filenames:
            found.append(Path(dirpath))
            dirnames[:] = []           # a library's own folders are its books
        elif len(Path(dirpath).relative_to(ebooks).parts) >= 3:
            dirnames[:] = []
    return found


def _rows(conn, sql):
    try:
        return conn.execute(sql).fetchall()
    except sqlite3.OperationalError:
        return None                    # a table this Calibre version lacks


def read_calibre(lib, root, problems):
    """Books in one Calibre library, opened read-only."""
    try:
        conn = sqlite3.connect(f'file:{lib / "metadata.db"}?mode=ro', uri=True)
    except sqlite3.Error as e:
        problems.append(f'Could not open {lib / "metadata.db"}: {e}')
        return []
    conn.row_factory = sqlite3.Row
    books = _rows(conn, 'SELECT * FROM books ORDER BY id') or []
    authors, series, rating, formats, idents = {}, {}, {}, {}, {}
    for r in _rows(conn, 'SELECT l.book, a.name FROM books_authors_link l JOIN authors a ON a.id = l.author ORDER BY l.id') or []:
        authors.setdefault(r[0], []).append(r[1])
    for r in _rows(conn, 'SELECT l.book, s.name FROM books_series_link l JOIN series s ON s.id = l.series') or []:
        series[r[0]] = r[1]
    for r in _rows(conn, 'SELECT l.book, r.rating FROM books_ratings_link l JOIN ratings r ON r.id = l.rating') or []:
        rating[r[0]] = r[1]
    data = _rows(conn, 'SELECT book, format FROM data')
    for r in data or []:
        formats.setdefault(r[0], []).append(str(r[1]).lower())
    for r in _rows(conn, 'SELECT book, type, val FROM identifiers') or []:
        idents.setdefault(r[0], {})[str(r[1]).lower()] = r[2]
    conn.close()

    out = []
    for b in books:
        keys = b.keys()
        bid = b['id']
        if data is not None and not formats.get(bid):
            problems.append(f'Calibre entry "{b["title"]}" (id {bid}) has no files')
            continue
        author = ' & '.join(a for a in authors.get(bid, []) if fold(a) != 'unknown')
        s = series.get(bid, '')
        if s and 'series_index' in keys and b['series_index'] is not None:
            idx = float(b['series_index'])
            s = f'{s} #{int(idx) if idx == int(idx) else idx}'
        ids = idents.get(bid, {})
        year = ''
        if 'pubdate' in keys and b['pubdate']:
            m = re.match(r'(\d{4})', str(b['pubdate']))
            if m and int(m.group(1)) >= 1000:
                year = m.group(1)
        rel = lib / b['path'] if 'path' in keys and b['path'] else lib
        out.append({
            'title': b['title'] or '', 'author': author, 'series': s, 'year': year,
            'rating': min(5, max(0, round((rating.get(bid) or 0) / 2))),
            'formats': {'ebook'},
            # A Kindle ASIN (Calibre's "amazon" identifier) belongs to the ebook.
            'ids': {'ebook': {k: v for k, v in (('isbn', clean_isbn(ids.get('isbn'))),
                                                ('asin', clean_asin(ids.get('amazon') or ids.get('asin') or ids.get('mobi-asin'))))
                              if v}},
            'files': sorted(f'{_rel(rel, root)} [{f}]' for f in formats.get(bid, ['?'])),
            'where': f'calibre:{lib.name}#{bid}',
        })
    return out


# ─── Ebooks: loose files ───────────────────────────────────────────────────

def epub_meta(path):
    """(title, author, isbn) from an epub's own metadata, or ('', '', '')."""
    try:
        with zipfile.ZipFile(path) as z:
            container = ET.fromstring(z.read('META-INF/container.xml'))
            opf_path = next(e.get('full-path') for e in container.iter() if e.tag.endswith('rootfile'))
            opf = ET.fromstring(z.read(opf_path))
        title = next((e.text for e in opf.iter() if e.tag.endswith('}title') and e.text), '')
        author = ' & '.join(e.text.strip() for e in opf.iter() if e.tag.endswith('}creator') and e.text)
        isbn = ''
        for e in opf.iter():
            if not e.tag.endswith('}identifier') or not e.text:
                continue
            scheme = ' '.join(str(v) for k, v in e.attrib.items() if k.endswith('scheme')).lower()
            t = e.text.strip()
            if 'isbn' in scheme or t.lower().startswith('urn:isbn:') or re.fullmatch(r'[\d\s-]{9,16}[\dXx]', t):
                isbn = clean_isbn(t.split(':')[-1])
                if isbn:
                    break
        return title.strip(), author, isbn
    except Exception:
        return '', '', ''


def name_parts(stem, folder_author=''):
    """
    'Author - Title' → (title, author, sure). In an author's folder the side
    that names the folder's author is the author; when neither side does,
    the name is read as Author - Title and marked unsure.
    """
    stem = re.sub(r'\s*[\[(](?:z-lib|libgen|retail|epub|mobi|pdf)[^\])]*[\])]\s*', ' ', stem, flags=re.I).strip()
    stem = re.sub(r'[_]+', ' ', stem)
    if ' - ' not in stem:
        return stem, folder_author, bool(folder_author)
    left, right = (p.strip() for p in stem.split(' - ', 1))
    if not folder_author:
        return right, left, True
    if surnames(left) & surnames(folder_author):
        return right, folder_author, True
    if surnames(right) & surnames(folder_author):
        return left, folder_author, True
    return right, left, False


def scan_loose_ebooks(ebooks, skip_dirs, root):
    """Ebook files outside any Calibre library, one title per name."""
    groups = {}
    for dirpath, dirnames, filenames in os.walk(ebooks):
        d = Path(dirpath)
        dirnames[:] = sorted(x for x in dirnames if not x.startswith('.') and d / x not in skip_dirs)
        for f in sorted(filenames):
            p = d / f
            if p.suffix.lower() in EBOOK_EXTS:
                groups.setdefault((d, fold(p.stem)), []).append(p)
    out = []
    for (d, _), files in groups.items():
        rel = d.relative_to(ebooks).parts
        folder_author = rel[0] if rel else ''
        title, author, sure = name_parts(files[0].stem, folder_author)
        epub = next((f for f in files if f.suffix.lower() == '.epub'), None)
        isbn = ''
        if epub:
            t, a, isbn = epub_meta(epub)
            title, author = t or title, a or author
            sure = sure or bool(t and a)
        out.append({
            'title': title, 'author': author, 'series': '', 'year': '', 'rating': 0,
            'formats': {'ebook'}, 'ids': {'ebook': {'isbn': isbn}} if isbn else {},
            'files': [_rel(f, root) for f in files], 'where': 'file:' + _rel(d, root),
            'unsure': not sure,
        })
    return out


# ─── Audiobooks ────────────────────────────────────────────────────────────

def parse_book_folder(name):
    """
    An Audiobookshelf-style folder name: 'Vol 1 - 2019 - Title {Narrator} [ASIN]'
    → (title, sequence, year, narrator, asin).
    """
    narrator = asin = seq = year = ''
    m = re.search(r'\{([^}]+)\}', name)
    if m:
        narrator, name = m.group(1).strip(), name.replace(m.group(0), ' ')
    m = ASIN.search(name)
    if m:
        asin, name = m.group(1).upper(), name.replace(m.group(0), ' ')
    # OpenAudible / AAX conversions: "Title B006NT3LTE LC 64 22050 Stereo".
    name = re.sub(r'\s+(?:LC|HE|AAC|MP3)?[\s_-]*\d{2,3}[\s_-]+\d{4,5}[\s_-]+(?:stereo|mono)\b.*$', '', name, flags=re.I)
    m = re.search(r'(?:^|\s)(B0[A-Z0-9]{8}|\d{9}[\dX])\s*$', name)
    if m:
        asin, name = asin or m.group(1).upper(), name[:m.start()]
    name = re.sub(r'\[[^\]]*\]', ' ', name).strip()
    m = re.match(r'^(?:vol(?:ume)?\.?|book|bk\.?|#)?\s*(\d{1,3}(?:\.\d+)?)\s*(?:-|\.|:)\s+(.+)$', name, re.I)
    if m:
        seq, name = m.group(1), m.group(2)
    m = re.match(rf'^\(?{YEAR}\)?\s*-\s*(.+)$', name)
    if m:
        year, name = m.group(1), m.group(2)
    m = re.match(rf'^(.+?)\s*\({YEAR}\)$', name)
    if m and not year:
        name, year = m.group(1), m.group(2)
    return re.sub(r'\s+', ' ', name).strip(' -'), seq, year, narrator, asin


def scan_audiobooks(audiobooks, root):
    """
    One book per folder of audio files (Author/Title, Author/Series/Title);
    a CD1 / Disc 2 folder belongs to the book above it. An audio file
    directly in an author folder (or the top folder) is a book of its own.
    """
    books = {}
    for dirpath, dirnames, filenames in os.walk(audiobooks):
        d = Path(dirpath)
        dirnames[:] = sorted(x for x in dirnames if not x.startswith('.'))
        audio = [f for f in sorted(filenames) if Path(f).suffix.lower() in AUDIO_EXTS]
        ebook = [f for f in sorted(filenames) if Path(f).suffix.lower() in EBOOK_EXTS]
        if not audio and not ebook:
            continue
        book_dir = d
        while book_dir != audiobooks and DISC_DIR.match(book_dir.name):
            book_dir = book_dir.parent
        rel = book_dir.relative_to(audiobooks).parts
        if len(rel) <= 1:
            # Single-file books: the top folder, or straight in an author folder.
            for f in audio + ebook:
                p = d / f
                title, author, _ = name_parts(p.stem, rel[0] if rel else '')
                # The same clean-up a book folder's name gets: an OpenAudible
                # file is "Title B006NT3LTE LC 64 22050 Stereo.m4b".
                title, seq, year, narrator, asin = parse_book_folder(title)
                key = ('file', p.with_suffix(''))
                b = books.setdefault(key, _audio_book(title, author, '', year, narrator, asin, root, p))
                b['formats'].add('audio' if p.suffix.lower() in AUDIO_EXTS else 'ebook')
                b['files'].append(_rel(p, root))
            continue
        b = books.get(('dir', book_dir))
        if b is None:
            title, seq, year, narrator, asin = parse_book_folder(rel[-1])
            series = rel[-2] if len(rel) >= 3 else ''
            if series and seq:
                series = f'{series} #{seq}'
            b = books[('dir', book_dir)] = _audio_book(title, rel[0], series, year, narrator, asin, root, book_dir)
        if audio:
            b['formats'].add('audio')
            b['files'].append(f'{_rel(d, root)}/ ({len(audio)} audio)')
        if 'metadata.json' in filenames and d == book_dir:
            # Audiobookshelf's "Store metadata with item" copy.
            apply_abs_meta(b, read_abs_meta(d / 'metadata.json'))
        for f in ebook:
            b['formats'].add('ebook')
            b['files'].append(_rel(d / f, root))
    return list(books.values())


def _audio_book(title, author, series, year, narrator, asin, root, where):
    b = {'title': title, 'author': author, 'series': series, 'year': year, 'rating': 0,
         'narrator': narrator, 'formats': set(), 'files': [], 'where': 'audio:' + _rel(where, root)}
    add_ids(b, 'audio', asin=asin)
    return b


def read_abs_meta(path):
    """Title, authors, narrators, ISBN and ASIN from one Audiobookshelf metadata.json, or None."""
    try:
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    m = data.get('metadata', data) if isinstance(data, dict) else None
    if not isinstance(m, dict):
        return None

    def names(v):
        if isinstance(v, list):
            return ', '.join(str(x.get('name') if isinstance(x, dict) else x).strip() for x in v if x)
        return str(v or '').strip()
    return {'title': str(m.get('title') or '').strip(),
            'author': names(m.get('authors') or m.get('authorName')),
            'narrator': names(m.get('narrators') or m.get('narratorName')),
            'isbn': m.get('isbn') or '', 'asin': m.get('asin') or ''}


def apply_abs_meta(b, meta):
    if not meta:
        return
    add_ids(b, 'audio', isbn=meta['isbn'], asin=meta['asin'])
    if meta['narrator'] and not b.get('narrator'):
        b['narrator'] = meta['narrator']


def is_just_a_name(title, author):
    """True when a "title" is the author's name (or one of the authors')."""
    t = title_key(title)
    if not t:
        return False
    names = [author] + re.split(r'\s*(?:,|&|\band\b|;)\s*', author or '')
    return any(t == title_key(n) for n in names if n and n.strip())


def enrich_from_abs(books, metadata_dir):
    """
    Fills ISBN, ASIN and narrator for audiobooks from Audiobookshelf's own
    metadata folder (<metadata>/items/<id>/metadata.json), matched by title
    and author: that folder does not say which files an item is.
    """
    items = Path(metadata_dir) / 'items'
    if not items.is_dir():
        return 0
    idx, n = BookIndex(), 0
    for mf in sorted(items.glob('*/metadata.json')):
        meta = read_abs_meta(mf)
        if meta and meta['title']:
            idx.add(meta, book_ids(meta), meta['title'], meta['author'])
    for b in books:
        if 'audio' in b['formats']:
            ids = book_ids(b)
            meta = idx.find(ids, b['title'], b['author'])
            if meta:
                # Matched by its ASIN or ISBN: Audiobookshelf's title is the
                # curated one, the folder's may be cut short.
                # Never a title that is only a name: Audiobookshelf calls an
                # author folder with loose files in it by the folder's name.
                if ids & book_ids(meta) and meta['title'] and not is_just_a_name(meta['title'], b['author'] or meta['author']):
                    b['title'] = meta['title']
                    b['author'] = b['author'] or meta['author']
                apply_abs_meta(b, meta)
                n += 1
    return n


# ─── Films and shows ───────────────────────────────────────────────────────

def parse_video_name(name):
    """'The Matrix (1999) [tmdbid-603]' → ('The Matrix', '1999', 603)."""
    tmdb = None
    m = re.search(r'[\[{]tmdb(?:id)?[-=](\d+)[\]}]', name, re.I)
    if m:
        tmdb = int(m.group(1))
    name = re.sub(r'[\[{][^\]}]*[\]}]', ' ', name)
    year = ''
    # "(1999)" first, so "Blade Runner 2049 (2017)" keeps 2049 in its title;
    # then a release name, "The.Matrix.1999.1080p.BluRay".
    m = re.match(rf'^(.+?)\s*\({YEAR}\)', name) or re.match(rf'^(.+?)[\s._]+{YEAR}(?:[\s._].*)?$', name)
    if m and m.group(1).strip(' ._-'):
        name, year = m.group(1), m.group(2)
    name = re.sub(r'[._]+', ' ', name) if ' ' not in name.strip() else name
    return re.sub(r'\s+', ' ', name).strip(' -'), year, tmdb


def scan_movies(movies, root):
    """A film per folder of video files, or per video file in the top folder."""
    found = {}
    for dirpath, dirnames, filenames in os.walk(movies):
        d = Path(dirpath)
        dirnames[:] = sorted(x for x in dirnames if not x.startswith('.') and not EXTRAS_DIR.match(x))
        videos = [f for f in sorted(filenames) if Path(f).suffix.lower() in VIDEO_EXTS
                  and not re.search(r'(^|[\s._-])(sample|trailer)([\s._-]|$)', Path(f).stem, re.I)]
        if not videos:
            continue
        film_dir = d
        while film_dir != movies and DISC_DIR.match(film_dir.name):
            film_dir = film_dir.parent
        if film_dir == movies:          # loose files in the top folder: a film each
            films = [(Path(f).stem, d / f, [f]) for f in videos]
        else:
            films = [(film_dir.name, film_dir, videos)]
        for name, where, files in films:
            title, year, tmdb = parse_video_name(name)
            m = found.setdefault(_rel(where, root), {'type': 'movie', 'title': title, 'year': year, 'tmdbId': tmdb,
                                                     'seasons': set(), 'files': []})
            m['files'] += [_rel(d / f, root) for f in files]
    return list(found.values())


def scan_shows(shows, root):
    """A show per top-level folder; its seasons from Season NN folders or SxxEyy names."""
    out = []
    for show in sorted(p for p in shows.iterdir() if p.is_dir() and not p.name.startswith('.')):
        title, year, tmdb = parse_video_name(show.name)
        seasons, count = set(), 0
        for dirpath, dirnames, filenames in os.walk(show):
            d = Path(dirpath)
            dirnames[:] = sorted(x for x in dirnames if not x.startswith('.') and not EXTRAS_DIR.match(x))
            for f in filenames:
                if Path(f).suffix.lower() not in VIDEO_EXTS:
                    continue
                count += 1
                m = EPISODE.search(f)
                s = int(m.group(1)) if m else None
                if s is None:
                    for part in d.relative_to(show).parts:
                        sm = SEASON_DIR.match(part)
                        if sm:
                            s = int(sm.group(1))
                if s:                           # season 0 is specials
                    seasons.add(s)
        if count:
            out.append({'type': 'tv', 'title': title, 'year': year, 'tmdbId': tmdb,
                        'seasons': seasons, 'files': [f'{_rel(show, root)}/ ({count} episodes)']})
    return out


class MediaIndex:
    """A title by TMDb id and type, else by title, type and year (either year may be blank)."""
    def __init__(self):
        self.by_tmdb, self.by_title = {}, {}

    def add(self, rec, type_, title, year, tmdb):
        if tmdb not in (None, ''):
            self.by_tmdb.setdefault((type_, str(tmdb)), rec)
        self.by_title.setdefault((type_, title_key(title)), []).append((rec, str(year or '')))

    def find(self, type_, title, year, tmdb):
        if tmdb not in (None, '') and (type_, str(tmdb)) in self.by_tmdb:
            return self.by_tmdb[(type_, str(tmdb))]
        year = str(year or '')
        cands = self.by_title.get((type_, title_key(title)), [])
        exact = [r for r, y in cands if y == year]
        loose = [r for r, y in cands if not y or not year]
        return (exact or loose or [None])[0]


def app_media_formats(m):
    """The formats an app film or show is held in: its copies, else the legacy list."""
    if isinstance(m.get('copies'), list):
        return {str(c.get('format', '')).lower() for c in m['copies'] if isinstance(c, dict)}
    return {str(f).lower() for f in m.get('formats') or []}


# Only a digital copy is a file that could be on the server; a Blu-ray, a DVD
# or a streaming-only title is not looked for.
ON_SERVER_MEDIA_FORMATS = {'digital'}


def app_media_seasons(m):
    s = set()
    for c in m.get('copies') or []:
        if isinstance(c, dict):
            s.update(int(x) for x in c.get('seasons') or [] if str(x).isdigit())
    s.update(int(x) for x in m.get('seasons') or [] if str(x).isdigit())
    return s


# ─── Helpers ───────────────────────────────────────────────────────────────

def _rel(p, root):
    try:
        return str(Path(p).relative_to(root))
    except ValueError:
        return str(p)


def load_export(path):
    """An app export ({lastUpdatedOn, items}) or a bare array (the data repo's files)."""
    if not path:
        return []
    with open(path, encoding='utf-8') as f:
        raw = f.read()
    if raw.lstrip().startswith('{') and '"ciphertext"' in raw[:400]:
        sys.exit(f'{path} is encrypted (a sync password is set): export it from the app instead')
    doc = json.loads(raw)
    items = doc.get('items') if isinstance(doc, dict) else doc
    if not isinstance(items, list):
        sys.exit(f'{path}: expected an export with an "items" array, or an array')
    return [r for r in items if isinstance(r, dict)]


def compress(nums):
    nums, out, i = sorted(nums), [], 0
    while i < len(nums):
        j = i
        while j + 1 < len(nums) and nums[j + 1] == nums[j] + 1:
            j += 1
        out.append(str(nums[i]) if i == j else f'{nums[i]}–{nums[j]}')
        i = j + 1
    return ', '.join(out)


# ─── Books: put it together ────────────────────────────────────────────────

def merge_scanned_books(found):
    """One entry per title found; the same format in two places is a duplicate on disk."""
    idx, merged, dups = BookIndex(), [], []
    for b in found:
        ids = book_ids(b)
        hit = idx.find(ids, b['title'], b['author'])
        if hit is None:
            hit = {**b, 'formats': set(b['formats']), 'files': list(b['files']), 'wheres': [(b['where'], set(b['formats']))],
                   'ids': {f: dict(v) for f, v in (b.get('ids') or {}).items()}}
            merged.append(hit)
        else:
            hit['formats'] |= b['formats']
            hit['files'] += b['files']
            hit['wheres'].append((b['where'], set(b['formats'])))
            for k in ('author', 'series', 'year', 'narrator'):
                if not hit.get(k) and b.get(k):
                    hit[k] = b[k]
            for fmt, got in (b.get('ids') or {}).items():
                add_ids(hit, fmt, got.get('isbn', ''), got.get('asin', ''))
            hit['rating'] = hit.get('rating') or b.get('rating', 0)
        idx.add(hit, ids | book_ids(hit), b['title'], b['author'] or hit['author'])
    for hit in merged:
        for fmt in sorted(hit['formats']):
            where = [w for w, f in hit['wheres'] if fmt in f]
            if len(where) > 1:
                dups.append({'title': hit['title'], 'author': hit['author'], 'format': fmt, 'in': where})
    return merged, dups


def load_matches(path, problems):
    """
    Your answers about titles the scan could not be sure of, as
    {"same": {"<book title as the scan shows it>": <app id or app title>},
     "different": ["<book title as the scan shows it>"],
     "sameMedia": {"<film or show title as the scan shows it>": <app id or app title>}}.
    -> (same, different, sameMedia), keyed by title_key.
    """
    if not path or not Path(path).exists():
        return {}, set(), {}
    try:
        with open(path, encoding='utf-8') as f:
            doc = json.load(f)
        same = {title_key(k): v for k, v in (doc.get('same') or {}).items()}
        different = {title_key(t) for t in doc.get('different') or []}
        same_media = {title_key(k): v for k, v in (doc.get('sameMedia') or {}).items()}
        return same, different, same_media
    except (OSError, ValueError, AttributeError) as e:
        problems.append(f'Could not read {path}: {e}')
        return {}, set(), {}


def compare_books(scanned, app_books, new_id, same=None, different=frozenset()):
    idx = BookIndex()
    by_app_id, by_app_title = {}, {}
    for b in app_books:
        idx.add(b, book_ids(b), b.get('title', ''), b.get('author', ''))
        by_app_id[str(b.get('id'))] = b
        by_app_title.setdefault(title_key(b.get('title', '')), b)
    new, add_copies, matched, review, add_ids_rows, maybe = [], [], set(), [], [], []
    for s in scanned:
        told = (same or {}).get(title_key(s['title']))
        hit = (by_app_id.get(str(told)) or by_app_title.get(title_key(str(told)))) if told is not None else None
        if told is not None and hit is None:
            review.append({'title': s['title'], 'why': f'matches.json names {told!r}, which is not in the app', 'files': s['files']})
        hit = hit or idx.find(book_ids(s), s['title'], s['author'])
        likely = idx.maybe(s['title'], s['author']) if hit is None and title_key(s['title']) not in different else None
        if likely is not None:
            matched.add(id(likely))
        if hit is None and is_just_a_name(s['title'], s['author']):
            review.append({'title': s['title'], 'why': "its title is only the author's name (files loose in an author "
                           "folder?); left out of the new books, check how its files are named", 'files': s['files']})
            continue
        if hit is None:
            copies = []
            for fmt in ('ebook', 'audio'):
                if fmt in s['formats']:
                    c = {'format': fmt, **(s.get('ids') or {}).get(fmt, {})}
                    if fmt == 'audio' and s.get('narrator'):
                        c['narrator'] = s['narrator']
                    copies.append(c)
            rec = {'id': new_id(), 'title': s['title'], 'author': s['author'], 'series': s.get('series', ''),
                   'year': s.get('year', ''), 'status': 'want', 'rating': s.get('rating', 0), 'copies': copies}
            rec = {k: v for k, v in rec.items() if v not in ('', None) or k in ('author', 'series')}
            if likely is not None:
                maybe.append({'record': rec, 'inApp': {'id': likely.get('id'), 'title': likely.get('title'),
                                                       'author': likely.get('author')}, 'files': s['files']})
                continue
            new.append(rec)
            if not s['author']:
                review.append({'title': s['title'], 'why': 'no author found; check the match by hand', 'files': s['files']})
            elif s.get('unsure'):
                review.append({'title': s['title'], 'why': f'read "{s["author"]}" as the author from the file name; check it',
                               'files': s['files']})
            continue
        matched.add(id(hit))
        missing = sorted(s['formats'] - app_book_formats(hit))
        if missing:
            add_copies.append({'id': hit.get('id'), 'title': hit.get('title'), 'author': hit.get('author'),
                               'add': missing, 'ids': {f: v for f, v in (s.get('ids') or {}).items() if f in missing and v},
                               'files': s['files']})
        # Identifiers the server knows for a copy the app holds without them.
        for fmt, ids in (s.get('ids') or {}).items():
            held = hit['copies'] if isinstance(hit.get('copies'), list) else \
                [{'format': f, 'isbn': hit.get('isbn'), 'asin': hit.get('asin')} for f in app_book_formats(hit)]
            copies = [c for c in held if isinstance(c, dict) and str(c.get('format')).lower() == fmt]
            lack = {k: v for k, v in ids.items() if v and not any(c.get(k) for c in copies)}
            if copies and lack:
                add_ids_rows.append({'id': hit.get('id'), 'title': hit.get('title'), 'author': hit.get('author'),
                                     'format': fmt, **lack})
    not_found = []
    for b in app_books:
        if id(b) in matched:
            continue
        held = sorted(app_book_formats(b) & {'ebook', 'audio'})
        if held:
            not_found.append({'id': b.get('id'), 'title': b.get('title'), 'author': b.get('author'), 'recordedAs': held})
    return new, add_copies, not_found, review, add_ids_rows, maybe


def compare_media(scanned, app_media, new_id, copy_format, same=None):
    idx = MediaIndex()
    by_id, by_title = {}, {}
    for m in app_media:
        idx.add(m, m.get('type') or 'movie', m.get('title', ''), m.get('year', ''), m.get('tmdbId'))
        by_id[str(m.get('id'))] = m
        by_title.setdefault(title_key(m.get('title', '')), m)
    new, add_seasons, matched = [], [], set()
    for s in scanned:
        told = (same or {}).get(title_key(s['title']))
        hit = (by_id.get(str(told)) or by_title.get(title_key(str(told)))) if told is not None else None
        hit = hit or idx.find(s['type'], s['title'], s['year'], s['tmdbId'])
        if hit is None:
            copy = {'format': copy_format}
            if s['type'] == 'tv' and s['seasons']:
                copy['seasons'] = sorted(s['seasons'])
            rec = {'id': new_id(), 'title': s['title'], 'type': s['type'], 'year': s['year'], 'status': 'want',
                   'rating': 0, 'copies': [copy]}
            if s['tmdbId']:
                rec['tmdbId'] = s['tmdbId']
            new.append({k: v for k, v in rec.items() if v != ''})
            continue
        matched.add(id(hit))
        if s['type'] == 'tv':
            extra = s['seasons'] - app_media_seasons(hit)
            if extra:
                add_seasons.append({'id': hit.get('id'), 'title': hit.get('title'), 'addSeasons': sorted(extra),
                                    'files': s['files']})
    not_found = [{'id': m.get('id'), 'title': m.get('title'), 'type': m.get('type') or 'movie', 'year': m.get('year', '')}
                 for m in app_media if id(m) not in matched and app_media_formats(m) & ON_SERVER_MEDIA_FORMATS]
    return new, add_seasons, not_found


AUTO_ABS_METADATA = '/mnt/docker-data/audiobookshelf/metadata'


# ─── Main ──────────────────────────────────────────────────────────────────

def main():
    ap = argparse.ArgumentParser(description='Compare the app with what is on the media server (read-only)',
                                 formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__)
    ap.add_argument('--root', default='/mnt/media', help='The media folder (default /mnt/media)')
    for k in ('audiobooks', 'ebooks', 'movies', 'shows'):
        ap.add_argument(f'--{k}', metavar='PATH', help=f'The {k} folder (default <root>/{k}); "none" to skip it')
    ap.add_argument('--matches', metavar='PATH',
                    help='Your answers about close matches: {"same": {"<scanned title>": <app id or title>}, '
                         '"different": ["<scanned title>"]} (default: matches.json in --out, when it exists)')
    ap.add_argument('--data', metavar='DIR',
                    help="A clone of the data repo's library folder (holding books.json and media.json): "
                         'reads both, in place of --books and --media')
    ap.add_argument('--books', metavar='PATH', help="The app's Books export (or the data repo's books.json)")
    ap.add_argument('--media', metavar='PATH', help="The app's Movies & TV export (or the data repo's media.json)")
    ap.add_argument('--out', metavar='DIR', default='scan-results', help='Where to write the results (default ./scan-results)')
    ap.add_argument('--abs-metadata', metavar='DIR', default=AUTO_ABS_METADATA,
                    help="Audiobookshelf's metadata folder, read for audiobooks' ISBN, ASIN and narrator "
                         f'(default {AUTO_ABS_METADATA}, when it exists; "none" to skip)')
    ap.add_argument('--media-copy-format', default='digital', choices=['digital', 'bluray', 'dvd', 'streaming'],
                    help='The copy a new film or show gets (default digital)')
    args = ap.parse_args()

    if args.data:
        d = Path(args.data).expanduser()
        if not (d / 'books.json').exists() and not (d / 'media.json').exists():
            ap.error(f'--data: no books.json or media.json in {d}')
        args.books = args.books or (str(d / 'books.json') if (d / 'books.json').exists() else None)
        args.media = args.media or (str(d / 'media.json') if (d / 'media.json').exists() else None)

    root = Path(args.root).resolve()
    folders = {}
    for k in ('audiobooks', 'ebooks', 'movies', 'shows'):
        v = getattr(args, k)
        if v and v.lower() == 'none':
            continue
        p = Path(v).resolve() if v else root / k
        if p.is_dir():
            folders[k] = p
        else:
            print(f'[{k}] {p} not found, skipped', file=sys.stderr)
    if not folders:
        ap.error(f'none of audiobooks, ebooks, movies, shows found under {root}')

    out = Path(args.out).expanduser().resolve()
    if args.matches is None and (out / 'matches.json').exists():
        args.matches = str(out / 'matches.json')
    for k, p in folders.items():
        if out == p or p in out.parents:
            ap.error(f'--out must not be inside the {k} folder ({p}): its server would pick the files up')
    for f in (args.books, args.media):
        if f and Path(f).resolve().parent == out and Path(f).name in ('new-books.json', 'new-media.json'):
            ap.error(f'{f} would be overwritten by the results: pass a different --out')

    app_books, app_media = load_export(args.books), load_export(args.media)
    taken = {r.get('id') for r in app_books + app_media}
    next_id = [max([int(time.time() * 1000)] + [i + 1 for i in taken if isinstance(i, int)])]

    def new_id():
        while next_id[0] in taken:
            next_id[0] += 1
        taken.add(next_id[0])
        return next_id[0]

    problems, found = [], []
    if 'ebooks' in folders:
        libs = find_calibre_libraries(folders['ebooks'])
        for lib in libs:
            got = read_calibre(lib, root, problems)
            print(f'[ebooks] Calibre library {_rel(lib, root)}: {len(got)} books', file=sys.stderr)
            found += got
        loose = scan_loose_ebooks(folders['ebooks'], set(libs), root)
        print(f'[ebooks] {len(loose)} titles outside Calibre', file=sys.stderr)
        found += loose
    if 'audiobooks' in folders:
        got = scan_audiobooks(folders['audiobooks'], root)
        print(f'[audiobooks] {len(got)} books', file=sys.stderr)
        if args.abs_metadata.lower() != 'none' and Path(args.abs_metadata, 'items').is_dir():
            n = enrich_from_abs(got, args.abs_metadata)
            print(f'[audiobooks] {n} found in Audiobookshelf metadata ({args.abs_metadata})', file=sys.stderr)
        found += got
    scanned_books, dups = merge_scanned_books(found)

    videos = []
    if 'movies' in folders:
        videos += scan_movies(folders['movies'], root)
    if 'shows' in folders:
        videos += scan_shows(folders['shows'], root)
    print(f'[video] {sum(v["type"] == "movie" for v in videos)} films, {sum(v["type"] == "tv" for v in videos)} shows',
          file=sys.stderr)

    books_on = bool({'ebooks', 'audiobooks'} & set(folders))
    video_on = bool({'movies', 'shows'} & set(folders))
    same, different, same_media = load_matches(args.matches, problems)
    new_books, add_copies, books_missing, review, add_ids_rows, maybe_books = \
        compare_books(scanned_books, app_books, new_id, same, different) \
        if books_on else ([], [], [], [], [], [])
    new_media, add_seasons, media_missing = \
        compare_media(videos, app_media, new_id, args.media_copy_format, same_media) if video_on else ([], [], [])
    # A film or show folder missing from only one side when the other folder was skipped is not news.
    media_missing = [m for m in media_missing if ('movies' if m['type'] == 'movie' else 'shows') in folders]

    report = {
        'scannedAt': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'root': str(root), 'folders': {k: str(v) for k, v in folders.items()},
        'counts': {'booksOnServer': len(scanned_books), 'filmsAndShowsOnServer': len(videos),
                   'booksInApp': len(app_books), 'mediaInApp': len(app_media),
                   'newBooks': len(new_books), 'maybeBooks': len(maybe_books), 'newMedia': len(new_media)},
        'newBooks': new_books, 'newMedia': new_media, 'maybeAlreadyInApp': maybe_books,
        'bookCopiesToAdd': add_copies, 'identifiersToAdd': add_ids_rows, 'seasonsToAdd': add_seasons,
        'booksNotOnServer': books_missing if args.books else [],
        'mediaNotOnServer': media_missing if args.media else [],
        'duplicatesOnDisk': dups, 'needsALook': review, 'problems': problems,
        # Everything the scan found, for the app's "On the server as…" search.
        'scannedBooks': sorted(({'title': b['title'], 'author': b['author'], 'formats': sorted(b['formats'])}
                                for b in scanned_books), key=lambda b: (fold(b['title']), fold(b['author']))),
        'scannedMedia': sorted(({'title': v['title'], 'type': v['type'], 'year': v['year']} for v in videos),
                               key=lambda v: (fold(v['title']), v['year'])),
    }

    out.mkdir(parents=True, exist_ok=True)
    def write(name, payload):
        with open(out / name, 'w', encoding='utf-8') as f:
            json.dump(payload, f, indent=2, ensure_ascii=False)
    write('new-books.json', {'lastUpdatedOn': None, 'items': new_books})
    write('new-media.json', {'lastUpdatedOn': None, 'items': new_media})
    write('maybe-books.json', {'lastUpdatedOn': None, 'items': [m['record'] for m in maybe_books]})
    write('report.json', report)
    text = render_text(report, bool(args.books), bool(args.media))
    (out / 'report.txt').write_text(text, encoding='utf-8')
    print(text)
    print(f'Wrote new-books.json, new-media.json, report.json and report.txt to {out}', file=sys.stderr)


def render_text(r, have_books, have_media):
    L = []
    c = r['counts']
    L.append(f'Scan of {r["root"]} at {r["scannedAt"]}')
    L.append(f'On the server: {c["booksOnServer"]} books, {c["filmsAndShowsOnServer"]} films and shows.')
    if not have_books:
        L.append('No books export given (--books): every book found counts as new.')
    if not have_media:
        L.append('No Movies & TV export given (--media): every film and show found counts as new.')

    def section(title, rows, fmt):
        L.append('')
        L.append(f'{title} ({len(rows)})')
        for row in rows[:200]:
            L.append('  ' + fmt(row))
        if len(rows) > 200:
            L.append(f'  … and {len(rows) - 200} more in report.json')
        if not rows:
            L.append('  none')

    by = lambda b: f'{b["title"]} — {b["author"]}' if b.get('author') else b['title']
    section('New books, to import from new-books.json', r['newBooks'],
            lambda b: f'{by(b)}  [{", ".join(x["format"] for x in b["copies"])}]')
    section('Possibly already in the app: left out of new-books.json (import maybe-books.json only if they are not)',
            r['maybeAlreadyInApp'],
            lambda m: f'{by(m["record"])}  ≈  {m["inApp"]["title"]} (id {m["inApp"]["id"]})')
    if r['maybeAlreadyInApp']:
        L.append('  Answer once in matches.json beside these files, and the next scan remembers:')
        L.append('  {"same": {"<title on the left>": <id on the right>}, "different": ["<title on the left>"]}')
    section('New films and shows, to import from new-media.json', r['newMedia'],
            lambda m: f'{m["title"]}{" (" + m["year"] + ")" if m.get("year") else ""}  [{m["type"]}'
                      f'{", seasons " + compress(m["copies"][0]["seasons"]) if m["copies"][0].get("seasons") else ""}]')
    idtxt = lambda d: ', '.join(f'{k.upper()} {v}' for k, v in d.items() if k in ('isbn', 'asin') and v)
    section('Copies to add by hand (book is in the app, this format is not)', r['bookCopiesToAdd'],
            lambda b: f'{by(b)}: add ' + ' and '.join(
                f + (f' ({idtxt(b["ids"][f])})' if b['ids'].get(f) else '') for f in b['add']))
    section('ISBN / ASIN to add by hand (the copy is in the app without it)', r['identifiersToAdd'],
            lambda b: f'{by(b)} [{b["format"]}]: {idtxt(b)}')
    section('Seasons to add by hand', r['seasonsToAdd'],
            lambda m: f'{m["title"]}: seasons {compress(m["addSeasons"])}')
    if have_books:
        section('In the app as an ebook or audiobook, not found on the server', r['booksNotOnServer'],
                lambda b: f'{by(b)}  [{", ".join(b["recordedAs"])}]')
    if have_media:
        section('In the app, not found on the server', r['mediaNotOnServer'],
                lambda m: f'{m["title"]}{" (" + str(m["year"]) + ")" if m.get("year") else ""}  [{m["type"]}]')
    section('Duplicates on disk', r['duplicatesOnDisk'], lambda d: f'{by(d)} [{d["format"]}]: {" | ".join(d["in"])}')
    section('Needs a look', r['needsALook'], lambda b: f'{b["title"]}: {b["why"]} ({"; ".join(b["files"][:2])})')
    if r['problems']:
        section('Problems', r['problems'], str)
    return '\n'.join(L) + '\n'


if __name__ == '__main__':
    main()
