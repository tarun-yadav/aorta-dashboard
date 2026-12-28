#!/usr/bin/env python3
"""Reject private inputs, generated artifacts and common credential signatures.

Run before committing; --history also scans all reachable Git objects. Dedicated
secret scanning and human review remain required before publication.
"""
import argparse
import hashlib
from pathlib import Path
import re
import subprocess

SECRET = re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{60,}|AKIA[0-9A-Z]{16}|(?:sk-proj-|sk-ant-api)[A-Za-z0-9_-]{20,}')
PRIVATE = re.compile(
    rb'/(?:Users|Volumes|home)/[A-Za-z0-9_. -]+/|(?<![A-Za-z0-9])(?:EU|JK|JX)[0-9]{2,}(?![A-Za-z0-9])',
    re.IGNORECASE,
)
EXCLUDED = {
    'local', 'private', 'data', 'datasets', 'scans', 'artifacts', 'evidence', 'figures',
    'reports', 'results', 'exports', 'output', 'tmp', 'node_modules', '.venv', 'dist',
    'build', '__pycache__', 'cache', 'coverage',
}
SOURCE_FILES = {
    '.gitignore', '.githooks/pre-commit', '.githooks/pre-push', '.github/workflows/ci.yml',
    'LICENSE', 'README.md',
    '.gitleaks.toml', 'index.html', 'workbench.html', 'vite.config.js',
    'package.json', 'package-lock.json',
}
SOURCE_DIRS = {
    'src': {'.css', '.js', '.glsl'}, 'scripts': {'.mjs'}, 'tests': {'.mjs'},
    'tools': {'.py'}, 'docs': {'.md'},
}
FIXTURES = {
    'public/demo/dataset-manifest.json':
        'c74a228e7d73dc5b0254347798620c2039a56d6a0c7d1b0b56ddedfd4288648a',
    'public/demo/display-meshes/demo-aorta-001.json':
        '9547d23dea259701b8010f90669a7989175fa01528098caea12fd5b5da10fd16',
    'public/demo/display-meshes/demo-aorta-002.json':
        'cdbbe741c2ca89288a9210ce1f20dc5948263a38cd589dadca14a932005e3aad',
    'public/demo/display-meshes/demo-aorta-003.json':
        '9892cb87510b375dff498481eecb57e4dd375e0a7aa528ffebabda5f9d6985f6',
    'public/demo/spheres/demo-aorta-001.json':
        '5f9b48659eed3d440355f015ae21d11ef0746886de5956af306514c842020c9f',
    'public/demo/spheres/demo-aorta-002.json':
        '65653ebc333e3ee64626c7bc7553d71c3fe63e58f6c3d8d746b55f11ba9e940a',
    'public/demo/spheres/demo-aorta-003.json':
        'aca96c7f88f3f392282b6c12ae4bc17c2b7681455ac8e62c62433646c9bd3602',
}


def _allowed(name):
    if name in SOURCE_FILES or name in FIXTURES:
        return True
    path = Path(name)
    if len(path.parts) < 2 or any(
        part.lower() in EXCLUDED or part.startswith('.') for part in path.parts
    ):
        return False
    return path.suffix in SOURCE_DIRS.get(path.parts[0], ())


def _entries(records):
    # Both ls-files and ls-tree use NUL-terminated, unquoted paths with -z.
    for record in records.split(b'\0'):
        if not record:
            continue
        meta, name = record.split(b'\t', 1)
        mode, second, third = meta.decode().split()
        if mode not in {'100644', '100755'} or (second != 'blob' and third != '0'):
            raise ValueError('nonregular or conflicted source')
        yield third if second == 'blob' else second, name.decode()


def check(history=False, outgoing=()):
    """Inspect the index or every reachable revision without printing file contents."""
    root = Path(subprocess.check_output(['git', 'rev-parse', '--show-toplevel'], text=True).strip())

    def git(*args):
        return subprocess.check_output(['git', '-C', str(root), *args])

    if history:
        # A single blob can have several names, even in a deleted directory.
        trees = set(git('log', '--all', '--format=%T', *outgoing).decode().splitlines())
        pairs = {pair for tree in trees for pair in _entries(git('ls-tree', '-rz', tree))}
        named = {oid for oid, _ in pairs}
        objects = git('rev-list', '--objects', '--no-object-names', '--all', *outgoing).decode().splitlines()
        pairs.update((oid, '') for oid in objects if oid not in named)
    else:
        pairs = set(_entries(git('ls-files', '--stage', '-z')))

    failures = []
    for oid, name in pairs:
        kind = git('cat-file', '-t', oid).decode().strip()
        if kind == 'tree':
            continue
        label = name or f'{kind}:{oid[:12]}'
        if SECRET.search(name.encode()):
            label = f'{kind}:{oid[:12]}'
            failures.append(f'{label}: credential signature in path')
        if PRIVATE.search(name.encode()):
            label = f'{kind}:{oid[:12]}'
            failures.append(f'{label}: private identifier in path')
        if kind == 'blob' and not _allowed(name):
            failures.append(f'{label}: unapproved source path')
        if int(git('cat-file', '-s', oid)) > 10 * 1024**2:
            failures.append(f'{label}: oversized source object')
            continue
        content = git('cat-file', kind, oid)
        try:
            content.decode('utf-8')
            binary = b'\0' in content
        except UnicodeError:
            binary = True
        if binary:
            failures.append(f'{label}: binary source requires explicit review')
        if name in FIXTURES and hashlib.sha256(content).hexdigest() != FIXTURES[name]:
            failures.append(f'{label}: unreviewed demo fixture')
        if SECRET.search(content):
            failures.append(f'{label}: credential signature')
        if PRIVATE.search(content):
            failures.append(f'{label}: private identifier or machine path')
    for item in sorted(set(failures)):
        print(item)
    return int(bool(failures))


def main():
    """Return a failing exit status when review candidates are present."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--history', action='store_true')
    parser.add_argument('outgoing', nargs='*', help='additional outgoing Git object IDs')
    args = parser.parse_args()
    if args.outgoing and (not args.history or not all(
        re.fullmatch(r'[0-9a-f]{40}(?:[0-9a-f]{24})?', oid) for oid in args.outgoing
    )):
        parser.error('outgoing IDs require --history and full object IDs')
    return check(args.history, args.outgoing)


if __name__ == '__main__':
    raise SystemExit(main())
