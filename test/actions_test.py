import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'deploy'))
import actions_gateway as gateway
import actions_release as release
import request_deployment as client

def git(repo, *args):
    return subprocess.check_output(['git', *args], cwd=repo, stderr=subprocess.DEVNULL).decode().strip()

class ActionsTests(unittest.TestCase):
    def test_command_is_a_closed_protocol_without_shell_or_arbitrary_paths(self):
        self.assertEqual(gateway.parse_command('chart-deploy front ' + 'a' * 40 + ' 123')[0], 'front')
        for value in ['bash', 'chart-deploy front main 123', 'chart-deploy other ' + 'a' * 40 + ' 123', 'chart-deploy front ' + 'a' * 40 + ' 123; id', 'chart-deploy front ' + 'a' * 40 + ' $(id)']:
            with self.assertRaises(RuntimeError):
                gateway.parse_command(value)

    def test_local_dirty_capture_matches_final_commits_but_staged_assets_do_not_create_a_hash_cycle(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            git(root, 'init', '-q')
            git(root, 'config', 'user.name', 'Unit Test')
            git(root, 'config', 'user.email', 'test@example.invalid')
            (root / '.gitignore').write_text('.env\n')
            (root / '.env').write_text('private runtime settings')
            (root / 'page.ts').write_text('initial')
            git(root, 'add', '.');git(root, 'commit', '-qm', 'initial')
            (root / 'page.ts').write_text('changed')
            (root / 'new.ts').write_text('new content')
            expected = release.fingerprint(root, working=True)
            (root / 'releases/mobile').mkdir(parents=True)
            (root / 'releases/mobile/current.json').write_text('{}')
            git(root, 'add', '.');git(root, 'commit', '-qm', 'release')
            self.assertEqual(release.fingerprint(root), expected)
            (root / 'page.ts').write_text('uncaptured edit')
            self.assertNotEqual(release.fingerprint(root), expected)

    def test_ssh_uses_pinned_hosts_only_and_never_puts_secrets_in_arguments_or_child_environment(self):
        env = dict(os.environ, GITHUB_REPOSITORY='matinHosseinpour/drv_investment_front', GITHUB_REF='refs/heads/main', GITHUB_SHA='a' * 40, GITHUB_RUN_ID='123', GITHUB_EVENT_NAME='push', CHART_SSH_HOST='example.invalid', CHART_SSH_PORT='22', CHART_SSH_USER='chart-deploy', CHART_SSH_KEY='-----BEGIN OPENSSH PRIVATE KEY-----\nunit-fixture-only\n-----END OPENSSH PRIVATE KEY-----', CHART_SSH_KNOWN_HOSTS='example.invalid ssh-ed25519 unit-fixture-only')
        paths = []
        def invoke(args, **options):
            self.assertIn('StrictHostKeyChecking=yes', args)
            self.assertIn('GlobalKnownHostsFile=/dev/null', args)
            self.assertIn('HostKeyAlgorithms=ssh-ed25519', args)
            self.assertIn('ClearAllForwardings=yes', args)
            self.assertNotIn(env['CHART_SSH_KEY'], args)
            self.assertFalse(any(k.startswith('CHART_SSH_') for k in options['env']))
            key = Path(args[args.index('-i') + 1]);paths.append(key)
            self.assertEqual(key.stat().st_mode & 0o777, 0o600)
            body = '{"status":"ready_not_deployed"}' if args[-1] == 'chart-status' else '{"stage":"complete"}'
            return types.SimpleNamespace(returncode=0, stdout=body + '\n', stderr='')
        with contextlib.redirect_stdout(io.StringIO()):
            client.request(env, invoke)
        self.assertFalse(paths[0].exists())
        status_env = env | {'CHART_STATUS_ONLY': 'true'}
        with self.assertRaisesRegex(RuntimeError, 'MANUAL_STATUS_ONLY'):
            client.request(status_env, invoke)
        with contextlib.redirect_stdout(io.StringIO()) as output:
            client.request(status_env | {'GITHUB_EVENT_NAME': 'workflow_dispatch'}, invoke)
        self.assertIn('verified_restricted_identity', output.getvalue())
        for event in ['pull_request', 'pull_request_target']:
            with self.assertRaises(RuntimeError):
                client.request(env | {'GITHUB_EVENT_NAME': event}, invoke)

    def test_build_or_health_failure_never_publishes_or_writes_success_state(self):
        for failure in ['capacity', 'build', 'revision', 'health', None]:
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as directory:
                config = {'root': directory, 'project': 'chart', 'origin': 'https://example.invalid', 'state': directory + '/state.json', 'pairAttempts': 1}
                pair = {'front': 'a' * 40, 'backend': 'b' * 40}
                calls = []
                def execute(args, **options):
                    calls.append(args)
                    if args[:4] == ['git', 'remote', 'get-url', 'origin']:
                        return 'https://github.com/matinHosseinpour/drv_investment_' + Path(options['cwd']).name + '.git'
                    if args[:3] == ['git', 'status', '--porcelain']:
                        return ''
                    if args[:3] == ['git', 'rev-parse', 'origin/main']:
                        return pair[Path(options['cwd']).name]
                    if args[:2] == ['docker', 'info']:
                        return directory
                    if args[:3] == ['docker', 'image', 'inspect']:
                        service = args[-1].removeprefix('chart-').removesuffix(':latest')
                        revision = pair[service] if failure != 'revision' else 'd' * 40
                        return 'sha256:' + 'c' * 64 + ' ' + revision
                    if 'build' in args and failure == 'build':
                        raise gateway.DeploymentError('BUILD_FAILED')
                    if 'tools/verify-live-deployment.py' in args and failure == 'health':
                        raise gateway.DeploymentError('HEALTH_FAILED')
                    if 'tools/assemble-release.cjs' in args:
                        self.assertIn('sha256:' + 'c' * 64, args)
                        return json.dumps({'manifest': {'commits': pair, 'preview': False, 'id': 'release-test'}})
                    return ''
                available = 4_800_000 if failure == 'capacity' else 10 * 1024**3
                with patch.object(gateway.shutil, 'disk_usage', return_value=types.SimpleNamespace(free=available)), \
                     patch.object(gateway, 'staged_input', return_value={"staged": {}}), contextlib.redirect_stdout(io.StringIO()):
                    if failure:
                        with self.assertRaises(RuntimeError):
                            gateway.deploy('chart-deploy front ' + pair['front'] + ' 123', config, execute, lambda _: None)
                        self.assertFalse(Path(config['state']).exists())
                        self.assertFalse(any('tools/publish-release.cjs' in c for c in calls))
                        if failure == 'capacity':
                            self.assertFalse(any('build' in c for c in calls))
                        if failure in ['capacity', 'build', 'revision']:
                            self.assertFalse(any('up' in c for c in calls))
                    else:
                        result = gateway.deploy('chart-deploy front ' + pair['front'] + ' 123', config, execute, lambda _: None)
                        self.assertEqual(result['status'], 'deployed')
                        check = next(i for i, c in enumerate(calls) if 'tools/verify-live-deployment.py' in c)
                        publish = next(i for i, c in enumerate(calls) if 'tools/publish-release.cjs' in c)
                        self.assertLess(check, publish)
                        activate = next(c for c in calls if 'up' in c)
                        self.assertIn('--no-build', activate)
                        self.assertEqual(activate[activate.index('--pull') + 1], 'never')
                        self.assertEqual([c[-1] for c in calls if 'build' in c], ['backend', 'front'])
                        self.assertEqual(Path(config['state']).stat().st_mode & 0o777, 0o600)
                self.assertFalse(any('backup' in ' '.join(c) for c in calls))

    def test_workflows_deploy_only_main_after_validation_without_repository_writing_or_self_hosted_runners(self):
        workflow = (ROOT / '.github/workflows/deploy.yml').read_text()
        self.assertIn('branches: [main]', workflow)
        self.assertIn('needs: validate', workflow)
        self.assertIn('contents: read', workflow)
        self.assertIn('cancel-in-progress: false', workflow)
        self.assertIn("github.event_name == 'workflow_dispatch' && inputs.status_only == true", workflow)
        self.assertIn("vars.CHART_DEPLOY_ENABLED == 'true' && inputs.status_only != true", workflow)
        for forbidden in ['pull_request_target:', 'pull_request:', 'self-hosted', 'StrictHostKeyChecking=no', 'ssh-keyscan', 'contents: write']:
            self.assertNotIn(forbidden, workflow)

if __name__ == '__main__':
    unittest.main()
