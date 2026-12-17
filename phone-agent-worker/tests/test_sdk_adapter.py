"""Exercise the real pinned SDK, with no real model or ADB calls."""
import contextlib
import copy
import importlib.util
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
from worker import Abort, Discard, Session, execute
from test_worker import start

HAS_CLIENTS = all(importlib.util.find_spec(m) is not None for m in ("PIL", "openai", "requests"))


@unittest.skipUnless(HAS_CLIENTS, "Install worker requirements to test the real pinned SDK")
class SdkTests(unittest.TestCase):
    def test_sdk_empty_keyboard_warmup_preserves_remote_empty_argument(self):
        from phone_agent.adb.input import type_text
        session = Session(start(), io.StringIO())
        with patch('subprocess.Popen') as spawn, patch('subprocess.run', session.run_adb):
            spawn.return_value.communicate.return_value = ('Broadcast completed: result=0', '')
            spawn.return_value.returncode = 0
            type_text('', session.serial)
            command = spawn.call_args.args[0]
            self.assertEqual(command[:3], [session.adb, '-s', session.serial])
            self.assertEqual(command[3:], ['shell', 'am', 'broadcast', '-a', 'ADB_INPUT_B64', '--es', 'msg', "''"])
            self.assertNotIn('shell', spawn.call_args.kwargs)
            type_text('中文 test', session.serial)
            self.assertEqual(spawn.call_args.args[0][-1], '5Lit5paHIHRlc3Q=')

    def run_case(self, actions, tap_failure=False, stop_model=False, auto_respond=False, swipe_failure=False, stop_retry=False, app_installed=True, app_launcher=True, task_limits=None, transient_capture=False, stop_correction=False):
        from PIL import Image
        import phone_agent.agent as module
        import phone_agent.adb as adb
        from phone_agent.model.client import ModelClient, ModelResponse
        output = io.StringIO()
        session = Session(start(**(task_limits or {})), output)
        session.test_commands = []
        session.test_capture_count = 0
        session.test_model_messages = []
        original_emit=session.emit
        def emit(event_type, **payload):
            original_emit(event_type, **payload)
            if event_type=="intervention_required" and auto_respond:
                session.control(dict(type="respond",task_id="test",intervention_id=payload["id"],decision=True))
            if event_type == "phase_changed" and payload.get("phase") == "retrying" and stop_retry:
                session.control(dict(type="stop", task_id="test"))
            if event_type == "phase_changed" and payload.get("phase") == "protocol_retrying" and stop_correction:
                session.control(dict(type="stop", task_id="test"))
        session.emit=emit
        png = io.BytesIO(); Image.new("RGB", (20, 40)).save(png, "PNG")
        responses = iter(actions)
        def model(_client, _messages):
            session.test_model_messages.append(copy.deepcopy(_messages))
            if stop_model:
                session.control(dict(type="stop", task_id="test"))
            value = next(responses)
            if isinstance(value, Exception): raise value
            _, action = ModelClient._parse_response(_client, value)
            return ModelResponse("private reasoning", action, value)
        def fake_adb(*args, text=True, timeout=15):
            if args == ("get-state",): result = "device\n"
            elif args[:3] == ("shell", "ime", "list"): result = "com.android.adbkeyboard/.AdbIME"
            elif args[:3] == ("shell", "settings", "get"): result = "original/IME"
            elif args[0] == "exec-out":
                session.test_capture_count += 1
                result = b"" if transient_capture and session.test_capture_count == 2 else png.getvalue()
            elif args[:4] == ("shell", "pm", "list", "packages"): result = "package:com.duolingo\n" if app_installed else ""
            elif args[:4] == ("shell", "cmd", "package", "resolve-activity"): result = "com.duolingo/.app.LoginActivity\n" if app_launcher else "No activity found\n"
            else: result = "mCurrentFocus=System Home"
            return subprocess.CompletedProcess([],0,result,"")
        def guarded_run(args, **kwargs):
            self.assertEqual(args[:3],["adb","-s",session.serial])
            session.test_commands.append(args)
            if tap_failure and "tap" in args: raise Abort("action_failed")
            if swipe_failure and "swipe" in args: raise Abort("action_failed", reason="adb_nonzero", operation="input/swipe", exitCode=1)
            session.check()
            return subprocess.CompletedProcess(args,0,"mCurrentFocus=System Home","")
        original_parse=module.parse_action
        original_screen=adb.get_screenshot
        with patch.object(ModelClient,"request",model), patch.object(session,"adb_call",fake_adb), patch.object(session,"run_adb",guarded_run), patch.object(session,"original_run") as cleanup, patch.object(module,"parse_action",original_parse), patch.object(adb,"get_screenshot",original_screen), contextlib.redirect_stdout(Discard()):
            try:
                execute(session)
            except Abort as error:
                if error.code not in ("stopped", "limit_reached"):
                    session.fail(error)
                return session, output, cleanup.call_args, error.code
        return session, output, cleanup.call_args, None

    def test_real_sdk_success_and_no_reasoning_leak(self):
        _, output, cleanup, error = self.run_case(['finish(message="完成")'])
        self.assertIsNone(error)
        events=[json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(events[-1]["payload"],dict(outcome="completed",message="完成"))
        self.assertNotIn("private reasoning",output.getvalue())
        self.assertEqual(cleanup.args[0][-1],"original/IME")

    def test_complete_finish_text_after_five_actions_stops_without_correction(self):
        for reply in ('finish(message="已搜索"降噪耳机"，停留在结果页。")', 'finish(message=“已搜索降噪耳机，停留在结果页。”)'):
            with self.subTest(reply=reply):
                session, output, _, error = self.run_case([
                    *['do(action="Wait", duration="0 seconds")'] * 5,
                    '<think>private reasoning</think><answer>' + reply + '</answer>',
                    'do(action="Home")',
                ])
                self.assertIsNone(error)
                self.assertEqual(len(session.test_model_messages), 6)
                events = [json.loads(line) for line in output.getvalue().splitlines()]
                self.assertEqual(events[-1]['payload']['outcome'], 'completed')
                self.assertIn('降噪耳机', events[-1]['payload']['message'])
                self.assertNotIn('protocol_retrying', output.getvalue())
                self.assertEqual([e['payload']['action'] for e in events if e['type'] == 'action_proposed'], ['Wait'] * 5 + ['Finish'])

    def test_incomplete_finish_reports_specific_reason_without_reply_text(self):
        _, output, _, error = self.run_case(['finish(message="private secret-key'] * 2)
        self.assertEqual(error, 'parse_failed')
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(events[-1]['payload']['diagnostic']['reason'], 'finish_incomplete')
        self.assertNotIn('private', output.getvalue())
        self.assertNotIn('secret-key', output.getvalue())

    def test_capture_recovery_does_not_replay_completed_agent_step(self):
        session, output, _, error = self.run_case(['do(action="Wait", duration="0 seconds")', 'finish(message="Done")'], transient_capture=True)
        self.assertIsNone(error)
        self.assertEqual(session.test_capture_count, 3)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual([e['payload']['action'] for e in events if e['type'] == 'action_proposed'], ['Wait', 'Finish'])
        self.assertEqual(sum(e['payload'].get('phase') == 'capture_retrying' for e in events), 1)

    def test_configured_step_limit_stops_before_next_model_action(self):
        _, output, _, error = self.run_case(['do(action="Wait", duration="0 seconds")', 'finish(message="must not run")'], task_limits={'max_steps':1, 'timeout_seconds':120})
        self.assertEqual(error, 'limit_reached')
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(sum(event['type'] == 'action_proposed' for event in events), 1)
        self.assertNotIn('must not run', output.getvalue())

    def test_configured_step_limit_can_exceed_old_hardcoded_thirty(self):
        _, output, _, error = self.run_case(['do(action="Wait", duration="0 seconds")'] * 30 + ['finish(message="Done")'], task_limits={'max_steps':31, 'timeout_seconds':1200})
        self.assertIsNone(error)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(events[-1]['payload']['outcome'], 'completed')
        self.assertEqual(sum(event['type'] == 'action_proposed' for event in events), 31)

    def test_chinese_duolingo_name_launches_correct_package(self):
        session, output, _, error = self.run_case(['do(action="Launch", app="多邻国")', 'finish(message="Done")'])
        self.assertIsNone(error)
        launches = [args for args in session.test_commands if 'monkey' in args]
        self.assertEqual(len(launches), 1)
        self.assertIn('com.duolingo', launches[0])
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertTrue(any(e['type'] == 'action_finished' and e['payload']['message'] == '多邻国' for e in events))

    def test_launch_resolution_uses_exact_aliases_and_packages(self):
        from agent_adapter import resolve_launch_app
        for name in ('多邻国', 'Duolingo', 'duolingo', ' DUOLINGO ', 'com.duolingo'):
            self.assertEqual(resolve_launch_app(name)[1], 'com.duolingo')
        self.assertIsNone(resolve_launch_app('多邻国陌生应用'))

    def test_launch_failures_distinguish_name_installation_and_launcher(self):
        cases = [('未知应用 secret-key', {}, 'app_name_unknown'), ('多邻国', {'app_installed':False}, 'app_not_installed'), ('多邻国', {'app_launcher':False}, 'app_no_launcher')]
        for app, options, expected in cases:
            with self.subTest(reason=expected):
                session, output, _, error = self.run_case([f'do(action="Launch", app="{app}")'], **options)
                self.assertEqual(error, 'action_failed')
                events = [json.loads(line) for line in output.getvalue().splitlines()]
                diagnostic = events[-1]['payload']['diagnostic']
                self.assertEqual(diagnostic['reason'], expected)
                self.assertEqual(diagnostic['phase'], 'executing')
                self.assertIn('appName', diagnostic)
                self.assertFalse(any('monkey' in args for args in session.test_commands))
                self.assertNotIn('secret-key', output.getvalue())

    def test_parse_failure_cannot_fallback_to_success(self):
        _, output, _, error = self.run_case(["arbitrary invalid reply"] * 2)
        self.assertEqual(error,"parse_failed")
        self.assertNotIn('"outcome": "completed"',output.getvalue())

    def test_model_failure_after_successful_swipe_has_safe_diagnostics(self):
        class BadRequestError(Exception):
            status_code = 400
            code = "invalid_image"
        _, output, _, error = self.run_case([
            'do(action="Swipe", start=[500,800], end=[500,200])',
            BadRequestError('must not leak request body or private reasoning'),
        ])
        self.assertEqual(error, 'model_failed')
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        completed = [e for e in events if e['type'] == 'action_finished']
        self.assertEqual(len(completed), 1)
        self.assertTrue(completed[0]['payload']['success'])
        diagnostic = events[-1]['payload']['diagnostic']
        self.assertEqual(diagnostic['phase'], 'model')
        self.assertEqual(diagnostic['httpStatus'], 400)
        self.assertEqual(diagnostic['serviceCode'], 'invalid_image')
        self.assertNotIn('must not leak', output.getvalue())
        self.assertNotIn('private reasoning', output.getvalue())

    def test_failed_swipe_is_distinct_from_next_model_request(self):
        _, output, _, error = self.run_case([
            'do(action="Swipe", start=[500,800], end=[500,200])',
        ], swipe_failure=True)
        self.assertEqual(error, 'action_failed')
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        diagnostic = events[-1]['payload']['diagnostic']
        self.assertEqual(diagnostic['phase'], 'executing')
        self.assertEqual(diagnostic['reason'], 'adb_nonzero')
        self.assertEqual(diagnostic['operation'], 'input/swipe')
        self.assertEqual(diagnostic['exitCode'], 1)

    def test_malformed_finish_is_not_completion(self):
        for reply in ('finish garbage', 'finish(message="Done") trailing', 'finish_wrong(message="Done")', 'finish(message="Done", message="Other")'):
            with self.subTest(reply=reply):
                _, output, _, error = self.run_case([reply] * 2)
                self.assertEqual(error, "parse_failed")
                self.assertNotIn('"outcome": "completed"', output.getvalue())

    def test_type_decodes_validated_literal_text(self):
        from agent_adapter import parse_strict
        value = parse_strict('do(action="Type", text="first\\nsecond")')
        self.assertEqual(value["text"], "first\nsecond")

    def test_finish_decodes_literals_and_accepts_spacing(self):
        _, output, _, error = self.run_case(['finish(message = "first\\nsecond")'])
        self.assertIsNone(error)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(events[-1]["payload"]["message"], "first\nsecond")

    def test_explicit_answer_wins_over_example_in_thinking(self):
        _, output, _, error = self.run_case([
            '<think>private reasoning example: finish(message="wrong")</think><answer>do(action="Wait", duration="0 seconds")</answer>',
            '<think>private reasoning</think><answer>finish(message="Done")</answer>',
        ])
        self.assertIsNone(error)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual([e['payload']['action'] for e in events if e['type'] == 'action_proposed'], ['Wait', 'Finish'])
        self.assertEqual(events[-1]['payload']['message'], 'Done')
        self.assertNotIn('private reasoning', output.getvalue())

    def test_bare_final_body_wins_over_sdk_markers_in_thinking(self):
        session, output, _, error = self.run_case([
            '<think>example finish(message="wrong") and do(action="Home")</think>do(action="Wait", duration="0 seconds")',
            '<think>example do(action="Home")</think>finish(message = "搜索结果页已显示")',
            'do(action="Home")',  # A finished task must never request this reply.
        ])
        self.assertIsNone(error)
        self.assertEqual(len(session.test_model_messages), 2)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual([e['payload']['action'] for e in events if e['type'] == 'action_proposed'], ['Wait', 'Finish'])
        self.assertEqual(events[-1]['payload']['message'], '搜索结果页已显示')
        self.assertNotIn('protocol_retrying', output.getvalue())

    def test_format_correction_finishes_without_replaying_completed_actions(self):
        for invalid in ('搜索结果页已显示，任务完成。', 'finish(message="搜索结果页已显示', ''):
            with self.subTest(reply=invalid):
                session, output, _, error = self.run_case([
                    'do(action="Wait", duration="0 seconds")', invalid,
                    'finish(message="搜索结果页已显示")', 'do(action="Home")',
                ])
                self.assertIsNone(error)
                self.assertEqual(session.test_capture_count, 2)
                calls = session.test_model_messages
                self.assertEqual(len(calls), 3)
                self.assertEqual(calls[2][:-1], calls[1])
                self.assertEqual(calls[2][-1]['role'], 'user')
                self.assertIn('finish(message=', calls[2][-1]['content'])
                events = [json.loads(line) for line in output.getvalue().splitlines()]
                self.assertEqual([e['payload']['action'] for e in events if e['type'] == 'action_proposed'], ['Wait', 'Finish'])
                self.assertEqual(sum(e['payload'].get('phase') == 'protocol_retrying' for e in events), 1)
                self.assertEqual(events[-1]['payload']['outcome'], 'completed')

    def test_format_correction_is_bounded_and_never_infers_success(self):
        session, output, _, error = self.run_case(['finish(message="private secret-key'] * 2)
        self.assertEqual(error, 'parse_failed')
        self.assertEqual(len(session.test_model_messages), 2)
        self.assertEqual(session.test_capture_count, 1)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(events[-1]['payload']['diagnostic']['actionName'], 'Finish')
        self.assertNotIn('action_proposed', output.getvalue())
        self.assertNotIn('private', output.getvalue())
        self.assertNotIn('secret-key', output.getvalue())

    def test_corrected_action_uses_one_step_and_keeps_invalid_reply_out_of_history(self):
        session, output, _, error = self.run_case([
            'private invalid reply', 'do(action="Wait", duration="0 seconds")',
            'finish(message="Done")',
        ])
        self.assertIsNone(error)
        self.assertEqual(session.test_capture_count, 2)
        calls = session.test_model_messages
        self.assertEqual(len(calls), 3)
        self.assertNotIn('private invalid reply', json.dumps(calls, ensure_ascii=False))
        self.assertNotIn('上一条响应', json.dumps(calls[2], ensure_ascii=False))
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual([e['payload']['index'] for e in events if e['type'] == 'action_proposed'], [1, 2])

    def test_invalid_parameters_and_unsupported_actions_do_not_request_correction(self):
        for invalid in ('do(action="Tap", element=[1000,2])', 'do(action="Note", message="private")'):
            with self.subTest(reply=invalid):
                session, output, _, error = self.run_case([invalid, 'finish(message="must not run")'])
                self.assertEqual(error, 'parse_failed')
                self.assertEqual(len(session.test_model_messages), 1)
                self.assertNotIn('protocol_retrying', output.getvalue())

    def test_stop_during_format_correction_blocks_additional_model_and_adb_calls(self):
        session, output, cleanup, error = self.run_case(['finish(message="unfinished'], stop_correction=True)
        self.assertEqual(error, 'stopped')
        self.assertEqual(len(session.test_model_messages), 1)
        self.assertNotIn('action_proposed', output.getvalue())
        self.assertIsNotNone(cleanup)

    def test_task_deadline_also_blocks_format_correction_request(self):
        original_emit = Session.emit
        def expire_on_correction(session, event_type, **payload):
            original_emit(session, event_type, **payload)
            if event_type == 'phase_changed' and payload.get('phase') == 'protocol_retrying':
                session.deadline = time.monotonic() - 1
        with patch.object(Session, 'emit', expire_on_correction):
            session, output, _, error = self.run_case(['finish(message="unfinished'])
        self.assertEqual(error, 'limit_reached')
        self.assertEqual(len(session.test_model_messages), 1)
        self.assertNotIn('action_proposed', output.getvalue())

    def test_sdk_markdown_action_wrappers_remain_single_literal_actions(self):
        fence = "\x60" * 3
        _, output, _, error = self.run_case([fence + 'python\nfinish(message="Done")\n' + fence])
        self.assertIsNone(error)
        self.assertIn('"outcome": "completed"', output.getvalue())

    def test_interact_uses_real_takeover_instead_of_sdk_placeholder(self):
        _, output, _, error = self.run_case(['do(action="Interact", message="Select on phone")', 'finish(message="Done")'], auto_respond=True)
        self.assertIsNone(error)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(sum(e['type'] == 'intervention_required' for e in events), 1)
        self.assertTrue(any(e['type'] == 'action_proposed' and e['payload']['action'] == 'Interact' for e in events))

    def test_sdk_action_failure_cannot_fallback_to_finish(self):
        _, output, _, error=self.run_case(['do(action="Tap", element=[500,500])'],tap_failure=True)
        self.assertEqual(error,"action_failed")
        self.assertNotIn('"outcome": "completed"',output.getvalue())

    def test_model_timeout_and_ime_cleanup(self):
        class APITimeoutError(Exception): pass
        _, _, cleanup, error=self.run_case([APITimeoutError("must not leak")])
        self.assertEqual(error,"model_timeout")
        self.assertIsNotNone(cleanup)

    def connection_error(self, cause=None):
        import httpx
        from openai import APIConnectionError
        error = APIConnectionError(request=httpx.Request('POST', 'https://open.bigmodel.cn/api/paas/v4/chat/completions'))
        error.__cause__ = cause
        return error

    def test_connection_retry_does_not_replay_completed_action(self):
        _, output, _, error = self.run_case([
            'do(action="Tap", element=[500,500])',
            self.connection_error(), self.connection_error(), 'finish(message="Done")',
        ])
        self.assertIsNone(error)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        actions = [e['payload']['action'] for e in events if e['type'] == 'action_proposed']
        self.assertEqual(actions, ['Tap', 'Finish'])
        self.assertEqual(sum(e['payload'].get('phase') == 'retrying' for e in events), 2)

    def test_connection_retries_are_bounded_and_report_underlying_cause(self):
        errors = [self.connection_error(ConnectionRefusedError(10061, 'private must not leak')) for _ in range(3)]
        _, output, _, error = self.run_case(errors)
        self.assertEqual(error, 'model_failed')
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        diagnostic = events[-1]['payload']['diagnostic']
        self.assertEqual(diagnostic['attempt'], 3)
        self.assertEqual(diagnostic['networkCause'], 'connection_refused')
        self.assertEqual(diagnostic['osCode'], 10061)
        self.assertNotIn('private must not leak', output.getvalue())

    def test_stop_during_retry_does_not_request_again(self):
        _, output, cleanup, error = self.run_case([self.connection_error()], stop_retry=True)
        self.assertEqual(error, 'stopped')
        self.assertIsNotNone(cleanup)
        self.assertNotIn('action_proposed', output.getvalue())

    def test_certificate_and_authentication_failures_are_not_retried(self):
        import ssl
        class AuthenticationError(Exception):
            status_code = 401
        cases = [(self.connection_error(ssl.SSLCertVerificationError(1, 'certificate private')), 'model_failed'), (AuthenticationError('private key'), 'model_auth')]
        for failure, expected in cases:
            with self.subTest(expected=expected):
                _, output, _, error = self.run_case([failure])
                self.assertEqual(error, expected)
                events = [json.loads(line) for line in output.getvalue().splitlines()]
                self.assertEqual(events[-1]['payload']['diagnostic']['attempt'], 1)
                self.assertNotIn('retrying', output.getvalue())

    def test_stop_after_model_return_prevents_action(self):
        _, output, cleanup, error=self.run_case(['do(action="Tap", element=[500,500])'],stop_model=True)
        self.assertEqual(error,"stopped")
        self.assertNotIn("action_proposed",output.getvalue())
        self.assertIsNotNone(cleanup)

    def test_takeover_then_resume_real_sdk(self):
        _, output, _, error=self.run_case(['do(action="Take_over", message="Login")','finish(message="Done")'], auto_respond=True)
        self.assertIsNone(error)
        events=[json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(sum(e["type"]=="intervention_required" for e in events),1)
        self.assertEqual(events[-1]["payload"]["outcome"],"completed")


if __name__ == "__main__": unittest.main()
