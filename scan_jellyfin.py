#!/usr/bin/env python3
"""
scan_jellyfin.py — Add "Where I own this" links to your films and TV from Jellyfin.

Takes the Movies & TV export from the app (⋯ → Export), finds each title in
your Jellyfin library, and writes the same file back with a link to its
Jellyfin page added. Nothing is removed and no titles are added: a title
Jellyfin has and the app does not is only counted.

Usage:
    JELLYFIN_API_KEY=<key> python scan_jellyfin.py \
        --jellyfin-url http://192.168.1.20:8096 \
        --merge media-export.json \
        --output media-with-links.json

Then import the output in the app. Make the key in Jellyfin: Dashboard →
API Keys. Prefer the environment variable to --jellyfin-key: a key on the
command line stays in your shell history.

How a title is matched:
    1. By TMDb id, when both sides have one (the app stores it when you pick
       a film or show from TMDb search; Jellyfin stores it when its metadata
       came from TMDb). Movies and shows are numbered separately by TMDb, so
       the type has to agree as well.
    2. Otherwise by title and year.
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
from pathlib import Path

from scan_library import _get_json, normalize_key, server_link, union_links

JELLYFIN_TYPES = {'movie': 'Movie', 'tv': 'Series'}


def jellyfin_link(base, item_id):
    # The address Jellyfin's own web client shows for an item's page. Newer
    # builds also open the older "#!/" form, so one spelling covers both.
    return server_link(base, f'web/index.html#!/details?id={item_id}')


def read_jellyfin(base, key):
    """Every Movie and Series Jellyfin holds: [{Id, Name, ProductionYear, ProviderIds, Type}]."""
    q = urllib.parse.urlencode({
        'Recursive': 'true',
        'IncludeItemTypes': 'Movie,Series',
        'Fields': 'ProviderIds,ProductionYear',
    })
    data = _get_json(f"{base.rstrip('/')}/Items?{q}", {'X-Emby-Token': key})
    return data.get('Items', [])


def attach_links(records, jf_items, base):
    """
    Adds a Jellyfin link to every record that has a match. Returns
    (matched record count, number of Jellyfin items no record matched).
    """
    by_tmdb, by_title = {}, {}
    for it in jf_items:
        tmdb = (it.get('ProviderIds') or {}).get('Tmdb')
        if tmdb:
            by_tmdb[(it['Type'], str(tmdb))] = it
        by_title[(it['Type'], normalize_key(it.get('Name'), str(it.get('ProductionYear') or '')))] = it

    used, matched = set(), 0
    for rec in records:
        jf_type = JELLYFIN_TYPES.get(rec.get('type'))
        if not jf_type:
            continue
        hit = None
        if rec.get('tmdbId') not in (None, ''):
            hit = by_tmdb.get((jf_type, str(rec['tmdbId'])))
        if hit is None:
            hit = by_title.get((jf_type, normalize_key(rec.get('title'), str(rec.get('year') or ''))))
        link = jellyfin_link(base, hit['Id']) if hit else None
        if not link:
            continue
        used.add(hit['Id'])
        rec['links'] = union_links(rec.get('links'), [link])
        matched += 1
    return matched, len({i['Id'] for i in jf_items} - used)


def main():
    ap = argparse.ArgumentParser(description='Add Jellyfin links to a Movies & TV export',
                                 formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__)
    ap.add_argument('--jellyfin-url', metavar='URL', required=True, help='e.g. http://192.168.1.20:8096')
    ap.add_argument('--jellyfin-key', metavar='KEY', default=os.environ.get('JELLYFIN_API_KEY'),
                    help='Jellyfin API key (or set $JELLYFIN_API_KEY)')
    ap.add_argument('--merge', metavar='PATH', required=True, help="The app's Movies & TV export")
    ap.add_argument('--output', metavar='PATH', required=True, help='Where to write the result (never the input file)')
    args = ap.parse_args()

    if not args.jellyfin_key:
        ap.error('Give an API key: --jellyfin-key or $JELLYFIN_API_KEY')
    if not server_link(args.jellyfin_url, ''):
        ap.error('--jellyfin-url must start with http:// or https://')
    if Path(args.output).resolve() == Path(args.merge).resolve():
        ap.error('--output must be a different file from --merge')

    with open(args.merge, encoding='utf-8') as f:
        doc = json.load(f)
    records = doc.get('items', []) if isinstance(doc, dict) else doc

    try:
        jf_items = read_jellyfin(args.jellyfin_url, args.jellyfin_key)
    except (urllib.error.URLError, ValueError, OSError) as e:
        print(f'[jellyfin] FAILED: {e}', file=sys.stderr)
        sys.exit(1)

    matched, extra = attach_links(records, jf_items, args.jellyfin_url)
    print(f'[jellyfin] {len(jf_items)} items · linked {matched} of {len(records)} titles · '
          f'{extra} in Jellyfin not in your app', file=sys.stderr)

    with open(args.output, 'w', encoding='utf-8') as f:
        json.dump(doc, f, indent=2, ensure_ascii=False)
    print(f'Wrote {args.output}', file=sys.stderr)


if __name__ == '__main__':
    main()
