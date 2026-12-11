import importlib.util
import sys
import unittest
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'release.py'
spec = importlib.util.spec_from_file_location('release_driver', SCRIPT)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class ReleaseDriverTests(unittest.TestCase):
    def test_source_checks_use_the_running_python_interpreter(self):
        env = {'PATH': '/a/system-only-path'}
        cwd = Path('/fixture/source')
        with mock.patch.object(release, 'run') as run:
            release.run_source_checks('/fixture/npm', cwd=cwd, env=env)
        self.assertEqual(run.call_args_list, [
            mock.call(['/fixture/npm', 'ci'], cwd=cwd, env=env),
            mock.call(['/fixture/npm', 'test'], cwd=cwd, env=env),
            mock.call([sys.executable, '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_*.py'], cwd=cwd, env=env),
        ])
