#!/usr/bin/env python3
"""Forced SSH command for Chart main deployments. No shell, upload, or backup API."""
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time
from urllib.parse import urlparse
from actions_release import staged_input

COMMAND = re.compile(r'chart-deploy (front|backend) ([a-f0-9]{40}) ([0-9]{1,24})')
CONFIG = Path('/etc/chart-actions.json')
IMAGE_ID = re.compile(r'sha256:[a-f0-9]{64}')
GATEWAY_VERSION = 2
BUILD_FREE_BYTES = 5 * 1024**3
SYSTEM_FREE_BYTES = 256 * 1024**2

class DeploymentError(RuntimeError):
    pass

def parse_command(value):
    match = COMMAND.fullmatch(value)
    if not match:
        raise DeploymentError('COMMAND_DENIED')
    return match.groups()

def run(args, cwd=None, env=None, data=None, timeout=120, capture=True):
    try:
        result = subprocess.run(args, cwd=cwd, env=env, input=data, text=True,
                                stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, timeout=timeout)
    except (subprocess.TimeoutExpired, OSError):
        raise DeploymentError('COMMAND_TIMEOUT_OR_UNAVAILABLE') from None
    if result.returncode:
        raise DeploymentError('COMMAND_FAILED')
    return (result.stdout or '').strip()

def report(stage, **fields):
    try:
        print(json.dumps({'stage': stage, **fields}), flush=True)
    except BrokenPipeError:
        # An intermittent Iran SSH link must not interrupt an active locked deployment.
        sys.stdout = open(os.devnull, 'w')

def checked_config(data):
    root = Path(data['root']).resolve()
    origin = urlparse(data['origin'])
    if not root.is_absolute() or root == Path('/') or not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,40}', data['project']):
        raise DeploymentError('INVALID_CONFIG')
    if origin.scheme != 'https' or not origin.hostname or origin.username or origin.password or origin.path not in ['', '/'] or origin.query or origin.fragment or origin.port:
        raise DeploymentError('INVALID_CONFIG')
    return root

def build_capacity(root, config, execute, env):
    docker_root = Path(execute(['docker', 'info', '--format', '{{.DockerRootDir}}'], cwd=root, env=env))
    minimum = config.get('minimumBuildFreeBytes', BUILD_FREE_BYTES)
    if not docker_root.is_absolute() or type(minimum) is not int or minimum < SYSTEM_FREE_BYTES:
        raise DeploymentError('INVALID_BUILD_CAPACITY_CONFIG')
    try:
        build_free = shutil.disk_usage(docker_root).free
        system_free = min(shutil.disk_usage(path).free for path in [Path('/'), root])
    except OSError:
        raise DeploymentError('BUILD_CAPACITY_UNAVAILABLE') from None
    return {'dockerFreeBytes': build_free, 'minimumBuildFreeBytes': minimum,
            'systemFreeBytes': system_free, 'minimumSystemFreeBytes': SYSTEM_FREE_BYTES,
            'ready': build_free >= minimum and system_free >= SYSTEM_FREE_BYTES}

def ensure_build_capacity(root, config, execute, env):
    capacity = build_capacity(root, config, execute, env)
    report('checked_build_capacity', **capacity)
    if not capacity['ready']:
        raise DeploymentError('INSUFFICIENT_BUILD_SPACE')

def inspect_built_image(service, expected_revision, project, execute, **options):
    image = execute(['docker', 'image', 'inspect', '--format',
                     '{{.Id}} {{index .Config.Labels "org.opencontainers.image.revision"}}',
                     project + '-' + service + ':latest'], **options).split()
    if len(image) != 2 or not IMAGE_ID.fullmatch(image[0]) or image[1] != expected_revision:
        raise DeploymentError('BUILT_IMAGE_REVISION_MISMATCH_' + service.upper())
    return image[0]

def deploy(command, config, execute=run, pause=time.sleep):
    name, requested, run_id = parse_command(command)
    root = checked_config(config)
    repos = {key: root / key for key in ['front', 'backend']}
    env = dict(os.environ, GIT_TERMINAL_PROMPT='0', COMPOSE_PROJECT_NAME=config['project'])
    ensure_build_capacity(root, config, execute, env)
    pair, payload = {}, None
    # The installed gateway is root-owned; fetched repository code cannot replace it.
    for attempt in range(config.get('pairAttempts', 20)):
        for key, repo in repos.items():
            if execute(['git', 'status', '--porcelain'], cwd=repo, env=env):
                raise DeploymentError('DIRTY_DEPLOYMENT_CHECKOUT')
            remote = execute(['git', 'remote', 'get-url', 'origin'], cwd=repo, env=env)
            expected = 'matinHosseinpour/drv_investment_' + key
            parsed_remote = urlparse(remote)
            valid_remote = (remote.removesuffix('.git') == 'git@github.com:' + expected or
                            parsed_remote.hostname == 'github.com' and parsed_remote.scheme in ['https', 'ssh'] and parsed_remote.path.removesuffix('.git') == '/' + expected)
            if not valid_remote:
                raise DeploymentError('UNEXPECTED_REPOSITORY_ORIGIN')
            # Existing authorized repository credentials are retained. TLS cannot be disabled.
            execute(['git', '-c', 'http.sslVerify=true', 'fetch', 'origin', 'main'], cwd=repo, env=env, timeout=90)
            pair[key] = execute(['git', 'rev-parse', 'origin/main'], cwd=repo, env=env)
            if not re.fullmatch(r'[a-f0-9]{40}', pair[key]):
                raise DeploymentError('INVALID_REMOTE_COMMIT')
        if pair[name] != requested:
            report('superseded', repository=name, requested=requested, latest=pair[name])
            return {'status': 'superseded', 'commits': pair}
        for key, repo in repos.items():
            execute(['git', 'merge', '--ff-only', pair[key]], cwd=repo, env=env)
        try:
            payload = staged_input(repos['front'], repos['backend'], pair)
            break
        except (FileNotFoundError, RuntimeError) as error:
            if isinstance(error, RuntimeError) and str(error) != 'WAITING_FOR_PAIRED_RELEASE':
                raise
            if attempt + 1 == config.get('pairAttempts', 20):
                raise DeploymentError('STAGED_RELEASE_MISSING_OR_STALE') from None
            report('waiting_for_paired_push', attempt=attempt + 1)
            pause(15)
    if not payload:
        raise DeploymentError('STAGED_RELEASE_MISSING_OR_STALE')
    state_file = Path(config['state'])
    before = json.loads(state_file.read_text()) if state_file.exists() else {}
    env.update(FRONTEND_COMMIT=pair['front'], BACKEND_COMMIT=pair['backend'])
    backend = repos['backend']
    compose = ['docker', 'compose', '-p', config['project'], '--env-file', '.env', '--env-file', 'deploy/iran.env']
    verify = ['python3', 'tools/verify-live-deployment.py', '--url', config['origin']]
    if before.get('commits') == pair:
        execute(verify, cwd=backend, env=env, timeout=180)
        report('already_deployed', commits=pair)
        return {'status': 'already_deployed', 'commits': pair}
    report('verified_mirror_preflight')
    execute(['python3', 'tools/verify-pole-mirrors.py', '--env-file', 'deploy/iran.env', '--write-platform-env'], cwd=backend, env=env, timeout=1200, capture=False)
    execute(compose + ['config', '--quiet'], cwd=backend, env=env)
    ensure_build_capacity(root, config, execute, env)
    # Keep compiler memory from competing with the running service on Pole.
    # Both images still run their full unit suites before either is activated.
    for service in ['backend', 'front']:
        report('building_and_testing', service=service, commits=pair)
        execute(compose + ['build', '--pull', service], cwd=backend, env=env, timeout=1500, capture=False)
    images = {service: inspect_built_image(service, pair[service], config['project'], execute,
                                           cwd=backend, env=env) for service in pair}
    report('validating_staged_mobile_release')
    bundle = execute(['docker', 'run', '--rm', '-i', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', images['backend'], 'node', 'tools/assemble-release.cjs'], cwd=backend, env=env, data=json.dumps(payload), timeout=120)
    parsed = json.loads(bundle)
    if parsed['manifest']['commits'] != pair or parsed['manifest'].get('preview'):
        raise DeploymentError('BUNDLE_COMMITS_MISMATCH')
    # Keep only existing image IDs in memory for rollback; no data/image backups.
    old_images = {}
    for service in ['backend', 'front']:
        container = execute(compose + ['ps', '-q', service], cwd=backend, env=env)
        old = execute(['docker', 'inspect', '--format', '{{.Image}}', container], cwd=backend, env=env) if container else ''
        if old and not re.fullmatch(r'(sha256:)?[a-f0-9]{12,64}', old):
            raise DeploymentError('INVALID_EXISTING_IMAGE')
        old_images[service] = old
    execute(['python3', 'deploy/chart_workspace_nginx.py', '--apply'], cwd=backend, env=env)
    report('starting_release')
    try:
        execute(compose + ['up', '-d', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '240', 'backend', 'front'], cwd=backend, env=env, timeout=300, capture=False)
        report('verifying_https_health_and_commits')
        for attempt in range(12):
            try:
                execute(verify, cwd=backend, env=env, timeout=180)
                break
            except DeploymentError:
                if attempt == 11:
                    raise
                pause(5)
        report('verifying_login_and_access_controls')
        execute(compose + ['exec', '-T', 'backend', 'node', 'tools/verify-actions-auth.cjs'], cwd=backend, env=env, timeout=180)
        report('publishing_changelog')
        execute(compose + ['exec', '-T', 'backend', 'node', 'tools/publish-release.cjs', '--stdin'], cwd=backend, env=env, data=bundle, timeout=120)
    except Exception:
        if all(old_images.values()):
            try:
                for service, old in old_images.items():
                    execute(['docker', 'image', 'tag', old, config['project'] + '-' + service + ':latest'], cwd=backend, env=env)
                execute(compose + ['up', '-d', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '240', 'backend', 'front'], cwd=backend, env=env, timeout=300, capture=False)
                report('previous_images_restored')
            except Exception:
                report('rollback_failed')
        raise
    record = {'status': 'deployed', 'commits': pair, 'release': parsed['manifest']['id'], 'runId': run_id, 'verifiedAt': time.time()}
    state_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temporary = state_file.with_suffix('.tmp')
    with open(temporary, 'w', opener=lambda p, flags: os.open(p, flags, 0o600)) as stream:
        json.dump(record, stream)
    temporary.replace(state_file)
    report('complete', **record)
    return record

def main():
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    if os.geteuid() != 0 or len(sys.argv) != 2 or not CONFIG.is_file() or CONFIG.stat().st_uid != 0 or CONFIG.stat().st_mode & 0o022:
        raise DeploymentError('GATEWAY_NOT_PROVISIONED')
    config = json.loads(CONFIG.read_text())
    if sys.argv[1] == 'chart-status':
        state = Path(config['state'])
        record = json.loads(state.read_text()) if state.exists() else {'status': 'ready_not_deployed'}
        record['gatewayVersion'] = GATEWAY_VERSION
        try:
            record['capacity'] = build_capacity(checked_config(config), config, run, os.environ)
        except DeploymentError:
            record['capacity'] = {'ready': False}
        print(json.dumps(record))
        return
    parse_command(sys.argv[1])
    # GitHub concurrency is repository-local; this lock serializes BOTH repositories.
    directory = Path('/var/lib/chart-actions')
    directory.mkdir(mode=0o700, exist_ok=True)
    if directory.is_symlink() or directory.stat().st_uid != 0 or directory.stat().st_mode & 0o077:
        raise DeploymentError('UNSAFE_LOCK_DIRECTORY')
    with open(directory / 'deployment.lock', 'a', opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW, 0o600)) as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        deploy(sys.argv[1], config)

if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Never echo credential-bearing git/SSH stderr, environment, keys, or bundle bytes.
        code = str(error) if isinstance(error, DeploymentError) else type(error).__name__
        report('failed', error=code)
        raise SystemExit(1)
