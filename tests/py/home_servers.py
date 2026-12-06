# Drives scan_library.py and scan_jellyfin.py against throwaway data and fake
# Audiobookshelf / Jellyfin servers, and prints what they wrote as one JSON
# object for tests/suites/home-server-links.test.js to check.
import json, os, sqlite3, subprocess, sys, tempfile, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
tmp = Path(tempfile.mkdtemp(prefix='homesrv-'))

# ── Calibre library: two books ─────────────────────────────────────────
cal = tmp / 'Calibre'; cal.mkdir()
db = sqlite3.connect(cal / 'metadata.db')
db.executescript('''
CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, timestamp TEXT, series_index REAL);
CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER, author INTEGER);
CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE books_series_link (id INTEGER PRIMARY KEY, book INTEGER, series INTEGER);
CREATE TABLE ratings (id INTEGER PRIMARY KEY, rating INTEGER);
CREATE TABLE books_ratings_link (id INTEGER PRIMARY KEY, book INTEGER, rating INTEGER);
INSERT INTO books VALUES (7, 'Dune', '2024-01-02', 1), (9, 'Neuromancer', '2024-01-01', 1);
INSERT INTO authors VALUES (1, 'Frank Herbert'), (2, 'William Gibson');
INSERT INTO books_authors_link VALUES (1, 7, 1), (2, 9, 2);
''')
db.commit(); db.close()

# ── ABS metadata folder: Dune (also in Calibre) and one audio-only book ─
absmeta = tmp / 'metadata'
for item_id, title, author in (('li_dune1', 'Dune', 'Frank Herbert'), ('li_proj2', 'Project Hail Mary', 'Andy Weir')):
    d = absmeta / 'items' / item_id; d.mkdir(parents=True)
    (d / 'metadata.json').write_text(json.dumps({'title': title, 'authors': [author], 'narrators': ['N. Arrator']}))

# ── Fake Audiobookshelf API ────────────────────────────────────────────
ABS_ITEMS = [
    {'id': 'li_dune1', 'media': {'metadata': {'title': 'Dune', 'authorName': 'Frank Herbert', 'narratorName': 'Scott Brick'}, 'numAudioFiles': 3, 'duration': 80000}},
    {'id': 'li_ebook', 'media': {'metadata': {'title': 'Ebook Only On ABS', 'authorName': 'A. Writer'}, 'ebookFormat': 'epub', 'numAudioFiles': 0, 'duration': 0}},
    {'id': 'li_both9', 'media': {'metadata': {'title': 'Both Kinds', 'authorName': 'B. Writer', 'narratorName': 'C. Reader'}, 'ebookFormat': 'pdf', 'numAudioFiles': 2, 'duration': 500}},
    {'id': 'li_pod01', 'media': {'metadata': {'title': 'A Podcast'}}},   # not in a book library: must not be asked for
]
JF_ITEMS = [
    {'Id': 'jf-movie-603', 'Name': 'The Matrix', 'Type': 'Movie', 'ProductionYear': 1999, 'ProviderIds': {'Tmdb': '603'}},
    {'Id': 'jf-show-603',  'Name': 'Some Show',  'Type': 'Series', 'ProductionYear': 2010, 'ProviderIds': {'Tmdb': '603'}},   # same number, other type
    {'Id': 'jf-heat',      'Name': 'Heat',       'Type': 'Movie', 'ProductionYear': 1995, 'ProviderIds': {}},               # no TMDb id: title + year
    {'Id': 'jf-extra',     'Name': 'Not In App', 'Type': 'Movie', 'ProductionYear': 2001, 'ProviderIds': {}},
]
seen = []

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        seen.append((self.path, self.headers.get('Authorization'), self.headers.get('X-Emby-Token')))
        ok = self.headers.get('Authorization') == 'Bearer tok' or self.headers.get('X-Emby-Token') == 'jfkey'
        if not ok: self.send_response(401); self.end_headers(); return
        if self.path == '/api/libraries':
            body = {'libraries': [{'id': 'lib_b', 'mediaType': 'book'}, {'id': 'lib_p', 'mediaType': 'podcast'}]}
        elif self.path.startswith('/api/libraries/lib_b/items'):
            body = {'results': ABS_ITEMS[:3]}
        elif self.path.startswith('/Items'):
            body = {'Items': JF_ITEMS}
        else:
            self.send_response(404); self.end_headers(); return
        raw = json.dumps(body).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(raw)

srv = HTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_port}'

def run(script, *args, env=None):
    p = subprocess.run([sys.executable, '-B', str(REPO / script), *args], capture_output=True, text=True,
                       env={**os.environ, 'ABS_TOKEN': '', 'JELLYFIN_API_KEY': '', **(env or {})}, cwd=tmp)
    return p

def load(path):
    return json.loads(Path(path).read_text())

out = {}

# 1. Calibre + ABS metadata folder, with links
p = run('scan_library.py', '--calibre', str(cal), '--abs-metadata', str(absmeta),
        '--calibre-url', 'http://nas.lan:8083/', '--abs-url', 'http://nas.lan:13378', '--output', 'a.json')
out['a_status'] = p.returncode
out['a'] = {b['title']: b for b in load(tmp / 'a.json')}

# 2. No URLs given: nothing about links appears, as before
run('scan_library.py', '--calibre', str(cal), '--abs-metadata', str(absmeta), '--output', 'n.json')
out['n_has_links'] = any('links' in b for b in load(tmp / 'n.json'))

# 3. ABS through its API: ebook-only and audio+ebook items
p = run('scan_library.py', '--abs-url', URL, '--output', 'api.json', env={'ABS_TOKEN': 'tok'})
out['api_status'] = p.returncode
out['api'] = {b['title']: b for b in load(tmp / 'api.json')}
out['api_seen'] = [s[0] for s in seen if s[0].startswith('/api')]

# 4. A bad token fails loudly rather than writing an empty library
p = run('scan_library.py', '--abs-url', URL, '--output', 'bad.json', env={'ABS_TOKEN': 'wrong'})
out['bad_status'] = p.returncode
out['bad_written'] = (tmp / 'bad.json').exists()

# 5. Re-scan over an export: links typed in the app stay, and none repeat
exp = [{'id': 5, 'title': 'Dune', 'author': 'Frank Herbert', 'status': 'read', 'formats': ['audio'],
        'links': ['https://www.audible.com/pd/B002V0QK4C', 'http://nas.lan:8083/book/7']}]
(tmp / 'exp.json').write_text(json.dumps({'lastUpdatedOn': None, 'items': exp}))
run('scan_library.py', '--calibre', str(cal), '--calibre-url', 'http://nas.lan:8083', '--merge', 'exp.json', '--output', 'm.json')
out['m'] = {b['title']: b for b in load(tmp / 'm.json')}

# 6. Jellyfin
media = [
    {'id': 1, 'title': 'The Matrix', 'type': 'movie', 'year': '1999', 'tmdbId': 603},
    {'id': 2, 'title': 'Some Show', 'type': 'tv', 'year': '2010', 'tmdbId': 603, 'links': ['https://www.netflix.com/title/1']},
    {'id': 3, 'title': 'HEAT', 'type': 'movie', 'year': '1995'},
    {'id': 4, 'title': 'Not On Jellyfin', 'type': 'movie', 'year': '2020', 'tmdbId': 5},
]
(tmp / 'media.json').write_text(json.dumps({'lastUpdatedOn': 'x', 'items': media}))
p = run('scan_jellyfin.py', '--jellyfin-url', URL, '--merge', 'media.json', '--output', 'mj.json', env={'JELLYFIN_API_KEY': 'jfkey'})
out['jf_status'] = p.returncode; out['jf_stderr'] = p.stderr
doc = load(tmp / 'mj.json')
out['jf_wrapper'] = {k: v for k, v in doc.items() if k != 'items'}
out['jf'] = {m['title']: m for m in doc['items']}
p = run('scan_jellyfin.py', '--jellyfin-url', URL, '--merge', 'media.json', '--output', 'media.json', env={'JELLYFIN_API_KEY': 'jfkey'})
out['jf_same_file_status'] = p.returncode
p = run('scan_jellyfin.py', '--jellyfin-url', URL, '--merge', 'media.json', '--output', 'x.json')
out['jf_nokey_status'] = p.returncode

print(json.dumps(out))
