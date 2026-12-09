"""GitHub-hosted runner client. Private credentials never enter argv or logs."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

REPOS = {'matinHosseinpour/drv_investment_front': 'front', 'matinHosseinpour/drv_investment_backend': 'backend'}

def request(env, invoke=subprocess.run):
    repo = REPOS.get(env.get('GITHUB_REPOSITORY'))
    sha, run_id = env.get('GITHUB_SHA', ''), env.get('GITHUB_RUN_ID', '')
    host, user, port = (env.get('CHART_SSH_' + k, '') for k in ['HOST', 'USER', 'PORT'])
    if not repo or env.get('GITHUB_REF') != 'refs/heads/main' or env.get('GITHUB_EVENT_NAME') not in ['push', 'workflow_dispatch'] or not re.fullmatch(r'[a-f0-9]{40}', sha) or not re.fullmatch(r'[0-9]{1,24}', run_id):
        raise RuntimeError('MAIN_DEPLOYMENTS_ONLY')
    status_only = env.get('CHART_STATUS_ONLY') == 'true'
    if status_only and env.get('GITHUB_EVENT_NAME') != 'workflow_dispatch':
        raise RuntimeError('MANUAL_STATUS_ONLY')
    if not re.fullmatch(r'[A-Za-z0-9.-]{1,253}', host) or user != 'chart-deploy' or not port.isdecimal() or not 1 <= int(port) <= 65535:
        raise RuntimeError('SSH_CONFIGURATION_REQUIRED')
    key, known = env.get('CHART_SSH_KEY', ''), env.get('CHART_SSH_KNOWN_HOSTS', '')
    if 'BEGIN OPENSSH PRIVATE KEY' not in key or 'ssh-ed25519 ' not in known:
        raise RuntimeError('PINNED_SSH_CREDENTIALS_REQUIRED')
    with tempfile.TemporaryDirectory(prefix='chart-deploy-') as directory:
        keyfile, hosts = Path(directory) / 'identity', Path(directory) / 'known_hosts'
        for file, value in [(keyfile, key), (hosts, known)]:
            file.write_text(value.rstrip() + '\n')
            file.chmod(0o600)
        command = 'chart-status' if status_only else f'chart-deploy {repo} {sha} {run_id}'
        args = ['ssh', '-F', '/dev/null', '-i', str(keyfile), '-p', port, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'UserKnownHostsFile=' + str(hosts), '-o', 'ClearAllForwardings=yes', '-o', 'RequestTTY=no', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=20', '-o', 'ServerAliveCountMax=3', user + '@' + host, command]
        # Strip secret-bearing environment from the child. ssh consumes only private files.
        result = invoke(args, env={k: v for k, v in env.items() if not k.startswith('CHART_SSH_')}, capture_output=True, text=True, timeout=60 if status_only else 3600)
        if result.returncode:
            error = result.stderr.lower()
            kind = 'SSH_TIMEOUT' if 'timed out' in error else 'SSH_HOST_KEY_REJECTED' if 'host key' in error else 'SSH_AUTHENTICATION_FAILED' if 'permission denied' in error else 'DEPLOYMENT_FAILED'
            # Only gateway JSON status messages can be reflected in the workflow log.
            for line in result.stdout.splitlines():
                try:
                    message = json.loads(line)
                    if message.get('stage') in ['failed', 'waiting_for_paired_push']:
                        print(json.dumps(message))
                except (ValueError, AttributeError):
                    pass
            raise RuntimeError(kind)
        if status_only:
            try:
                record = json.loads(result.stdout)
                status = record.get('status')
            except (ValueError, AttributeError):
                raise RuntimeError('INVALID_GATEWAY_STATUS') from None
            if status not in ['ready_not_deployed', 'deployed']:
                raise RuntimeError('INVALID_GATEWAY_STATUS')
            capacity = record.get('capacity')
            verified = {'stage': 'verified_restricted_identity', 'status': status,
                        'gatewayVersion': record.get('gatewayVersion') if type(record.get('gatewayVersion')) is int else 1}
            if isinstance(capacity, dict):
                verified['capacityReady'] = capacity.get('ready') is True
                for field in ['dockerFreeBytes', 'minimumBuildFreeBytes', 'systemFreeBytes', 'minimumSystemFreeBytes']:
                    if type(capacity.get(field)) is int and capacity[field] >= 0:
                        verified[field] = capacity[field]
            print(json.dumps(verified))
            return
        for line in result.stdout.splitlines():
            try:
                message = json.loads(line)
                if isinstance(message, dict) and 'stage' in message:
                    print(json.dumps(message))
            except ValueError:
                pass

if __name__ == '__main__':
    try:
        request(dict(os.environ))
    except Exception as error:
        print(json.dumps({'status': 'failed', 'reason': str(error) if isinstance(error, RuntimeError) else type(error).__name__}))
        raise SystemExit(1)
