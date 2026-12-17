import io
import json
from pathlib import Path
import subprocess
import sys
import threading
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from worker import Abort, Session, read_message, BASE_URL, MODEL
from agent_adapter import validate_action


def start(**kwargs):
    return dict(version=1, type="start", task_id="test", serial="device B", task="搜索中文; $(echo nope)", api_key="secret-key", adb_path=str(Path(sys.executable).resolve()), **kwargs)


class WorkerTests(unittest.TestCase):
    def test_finish_text_supports_unescaped_quotes_and_chinese_delimiters(self):
        from agent_adapter import parse_strict
        for reply in (
            'finish(message="已搜索"降噪耳机"，当前停留在结果页。")',
            'finish(message=“已搜索「降噪耳机」，当前停留在结果页。”)',
            'finish（message＝“已搜索"降噪耳机"。”）',
            '<answer>finish(message="已搜索"降噪耳机"。")</answer>',
        ):
            with self.subTest(reply=reply):
                result = parse_strict(reply)
                self.assertEqual(result['_metadata'], 'finish')
                self.assertIn('降噪耳机', result['message'])

    def test_finish_text_never_repairs_truncation_expressions_or_multiple_actions(self):
        from agent_adapter import parse_strict
        for reply in (
            'finish(message="尚未闭合)', 'finish(message="Done"',
            'finish(message=“Done”) trailing',
            'finish(message=“Done”, message=“Other”)',
            'finish(message=“Done”); finish(message=“Other”)',
            'finish(message=“Done”)\nfinish(message=“Other”)',
            'finish(message=“Done”)\nprint("private")\nfinish(message=“Other”)',
            'finish(message=“Done”); do(action="Home")',
            'finish(message=__import__("os").system("private"))',
            'finish(message="Done", message="Other")',
            'finish(message="Done") trailing',
        ):
            with self.subTest(reply=reply), self.assertRaises(Abort):
                parse_strict(reply)

    def test_literal_parser_accepts_known_wrappers_and_multiline_layout(self):
        from agent_adapter import parse_strict
        fence = "\x60" * 3
        cases = [
            '<answer>do(action="Tap", element=[500,500])</answer>',
            'do(action="Tap", element=[500,500])</answer>',
            fence + 'python\ndo(action="Tap", element=[500,500])\n' + fence,
            'do(action="Tap", element=[500,500])\n' + fence,
            'do(\n action="Tap",\n element=(500,500)\n)',
        ]
        for reply in cases:
            with self.subTest(reply=reply):
                action = parse_strict(reply)
                self.assertEqual(action['action'], 'Tap')
                self.assertEqual(list(action['element']), [500,500])
        value = parse_strict('do(\n action="Type",\n text="first\nsecond"\n)')
        self.assertEqual(value['text'], 'first\nsecond')

    def test_parser_diagnoses_without_executing_or_leaking_reply(self):
        from agent_adapter import parse_strict
        cases = [
            ('', 'response_empty'),
            ('finish garbage', 'response_syntax'),
            ('finish(message="truncated', 'finish_incomplete'),
            ('do(action="Tap", element=[1,2]); finish(message="Done")', 'response_syntax'),
            ('do(action="Tap", element=__import__("os").system("private"))', 'response_structure'),
            ('do(action="Tap", element=[1,2], action="Home")', 'response_structure'),
            ('do(action="Tap", element=[1000,2])', 'action_parameter_invalid'),
            ('do(action="Wait", duration="-5 seconds")', 'action_parameter_invalid'),
            ('do(action="Call_API", instruction="private secret-key")', 'action_not_supported'),
            ('do(action=[], text="private")', 'action_parameter_invalid'),
        ]
        for reply, reason in cases:
            with self.subTest(reason=reason), self.assertRaises(Abort) as caught:
                parse_strict(reply)
            self.assertEqual(caught.exception.code, 'parse_failed')
            self.assertEqual(caught.exception.diagnostic['reason'], reason)
            session = Session(start(), io.StringIO())
            session.fail(caught.exception)
            self.assertNotIn('private', session.output.getvalue())
            self.assertNotIn('secret-key', session.output.getvalue())

    def test_broadcast_failures_remain_errors_with_safe_specific_reason(self):
        session = Session(start(), io.StringIO())
        command = [session.adb, '-s', session.serial, 'shell', 'am', 'broadcast', '-a', 'ADB_INPUT_B64', '--es', 'msg', 'bm9uZW1wdHk=']
        for stderr, reason in [('java.lang.IllegalArgumentException: Argument expected after "msg" secret-key', 'broadcast_missing_argument'), ('java.lang.SecurityException: Permission Denial secret-key', 'broadcast_permission')]:
            with self.subTest(reason=reason), patch('subprocess.Popen') as spawn:
                spawn.return_value.communicate.return_value = ('', stderr)
                spawn.return_value.returncode = 255
                with self.assertRaises(Abort) as caught:
                    session.run_adb(command, capture_output=True, text=True)
                self.assertEqual(caught.exception.code, 'action_failed')
                self.assertEqual(caught.exception.diagnostic['reason'], reason)
                self.assertEqual(caught.exception.diagnostic['operation'], 'input/broadcast/ADB_INPUT_B64')
                session.fail(caught.exception)
        self.assertNotIn('secret-key', session.output.getvalue())
        self.assertNotIn('IllegalArgumentException', session.output.getvalue())

    def test_empty_argument_fix_only_applies_to_known_sdk_warmup(self):
        session = Session(start(), io.StringIO())
        command = [session.adb, '-s', session.serial, 'shell', 'am', 'broadcast', '-a', 'OTHER_ACTION', '--es', 'msg', '']
        with patch('subprocess.Popen') as spawn:
            spawn.return_value.communicate.return_value = ('', '')
            spawn.return_value.returncode = 0
            session.run_adb(command, capture_output=True, text=True)
            self.assertEqual(spawn.call_args.args[0], command)
        self.assertEqual(command[-1], '')

    def test_task_limits_default_validate_and_freeze_deadline(self):
        with patch('time.monotonic', return_value=100):
            session = Session(start(max_steps=85, timeout_seconds=1800), io.StringIO())
        self.assertEqual(session.max_steps, 85)
        self.assertEqual(session.deadline, 1900)
        session.start['max_steps'] = 1
        session.start['timeout_seconds'] = 60
        self.assertEqual(session.max_steps, 85)
        self.assertEqual(session.deadline, 1900)
        with patch('time.monotonic', return_value=1899):
            session.check()
        with patch('time.monotonic', return_value=1900), self.assertRaises(Abort) as caught:
            session.check()
        self.assertEqual(caught.exception.code, 'limit_reached')
        default = Session(start(), io.StringIO())
        self.assertEqual((default.max_steps, default.timeout_seconds), (30, 600))

    def test_invalid_task_limits_are_rejected_before_execution(self):
        for options in ({'max_steps':0}, {'max_steps':501}, {'max_steps':True}, {'max_steps':1.5}, {'timeout_seconds':59}, {'timeout_seconds':7201}, {'timeout_seconds':61}, {'timeout_seconds':'600'}):
            with self.subTest(options=options), self.assertRaises(Abort):
                Session(start(**options), io.StringIO())

    def test_diagnostics_redact_secrets_and_exclude_command_arguments(self):
        from worker import adb_operation
        output = io.StringIO()
        session = Session(start(), output)
        session.emit('phase_changed', phase='executing')
        session.fail(Abort('action_failed', reason='adb_nonzero', exception=session.key, operation=adb_operation(['adb', '-s', session.serial, 'shell', 'am', 'broadcast', '--es', 'msg', session.key]), exitCode=1))
        event = json.loads(output.getvalue().splitlines()[-1])
        self.assertEqual(event['payload']['diagnostic']['phase'], 'executing')
        self.assertEqual(event['payload']['diagnostic']['operation'], 'input/broadcast')
        self.assertNotIn(session.key, output.getvalue())

    def test_fixed_provider(self):
        Session(start(), io.StringIO()).validate()
        for kwargs in ({"base_url":"http://localhost"}, {"model":"other"}):
            with self.assertRaises(Abort):
                Session(start(**kwargs), io.StringIO()).validate()

    def test_protocol_limits(self):
        for value in ('{}\n','[]\n','{"version":1}', 'x' * 65537 + '\n'):
            with self.assertRaises(Abort):
                read_message(io.StringIO(value))
        self.assertEqual(read_message(io.StringIO('{"version":1}\n'))["version"], 1)

    def test_guard_rejects_wrong_device_shell_and_cancel(self):
        session = Session(start(), io.StringIO())
        with patch("subprocess.Popen") as spawn:
            for args, kwargs in [(["adb", "-s", "device A", "get-state"], {}), (["adb", "devices"], {}), (["adb", "-s", session.serial, "get-state"], {"shell":True})]:
                with self.assertRaises(Abort):
                    session.run_adb(args, **kwargs)
            session.control(dict(type="stop", task_id="test"))
            with self.assertRaises(Abort):
                session.adb_call("get-state")
            spawn.assert_not_called()

    def test_nonzero_adb_exit_is_failure(self):
        session=Session(start(), io.StringIO())
        with patch("subprocess.Popen") as spawn:
            spawn.return_value.communicate.return_value=("", "permission denied")
            spawn.return_value.returncode=1
            with self.assertRaises(Abort) as caught:
                session.adb_call("shell", "input", "tap", "5", "6")
            self.assertEqual(caught.exception.code,"action_failed")

    def test_cancel_during_adb_kills_child(self):
        session=Session(start(), io.StringIO())
        with patch("subprocess.Popen") as spawn:
            def pending(**kwargs):
                session.control(dict(type="stop",task_id="test"))
                raise subprocess.TimeoutExpired("adb", .1)
            count=[0]
            def communicate(**kwargs):
                count[0]+=1
                if count[0]==1: return pending(**kwargs)
                return ("", "")
            spawn.return_value.communicate.side_effect=communicate
            with self.assertRaises(Abort): session.adb_call("get-state")
            spawn.return_value.kill.assert_called_once()

    def test_stale_intervention_and_stop(self):
        output=io.StringIO(); session=Session(start(),output); result=[]
        def wait():
            try: result.append(session.intervene("takeover","Login"))
            except Abort as e: result.append(e.code)
        thread=threading.Thread(target=wait); thread.start()
        for _ in range(100):
            if session.pending: break
            time.sleep(.002)
        session.control(dict(type="respond",task_id="test",intervention_id="old",decision=True))
        self.assertTrue(thread.is_alive())
        session.control(dict(type="stop",task_id="test")); thread.join(1)
        self.assertEqual(result,["stopped"])

    def test_event_sequence_and_redaction(self):
        output=io.StringIO();session=Session(start(),output)
        session.emit("phase_changed",phase="model"); session.emit("task_finished",message=session.clean("secret-key"),outcome="completed")
        events=[json.loads(v) for v in output.getvalue().splitlines()]
        self.assertEqual([v["seq"] for v in events],[1,2])
        self.assertNotIn("secret-key",output.getvalue())

    def test_redaction_precedes_output_limit(self):
        session = Session(start(), io.StringIO())
        result = session.clean("x" * 5995 + session.key)
        self.assertNotIn("secre", result)
        self.assertLessEqual(len(result), 6000)

    def test_action_validation(self):
        for value in ({"_metadata":"do","action":"Tap","element":[1000,1]}, {"_metadata":"do","action":"Tap","element":[True,1]}, {"_metadata":"do","action":"Call_API"}, {"_metadata":"finish","message":None}):
            with self.assertRaises(Abort): validate_action(value)
        validate_action({"_metadata":"do","action":"Tap","element":[500,500]})


if __name__=="__main__": unittest.main()
