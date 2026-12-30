#!/usr/bin/env python3
"""Build the Hosting folder from ONE COMMIT (never the working files). usage: build.py --repo DIR --commit SHA --out DIR"""
import argparse, json, os, posixpath, re, subprocess, sys
from urllib.parse import unquote

ap = argparse.ArgumentParser()
for a in ('repo', 'commit', 'out'):
    ap.add_argument('--' + a, required=True)
args = ap.parse_args()

def git(*a):
    return subprocess.run(['git', '-C', args.repo, *a], check=True, capture_output=True).stdout

def lines(path):
    text = git('show', f'{args.commit}:{path}').decode()
    return [l for l in text.split('\n') if l.strip() and not l.startswith('#')]

tracked = {}
for entry in git('ls-tree', '-r', '-z', args.commit).decode().split('\0'):
    if entry:
        meta, path = entry.split('\t', 1)
        mode, _, sha = meta.split()
        tracked[path] = (mode, sha)

public = lines('hosting/public-files.txt')
private = lines('hosting/private-paths.txt')
# Hidden files and folders are never published (GitHub Pages does not serve them either).
is_private = lambda p: any(s.startswith('.') for s in p.split('/')) or any(
    p.startswith(x) if x.endswith('/') else p == x for x in private)

errors = []
errors += [f'listed but not in the commit: {p}' for p in public if p not in tracked]
errors += [f'listed as public but private: {p}' for p in public if is_private(p)]
errors += [f'unclassified (add to public-files.txt or private-paths.txt): {p}'
           for p in tracked if p not in public and not is_private(p)]
errors += [f'not a regular file: {p}' for p in public if p in tracked and tracked[p][0] not in ('100644', '100755')]
if errors:
    sys.exit('BUILD REFUSED\n  ' + '\n  '.join(errors))

listed = set(public)
ref = re.compile(r'''(?:\b(?:src|href|poster|data-src)\s*=\s*|url\(\s*|\bfrom\s+|\bimport\s*\(?\s*|\bfetch\(\s*)(["'])([^"'<>{}$\n]+)\1''')
secret = re.compile(rb'BEGIN [A-Z ]*PRIVATE KEY|sk_live_[A-Za-z0-9]{20,}|rk_live_[A-Za-z0-9]{20,}|whsec_[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}')

site = os.path.join(args.out, 'site')
blobs = subprocess.Popen(['git', '-C', args.repo, 'cat-file', '--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
size = 0
missing = set()
for path in public:
    blobs.stdin.write((tracked[path][1] + '\n').encode()); blobs.stdin.flush()
    n = int(blobs.stdout.readline().split()[2])
    data = blobs.stdout.read(n); blobs.stdout.read(1)
    size += n
    if path.endswith(('.html', '.js', '.css', '.json')):
        if secret.search(data):
            errors.append(f'secret-like text in {path}')
        for _, target in ref.findall(data.decode('utf-8', 'replace')):
            target = unquote(target.split('#')[0].split('?')[0].strip())
            if not target or re.match(r'^[a-z][a-z0-9+.-]*:|^//', target, re.I):
                continue
            full = posixpath.normpath(target.lstrip('/') if target.startswith('/')
                                      else posixpath.join(posixpath.dirname(path), target))
            if full in tracked and full not in listed:
                errors.append(f'{path} uses {full}, which is not public')
            elif full not in tracked and posixpath.splitext(full)[1] in ('.js', '.css', '.png', '.jpg', '.mp3', '.mp4', '.html', '.svg', '.webp'):
                missing.add(f'{path} -> {full}')
    dest = os.path.join(site, path)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with open(dest, 'wb') as f:
        f.write(data)
if errors:
    sys.exit('BUILD REFUSED\n  ' + '\n  '.join(sorted(set(errors))))

# GitHub Pages serves /name for name.html; keep those addresses working without redirecting.
rewrites = [{'source': '/' + p[:-5], 'destination': '/' + p}
            for p in public if p.endswith('.html') and p != '404.html']
# GitHub Pages shows "not found" for /name/. Without this, Hosting serves the page there with
# broken relative links, so send it to /name instead (the query string is kept).
redirects = [{'source': r['source'] + '/', 'destination': r['source'], 'type': 301} for r in rewrites]
config = {'hosting': {
    'site': 'literacy-arcade',
    'public': 'site',
    'ignore': [],
    'rewrites': rewrites,
    'redirects': redirects,
    'trailingSlash': False,
    # Same two headers GitHub Pages sends today.
    'headers': [{'source': '**', 'headers': [
        {'key': 'Cache-Control', 'value': 'max-age=600'},
        {'key': 'Access-Control-Allow-Origin', 'value': '*'}]}],
}}
with open(os.path.join(args.out, 'firebase.json'), 'w') as f:
    json.dump(config, f, indent=2)
for m in sorted(missing)[:10]:
    print('note: reference to a file that does not exist today:', m)
print(f'built {len(public)} files, {size / 1e6:.0f} MB, {len(rewrites)} extensionless addresses')
