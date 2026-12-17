"""Capture actual PNG data without model calls or disk/image artifacts."""
import base64
import importlib.util
import io
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from worker import Abort, Session
from test_worker import start

HAS_CLIENTS = all(importlib.util.find_spec(module) for module in ("PIL", "openai", "requests"))


@unittest.skipUnless(HAS_CLIENTS, "Install worker requirements")
class CaptureTests(unittest.TestCase):
    def png(self):
        from PIL import Image
        data = io.BytesIO()
        Image.new("RGB", (20, 40), (12, 34, 56)).save(data, "PNG")
        return data.getvalue()

    def test_known_crlf_conversion_is_reversed_and_validated(self):
        from agent_adapter import decode_screenshot
        png = self.png()
        self.assertEqual(decode_screenshot(png), (png, 20, 40))
        converted = png.replace(b"\n", b"\r\n")
        self.assertEqual(decode_screenshot(converted), (png, 20, 40))
        with self.assertRaises(Exception):
            decode_screenshot(png[:-24])

    def test_empty_frame_retry_recovers_without_model_or_action_replay(self):
        from agent_adapter import capture_screenshot
        session = Session(start(), io.StringIO())
        png = self.png()
        with patch.object(session, "adb_call", side_effect=[
            subprocess.CompletedProcess([], 0, b"", b""),
            subprocess.CompletedProcess([], 0, png, b""),
        ]) as adb, patch.object(session.cancel, "wait"):
            capture = capture_screenshot(session, session.serial)
        self.assertEqual(base64.b64decode(capture.base64_data), png)
        self.assertEqual(adb.call_count, 2)
        self.assertTrue(all(call.kwargs["text"] is False for call in adb.call_args_list))
        self.assertNotIn("action_proposed", session.output.getvalue())
        self.assertNotIn("task_finished", session.output.getvalue())

    def test_third_attempt_uses_memory_only_shell_T_and_recovers_converted_png(self):
        from agent_adapter import capture_screenshot
        session = Session(start(), io.StringIO())
        png = self.png()
        with patch.object(session, "adb_call", side_effect=[
            subprocess.CompletedProcess([], 0, b"temporary capture error", b""),
            subprocess.CompletedProcess([], 0, png[:20], b""),
            subprocess.CompletedProcess([], 0, png.replace(b"\n", b"\r\n"), b""),
        ]) as adb, patch.object(session.cancel, "wait"):
            capture = capture_screenshot(session, session.serial)
        self.assertEqual(adb.call_args_list[-1].args, ("shell", "-T", "screencap", "-p"))
        self.assertEqual(base64.b64decode(capture.base64_data), png)
        self.assertEqual((capture.width, capture.height), (20, 40))

    def test_three_empty_frames_fail_with_safe_metadata_instead_of_black_image(self):
        from agent_adapter import capture_screenshot
        session = Session(start(), io.StringIO())
        with patch.object(session, "adb_call", return_value=subprocess.CompletedProcess([], 0, b"", b"")) as adb, patch.object(session.cancel, "wait"):
            with self.assertRaises(Abort) as caught:
                capture_screenshot(session, session.serial)
        self.assertEqual(adb.call_count, 3)
        self.assertEqual(caught.exception.diagnostic["reason"], "screenshot_empty")
        self.assertEqual(caught.exception.diagnostic["imageBytes"], 0)
        self.assertEqual(caught.exception.diagnostic["attempt"], 3)
        self.assertEqual(caught.exception.diagnostic["captureMethod"], "shell-T")
        self.assertEqual(caught.exception.diagnostic["payloadKind"], "empty")

    def test_permission_failure_stops_without_fallback_or_private_text(self):
        from agent_adapter import capture_screenshot
        session = Session(start(), io.StringIO())
        with patch.object(session, "adb_call", return_value=subprocess.CompletedProcess([], 0, b"SecurityException: private screen secret-key", b"")) as adb:
            with self.assertRaises(Abort) as caught:
                capture_screenshot(session, session.serial)
        self.assertEqual(adb.call_count, 1)
        self.assertEqual(caught.exception.diagnostic["reason"], "screenshot_blocked")
        session.fail(caught.exception)
        self.assertNotIn("private screen", session.output.getvalue())
        self.assertNotIn("secret-key", session.output.getvalue())

    def test_stop_during_capture_backoff_dispatches_no_more_commands(self):
        from agent_adapter import capture_screenshot
        session = Session(start(), io.StringIO())
        with patch.object(session, "adb_call", return_value=subprocess.CompletedProcess([], 0, b"", b"")) as adb:
            def stop(_seconds):
                session.cancel.set()
                return True
            with patch.object(session.cancel, "wait", side_effect=stop), self.assertRaises(Abort) as caught:
                capture_screenshot(session, session.serial)
        self.assertEqual(caught.exception.code, "stopped")
        self.assertEqual(adb.call_count, 1)

    def test_disconnection_and_wrong_serial_do_not_try_other_targets(self):
        from agent_adapter import capture_screenshot
        session = Session(start(), io.StringIO())
        with patch.object(session, "adb_call", side_effect=Abort("device_unavailable")) as adb, self.assertRaises(Abort):
            capture_screenshot(session, session.serial)
        self.assertEqual(adb.call_count, 1)
        with patch.object(session, "adb_call") as adb, self.assertRaises(Abort):
            capture_screenshot(session, "another-device")
        adb.assert_not_called()


if __name__ == "__main__":
    unittest.main()
