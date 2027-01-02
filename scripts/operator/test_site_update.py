"""Run the standalone site updater up to the first agent request."""
from contextlib import ExitStack
import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch


class AgentRequest(Exception):
    pass


class SiteBuildTest(unittest.TestCase):
    def build(self, colima=None, cached=False):
        calls = []

        def component(version):
            app = dict(version=version, commit='a' * 40, apiVersion='1', dataVersion='1')
            return io.BytesIO(json.dumps(dict(application=app)).encode())

        def run(command, **kwargs):
            if command[0].endswith('/sislexa-api'):
                raise AgentRequest
            path = kwargs['env']['PATH']
            self.assertIn('/usr/local/bin', path.split(os.pathsep))
            if command[0] == 'docker':
                docker_paths.add(path)
            action = tuple(command[:2])
            calls.append(action)
            failed = {('docker', 'manifest'): not cached, ('colima', 'status'): colima == 'off'}
            return subprocess.CompletedProcess(command, int(failed.get(action, False)))

        with tempfile.TemporaryDirectory() as home, ExitStack() as files:
            def open_file(path, mode):
                return files.enter_context(open(path, mode))

            Path(home, '.sislexa/worktrees').mkdir(parents=True)
            docker_paths = set()
            with patch.dict(os.environ, HOME=home), patch('sys.argv', ['site-update.py']), \
                    patch('urllib.request.urlopen', side_effect=[component('2.0.0'), component('1.0.0')]), \
                    patch('shutil.which', return_value='/opt/homebrew/bin/colima' if colima else None) as which, \
                    patch('subprocess.run', side_effect=run), self.assertRaises(AgentRequest):
                script = Path(__file__).with_name('site-update.py')
                runpy.run_path(str(script), init_globals={'open': open_file})
            if not cached:
                build_path, = docker_paths
                which.assert_called_once_with('colima', path=build_path)
        return [action for action in calls if action[0] != 'git']

    def test_desktop_without_colima(self):
        self.assertEqual(self.build(), [('docker', 'manifest'), ('docker', 'build'), ('docker', 'push')])

    def test_cached_image(self):
        self.assertEqual(self.build(cached=True), [('docker', 'manifest')])

    def test_colima_lifecycle(self):
        for state, expected in [('on', ['status', 'ssh']), ('off', ['status', 'start', 'ssh', 'stop'])]:
            with self.subTest(state=state):
                calls = self.build(colima=state)
                self.assertEqual([cmd for tool, cmd in calls if tool == 'colima'], expected)
                self.assertIn(('docker', 'push'), calls)
