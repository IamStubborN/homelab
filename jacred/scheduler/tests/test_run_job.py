import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


RUNNER = Path(__file__).parents[1] / "run-job.sh"


class JobOutcomeTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        tools = self.root / "bin"
        tools.mkdir()
        # These tests exercise HTTP classification and persisted backoff only.
        for name, source in {
            "flock": '#!/bin/sh\nexit 0\n',
            "date": '#!/bin/sh\ncase "$*" in *"%u %H"*) echo "${TEST_TIME:-6 12}";; *"%s"*) echo 2000000000;; *) echo test-time;; esac\n',
            "curl": '''#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then output=$2; shift; fi
  shift
done
printf '%s' "$TEST_BODY" > "$output"
printf '%s' "${TEST_HTTP:-200}"
exit "${TEST_CURL_RC:-0}"
''',
        }.items():
            path = tools / name
            path.write_text(source)
            path.chmod(0o755)
        self.env = {**os.environ, "PATH": str(tools) + os.pathsep + os.environ["PATH"],
                    "LOCK_DIR": str(self.root / "locks"), "JACRED_BACKOFF_DIR": str(self.root / "backoff")}
        self.state = self.root / "backoff/bitru-parse"
        self.state.parent.mkdir()

    def run_job(self, job, body, **env):
        return subprocess.run([shutil.which("bash"), str(RUNNER), job, "http://example.invalid/cron", "10"],
                              env={**self.env, "TEST_BODY": body, **env}, capture_output=True, text=True)

    def test_incremental_schedule(self):
        lines = [row for row in RUNNER.with_name("crontab").read_text().splitlines()
                 if row and not row.startswith("#")]
        job, = [row for row in lines if " rudub-parse " in row]
        self.assertIn('limit_page=1"', job)
        job, = [row for row in lines if " megapeer-parse " in row]
        self.assertEqual(job.split()[-1], "6300")
        job, = [row for row in lines if " anibelka-parse " in row]
        self.assertEqual(job.split()[-1], "1800")

    def test_rutracker_submission_is_not_completion(self):
        for body in ("ok", "549 - 0 - True"):
            self.assertEqual(self.run_job("rutracker-quick", body).returncode, 2)
        r = self.run_job("rutracker-quick", "scheduled")
        self.assertEqual(r.returncode, 0)
        self.assertIn("ACCEPTED", r.stdout)
        self.assertNotIn("SUCCESS", r.stdout)
        for reply in ("work", "idle", "disabled"):
            self.assertIn("SKIP", self.run_job("rutracker-quick", reply).stdout)
        self.assertEqual(self.run_job("rutracker-quick", "", TEST_CURL_RC="28").returncode, 1)
        self.assertFalse(self.state.with_name("rutracker-quick").exists())
        self.assertIn("SKIP", self.run_job("rutracker-quick", "scheduled", TEST_TIME="7 10").stdout)

    def test_megapeer_requires_all_seven_categories_and_preserves_cooldown(self):
        state = self.state.with_name("megapeer-parse")
        state.write_text("1 0\n")
        for reply in ("ok", "80 - 0 / True", "ok categories=6 parsed=50", "ok categories=7 parsed=0",
                      "partial categories=7 parsed=350 missing=1"):
            self.assertEqual(self.run_job("megapeer-parse", reply).returncode, 2)
        for job in ("megapeer-parse", "megapeer-ParseAllTask", "megapeer-UpdateTasksParse", "megapeer-ParseLatest"):
            result = self.run_job(job, "paused")
            self.assertEqual(result.returncode, 0)
            self.assertIn("SKIP", result.stdout)
        self.assertEqual(state.read_text(), "1 0\n")
        self.assertEqual(self.run_job("megapeer-parse", "error cloudflare1006").returncode, 1)
        self.assertEqual(state.read_text().split()[0], "2")
        state.write_text("2 0\n")
        self.assertEqual(self.run_job("megapeer-parse", "ok categories=7 parsed=350").returncode, 0)
        self.assertFalse(state.exists())

    def test_kinozal_requires_explicit_complete_report(self):
        state = self.state.with_name("kinozal-parse")
        state.write_text("1 0\n")
        for reply in ("ok", "scheduled", "45 - 0\n46 - 0", "ok categories=24", "ok categories=26",
                      "ok categories=25 extra", "partial categories=25"):
            result = self.run_job("kinozal-parse", reply)
            self.assertEqual(result.returncode, 2)
            self.assertIn("UNKNOWN", result.stdout)
        for count in (1, 24):
            result = self.run_job("kinozal-parse", f"partial categories={count}")
            self.assertEqual(result.returncode, 2)
            self.assertIn("PARTIAL", result.stdout)
        self.assertEqual(state.read_text(), "1 0\n")
        self.assertEqual(self.run_job("kinozal-parse", "error categories=0").returncode, 1)
        self.assertEqual(state.read_text().split()[0], "2")
        state.write_text("2 0\n")
        result = self.run_job("kinozal-parse", "ok categories=25")
        self.assertEqual(result.returncode, 0)
        self.assertIn("SUCCESS", result.stdout)
        self.assertFalse(state.exists())

    def test_torrentby_map_refresh_has_time_to_finish(self):
        def start(job):
            rows = RUNNER.with_name("crontab").read_text().splitlines()
            row, = [line for line in rows if not line.startswith("#") and f" torrentby-{job} " in line]
            minute, hour, _, _, weekday = row.split()[:5]
            self.assertEqual(weekday, "4")
            return int(hour) * 60 + int(minute)
        self.assertGreater(start("ParseAllTask") - start("UpdateTasksParse"), 90)

    def test_torrentby_distinguishes_pause_and_complete_import(self):
        state = self.state.with_name("torrentby-parse")
        state.write_text("1 0\n")
        for reply in ("ok", "series - 0", "ok categories=8 parsed=401", "ok categories=9 parsed=0"):
            self.assertEqual(self.run_job("torrentby-parse", reply).returncode, 2)
        for job in ("torrentby-parse", "torrentby-ParseAllTask", "torrentby-UpdateTasksParse"):
            result = self.run_job(job, "paused")
            self.assertEqual(result.returncode, 0)
            self.assertIn("SKIP", result.stdout)
        self.assertEqual(state.read_text(), "1 0\n")
        self.assertEqual(self.run_job("torrentby-parse", "error captcha").returncode, 1)
        self.assertEqual(state.read_text().split()[0], "2")
        state.write_text("2 0\n")
        self.assertEqual(self.run_job("torrentby-parse", "ok categories=9 parsed=887").returncode, 0)
        self.assertFalse(state.exists())

    def test_rutracker_access_pause_is_a_skip(self):
        for job in ("rutracker-UpdateTasksParse", "rutracker-ParseAllTask"):
            result = self.run_job(job, "paused")
            self.assertEqual(result.returncode, 0)
            self.assertIn("SKIP", result.stdout)

    def test_rudub_only_accepts_a_verified_import(self):
        state = self.state.with_name("rudub-parse")
        state.write_text("1 0\n")
        for reply in ("ok", "ok parsed=0 changed=0", "ok parsed=1 changed=2", "ok parsed=2 changed=0 errors=1"):
            self.assertEqual(self.run_job("rudub-parse", reply).returncode, 2)
            self.assertTrue(state.exists())
        self.assertEqual(self.run_job("rudub-parse", "error incomplete catalogue").returncode, 1)
        self.assertTrue(state.exists())
        state.write_text("1 0\n")
        self.assertEqual(self.run_job("rudub-parse", "ok parsed=3 changed=0").returncode, 0)
        self.assertFalse(state.exists())

    def test_anibelka_requires_a_complete_default_page_report(self):
        state = self.state.with_name("anibelka-parse")
        report = "\n".join(f"{section} - 0" for section in (32, 33, 34, 36, 37))
        state.write_text("2 0\n")
        for partial in (report[:-7], report.replace("37", "36"), report + " error", "ok"):
            self.assertEqual(self.run_job("anibelka-parse", partial).returncode, 2)
            self.assertTrue(state.exists())
        self.assertEqual(self.run_job("anibelka-parse", report).returncode, 0)
        self.assertFalse(state.exists())
        self.assertEqual(self.run_job("anibelka-parse", "", TEST_CURL_RC="28").returncode, 1)
        self.assertTrue(state.exists())

    def test_positive_count_clears_backoff(self):
        self.state.write_text("1 0\n")
        self.assertEqual(self.run_job("bitru-parse", "saved 3").returncode, 0)
        self.assertFalse(self.state.exists())

    def test_empty_and_unknown_responses_preserve_backoff(self):
        for reply in ("no items", "saved 0", "", "<html>challenge</html>"):
            with self.subTest(reply=reply):
                self.state.write_text("2 0\n")
                self.assertEqual(self.run_job("bitru-parse", reply).returncode, 2)
                self.assertEqual(self.state.read_text(), "2 0\n")

    def test_http_failure_records_capped_backoff(self):
        self.state.write_text("2 0\n")
        self.assertEqual(self.run_job("bitru-parse", "ok", TEST_HTTP="503").returncode, 1)
        self.assertEqual(self.state.read_text(), "3 2000086400\n")

    def test_save_failure_does_not_acquire_crawler_backoff(self):
        self.assertEqual(self.run_job("save", "", TEST_CURL_RC="28").returncode, 1)
        self.assertEqual(list(self.state.parent.iterdir()), [])

    def test_reserved_window_skips_without_changing_backoff(self):
        self.state.write_text("1 0\n")
        for moment in ("3 04", "7 08", "7 11"):
            with self.subTest(moment=moment):
                result = self.run_job("bitru-parse", "saved 3", TEST_TIME=moment)
                self.assertEqual(result.returncode, 0)
                self.assertIn("reserved backup window", result.stdout)
                self.assertEqual(self.state.read_text(), "1 0\n")

    def test_hours_outside_the_backup_windows_are_not_reserved(self):
        for moment in ("7 06", "7 07", "7 12", "3 05", "3 08"):
            with self.subTest(moment=moment):
                result = self.run_job("bitru-parse", "saved 3", TEST_TIME=moment)
                self.assertNotIn("reserved backup window", result.stdout)

    def test_category_failures_and_partial_knaben_results_are_unknown(self):
        for job, reply in (("rutor-parse", "1 - 1 / True 2 - 1 / False"),
                           ("knaben-parse", "fetched=5 +2 ~1 =1 failed=1")):
            with self.subTest(job=job):
                result = self.run_job(job, reply)
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
