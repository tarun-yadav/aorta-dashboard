"""Exercise source guards against staged inputs and secrets in deleted history."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

GUARD = Path(__file__).with_name('check_source.py')


class SourcePolicyTest(unittest.TestCase):
    def git(self, repo, *args):
        return subprocess.run(['git', '-C', str(repo), *args], check=True,
                              capture_output=True, text=True)

    def scan(self, repo, *args):
        return subprocess.run([sys.executable, str(GUARD), *args], cwd=repo,
                              capture_output=True, text=True)

    def test_staged_private_mesh_and_binary_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            self.git(repo, 'init', '-q')
            (repo / 'private.stl').write_text('private input')
            (repo / 'payload.bin').write_bytes(b'binary\0payload')
            self.git(repo, 'add', '.')
            result = self.scan(repo)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('private.stl', result.stdout)
            self.assertIn('binary source', result.stdout)
            self.assertNotIn('private input', result.stdout)

    def test_unreviewed_control_cannot_use_the_fixture_exception(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            self.git(repo, 'init', '-q')
            control = repo / 'tests/data/manufactured_curvature_convergence.csv'
            control.parent.mkdir(parents=True)
            control.write_text('unreviewed,data\n')
            self.git(repo, 'add', '.')
            result = self.scan(repo)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('unreviewed manufactured control', result.stdout)

    def test_deleted_secret_is_still_rejected_in_history(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            self.git(repo, 'init', '-q')
            secret = 'ghp_' + 'z' * 36
            (repo / 'example.txt').write_text(secret)
            self.git(repo, 'add', '.')
            commit = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm']
            self.git(repo, *commit, 'first')
            (repo / 'example.txt').unlink()
            (repo / 'README.md').write_text('source')
            self.git(repo, 'add', '-A')
            self.git(repo, *commit, 'second')
            self.assertEqual(self.scan(repo).returncode, 0)
            result = self.scan(repo, '--history')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('credential signature', result.stdout)
            self.assertNotIn(secret, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
