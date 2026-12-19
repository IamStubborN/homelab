"""An alert counts as sent only after Telegram accepted it."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

CHECK = Path(__file__).parents[1] / "lostfilm-auth-check.sh"
BROKEN = "x Parse page=1 start\nx Page 1: collected 4 items\nx Page 1: added=0 noMagnet=4\nx Parse done\n"
HEALTHY = "x Parse page=1 start\nx Page 1: collected 4 items\nx Page 1: added=4 noMagnet=0\nx Parse done\n"


class LostfilmAlertTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        curl = self.root / "bin/curl"
        curl.parent.mkdir()
        curl.write_text('#!/bin/sh\necho sent >> "$CURL_LOG"\nexit "${CURL_RC:-0}"\n')
        curl.chmod(0o755)
        (self.root / "token").write_text("fixture")
        self.state = self.root / "state/lostfilm-auth"

    def check(self, log, rc=0, token="token"):
        (self.root / "log").write_text(log)
        result = subprocess.run(["bash", str(CHECK)], capture_output=True, text=True, env={
            **os.environ, "PATH": f"{self.root / 'bin'}{os.pathsep}{os.environ['PATH']}",
            "LOSTFILM_LOG": str(self.root / "log"), "LOSTFILM_AUTH_STATE": str(self.state),
            "TELEGRAM_TOKEN_FILE": str(self.root / token), "TELEGRAM_CHAT_ID": "1",
            "CURL_LOG": str(self.root / "curl"), "CURL_RC": str(rc)})
        self.assertEqual(result.returncode, 0, result.stderr)

    def sent(self):
        path = self.root / "curl"
        return len(path.read_text().splitlines()) if path.exists() else 0

    def test_undelivered_messages_are_retried_once_delivered_ones_are_not(self):
        self.check(BROKEN, token="missing")
        self.check(BROKEN, rc=28)
        self.assertFalse(self.state.exists())
        self.check(BROKEN)
        self.check(BROKEN)
        self.assertEqual((self.sent(), self.state.read_text()), (2, "expired\n"))
        self.check(HEALTHY, rc=28)
        self.assertEqual(self.state.read_text(), "expired\n")
        self.check(HEALTHY)
        self.check(HEALTHY)
        self.assertEqual((self.sent(), self.state.read_text()), (4, "ok\n"))


if __name__ == "__main__":
    unittest.main()
