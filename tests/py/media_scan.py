# Builds a throwaway media folder (audiobooks, ebooks, movies, shows) and app
# exports, runs scan_media.py over them, and prints what it wrote as one JSON
# object for tests/suites/media-scan.test.js to check.
import hashlib, json, os, sqlite3, subprocess, sys, tempfile, zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
tmp = Path(tempfile.mkdtemp(prefix='mediascan-'))
root = tmp / 'media'


def touch(rel, data=b'x'):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)
    return p


def epub(rel, title, author, isbn=''):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(p, 'w') as z:
        z.writestr('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
                   '<rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>')
        z.writestr('OEBPS/content.opf', '<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/">'
                   f'<metadata><dc:title>{title}</dc:title><dc:creator>{author}</dc:creator>'
                   f'<dc:identifier id="uid">urn:uuid:1234</dc:identifier>'
                   + (f'<dc:identifier opf:scheme="ISBN" xmlns:opf="http://www.idpf.org/2007/opf">{isbn}</dc:identifier>' if isbn else '')
                   + '</metadata></package>')


# ── ebooks/: Calibre's own config folder, a Calibre library, loose files ──
touch('ebooks/.config/calibre/global.py')
cal = root / 'ebooks' / 'Calibre Library'; cal.mkdir(parents=True)
db = sqlite3.connect(cal / 'metadata.db')
db.executescript('''
CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, timestamp TEXT, pubdate TEXT, series_index REAL, path TEXT, uuid TEXT);
CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER, author INTEGER);
CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE books_series_link (id INTEGER PRIMARY KEY, book INTEGER, series INTEGER);
CREATE TABLE ratings (id INTEGER PRIMARY KEY, rating INTEGER);
CREATE TABLE books_ratings_link (id INTEGER PRIMARY KEY, book INTEGER, rating INTEGER);
CREATE TABLE data (id INTEGER PRIMARY KEY, book INTEGER, format TEXT, name TEXT);
CREATE TABLE identifiers (id INTEGER PRIMARY KEY, book INTEGER, type TEXT, val TEXT);
INSERT INTO books (id, title, timestamp, pubdate, series_index, path) VALUES
  (1, 'Dune', '2024', '1965-08-01', 1, 'Frank Herbert/Dune (1)'),
  (2, 'Neuromancer', '2024', '0101-01-01', 1, 'William Gibson/Neuromancer (2)'),
  (3, 'The Way of Kings', '2024', '2010-08-31', 1, 'Brandon Sanderson/The Way of Kings (3)'),
  (4, 'Dune', '2024', '1965-08-01', 1, 'Frank Herbert/Dune (4)'),
  (5, 'Empty Entry', '2024', '2000-01-01', 1, 'X/Empty Entry (5)'),
  (6, 'One-Punch Man, Vol. 1', '2024', '2015-01-01', 1, 'ONE/One-Punch Man, Vol. 1 (6)'),
  (7, 'One-Punch Man, Vol. 2', '2024', '2015-01-01', 2, 'ONE/One-Punch Man, Vol. 2 (7)'),
  (8, 'Star Wars From a Certain Point of View', '2024', '2017-10-03', 1, 'B/SW (8)'),
  (9, 'The Annotated Sword of Shannara: 35th Anniversary Edition', '2024', '2012-01-01', 1, 'TB/A (9)'),
  (10, 'The Darkness Compendium, Volume 2', '2024', '2019-01-01', 1, 'PH/D (10)'),
  (11, 'Dune Messiah', '2024', '1969-01-01', 1, 'Frank Herbert/Dune Messiah (11)'),
  (12, 'Thrawn Ascendancy I: Chaos Rising', '2024', '2020-01-01', 1, 'TZ/C (12)');
UPDATE books SET uuid = 'uuid-' || id;
INSERT INTO authors VALUES (1, 'Frank Herbert'), (2, 'William Gibson'), (3, 'Brandon Sanderson'), (4, 'X'), (5, 'ONE'),
                           (6, 'Ben Blacker'), (7, 'Terry Brooks'), (8, 'Phil Hester'), (9, 'Timothy Zahn');
INSERT INTO books_authors_link VALUES (1, 1, 1), (2, 2, 2), (3, 3, 3), (4, 4, 1), (5, 5, 4), (6, 6, 5), (7, 7, 5),
                                      (8, 8, 6), (9, 9, 7), (10, 10, 8), (11, 11, 1), (12, 12, 9);
INSERT INTO series VALUES (1, 'The Stormlight Archive'), (2, 'One-Punch Man');
INSERT INTO books_series_link VALUES (1, 3, 1), (2, 6, 2), (3, 7, 2);
INSERT INTO ratings VALUES (1, 8);
INSERT INTO books_ratings_link VALUES (1, 2, 1);
INSERT INTO data VALUES (1, 1, 'EPUB', 'Dune'), (2, 1, 'MOBI', 'Dune'), (3, 2, 'EPUB', 'n'), (4, 3, 'AZW3', 'w'),
                        (5, 4, 'EPUB', 'Dune'), (6, 6, 'CBZ', 'o'), (7, 7, 'CBZ', 'o'),
                        (8, 8, 'EPUB', 's'), (9, 9, 'EPUB', 'a'), (10, 10, 'CBZ', 'd'), (11, 11, 'EPUB', 'm'), (12, 12, 'EPUB', 'c');
INSERT INTO identifiers VALUES (1, 3, 'isbn', '978-0-7653-2635-5'), (2, 3, 'amazon', 'B003P2WO5E'),
                               (3, 1, 'isbn', '9780441013593'), (4, 2, 'isbn', '0441569595');
''')
db.commit(); db.close()
touch('ebooks/Calibre Library/Frank Herbert/Dune (1)/Dune.epub')
touch('ebooks/Calibre Library/Frank Herbert/Dune (1)/Dune.mobi')
# Loose: mobi + epub of one book, named Author - Title; an epub with its own metadata
touch('ebooks/Loose/Peter Clines - Ex-Heroes.epub')
touch('ebooks/Loose/Peter Clines - Ex-Heroes.mobi')
epub('ebooks/Loose/scan0042.epub', 'The Martian', 'Andy Weir', '978-0-553-41802-6')

# ── audiobooks/: Author/Title, Author/Series/N - Title {Narrator}, discs ──
touch('audiobooks/Frank Herbert/Dune/01.mp3'); touch('audiobooks/Frank Herbert/Dune/02.mp3')
touch('audiobooks/Brandon Sanderson/The Stormlight Archive/Vol 2 - Words of Radiance {Michael Kramer, Kate Reading} [B00JHB1E1Q]/a.m4b')
touch('audiobooks/Andy Weir/Project Hail Mary/CD1/t1.mp3'); touch('audiobooks/Andy Weir/Project Hail Mary/CD2/t1.mp3')
touch('audiobooks/Andy Weir/Project Hail Mary/Project Hail Mary.epub')
touch('audiobooks/Andy Weir/Artemis.m4b')   # a single-file book straight in its author folder
# OpenAudible's folder names: title, ASIN (or ISBN-10), then the audio format
touch('audiobooks/Edward Abbey/Desert Solitaire B006NT3LTE LC 64 22050 Stereo/a.m4b')
touch('audiobooks/Nick Brokhausen/We Few 1977330894 LC 128 44100 Stereo/a.m4b')
touch('audiobooks/The Great Courses/The History of Ancient Egypt/a.mp3')
# OpenAudible single files straight in an author folder. Audiobookshelf makes
# that folder one item named after the author, with the book's ASIN.
touch('audiobooks/Mark Adams/Turn Right at Machu Picchu B004XYZ123 LC 64 22050 Stereo.m4b')
touch('audiobooks/Thomas Cleary/Thomas Cleary.mp3')   # a file named only for its author
# "Store metadata with item": Audiobookshelf's metadata.json beside the audio
touch('audiobooks/Andy Weir/Project Hail Mary/metadata.json',
      json.dumps({'title': 'Project Hail Mary', 'authors': ['Andy Weir'], 'narrators': ['Ray Porter'],
                  'isbn': '9780593135228', 'asin': 'B08G9PRS1K'}).encode())
# Audiobookshelf's own metadata folder (outside the media folder)
absmeta = tmp / 'absmeta'
for item, meta in (('li_art', {'title': 'Artemis', 'authors': ['Andy Weir'], 'narrators': ['Rosario Dawson'], 'isbn': '978-1-5247-7952-0', 'asin': 'B0728ZY6X4'}),
                   ('li_dune', {'title': 'Dune', 'authors': ['Frank Herbert'], 'isbn': '9781427201430', 'asin': 'B002V1OF70'}),
                   ('li_adams', {'title': 'Mark Adams', 'authors': ['Mark Adams'], 'asin': 'B004XYZ123'})):
    (absmeta / 'items' / item).mkdir(parents=True)
    (absmeta / 'items' / item / 'metadata.json').write_text(json.dumps(meta))

# Audiobookshelf's database, beside that folder: which item each folder is.
def abs_db(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    d = sqlite3.connect(path)
    d.executescript("""CREATE TABLE libraryItems (id TEXT, path TEXT, relPath TEXT, mediaId TEXT, mediaType TEXT, authorNamesFirstLast TEXT);
                       CREATE TABLE books (id TEXT, title TEXT, isbn TEXT, asin TEXT, narrators TEXT);""")
    for i, (item, rel, title, author, isbn, asin, narr) in enumerate(rows):
        d.execute('INSERT INTO libraryItems VALUES (?,?,?,?,?,?)', (item, '/audiobooks/' + rel, rel, f'b{i}', 'book', author))
        d.execute('INSERT INTO books VALUES (?,?,?,?,?)', (f'b{i}', title, isbn, asin, json.dumps(narr)))
    d.commit(); d.close()


# ── movies/ and shows/ ──
touch('movies/The Matrix (1999) [tmdbid-603]/The Matrix (1999).mkv')
touch('movies/The Matrix (1999) [tmdbid-603]/Extras/Making Of.mkv')
touch('movies/Blade Runner 2049 (2017)/Blade Runner 2049 (2017).mkv')
touch('movies/Heat (1995)/Disc 1/heat.mkv'); touch('movies/Heat (1995)/Disc 2/heat.mkv')
touch('movies/Alien.1979.1080p.BluRay.x264.mkv')
touch('movies/Alien.1979.1080p.BluRay.x264-sample.mkv')
touch('shows/The Expanse (2015)/Season 01/The Expanse S01E01.mkv')
touch('shows/The Expanse (2015)/Season 02/ep.mkv')
touch('shows/The Expanse (2015)/Season 03/The.Expanse.S03E01.mkv')
touch('shows/The Expanse (2015)/Specials/S00E01.mkv')
touch('shows/Severance (2022)/Severance S01E01.mkv')

# ── The app's exports ──
books = [
    # Dune: in the app as audio and physical; the server adds an ebook
    {'id': 100, 'title': 'Dune', 'author': 'Herbert, Frank', 'status': 'read',
     'copies': [{'id': 'physical-1', 'format': 'physical'}, {'id': 'audio-1', 'format': 'audio'}]},
    # Words of Radiance, matched by ASIN despite the different title spelling; already audio
    {'id': 101, 'title': 'Words Of Radiance (Stormlight 2)', 'author': 'Sanderson',
     'copies': [{'format': 'audio', 'asin': 'B00JHB1E1Q'}]},
    # An old-style record, formats only
    {'id': 102, 'title': 'Neuromancer', 'author': 'William Gibson', 'formats': ['ebook']},
    # In the app as an ebook; nowhere on the server
    {'id': 103, 'title': 'Snow Crash', 'author': 'Neal Stephenson', 'copies': [{'format': 'ebook'}]},
    # Physical only, not on the server: not worth a mention
    {'id': 104, 'title': 'Paper Only', 'author': 'A. Writer', 'copies': [{'format': 'physical'}]},
    # Titles the server spells otherwise
    {'id': 110, 'title': 'Desert Solitaire', 'subtitle': 'A Season in the Wilderness', 'author': 'Edward Abbey',
     'copies': [{'format': 'physical'}, {'format': 'audio', 'asin': 'B006NT3LTE'}]},
    {'id': 111, 'title': 'We Few', 'author': 'Nick Brokhausen', 'copies': [{'format': 'audio', 'asin': '1977330894'}]},
    {'id': 112, 'title': 'The History of Ancient Egypt', 'author': 'Bob Brier, The Great Courses', 'copies': [{'format': 'audio'}]},
    {'id': 113, 'title': 'Darkness Compendium Vol. 2', 'author': 'Paul Jenkins, Phil Hester', 'copies': [{'format': 'ebook'}]},
    {'id': 114, 'title': 'From a Certain Point of View: A New Hope', 'author': 'Ben Blacker, Glen Weldon', 'copies': [{'format': 'ebook'}]},
    {'id': 115, 'title': 'The Annotated Sword of Shannara', 'author': 'Terry Brooks', 'copies': [{'format': 'ebook'}]},
    {'id': 116, 'title': 'Chaos Rising', 'author': 'Timothy Zahn', 'copies': [{'format': 'ebook'}]},
]
media = [
    {'id': 200, 'title': 'The Matrix', 'type': 'movie', 'year': '1999', 'tmdbId': 603, 'copies': [{'format': 'bluray'}]},
    {'id': 201, 'title': 'The Expanse', 'type': 'tv', 'year': '2015', 'copies': [{'format': 'bluray', 'seasons': [1]}]},
    {'id': 202, 'title': 'HEAT', 'type': 'movie', 'year': '1995'},
    {'id': 203, 'title': 'Casablanca', 'type': 'movie', 'year': '1942', 'copies': [{'format': 'digital'}]},
    # Held only as discs or streaming: never looked for on the server.
    {'id': 204, 'title': 'Stalker', 'type': 'movie', 'year': '1979', 'copies': [{'format': 'bluray'}, {'format': 'dvd'}]},
    {'id': 205, 'title': 'Ran', 'type': 'movie', 'year': '1985', 'formats': ['dvd']},
    {'id': 206, 'title': 'Twin Peaks', 'type': 'tv', 'year': '1990', 'copies': [{'format': 'streaming'}]},
]
(tmp / 'books.json').write_text(json.dumps({'lastUpdatedOn': '2026-12-01T00:00:00Z', 'items': books}))
(tmp / 'media.json').write_text(json.dumps(media))   # a bare array, as the data repo stores it


def tree_state():
    """Every path, size and content hash under the media folder."""
    out = {}
    for p in sorted(root.rglob('*')):
        out[str(p.relative_to(root))] = hashlib.sha1(p.read_bytes()).hexdigest() if p.is_file() else 'dir'
    return out


def run(*args):
    return subprocess.run([sys.executable, '-B', str(REPO / 'scan_media.py'), '--root', str(root), '--abs-metadata', str(absmeta), *args],
                          capture_output=True, text=True, cwd=tmp)


before = tree_state()
out = {}
p = run('--books', str(tmp / 'books.json'), '--media', str(tmp / 'media.json'), '--out', str(tmp / 'out'))
out['status'], out['stderr'], out['stdout'] = p.returncode, p.stderr, p.stdout
out['unchanged'] = tree_state() == before
out['books_export_unchanged'] = json.loads((tmp / 'books.json').read_text())['items'] == books
for name in ('new-books.json', 'new-media.json', 'maybe-books.json', 'report.json'):
    f = tmp / 'out' / name
    out[name] = json.loads(f.read_text()) if f.exists() else None
out['report_txt'] = (tmp / 'out' / 'report.txt').read_text() if (tmp / 'out' / 'report.txt').exists() else ''

# Your answers in matches.json (beside the results) are remembered
(tmp / 'out' / 'matches.json').write_text(json.dumps({
    'same': {'Star Wars From a Certain Point of View': 114, 'Dune Messiah': 'Nonexistent Book'},
    'different': ['The Annotated Sword of Shannara: 35th Anniversary Edition'],
    # A film the scan found under another name than the app's: the app's
    # Server scan view writes this when you pick "Already in library".
    'sameMedia': {out['new-media.json']['items'][0]['title']: 203}}))
p = run('--books', str(tmp / 'books.json'), '--media', str(tmp / 'media.json'), '--out', str(tmp / 'out'))
rep2 = json.loads((tmp / 'out' / 'report.json').read_text())
out['answered'] = {'status': p.returncode,
                   'new': [b['title'] for b in rep2['newBooks']],
                   'maybe': [m['record']['title'] for m in rep2['maybeAlreadyInApp']],
                   'review': [x['why'] for x in rep2['needsALook']],
                   'matches_kept': (tmp / 'out' / 'matches.json').exists(),
                   'media_answered': out['new-media.json']['items'][0]['title'],
                   'media_answered_id': 203,
                   'new_media': [m['title'] for m in rep2['newMedia']],
                   'media_missing_ids': [m['id'] for m in rep2['mediaNotOnServer']],
                   'media_missing_before': [m['id'] for m in out['report.json']['mediaNotOnServer']]}

# Refuses to write inside a media folder
p = run('--out', str(root / 'ebooks' / 'scan'))
out['inside_status'] = p.returncode
out['inside_written'] = (root / 'ebooks' / 'scan').exists()

# No exports: everything counts as new; skipping folders works
p = run('--movies', 'none', '--shows', 'none', '--out', str(tmp / 'bare'))
out['bare_status'] = p.returncode
out['bare_books'] = json.loads((tmp / 'bare' / 'new-books.json').read_text())['items'] if p.returncode == 0 else None
out['bare_media'] = json.loads((tmp / 'bare' / 'new-media.json').read_text())['items'] if p.returncode == 0 else None

# --data: the data repo's folder, read in place of --books / --media
d = tmp / 'datarepo'; d.mkdir()
(d / 'books.json').write_text(json.dumps(books)); (d / 'media.json').write_text(json.dumps(media))
p = run('--data', str(d), '--out', str(tmp / 'viadata'))
out['data_status'] = p.returncode
via = lambda n: json.loads((tmp / 'viadata' / n).read_text()) if p.returncode == 0 else None
out['data_same'] = p.returncode == 0 and \
    [x['title'] for x in via('new-books.json')['items']] == [x['title'] for x in out['new-books.json']['items']] and \
    [x['title'] for x in via('new-media.json')['items']] == [x['title'] for x in out['new-media.json']['items']] and \
    via('report.json')['bookCopiesToAdd'] == out['report.json']['bookCopiesToAdd']
p = run('--data', str(tmp / 'nowhere'), '--out', str(tmp / 'x'))
out['data_missing_status'] = p.returncode

# scripts/nightly-scan.sh: pulls a data repo clone, scans, and commits the
# results into mediaLibrarySaveData/scan/ on main, only when they changed.
def git(*a, cwd=None):
    return subprocess.run(['git', '-c', 'init.defaultBranch=main', '-c', 'user.email=t@t', '-c', 'user.name=t', *a],
                          cwd=cwd, capture_output=True, text=True)

remote = tmp / 'remote.git'
git('init', '-q', '--bare', str(remote))
seed = tmp / 'seed'   # plays the app, writing its own files to main
git('clone', '-q', str(remote), str(seed))
lib = seed / 'mediaLibrarySaveData'
lib.mkdir()
(lib / 'books.json').write_text(json.dumps(books))
(lib / 'media.json').write_text(json.dumps(media))
git('add', '-A', cwd=seed); git('commit', '-qm', 'data', cwd=seed); git('push', '-q', 'origin', 'HEAD:main', cwd=seed)
# Answers left on the old scan-reports branch
old = tmp / 'old'
git('init', '-q', '-b', 'scan-reports', str(old))
(old / 'matches.json').write_text(json.dumps({'same': {'Star Wars From a Certain Point of View': 114}, 'different': []}))
git('add', '-A', cwd=old); git('commit', '-qm', 'answers', cwd=old); git('push', '-q', str(remote), 'scan-reports', cwd=old)
clone = tmp / 'pk'
git('clone', '-q', str(remote), str(clone))

def nightly():
    return subprocess.run(['bash', str(REPO / 'scripts' / 'nightly-scan.sh'), str(clone)], capture_output=True, text=True,
                          env={**os.environ, 'MEDIA_ROOT': str(root), 'GIT_CONFIG_GLOBAL': '/dev/null'})

def scan_commits():
    return [m for m in git('log', '--format=%s', 'main', cwd=remote).stdout.split('\n') if m.startswith('Media scan')]

def app_push(new_books):
    git('pull', '-q', 'origin', 'main', cwd=seed)
    (lib / 'books.json').write_text(json.dumps(new_books))
    git('commit', '-qam', 'app edit', cwd=seed); git('push', '-q', 'origin', 'HEAD:main', cwd=seed)

n1 = nightly(); c1 = len(scan_commits())
n2 = nightly(); c2 = len(scan_commits())
# The app adds Artemis (what the scan offered): the next night's results change.
books2 = books + [{'id': 105, 'title': 'Artemis', 'author': 'Andy Weir', 'copies': [{'format': 'audio'}]}]
app_push(books2)
# …and while that night's scan runs, the app pushes again: the first push is
# refused, and the script replays its commit on top and pushes once more.
hook = clone / '.git' / 'hooks' / 'pre-push'
hook.write_text(f'#!/bin/sh\n[ -f "{tmp}/raced" ] && exit 0\ntouch "{tmp}/raced"\n'
                f'cd "{seed}" && git pull -q origin main && echo "[]" > mediaLibrarySaveData/wishlist.json && '
                f'git add -A && git -c user.email=t@t -c user.name=t commit -qm "app edit 2" && git push -q origin HEAD:main\n')
hook.chmod(0o755)
n3 = nightly(); c3 = len(scan_commits())
tree = git('ls-tree', '-r', '--name-only', 'main', cwd=remote).stdout.split()
out['nightly'] = {
    'status': [n1.returncode, n2.returncode, n3.returncode], 'err': (n1.stderr + n2.stderr + n3.stderr)[-600:],
    'out1': n1.stdout, 'second': n2.stdout.strip(), 'raced': (tmp / 'raced').exists(),
    'commits': [c1, c2, c3], 'tree': sorted(tree),
    'app_files_kept': json.loads(git('show', 'main:mediaLibrarySaveData/books.json', cwd=remote).stdout) == books2
                      and git('show', 'main:mediaLibrarySaveData/wishlist.json', cwd=remote).stdout.strip() == '[]',
    'scan_touched_only_scan': all(f.startswith('mediaLibrarySaveData/scan/') for f in
                                  git('log', '--format=', '--name-only', '--grep=^Media scan', 'main', cwd=remote).stdout.split()),
    'artemis_gone': 'Artemis' not in git('show', 'main:mediaLibrarySaveData/scan/new-books.json', cwd=remote).stdout,
    'answer_used': 'Star Wars From a Certain Point of View' not in git('show', 'main:mediaLibrarySaveData/scan/maybe-books.json', cwd=remote).stdout,
}

# ── The matcher on its own: series-prefixed titles, formats, server ids ──
m2 = tmp / 'm2'
def touch2(rel):
    p = m2 / rel; p.parent.mkdir(parents=True, exist_ok=True); p.write_bytes(b'x')
for t in ('Eric Nylund/Eric Nylund - Halo: First Strike', 'Eric Nylund/Eric Nylund - Halo: Ghosts of Onyx',
          'Timothy Zahn/Timothy Zahn - Thrawn: Treason', 'Timothy Zahn/Timothy Zahn - Chaos Rising',
          'Ben Aaronovitch/Ben Aaronovitch - Whispers Underground', 'Pat Writer/Pat Writer - Star Wars™ Ships',
          'Ann Leckie/Ann Leckie - Ancillary Justice', 'Andy Weir/Andy Weir - Artemis', 'Jo Baker/Jo Baker - Longbourne House'):
    touch2(f'ebooks/{t}.epub')
for t in ('Ann Leckie/Ancillary Justice', 'Frank Herbert/dune_unabr_disc', 'Martha Wells/All Systems Red'):
    touch2(f'audiobooks/{t}/a.mp3')
both = [{'format': 'ebook'}, {'format': 'audio'}]
books3 = [
    {'id': 1, 'title': 'Halo: First Strike', 'author': 'Eric Nylund', 'copies': both[:1]},
    {'id': 2, 'title': 'Halo: Ghosts of Onyx', 'author': 'Eric Nylund', 'copies': both[:1]},
    {'id': 3, 'title': 'Halo: The Fall of Reach', 'author': 'Eric Nylund', 'copies': both[:1]},   # not there
    {'id': 4, 'title': 'Thrawn', 'author': 'Timothy Zahn', 'series': 'Thrawn #1', 'copies': both[:1]},   # not there
    {'id': 5, 'title': 'Thrawn Ascendancy I: Chaos Rising', 'author': 'Timothy Zahn', 'copies': both},   # ebook only
    {'id': 6, 'title': 'Whispers Under Ground', 'author': 'Ben Aaronovitch', 'copies': both[:1]},
    {'id': 7, 'title': 'Star Wars Ships', 'author': 'Lee Other, Pat Writer - introduction', 'copies': both[:1]},
    # One book held as two records, one per format
    {'id': 8, 'title': 'Ancillary Justice', 'author': 'Ann Leckie', 'copies': both[:1]},
    {'id': 9, 'title': 'Ancillary Justice', 'author': 'Ann Leckie', 'copies': both[1:]},
    {'id': 10, 'title': 'Dune', 'author': 'Frank Herbert', 'copies': both[1:]},
    {'id': 11, 'title': 'Longbourn', 'author': 'Jo Baker', 'copies': both[:1]},
    {'id': 12, 'title': 'Murderbot One', 'author': 'Martha Wells', 'copies': both},
    # The server's number for the same format: the same, as an ISBN-10, and another
    {'id': 13, 'title': 'Same Isbn', 'author': 'Ida Num', 'copies': [{'format': 'ebook', 'isbn': '0-441-56959-5'}]},
    {'id': 14, 'title': 'Other Isbn', 'author': 'Ida Num', 'copies': [{'format': 'ebook', 'isbn': '9780804429573'}]},
]
def epub2(rel, title, author, isbn):
    epub('../m2/' + rel, title, author, isbn)
epub2('ebooks/Ida Num/a.epub', 'Same Isbn', 'Ida Num', '9780441569595')
epub2('ebooks/Ida Num/b.epub', 'Other Isbn', 'Ida Num', '9780441013593')
abs2 = tmp / 'abs2' / 'metadata'; abs2.mkdir(parents=True)
abs_db(tmp / 'abs2' / 'config' / 'absdatabase.sqlite',
       [('item-dune', 'Frank Herbert/dune_unabr_disc', 'Dune', 'Frank Herbert', '', 'B002V1OF70', ['Scott Brick']),
        ('item-msr', 'Martha Wells/All Systems Red', 'All Systems Red', 'Martha Wells', '', '', [])])

def scan2(bks, answers=None):
    o = tmp / 'out2'; o.mkdir(exist_ok=True)
    (tmp / 'books3.json').write_text(json.dumps(bks))
    (o / 'matches.json').write_text(json.dumps(answers or {}))
    q = subprocess.run([sys.executable, '-B', str(REPO / 'scan_media.py'), '--root', str(m2), '--abs-metadata', str(abs2),
                        '--books', str(tmp / 'books3.json'), '--out', str(o)], capture_output=True, text=True, cwd=tmp)
    rep = json.loads((o / 'report.json').read_text()) if q.returncode == 0 else {'err': q.stderr[-800:]}
    return {**rep, 'links': json.loads((o / 'links.json').read_text()) if q.returncode == 0 else {},
            'imports': (o / 'new-books.json').read_text() if q.returncode == 0 else ''}

out['match'] = scan2(books3)
# Renamed in the app since: still found, by the server's id.
renamed = [{**b, 'title': 'Arrakis, a story'} if b['id'] == 10 else b for b in books3]
out['match_renamed'] = scan2(renamed)
msr = next(b['serverId'] for b in out['match']['scannedBooks'] if b['title'] == 'All Systems Red') if 'scannedBooks' in out['match'] else ''
out['match_answered'] = scan2(books3, {'same': {msr: 12}, 'notOnServer': {'3': ['ebook'], '12': ['ebook']}, 'keepIds': {'14': ['isbn:9780441013593']}})
out['isbn'] = subprocess.run([sys.executable, '-B', '-c', 'import scan_media as s; print(s.isbn13("0441569595"), s.isbn13("080442957X"))'],
                             capture_output=True, text=True, cwd=REPO).stdout.split()

print(json.dumps(out))
