#!/usr/bin/env python3
"""One-time, reviewed Pole bootstrap. No passwords, backups, runner, or new ports."""
import argparse
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess

def install(source, public_key, root, origin, project):
    if os.geteuid() != 0:
        raise RuntimeError('ROOT_REQUIRED_FOR_ONE_TIME_INSTALL')
    if not re.fullmatch(r'ssh-ed25519 [A-Za-z0-9+/]{40,100}={0,2}(?: [a-zA-Z0-9._-]+)?', public_key):
        raise RuntimeError('INVALID_PUBLIC_KEY')
    source, root = Path(source), Path(root).resolve()
    if not all((root / key / '.git').is_dir() for key in ['front', 'backend']):
        raise RuntimeError('EXISTING_CHART_CHECKOUTS_REQUIRED')
    directory = Path('/usr/local/lib/chart-actions')
    directory.mkdir(mode=0o755, parents=True, exist_ok=True)
    for name in ['actions_gateway.py', 'actions_release.py']:
        data = (source / name).read_bytes()
        compile(data, name, 'exec')
        output = directory / name
        output.write_bytes(data)
        output.chmod(0o755)
    launcher = Path('/usr/local/sbin/chart-actions-gateway')
    launcher.write_text('#!/bin/sh\nexec /usr/bin/python3 /usr/local/lib/chart-actions/actions_gateway.py "$@"\n')
    launcher.chmod(0o755)
    account = 'chart-deploy'
    try:
        user = pwd.getpwnam(account)
    except KeyError:
        subprocess.run(['useradd', '--system', '--create-home', '--home-dir', '/var/lib/chart-deploy', '--shell', '/bin/sh', account], check=True)
        user = pwd.getpwnam(account)
    if user.pw_uid == 0 or user.pw_dir != '/var/lib/chart-deploy':
        raise RuntimeError('UNEXPECTED_EXISTING_DEPLOY_ACCOUNT')
    subprocess.run(['usermod', '--lock', account], check=True)
    ssh = Path(user.pw_dir) / '.ssh'
    ssh.mkdir(mode=0o700, exist_ok=True)
    os.chown(ssh, user.pw_uid, user.pw_gid)
    keyfile = ssh / 'authorized_keys'
    existing = keyfile.read_text() if keyfile.exists() else ''
    # sudo receives one quoted string, which the immutable Python gateway validates.
    key = ' '.join(public_key.split()[:2])
    forced = 'restrict,command="/usr/bin/sudo -n /usr/local/sbin/chart-actions-gateway \\"$SSH_ORIGINAL_COMMAND\\"" ' + key + ' chart-actions\n'
    if key not in existing:
        keyfile.write_text(existing.rstrip() + ('\n' if existing else '') + forced)
    keyfile.chmod(0o600)
    os.chown(keyfile, user.pw_uid, user.pw_gid)
    policy = '/etc/sudoers.d/chart-deploy'
    text = 'chart-deploy ALL=(root) NOPASSWD: /usr/local/sbin/chart-actions-gateway\n'
    if Path(policy).exists() and Path(policy).read_text() != text:
        raise RuntimeError('EXISTING_SUDO_POLICY_REQUIRES_REVIEW')
    temporary = Path('/etc/sudoers.d/.chart-deploy.tmp')
    temporary.write_text(text)
    temporary.chmod(0o440)
    subprocess.run(['visudo', '-cf', str(temporary)], check=True, stdout=subprocess.DEVNULL)
    temporary.replace(policy)
    config = {'root': str(root), 'origin': origin, 'project': project, 'state': '/var/lib/chart-actions/state.json', 'pairAttempts': 20}
    target = Path('/etc/chart-actions.json')
    target.write_text(json.dumps(config))
    target.chmod(0o600)
    print(json.dumps({'status': 'installed', 'account': account, 'forcedCommandOnly': True, 'backups': False, 'newPublicPorts': False}))

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', required=True)
    parser.add_argument('--public-key-file', required=True)
    parser.add_argument('--root', default='/opt/chart')
    parser.add_argument('--origin', default='https://gold.darvishipioneers.com')
    parser.add_argument('--project', default='chart')
    args = parser.parse_args()
    install(args.source, Path(args.public_key_file).read_text().strip(), args.root, args.origin, args.project)
