import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


RUNNER = Path(__file__).parents[1] / "run-job.sh"
QUICK = "http://example.invalid/cron/rutracker/Quick"
RESUME = QUICK + "?resumeOnly=true"


class QuickScheduleTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for name, script in {
            "date": """case "$*" in
               *"%u %H"*) echo "${TEST_TIME:-2 12}";;
               *"%s"*) echo 1797618600;;
               *"%F"*) echo "${DAY:-2026-12-18}";;
               *) echo test-time;;
            esac""",
            "stat": 'echo "${STAMP:-1797618600}"',
            "flock": "exit 0",
            "curl": """case "$*" in
              *QuickStatus*) echo status >>"$TRACE"; echo "$STATUS"; exit "${STATUS_RC:-0}";;
            esac
            while [ "$#" -gt 0 ]; do
              case "$1" in
                -o) output=$2; shift;;
                http:*) echo "$1" >>"$TRACE";;
              esac
              shift
            done
            echo "${BODY:-scheduled}" >"$output"
            printf 200""",
        }.items():
            tool = self.root / name
            tool.write_text("#!/bin/sh\n" + script + "\n")
            tool.chmod(0o755)
        self.trace = self.root / "trace"
        self.active = self.root / "playback-active"
        self.status = {"running": False, "pending": 2, "RetryAfterUtc": "2026-12-18T12:23:26.6540999Z"}

    def submit(self, url=RESUME, probe=True, job="rutracker-quick", **extra):
        self.trace.write_text("")
        args = [shutil.which("bash"), str(RUNNER), job, url, "60"]
        if probe:
            args.append("due")
        env = dict(os.environ, PATH=str(self.root) + os.pathsep + os.environ["PATH"],
                   TRACE=str(self.trace), JACRED_PRIORITY_DIR=str(self.root), LOCK_DIR=str(self.root),
                   JACRED_BACKOFF_DIR=str(self.root / "delays"), STATUS=json.dumps(self.status))
        result = subprocess.run(args, env={**env, **extra}, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        return self.trace.read_text().splitlines()

    def test_expired_pause_only(self):
        self.assertEqual(self.submit(), ["status", RESUME])
        for overrides in [{"running": True}, {"pending": 0}, {"running": None},
                          {"RetryAfterUtc": "2099-12-18T12:23:26Z"}, {"RetryAfterUtc": "bad"},
                          {"RetryAfterUtc": None}, {"pending": "1"}]:
            self.assertEqual(self.submit(STATUS=json.dumps(self.status | overrides)), ["status"])
        self.assertEqual(self.submit(STATUS="broken"), ["status"])
        self.assertEqual(self.submit(STATUS_RC="28"), ["status"])
        del self.status["RetryAfterUtc"]
        self.assertEqual(self.submit(), ["status"])

    def test_backup_and_quiet_windows(self):
        for when in ["2 04", "7 08", "7 11", "6 22", "5 23"]:
            self.assertEqual(self.submit(TEST_TIME=when), [])
        self.assertEqual(self.submit(TEST_TIME="7 12"), ["status", RESUME])

    def test_playback_defers_regular_resume_once(self):
        del self.status["RetryAfterUtc"]
        self.active.touch()
        self.assertEqual(self.submit(probe=False), [])
        self.assertEqual(self.submit(STAMP="1797618511"), [])
        self.assertEqual(self.submit(STAMP="1797618509"), ["status", RESUME])
        self.assertEqual(self.submit(STAMP="1797618509"), ["status"])

    def test_deferred_start_cannot_roll_over(self):
        self.status = {"running": False, "pending": 0}
        self.active.touch()
        self.assertEqual(self.submit(QUICK, False), [])
        self.active.unlink()
        self.assertEqual(self.submit(DAY="2026-12-19"), ["status"])
        self.assertEqual(self.submit(), ["status"])

    def test_deferred_daily_start_waits_for_cooldown(self):
        self.active.touch()
        self.assertEqual(self.submit(QUICK, False), [])
        self.active.unlink()
        self.assertEqual(self.submit(STATUS=json.dumps(self.status | {"RetryAfterUtc": "2099-01-01T12:00:00Z"})), ["status"])
        self.status = {"running": False, "pending": 0}
        self.assertEqual(self.submit(), ["status", QUICK])
        self.assertEqual(self.submit(), ["status"])

    def test_completed_day_clears_delayed_start(self):
        self.active.touch()
        self.assertEqual(self.submit(QUICK, False), [])
        self.active.unlink()
        self.status = {"running": False, "pending": 0, "day": "2026-12-18"}
        self.assertEqual(self.submit(), ["status"])
        self.assertFalse((self.root / "delays/quick-deferred").exists())

    def test_playback_does_not_block_persistence_or_weekly_jobs(self):
        self.active.touch()
        self.assertEqual(self.submit(QUICK, False, job="kinozal-parse"), [])
        for job in ("jsondb-save", "rutor-ParseAllTask", "parseall-resume", "anistar-parse"):
            self.assertEqual(self.submit(QUICK, False, job=job), [QUICK])

    def test_schedule_uses_local_probe_between_daily_and_normal_slots(self):
        lines = RUNNER.with_name("crontab").read_text().splitlines()
        probe, = [line for line in lines if line.endswith(" 60 due")]
        self.assertIn("2-59/5 0-3,5-21", probe)
        self.assertIn("/Quick?resumeOnly=true", probe)

    def test_yesterday_pause_can_span_both_start_slots(self):
        self.status.update(day="2026-12-17", pending=0)
        self.assertEqual(self.submit(TEST_TIME="5 00"), ["status"])
        for hour in ("00", "02"):
            self.assertEqual(self.submit(QUICK, False, BODY="idle", TEST_TIME=f"5 {hour}"), [QUICK])
        self.assertEqual(self.submit(TEST_TIME="5 03"), ["status", QUICK])
        self.assertEqual(self.submit(TEST_TIME="5 03"), ["status"])
