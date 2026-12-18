"""Run scripts/prebuilt-images.sh against real Git tags and a recording Docker stub."""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("prebuilt-images.sh").resolve()
BACKEND = "sha256:" + "1" * 64
FRONTEND = "sha256:" + "f" * 64
PINS = f"JD-Backend: {BACKEND}\nJD-Frontend: {FRONTEND}"


@unittest.skipUnless(shutil.which("ssh-keygen"), "SSH signing needs ssh-keygen")
class PrebuiltTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "test checkout"
        self.root.mkdir()
        self.env = {
            "HOME": tmp.name, "PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "test", "GIT_AUTHOR_EMAIL": "test@example.invalid",
            "GIT_COMMITTER_NAME": "test", "GIT_COMMITTER_EMAIL": "test@example.invalid",
        }
        self.git("init", "-q")
        for name in ("release", "untrusted"):
            subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", name],
                           check=True, cwd=self.root, env=self.env)
        public = (self.root / "release.pub").read_text().split()
        keys = self.root / "backend/internal/selfupdate/allowed_signers"
        keys.parent.mkdir(parents=True)
        keys.write_text(f'release@example.invalid namespaces="git" {public[0]} {public[1]}\n')
        version = self.root / "backend/internal/version/version.go"
        version.parent.mkdir()
        version.write_text('const Version = "1.2.3"\n')
        (self.root / "docker-compose.yml").write_text("services: {}\n")
        self.git("add", "backend", "docker-compose.yml")
        self.git("commit", "-qm", "fixture")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, env=self.env, text=True).strip()

    def sign(self, message=PINS, key="release", tag="v1.2.3"):
        self.git("-c", "gpg.format=ssh", "-c", "user.signingkey=" + str(self.root / key),
                 "tag", "-s", tag, "-m", "Test release\n\n" + message)

    def attempt(self, success=False, **settings):
        result = subprocess.run(["bash", "-c", """
            set -eu -o pipefail
            source "$1"
            docker() {
                echo "$*" >> commands
                [[ "$*" != *"$FAIL"* ]]
            }
            jd_prebuilt_images
        """, "test", str(SCRIPT)], cwd=self.root, text=True, capture_output=True,
            env={**self.env, "FAIL": "never", **settings})
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        log = self.root / "commands"
        if not log.exists():
            return []
        calls = log.read_text().splitlines()
        log.unlink()
        return calls

    def test_uses_only_the_pair_authenticated_for_head(self):
        self.sign()
        back = "ghcr.io/justdashboard/just-dashboard-backend@" + BACKEND
        front = "ghcr.io/justdashboard/just-dashboard-frontend@" + FRONTEND
        pulls = ["pull " + back, "pull " + front]
        self.assertEqual(self.attempt(True), pulls + [
            f"image tag {back} just-dashboard-backend:latest",
            f"image tag {front} just-dashboard-frontend:latest",
        ])
        self.assertEqual(self.attempt(FAIL="frontend@"), pulls)
        self.assertEqual(self.attempt(JD_BUILD_FROM_SOURCE="1"), [])
        self.assertEqual(self.attempt(COMPOSE_FILE="alternate.yml"), [])
        local = self.root / "backend/custom.go"
        local.write_text("edit")
        self.assertEqual(self.attempt(), [])
        self.git("add", "backend")
        self.assertEqual(self.attempt(), [])
        self.git("commit", "-qm", "ahead")
        self.assertEqual(self.attempt(), [])

    def test_custom_compose_files_can_also_come_from_dotenv(self):
        self.sign()
        for text in ("COMPOSE_FILE=docker-compose.yml:local.yml", "  export COMPOSE_FILE = local.yml", "COMPOSE_ENV_FILES=private.env"):
            (self.root / ".env").write_text(text + "\n")
            self.assertEqual(self.attempt(), [])
        (self.root / ".env").write_text("# COMPOSE_FILE=unused.yml\n")
        self.assertEqual(len(self.attempt(True)), 4)

    def test_missing_verifier_explains_source_fallback_before_pull(self):
        self.sign()
        tools = self.root / "minimal"
        tools.mkdir()
        for tool in ("bash", "git", "stat", "sed", "grep", "id", "cut", "getent"):
            (tools / tool).symlink_to(shutil.which(tool))
        result = subprocess.run(["bash", "-ec", 'source "$1"; jd_prebuilt_images', "test", str(SCRIPT)],
                                cwd=self.root, text=True, capture_output=True, env={**self.env, "PATH": str(tools)})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ssh-keygen", result.stderr)
        self.assertIn("Building from source", result.stderr)

    def test_does_not_trust_the_registry_or_another_key(self):
        self.sign(key="untrusted")
        self.assertEqual(self.attempt(), [])

    def test_duplicate_digest(self):
        self.sign(PINS + "\nJD-Frontend: " + FRONTEND)
        self.assertEqual(self.attempt(), [])

    def test_renamed_tag(self):
        self.sign(tag="v1.2.2")
        self.git("update-ref", "refs/tags/v1.2.3", self.git("rev-parse", "v1.2.2"))
        self.assertEqual(self.attempt(), [])

    def test_legacy_lightweight_tag(self):
        self.git("tag", "v1.2.3")
        self.assertEqual(self.attempt(), [])


if __name__ == "__main__":
    unittest.main()
