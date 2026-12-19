"""DNSBL hotfix check of backup-monitor.py with a fake qm; no guest access."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
from datetime import datetime, timedelta, timezone
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('backup_monitor', Path(__file__).with_name('backup-monitor.py'))
m = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(m)


def qm(stdout, returncode=0):
    return subprocess.CompletedProcess([], returncode, stdout=stdout, stderr='')


class DnsblHotfixTests(unittest.TestCase):
    def check(self, result):
        with patch.object(m.subprocess, 'run', return_value=result) as run:
            applied = m.dnsbl_hotfix_applied(901)
        command = run.call_args.args[0]
        self.assertEqual(command[:4], ['qm', 'guest', 'exec', '901'])
        self.assertIn(m.DNSBL_HOTFIX_MARKER, command[-1])
        return applied

    def test_applied_when_both_files_match(self):
        self.assertTrue(self.check(qm(json.dumps({'exited': 1, 'exitcode': 0}))))

    def test_missing_when_grep_fails(self):
        self.assertFalse(self.check(qm(json.dumps({'exited': 1, 'exitcode': 1}))))

    def test_unfinished_guest_command_raises(self):
        with self.assertRaises(RuntimeError):
            self.check(qm(json.dumps({'exited': 0})))

    def test_agent_failure_raises(self):
        with self.assertRaises(ValueError):
            self.check(qm('', returncode=255))


class ReminderTests(unittest.TestCase):
    ISSUE = ['job: последний запуск завершился ошибкой']

    def check(self, previous, failed=True):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'monitor.json').write_text(json.dumps({'jobs': {'job': {'failure_only': True}}}))
            (root / 'jobs.json').write_text(json.dumps({'job': {'failed': failed}}))
            (root / 'alerts.json').write_text(json.dumps(previous))
            with patch.object(m, 'STATE', root), patch.object(m, 'CONFIG', root), patch.object(m, 'send') as send:
                m.check()
                m.check()
            return [call.args[0] for call in send.call_args_list]

    def alerted(self, **age):
        return {'issues': self.ISSUE, 'checked_utc': (datetime.now(timezone.utc) - timedelta(**age)).isoformat()}

    def test_new_issue_is_sent_once(self):
        self.assertEqual(len(self.check({'issues': []})), 1)

    def test_known_issue_stays_silent_for_a_week_then_repeats_once(self):
        self.assertEqual(self.check(self.alerted(days=6)), [])
        sent = self.check(self.alerted(days=8))
        self.assertEqual(len(sent), 1)
        self.assertIn('всё ещё не устранена', sent[0])

    def test_recovery_is_sent_once(self):
        self.assertEqual(len(self.check(self.alerted(days=8), failed=False)), 1)


class HotfixGraceTests(unittest.TestCase):
    def test_alert_only_after_two_hours_without_the_hotfix(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'monitor.json').write_text(json.dumps({'jobs': {'fix': {'dnsbl_hotfix_vm': 901}}}))
            with patch.object(m, 'STATE', root), patch.object(m, 'CONFIG', root), patch.object(m, 'send') as send, \
                    patch.object(m, 'dnsbl_hotfix_applied', return_value=False) as applied:
                m.check()
                self.assertEqual(send.call_count, 0)
                old = (datetime.now(timezone.utc) - timedelta(hours=3)).isoformat()
                (root / 'hotfix-missing.json').write_text(json.dumps({'since_utc': old}))
                m.check()
                self.assertEqual(send.call_count, 1)
                applied.return_value = True
                m.check()
                self.assertEqual(send.call_count, 2)
                self.assertFalse((root / 'hotfix-missing.json').exists())


if __name__ == '__main__':
    unittest.main()
