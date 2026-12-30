#!/usr/bin/env python3
"""Read-only: compare a published site with a commit. usage: verify-site.py URL COMMIT [--skip-video]"""
import hashlib, subprocess, sys, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote

base, commit = sys.argv[1].rstrip('/'), sys.argv[2]
skip_video = '--skip-video' in sys.argv

def git(*a):
    return subprocess.run(['git', *a], check=True, capture_output=True).stdout

def lines(p):
    return [l for l in git('show', f'{commit}:{p}').decode().split('\n') if l.strip() and not l.startswith('#')]

tracked = dict((e.split('\t', 1)[1], e.split()[2]) for e in git('ls-tree', '-r', '-z', commit).decode().split('\0') if e)
public = lines('hosting/public-files.txt')

def get(path, method='GET'):
    req = urllib.request.Request(f'{base}/{quote(path, safe="/@")}', method=method, headers={'User-Agent': 'site-check'})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:
        return e.code, b'', e.headers

def blob_id(data):
    return hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()

def check(job):
    url, path = job
    if path is None:
        return None if get(url)[0] == 404 else f'should be 404: /{url}'
    if skip_video and path.startswith('videos/'):
        return None if get(url, 'HEAD')[0] == 200 else f'missing: /{url}'
    status, body, _ = get(url)
    return None if status == 200 and blob_id(body) == tracked[path] else f'wrong ({status}): /{url}'

jobs = [(p, p) for p in public] + [('', 'index.html')]
jobs += [(p[:-5], p) for p in public if p.endswith('.html') and p != '404.html']
jobs += [(p, None) for p in tracked if p not in public] + [('no-such-page', None)]
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None

def check_slash(path):
    # /name/ must not serve the page: "not found" (Pages) or a redirect to /name (Hosting).
    try:
        urllib.request.build_opener(NoRedirect).open(f'{base}/{quote(path)}/?q=1', timeout=60)
        return f'page loads with a trailing slash: /{path}/'
    except urllib.error.HTTPError as e:
        where = e.headers.get('Location') or ''
        ok = e.code == 404 or (e.code == 301 and where.endswith(f'/{path}?q=1'))
        return None if ok else f'wrong ({e.code} {where}): /{path}/'

slashed = [p[:-5] for p in public if p.endswith('.html') and p != '404.html']
with ThreadPoolExecutor(6) as pool:
    bad = [r for r in pool.map(check, jobs) if r] + [r for r in pool.map(check_slash, slashed) if r]
headers = get('index.html', 'HEAD')[2]
if headers.get('Cache-Control') != 'max-age=600':
    bad.append(f'Cache-Control is {headers.get("Cache-Control")}')
print(f'{len(jobs) + len(slashed)} addresses checked, {len(bad)} problems')
print('\n'.join(bad[:30]))
sys.exit(1 if bad else 0)
