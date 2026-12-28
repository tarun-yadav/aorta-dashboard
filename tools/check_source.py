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
PRIVATE = re.compile(rb'/(?:Users|Volumes|home)/[A-Za-z0-9_. -]+/|(?<![A-Za-z0-9])(?:EU|JX)[0-9]{2,}(?![A-Za-z0-9])')
BANNED = {'local', 'data', 'artifacts', 'evidence', 'figures', 'reports', 'node_modules', '.venv', 'dist', 'build', '__pycache__'}
SUFFIXES = {'.stl', '.ply', '.obj', '.vtk', '.vtp', '.vtu', '.dcm', '.nii', '.npz', '.npy', '.pdf', '.zip', '.gz', '.tar', '.docx', '.pptx', '.xlsx', '.pem', '.key', '.csv'}
CONTROL = 'tests/data/manufactured_curvature_convergence.csv'
CONTROL_SHA256 = 'bba34811b5338b203a22e89de73b0a098931533f2d3ca0b9b38f1a749a0b446d'


def check(history=False):
    """Inspect staged blobs or complete reachable history; print paths only."""
    root = Path(subprocess.check_output(['git', 'rev-parse', '--show-toplevel'], text=True).strip())
    def git(*args):
        return subprocess.check_output(['git', '-C', str(root), *args])
    if history:
        pairs = [row.partition(' ')[::2] for row in git('rev-list', '--objects', '--all').decode().splitlines()]
    else:
        pairs = []
        for record in git('ls-files', '--stage', '-z').decode().split('\0'):
            if not record:
                continue
            meta, name = record.split('\t', 1)
            mode, oid, stage = meta.split()
            if mode not in {'100644', '100755'} or stage != '0':
                raise ValueError(f'nonregular or conflicted source: {name}')
            pairs.append((oid, name))
    failures = []
    for oid, name in pairs:
        kind = git('cat-file', '-t', oid).decode().strip()
        if kind == 'tree':
            for record in git('ls-tree', '-z', oid).split(b'\0'):
                if not record:
                    continue
                meta, entry = record.split(b'\t', 1)
                if meta.split()[0] in {b'120000', b'160000'}:
                    failures.append(f'{name}/{entry.decode(errors="replace")}: nonregular source in history')
            continue
        if kind not in {'blob', 'commit', 'tag'}:
            continue
        size = int(git('cat-file', '-s', oid))
        label = name or f'{kind}:{oid[:12]}'
        if size > 10 * 1024**2:
            failures.append(f'{label}: oversized source object');continue
        if name and name != CONTROL:
            path = Path(name)
            if (set(path.parts) & BANNED or path.suffix.lower() in SUFFIXES
                    or path.name.startswith('.env') and path.name != '.env.example'):
                failures.append(f'{label}: private/generated file type or location')
        content = git('cat-file', kind, oid)
        try:
            content.decode('utf-8')
            binary = b'\0' in content
        except UnicodeError:
            binary = True
        if binary:
            failures.append(f'{label}: binary source requires explicit review')
        if name == CONTROL and hashlib.sha256(content).hexdigest() != CONTROL_SHA256:
            failures.append(f'{label}: unreviewed manufactured control')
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
    return check(parser.parse_args().history)


if __name__ == '__main__':
    raise SystemExit(main())
