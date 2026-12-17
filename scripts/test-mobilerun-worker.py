"""Run the pinned SDK against a simulated Android driver and model transport."""

import asyncio
import io
import json
from pathlib import Path
import runpy
import subprocess
import sys
import sysconfig
from unittest.mock import patch
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from httpx import AsyncClient, MockTransport, Response, Request
from PIL import Image

worker = Path(__file__).resolve().parents[1] / "mobile-run-worker" / "worker.py"
execute = runpy.run_path(str(worker))["execute"]
bridge = execute.__globals__
MobileAgent, MobileConfig, AgentConfig, DeviceConfig, OpenAILike = bridge["check_runtime"]()

from mobilerun.tools.ui.provider import StateProvider
from mobilerun.tools.ui.state import UIState
from mobilerun_core_local.driver.base import DeviceDriver


class SimulatedAndroid(DeviceDriver):
    platform = "Android"
    supported = {"input_text", "direct_text_input"}

    def __init__(self):
        self.input = []

    async def get_date(self):
        return "2026-11-06"

    async def screenshot(self):
        buffer = io.BytesIO()
        Image.new("RGB", (80, 120), "white").save(buffer, format="PNG")
        return buffer.getvalue()

    async def input_text(self, text, clear=False):
        self.input.append(text)
        return True


class SimulatedState(StateProvider):
    async def get_state(self):
        await asyncio.sleep(0.25)
        return UIState([], "A search field is focused.", "", {}, 80, 120)


async def test_trace_lifecycle():
    events = []
    shared = SimpleNamespace(step_number=1, last_thought="同一轮分析 fixture-key", plan="", previous_plan="")
    async def dispatch(name, args, ctx, workflow_ctx=None):
        if name == "wait":
            raise asyncio.CancelledError()
        return SimpleNamespace(success=True, summary="fixture-key")
    agent = SimpleNamespace(shared_state=shared, registry=SimpleNamespace(execute=dispatch))
    trace = bridge["ToolTrace"]({"key":"fixture-key"})
    trace.successful_request_id = "request-1"
    with patch.dict(bridge, {"emit": lambda kind, **fields: events.append({"type":kind, **fields})}):
        trace.attach(agent)
        trace.attach(agent)
        await agent.registry.execute("type_text", {"text":"降噪耳机", "password":"private"}, None)
        shared.last_thought = "第二个动作分析"
        try:
            await agent.registry.execute("wait", {"seconds":2}, None)
        except asyncio.CancelledError:
            pass
        assert [event["event"]["state"] for event in events] == ["running","succeeded","running","interrupted"]
        assert [event["event"]["callId"] for event in events] == ["call-1","call-1","call-2","call-2"]
        assert all(event["event"]["requestId"] == "request-1" for event in events)
        assert events[0]["event"]["analysis"] == "同一轮分析 [redacted]"
        assert events[2]["event"]["analysis"] == "第二个动作分析"
        assert "private" not in json.dumps(events) and "fixture-key" not in json.dumps(events)
        oversized = {**events[0]["event"], "analysis":"中"*8000, "plan":"中"*8000,
                     "arguments":"中"*8000, "summary":"中"*8000}
        trace.publish(oversized)
        assert len(json.dumps(events[-1],ensure_ascii=True).encode()) <= 30_000
        assert events[-1]["event"]["truncated"]


async def test_request_capture():
    with TemporaryDirectory() as directory:
        trace = bridge["ToolTrace"]({"key":"fixture-key", "captureDir":directory})
        body = {"model":"fixture", "max_tokens":2048, "api_key":"private",
                "messages":[{"role":"user","content":[{"type":"text","text":"中"*40_000 + "fixture-key"},
                    {"type":"image_url","image_url":{"url":"data:image/png;base64," + "A"*70_000}}]}]}
        request = Request("POST","https://fixture.invalid/v1/chat/completions",json=body,
                          headers={"Authorization":"Bearer fixture-key"})
        original = request.content
        captured_id = await trace.capture_request(request)
        stored = (Path(directory) / f"{captured_id}.json").read_text(encoding="utf-8")
        assert len(stored.encode()) > 32_768
        assert "fixture-key" not in stored and "private" not in stored and "Authorization" not in stored
        assert json.loads(stored)["max_tokens"] == 2048
        assert json.loads(stored)["messages"][0]["content"][1] == body["messages"][0]["content"][1]
        assert request.content == original
        assert await trace.capture_request(request) == "request-2"


async def main():
    request = {
        "version": 2,
        "serial": "emulator-5554", "goal": "输入降噪耳机", "url": "https://fixture.invalid/v1",
        "model": "fixture", "key": "fixture-key", "maxSteps": 5, "timeoutSeconds": 60, "vision": True,
    }
    driver = SimulatedAndroid()
    events = []
    responses = [
        ("type_text", {"text": "降噪耳机"}),
        ("complete", {"success": True, "reason": "已输入降噪耳机"}),
    ]
    seen = []
    unauthorized = False
    transient_failure = False

    def reply(request):
        nonlocal transient_failure
        seen.append(json.loads(request.content))
        assert request.url.path == "/v1/chat/completions"
        assert seen[-1]["tools"][0]["type"] == "function"
        assert request.headers["authorization"] == "Bearer fixture-key"
        if unauthorized:
            return Response(401, json={"error": {"message": "fixture-key must never appear in diagnostics"}})
        if transient_failure:
            transient_failure = False
            return Response(503, json={"error":{"message":"Temporarily unavailable"}})
        name, args = responses.pop(0)
        return Response(200, json={
            "id": "fixture", "object": "chat.completion", "created": 0, "model": "fixture",
            "choices": [{"index": 0, "finish_reason": "tool_calls", "message": {
                "role": "assistant", "content": None, "tool_calls": [{
                    "id": f"fixture-{name}", "type": "function",
                    "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)},
                }],
            }}],
        })

    class Client(AsyncClient):
        def __init__(self, **kwargs):
            super().__init__(transport=MockTransport(reply), **kwargs)

    def agent(**kwargs):
        assert kwargs["driver"] is driver
        return MobileAgent(**kwargs, state_provider=SimulatedState(driver))

    async def preflight(serial, *, recover=False, inspect_portal=True):
        assert serial == request["serial"]

    async def connected(serial):
        assert serial == request["serial"]
        return driver

    with TemporaryDirectory() as capture_dir, patch.dict(bridge, {
        "connect_driver": connected,
        "check_device": preflight,
        "check_runtime": lambda: (agent, MobileConfig, AgentConfig, DeviceConfig, OpenAILike),
        "emit": lambda kind, **fields: events.append({"type": kind, **fields}),
    }), patch("httpx.AsyncClient", Client):
        request["captureDir"] = capture_dir
        await execute(request)
        assert driver.input == ["降噪耳机"], events
        phases = [event["phase"] for event in events if event["type"] == "phase"]
        assert phases[:3] == ["loading", "device", "connecting"], phases
        assert phases.index("observing") < phases.index("model") < phases.index("action") < phases.index("finishing"), phases
        traces = [event["event"] for event in events if event["type"] == "trace"]
        assert [event["state"] for event in traces] == ["running", "succeeded"], traces
        assert traces[0]["callId"] == traces[1]["callId"] == "call-1", traces
        assert traces[1]["tool"] == "type_text" and traces[1]["durationMs"] >= 0, traces
        assert json.loads(traces[1]["arguments"])["text"] == "降噪耳机", traces
        assert traces[1]["requestId"] == "request-1", traces
        assert json.loads((Path(capture_dir) / "request-1.json").read_text(encoding="utf-8")) == seen[0]
        assert not any(event["type"] == "step" for event in events), events
        assert events[-1] == {"type": "result", "success": True, "message": "已输入降噪耳机"}, events
        unauthorized = True
        events.clear()
        await execute(request)
        assert events[-1]["type"] == "failed" and events[-1]["code"] == "model", events
        assert events[-1]["httpStatus"] == 401 and "fixture-key" not in json.dumps(events), events
        assert driver.input == ["降噪耳机"], events
        unauthorized = False
        transient_failure = True
        responses.extend([("type_text", {"text":"降噪耳机"}), ("complete", {"success":True,"reason":"已完成"})])
        seen.clear()
        events.clear()
        await execute(request)
        retry_traces = [event["event"] for event in events if event["type"] == "trace"]
        assert len(seen) == 3 and retry_traces[1]["requestId"] == "request-2", events
        assert json.loads((Path(capture_dir) / "request-2.json").read_text(encoding="utf-8")) == seen[1]
        assert events[-1]["type"] == "result" and events[-1]["success"], events
    assert seen[0]["model"] == "fixture"
    assert any(isinstance(message.get("content"), list) and
               any(part["type"] == "image_url" for part in message["content"])
               for message in seen[0]["messages"]), "Missing screenshot in model request"


async def test_reasoning(vision):
    request = {
        "version": 2,
        "serial": "emulator-5554", "goal": "输入降噪耳机", "url": "https://fixture.invalid/v1",
        "model": "fixture", "key": "fixture-key", "maxSteps": 5, "timeoutSeconds": 60,
        "reasoning": True, "vision": vision,
    }
    driver = SimulatedAndroid()
    events, seen = [], []
    responses = iter([
        "<plan>Type the requested phrase into the focused search field.</plan>",
        '### Thought\nThe field is focused.\n### Action\n{"action":"type_text","text":"降噪耳机"}\n### Description\nEnter the phrase.',
        '<request_accomplished success="true">已输入降噪耳机</request_accomplished>',
    ])

    def reply(http_request):
        payload = json.loads(http_request.content)
        seen.append(payload)
        assert http_request.url.path == "/v1/chat/completions"
        assert http_request.headers["authorization"] == "Bearer fixture-key"
        assert payload["model"] == "fixture" and "tools" not in payload
        return Response(200, json={
            "id": "reasoning-fixture", "object": "chat.completion", "created": 0, "model": "fixture",
            "choices": [{"index": 0, "finish_reason": "stop",
                         "message": {"role": "assistant", "content": next(responses)}}],
        })

    class Client(AsyncClient):
        def __init__(self, **kwargs):
            super().__init__(transport=MockTransport(reply), **kwargs)

    def agent(**kwargs):
        assert kwargs["driver"] is driver
        return MobileAgent(**kwargs, state_provider=SimulatedState(driver))

    async def preflight(serial, *, recover=False, inspect_portal=True):
        assert serial == request["serial"]

    async def connected(serial):
        assert serial == request["serial"]
        return driver

    with TemporaryDirectory() as capture_dir, patch.dict(bridge, {
        "connect_driver": connected,
        "check_device": preflight,
        "check_runtime": lambda: (agent, MobileConfig, AgentConfig, DeviceConfig, OpenAILike),
        "emit": lambda kind, **fields: events.append({"type": kind, **fields}),
    }), patch("httpx.AsyncClient", Client):
        request["captureDir"] = capture_dir
        await execute(request)
        captured = json.loads((Path(capture_dir) / "request-2.json").read_text(encoding="utf-8"))
        assert captured == seen[1]

    assert len(seen) == 3 and driver.input == ["降噪耳机"], events
    assert {"type": "phase", "phase": "action"} in events, events
    traces = [event["event"] for event in events if event["type"] == "trace"]
    assert [event["state"] for event in traces] == ["running", "succeeded"], traces
    assert traces[1]["analysis"] == "The field is focused." and traces[1]["role"] == "Executor", traces
    assert traces[1]["plan"], traces
    assert traces[1]["requestId"] == "request-2", traces
    assert events[-1] == {"type": "result", "success": True, "message": "已输入降噪耳机"}, events
    for payload in seen:
        has_image = any(isinstance(message.get("content"), list) and
                        any(part["type"] == "image_url" for part in message["content"])
                        for message in payload["messages"])
        assert has_image == vision


async def test_setup():
    from async_adbutils import adb
    from mobilerun_core_local.driver.android.portal import PORTAL_PACKAGE_NAME, portal_a11y_service, portal_ime_id
    from mobilerun_core_local.transport.android.portal_client import PortalClient

    other = "com.example/com.example.OtherService"
    portal_service = portal_a11y_service(PORTAL_PACKAGE_NAME)
    portal_ime = portal_ime_id(PORTAL_PACKAGE_NAME)
    events, installs, commands = [], [], []

    class Device:
        installed = False
        services = other
        keyboards = "com.example/.Keyboard"
        permit_keyboard = True

        async def get_state(self):
            return "device"

        async def shell(self, args):
            commands.append(args)
            if args == f"pm path {PORTAL_PACKAGE_NAME}":
                return "package:/mock/portal.apk" if self.installed else ""
            if args == "settings get secure enabled_accessibility_services":
                return self.services
            if args == "settings get secure accessibility_enabled":
                return "1"
            if args == "ime list -s":
                return self.keyboards
            if args[:4] == ["settings", "put", "secure", "enabled_accessibility_services"]:
                self.services = args[4]
                return ""
            if args == ["ime", "enable", portal_ime]:
                if self.permit_keyboard:
                    self.keyboards += "\n" + portal_ime
                return ""
            raise AssertionError(args)

    device = Device()

    async def find_device(*, serial):
        assert serial == "emulator-5554"
        return device

    async def install(adb_path, serial, apk):
        assert (adb_path, serial, apk.name) == ("fixture-adb", "emulator-5554", "portal.apk")
        assert apk.read_bytes() == b"verified APK fixture"
        device.installed = True
        installs.append(serial)
        return True

    async def state(_client):
        return {"a11y_tree": {}, "phone_state": {}, "device_context": {}}

    with TemporaryDirectory() as temp, patch.object(adb, "device", find_device), patch.object(PortalClient, "get_state", state), patch.dict(bridge, {
        "emit": lambda kind, **fields: events.append({"type": kind, **fields}),
        "download_portal": lambda apk: apk.write_bytes(b"verified APK fixture"),
        "install_portal": install,
    }):
        request = {"serial": "emulator-5554", "adbPath": "fixture-adb", "tempDir": temp}
        await bridge["setup_device"](request)
        assert device.services == f"{other}:{portal_service}"
        assert events[-1] == {"type": "setup", "status": "ready"}, events
        device.permit_keyboard = False
        device.keyboards = "com.example/.Keyboard"
        await bridge["setup_device"](request)
        assert events[-1] == {"type": "setup", "status": "keyboard"}, events
        assert installs == ["emulator-5554"]
        assert not any(isinstance(args, list) and args[:2] == ["ime", "set"] for args in commands)


def test_worker_with_open_stdin():
    # The desktop leaves the pipe open during SDK import. A Windows CRT read
    # in the old cancellation thread prevented NumPy from loading in this case.
    bootstrap = """
import asyncio, json, runpy, site, sys
site.addsitedir(sys.argv[1])
run = runpy.run_path(sys.argv[2])['run']
async def offline(serial, *, recover=False, inspect_portal=True):
    return {"code": "device"}
run.__globals__['check_device'] = offline
asyncio.run(run(json.loads(sys.stdin.buffer.readline())))
"""
    command = [sys._base_executable, "-I", "-S", "-B", "-u", "-c", bootstrap,
               sysconfig.get_path("purelib"), str(worker)]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as child:
        try:
            child.stdin.write(b'{"serial":"offline-fixture"}\n')
            child.stdin.flush()
            assert child.wait(timeout=15) == 0
            events = [json.loads(line) for line in child.stdout]
        finally:
            if child.poll() is None:
                child.kill()
    assert events == [
        {"type": "phase", "phase": "loading"},
        {"type": "phase", "phase": "device"},
        {"type": "failed", "code": "device"},
    ], events


async def test_portal_readiness():
    from mobilerun_core_local.driver.android.portal import PORTAL_PACKAGE_NAME, portal_a11y_service

    service = portal_a11y_service(PORTAL_PACKAGE_NAME)
    other = "com.example/.Reader"

    class Device:
        def __init__(self, failures=0, invalid=False):
            self.services = f"{other}:{service}"
            self.reads = 0
            self.failures = failures
            self.invalid = invalid
            self.writes = []
            self.removed = asyncio.Event()
            self.hang = False
            self.permission_denied = False
            self.restoring = asyncio.Event()
            self.slow_restore = False
            self.restore_failure = False

        async def get_state(self):
            return "device"

        async def shell(self, command, **kwargs):
            if isinstance(command, str) and "state_full" in command:
                self.reads += 1
                if self.hang:
                    await asyncio.Event().wait()
                if self.reads <= self.failures:
                    raise TimeoutError("simulated busy serializer")
                data = {"a11y_tree": {}, "phone_state": {}, "device_context": {}}
                return "Row: 0 result=" + json.dumps({} if self.invalid else data)
            if command == "am get-current-user":
                return "10"
            assert command[:5] == ["settings", "--user", "10", command[3], "secure"], command
            if command[3] == "get":
                return self.services
            self.writes.append(command[-1])
            if len(self.writes) == 2:
                self.restoring.set()
                if self.restore_failure:
                    raise OSError("simulated restore failure")
                if self.slow_restore:
                    await asyncio.sleep(0.1)
            if self.permission_denied and len(self.writes) == 1:
                return "SecurityException: Permission denial"
            self.services = command[-1]
            if service not in self.services:
                self.removed.set()
            return ""

    events = []
    with patch.dict(bridge, {"emit": lambda kind, **fields: events.append({"type": kind, **fields})}):
        device = Device()
        assert await bridge["check_portal"](device, recover=True) is None
        assert device.reads == 1 and not device.writes and not events

        device = Device(failures=1)
        assert await bridge["check_portal"](device, recover=True) is None
        assert device.reads == 2 and not device.writes
        assert events[-1]["phase"] == "retrying"

        device = Device(failures=3)
        assert await bridge["check_portal"](device, recover=True) is None
        assert device.writes == [other, f"{other}:{service}"]
        assert device.services == f"{other}:{service}" and device.reads == 4
        assert events[-1]["phase"] == "recovering"

        device = Device(invalid=True)
        problem = await bridge["check_portal"](device, recover=True)
        assert problem["reason"] == "invalid_state" and device.reads == 1
        assert not device.writes

        device = Device(failures=9)
        problem = await bridge["check_portal"](device, recover=True)
        assert problem["reason"] == "timeout" and problem["attempts"] == 4
        assert problem["recovered"] and len(device.writes) == 2

        device = Device(failures=3)
        device.services = other
        problem = await bridge["check_portal"](device, recover=True)
        assert problem["code"] == "accessibility" and not device.writes

        device = Device(failures=3)
        device.permission_denied = True
        problem = await bridge["check_portal"](device, recover=True)
        assert problem["reason"] == "settings_write_failed" and device.reads == 3

        device = Device(failures=3)
        task = asyncio.create_task(bridge["check_portal"](device, recover=True))
        await asyncio.wait_for(device.removed.wait(), 5)
        task.cancel()
        try:
            await task
            raise AssertionError("cancellation was swallowed")
        except asyncio.CancelledError:
            pass
        assert device.services == f"{other}:{service}", device.services

        device = Device(failures=3)
        device.slow_restore = True
        task = asyncio.create_task(bridge["check_portal"](device, recover=True))
        await asyncio.wait_for(device.restoring.wait(), 5)
        task.cancel()
        try:
            await task
            raise AssertionError("cancellation was swallowed during restoration")
        except asyncio.CancelledError:
            pass
        assert device.services == f"{other}:{service}"

        device = Device(failures=3)
        device.restore_failure = True
        problem = await bridge["check_portal"](device, recover=True)
        assert problem["reason"] == "restore_failed"
        assert problem["exception"] == "OSError"

        device = Device()
        device.hang = True
        started = asyncio.get_running_loop().time()
        problem = await bridge["check_portal"](device, recover=True)
        assert problem["reason"] == "timeout"
        assert asyncio.get_running_loop().time() - started < 31
        assert device.services == f"{other}:{service}"
    print("PASS Portal readiness: single read, retry, isolated recovery, invalid state, permission denial, cancellation and 30s budget.")


async def test_initialized_driver_uses_bounded_probe():
    from async_adbutils import adb
    from mobilerun_core_local.transport.android.portal_client import PortalClient

    class Device:
        def __init__(self, failures=0, invalid=False):
            self.reads = 0
            self.failures = failures
            self.invalid = invalid
            self.keyboard_commands = []

        async def get_state(self):
            return "device"

        async def shell(self, command, **kwargs):
            if "state_full" in command:
                self.reads += 1
                if self.reads <= self.failures:
                    raise TimeoutError("busy serializer")
                data = {"a11y_tree": {}, "phone_state": {}, "device_context": {}}
                return "Row: 0 result=" + json.dumps({} if self.invalid else data)
            assert command.startswith(("ime enable ", "ime set ")), command
            self.keyboard_commands.append(command)
            return ""

    device = Device()
    async def find_device(*, serial):
        assert serial == "fixture-device"
        return device

    async def legacy_probe(*args, **kwargs):
        raise AssertionError("legacy SDK ping must never run during initialization")

    with patch.object(adb, "device", find_device), patch.object(PortalClient, "ping", legacy_probe), patch.dict(bridge, {"emit": lambda *args, **kwargs: None}):
        driver = await bridge["connect_driver"]("fixture-device")
        assert driver.portal_available and driver._connected
        assert device.reads == 1 and len(device.keyboard_commands) == 2
        assert driver.device is device
        device = Device(failures=1)
        driver = await bridge["connect_driver"]("fixture-device")
        assert driver.portal_available and device.reads == 2
        device = Device(invalid=True)
        try:
            await bridge["connect_driver"]("fixture-device")
            raise AssertionError("incompatible state must reject initialization")
        except bridge["PortalConnectionError"] as error:
            assert error.problem["code"] == "portal_unavailable"
            assert error.problem["reason"] == "invalid_state"
        assert not device.keyboard_commands
    print("PASS SDK initialization uses the bounded single-state probe and preserves failure diagnostics.")


if __name__ == "__main__":
    asyncio.run(test_request_capture())
    asyncio.run(test_trace_lifecycle())
    test_worker_with_open_stdin()
    asyncio.run(main())
    asyncio.run(test_reasoning(False))
    asyncio.run(test_reasoning(True))
    asyncio.run(test_setup())
    asyncio.run(test_initialized_driver_uses_bounded_probe())
    asyncio.run(test_portal_readiness())
    print("PASS MobileRun SDK: vision, Chinese input, completion and redacted HTTP diagnostics.")
    print("PASS MobileRun setup: bound serial, idempotent APK installation, preserved accessibility settings and manual keyboard guidance.")
    print("PASS MobileRun worker starts with the desktop cancellation pipe open.")
    print("PASS MobileRun Manager/Executor with and without screenshots.")
    print("PASS v2 tool tracing: stable call IDs, per-call analysis, cancellation, credential redaction and bounded wire size.")
