"""Portable release identity. No credentials, containers, or mutable runtime files."""
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess

ASSETS = 'releases/mobile/'

def fingerprint(repo, working=False):
    repo = Path(repo)
    args = ['git', 'ls-files', '-z', '--cached']
    if working:
        args += ['--others', '--exclude-standard']
    names = set(subprocess.check_output(args, cwd=repo).split(b'\0'))
    digest = hashlib.sha256()
    for raw in sorted(names):
        if not raw:
            continue
        name = os.fsdecode(raw)
        if name.startswith(ASSETS):
            continue
        file = repo / name
        if not file.exists() and not file.is_symlink():
            continue  # A locally deleted tracked file must match its eventual commit.
        mode = file.lstat().st_mode
        if stat.S_ISLNK(mode):
            content = os.fsencode(os.readlink(file))
            kind = b'link'
        elif stat.S_ISREG(mode):
            content = file.read_bytes()
            kind = b'exec' if mode & 0o111 else b'file'
        else:
            raise RuntimeError('UNSUPPORTED_SOURCE_FILE')
        digest.update(raw + b'\0' + kind + b'\0' + hashlib.sha256(content).digest())
    return digest.hexdigest()

def staged_input(front, backend, pair):
    """Resolve only committed, bounded mobile files from the private front repo."""
    import base64
    root = Path(front) / ASSETS
    if root.is_symlink() or root.resolve() != Path(front).resolve() / ASSETS.rstrip('/'):
        raise RuntimeError('INVALID_STAGED_RELEASE_DIRECTORY')
    meta = root / 'current.json'
    if meta.is_symlink() or meta.stat().st_size > 250000:
        raise RuntimeError('INVALID_STAGED_RELEASE')
    staged = json.loads(meta.read_text())
    if staged.get('schema') != 1 or staged.get('kind') != 'chart-mobile-stage':
        raise RuntimeError('INVALID_STAGED_RELEASE')
    actual = {'front': fingerprint(front), 'backend': fingerprint(backend)}
    if staged.get('sourceDigests') != actual:
        raise RuntimeError('WAITING_FOR_PAIRED_RELEASE')
    images = []
    total = 0
    for image in staged.get('images', []):
        name = image.get('file', '')
        if not name or Path(name).name != name or not name.endswith('.png'):
            raise RuntimeError('INVALID_STAGED_IMAGE_PATH')
        file = root / name
        if file.is_symlink() or file.stat().st_size > 4 * 1024 * 1024:
            raise RuntimeError('INVALID_STAGED_IMAGE')
        data = file.read_bytes()
        total += len(data)
        if total > 30 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != image['sha256']:
            raise RuntimeError('STAGED_IMAGE_INTEGRITY')
        images.append({k: v for k, v in image.items() if k != 'file'} | {'data': base64.b64encode(data).decode()})
    files = []
    for name, repo in [('front', front), ('backend', backend)]:
        base = staged['base'][name]
        if not isinstance(base, str) or len(base) != 40 or any(c not in 'abcdef0123456789' for c in base):
            raise RuntimeError('INVALID_BASE_COMMIT')
        subprocess.run(['git', 'merge-base', '--is-ancestor', base, pair[name]], cwd=repo, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        paths = subprocess.check_output(['git', 'diff', '--name-only', '--diff-filter=ACDMRT', '-z', base, pair[name]], cwd=repo).split(b'\0')
        files.extend({'repo': name, 'path': os.fsdecode(p)} for p in paths if p)
    return {'staged': staged, 'images': images, 'commits': pair, 'sourceDigests': actual, 'files': files}

if __name__ == '__main__':
    import sys
    if len(sys.argv) not in [2, 3]:
        raise SystemExit('Usage: actions_release.py REPO [--working]')
    print(fingerprint(sys.argv[1], '--working' in sys.argv))
