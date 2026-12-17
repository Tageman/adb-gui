"""Versioned JSON-lines bridge for the local MobileRun SDK."""

import asyncio
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from importlib.metadata import version
from typing import ClassVar


# SDK and dependency output must never be interpreted as protocol records.
protocol = sys.stdout
sys.stdout = sys.stderr
os.environ["MOBILERUN_TELEMETRY_ENABLED"] = "false"

# Official release published alongside MobileRun 0.7.4.
PORTAL_APK_URL = (
    "https://github.com/droidrun/mobilerun-portal/releases/download/"
    "v0.7.28/com.mobilerun.portal-0.7.28.apk"
)
PORTAL_APK_BYTES = 53_630_375
PORTAL_APK_SHA256 = "cb39b30bd451d18eb4f73a8bc1db94679a81b6ee68854ae156bab83545c0487b"

ACTIONS = {
    "click": "click", "click_at": "click", "click_area": "click",
    "long_press": "long_press", "long_press_at": "long_press",
    "open_app": "open_app", "swipe": "swipe", "system_button": "system_button",
    "type_text": "type_text", "type_text_direct": "type_text", "wait": "wait",
}


def emit(kind, **fields):
    print(json.dumps({"type": kind, **fields}, ensure_ascii=True), file=protocol, flush=True)


class ToolTrace:
    """Observe this run's registry without changing SDK dispatch or model calls."""

    def __init__(self, request):
        self.key = request["key"]
        self.reasoning = request.get("reasoning", False)
        self.counter = 0
        self.seq = 0
        self.attached = False
        self.capture_dir = request.get("captureDir")
        self.request_counter = 0
        self.successful_request_id = None

    async def capture_request(self, http_request):
        if not self.capture_dir:
            return None
        self.request_counter += 1
        request_id = f"request-{self.request_counter}"
        # Capture the final SDK JSON body. HTTP headers never enter the snapshot.
        def save():
            body = json.loads(http_request.content)

            def redact(value):
                if isinstance(value, str):
                    return value.replace(self.key, "[redacted]")
                if isinstance(value, list):
                    return [redact(item) for item in value]
                if isinstance(value, dict):
                    return {key: "[redacted]" if re.search(
                        r"password|passwd|secret|token$|api.?key|authorization", key, re.I
                    ) else redact(item) for key, item in value.items()}
                return value

            target = Path(self.capture_dir) / f"{request_id}.json"
            temporary = target.with_suffix(".tmp")
            temporary.write_text(json.dumps(redact(body), ensure_ascii=False), encoding="utf-8")
            temporary.replace(target)

        try:
            await asyncio.to_thread(save)
            return request_id
        except OSError:
            # Observability storage failures do not fail an otherwise valid phone task.
            return None

    def text(self, value, limit=2048):
        text = str(value or "").replace(self.key, "[redacted]")
        return text[:limit] + " [truncated]" if len(text) > limit else text

    def arguments(self, values):
        # Credentials may occur inside custom tool arguments as well as text.
        def clean(value, depth=0):
            if depth > 4:
                return "[truncated]"
            if isinstance(value, dict):
                return {str(key)[:80]: "[redacted]" if re.search(
                    r"password|passwd|secret|token|api.?key|authorization", str(key), re.I
                ) else clean(item, depth + 1) for key, item in list(value.items())[:30]}
            if isinstance(value, list):
                return [clean(item, depth + 1) for item in value[:30]]
            return self.text(value, 512) if isinstance(value, str) else value

        return self.text(json.dumps(clean(values), ensure_ascii=False, default=str), 2048)

    def publish(self, record):
        self.seq += 1
        record = {**record, "seq": self.seq}
        record["truncated"] |= any("[truncated]" in record[key] for key in ("analysis", "plan", "arguments", "summary"))
        # The Rust bridge bounds serialized lines to 32 KiB, including ASCII escapes.
        while len(json.dumps({"type": "trace", "event": record}, ensure_ascii=True).encode()) > 30_000:
            field = max(("analysis", "plan", "arguments", "summary"), key=lambda key: len(record[key]))
            record[field] = record[field][:len(record[field]) // 2]
            record["truncated"] = True
        emit("trace", event=record)

    def attach(self, agent):
        if self.attached or agent.registry is None:
            return
        self.attached = True
        original = agent.registry.execute

        async def execute(name, args, ctx, workflow_ctx=None):
            if name == "complete":
                return await original(name, args, ctx, workflow_ctx=workflow_ctx)
            self.counter += 1
            shared = agent.shared_state
            record = {
                "callId": f"call-{self.counter}", "roundId": f"round-{shared.step_number}",
                "tool": self.text(name, 80), "arguments": self.arguments(args),
                "analysis": self.text(shared.last_thought),
                "plan": self.text(shared.plan or shared.previous_plan, 1024) if self.reasoning else "",
                "role": "Executor" if self.reasoning else "FastAgent",
                "requestId": self.successful_request_id,
                "state": "running", "startedAt": int(time.time() * 1000),
                "endedAt": None, "durationMs": None, "summary": "", "truncated": False,
            }
            started = time.monotonic()
            self.publish(record)
            try:
                result = await original(name, args, ctx, workflow_ctx=workflow_ctx)
                record["state"] = "succeeded" if result.success else "failed"
                record["summary"] = self.text(result.summary, 1024)
                return result
            except asyncio.CancelledError:
                record["state"] = "interrupted"
                raise
            except Exception as error:
                record["state"] = "failed"
                record["summary"] = type(error).__name__
                raise
            finally:
                record["endedAt"] = int(time.time() * 1000)
                record["durationMs"] = max(0, int((time.monotonic() - started) * 1000))
                self.publish(record)

        agent.registry.execute = execute


def check_runtime():
    from mobilerun import AgentConfig, DeviceConfig, MobileAgent, MobileConfig
    from llama_index.llms.openai_like import OpenAILike

    if version("mobilerun") != "0.7.4" or version("mobilerun-core-local") != "0.6.3":
        raise RuntimeError("Unexpected MobileRun dependency versions")
    return MobileAgent, MobileConfig, AgentConfig, DeviceConfig, OpenAILike


def component(value):
    package, _, name = value.strip().partition("/")
    return f"{package}/{package + name if name.startswith('.') else name}"


def download_portal(apk):
    import requests

    digest = hashlib.sha256()
    size = 0
    with requests.get(PORTAL_APK_URL, stream=True, timeout=(10, 45)) as response:
        response.raise_for_status()
        with apk.open("xb") as file:
            for chunk in response.iter_content(128 * 1024):
                size += len(chunk)
                if size > PORTAL_APK_BYTES:
                    raise ValueError("Unexpected Portal APK size")
                digest.update(chunk)
                file.write(chunk)
    if size != PORTAL_APK_BYTES or digest.hexdigest() != PORTAL_APK_SHA256:
        raise ValueError("Portal APK checksum mismatch")


async def install_portal(adb_path, serial, apk):
    # Use the CLI directly. The SDK installer can uninstall an existing
    # package as a fallback after an Android signature or version conflict.
    process = await asyncio.create_subprocess_exec(
        adb_path, "-s", serial, "install", "-r", str(apk),
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return await process.wait() == 0


async def setup_device(request):
    try:
        check_runtime()
        from async_adbutils import adb
        from mobilerun_core_local.driver.android.portal import (
            PORTAL_PACKAGE_NAME, portal_a11y_service, portal_ime_id,
        )
    except (ImportError, RuntimeError):
        emit("failed", code="runtime")
        return

    serial = request["serial"]
    try:
        device = await adb.device(serial=serial)
        if (await device.get_state()).strip() != "device":
            emit("failed", code="device")
            return
        installed = "package:" in await device.shell(f"pm path {PORTAL_PACKAGE_NAME}")
    except Exception:
        emit("failed", code="device")
        return

    if not installed:
        apk = Path(request["tempDir"]) / "portal.apk"
        try:
            await asyncio.to_thread(download_portal, apk)
        except Exception:
            emit("failed", code="setup_download")
            return
        try:
            if not await install_portal(request["adbPath"], serial, apk):
                emit("failed", code="setup_install")
                return
        except Exception:
            emit("failed", code="setup_install")
            return

    try:
        service = portal_a11y_service(PORTAL_PACKAGE_NAME)
        current = (await device.shell("settings get secure enabled_accessibility_services")).strip()
        services = [] if current in ("", "null") else current.split(":")
        if component(service) not in map(component, services):
            await device.shell(["settings", "put", "secure", "enabled_accessibility_services", ":".join([*services, service])])
        if (await device.shell("settings get secure accessibility_enabled")).strip() != "1":
            await device.shell("settings put secure accessibility_enabled 1")
    except Exception:
        # Some Android builds require the user to grant this in Settings.
        pass

    try:
        keyboard = portal_ime_id(PORTAL_PACKAGE_NAME)
        enabled = await device.shell("ime list -s")
        if component(keyboard) not in map(component, enabled.splitlines()):
            await device.shell(["ime", "enable", keyboard])
    except Exception:
        pass

    problem = await check_device(serial)
    for _ in range(3):
        if problem is None or problem["code"] != "portal_unavailable":
            break
        await asyncio.sleep(1)
        problem = await check_device(serial)
    if problem and problem["code"] in ("accessibility", "keyboard", "portal_unavailable"):
        emit("setup", status=problem["code"])
    elif problem is None:
        emit("setup", status="ready")
    else:
        emit("failed", **problem)


async def check_portal(device, *, recover=False):
    from async_adbutils.errors import AdbError, AdbTimeout
    from mobilerun_core_local.driver.android.portal import PORTAL_PACKAGE_NAME, portal_a11y_service
    from mobilerun_core_local.transport.android.portal_client import PortalClient

    started = time.monotonic()
    attempts = 0
    recovered = False
    reason = "connection_failed"
    exception = None
    client = PortalClient(device, prefer_tcp=False)
    service = portal_a11y_service(PORTAL_PACKAGE_NAME)
    try:
        # Reserve two seconds beyond this budget for restoring the service list.
        async with asyncio.timeout(28):
            for index in range(4 if recover else 1):
                if index in (1, 2):
                    emit("phase", phase="retrying")
                    await asyncio.sleep(1)
                if index == 3:
                    if (await device.get_state()).strip() != "device":
                        return {"code": "device"}
                    user = str(int((await device.shell("am get-current-user")).strip()))
                    command = ["settings", "--user", user]
                    current = (await device.shell([*command, "get", "secure", "enabled_accessibility_services"])).strip()
                    services = [] if current in ("", "null") else current.split(":")
                    if component(service) not in map(component, services):
                        return {"code": "accessibility", "reason": "accessibility_disabled"}
                    emit("phase", phase="recovering")
                    remaining = [item for item in services if component(item) != component(service)]
                    # Always restore the list if removal is interrupted or fails.
                    try:
                        removal_output = await device.shell([*command, "put", "secure", "enabled_accessibility_services", ":".join(remaining)])
                        await asyncio.sleep(0.25)
                    finally:
                        reason = "restore_failed"
                        async def restore_services():
                            async with asyncio.timeout(2):
                                output = await device.shell([
                                    *command, "put", "secure", "enabled_accessibility_services", current,
                                ])
                                if output.strip():
                                    raise PermissionError("Portal service settings could not be restored")

                        restoration = asyncio.create_task(restore_services())
                        try:
                            await asyncio.shield(restoration)
                        except asyncio.CancelledError:
                            await restoration
                            raise
                        reason = "connection_failed"
                    restored = (await device.shell([*command, "get", "secure", "enabled_accessibility_services"])).strip()
                    if removal_output.strip() or restored != current:
                        return {"code": "portal_unavailable", "reason": "settings_write_failed", "attempts": attempts}
                    recovered = True
                    await asyncio.sleep(0.75)
                attempts += 1
                try:
                    state = await asyncio.wait_for(client.get_state(), 8 if index in (0, 3) else 4)
                except (TimeoutError, OSError, AdbError) as error:
                    exception = type(error).__name__
                    reason = "timeout" if isinstance(error, (TimeoutError, AdbTimeout)) else "connection_failed"
                    continue
                if not isinstance(state, dict) or not all(
                    key in state for key in ("a11y_tree", "phone_state", "device_context")
                ):
                    return {"code": "portal_unavailable", "reason": "invalid_state",
                            "attempts": attempts, "elapsedMs": int((time.monotonic() - started) * 1000)}
                return None
    except asyncio.CancelledError:
        raise
    except Exception as error:
        exception = type(error).__name__
        if reason != "restore_failed":
            reason = "timeout" if isinstance(error, TimeoutError) else "connection_failed"
    return {"code": "portal_unavailable", "reason": reason, "exception": exception,
            "attempts": attempts, "elapsedMs": int((time.monotonic() - started) * 1000),
            "recovered": recovered}


class PortalConnectionError(ConnectionError):
    def __init__(self, problem):
        super().__init__(problem["code"])
        self.problem = problem


async def connect_driver(serial):
    from mobilerun_core_local.driver.android import AndroidDriver

    class PortalDriver(AndroidDriver):
        async def _probe_portal(self, portal):
            problem = await check_portal(self.device, recover=True)
            if problem:
                raise PortalConnectionError(problem)
            return True

    driver = PortalDriver(serial=serial, use_tcp=False, portal_mode="required")
    await driver.connect()
    return driver


async def check_device(serial, *, recover=False, inspect_portal=True):
    from async_adbutils import adb
    from mobilerun_core_local.driver.android.portal import (
        PORTAL_PACKAGE_NAME, portal_a11y_service, portal_ime_id,
    )

    try:
        device = await adb.device(serial=serial)
        if (await device.get_state()).strip() != "device":
            return {"code": "device"}
        if "package:" not in await device.shell(f"pm path {PORTAL_PACKAGE_NAME}"):
            return {"code": "portal"}
        services = await device.shell("settings get secure enabled_accessibility_services")
        if (component(portal_a11y_service(PORTAL_PACKAGE_NAME)) not in map(component, services.split(":"))
                or (await device.shell("settings get secure accessibility_enabled")).strip() != "1"):
            return {"code": "accessibility"}
        keyboards = await device.shell("ime list -s")
        if component(portal_ime_id(PORTAL_PACKAGE_NAME)) not in map(component, keyboards.splitlines()):
            return {"code": "keyboard"}
    except Exception as error:
        return {"code": "device", "exception": type(error).__name__}
    if inspect_portal:
        return await check_portal(device, recover=recover)
    return None


async def execute(request):
    emit("phase", phase="loading")
    try:
        MobileAgent, MobileConfig, AgentConfig, DeviceConfig, OpenAILike = check_runtime()
        from httpx import AsyncClient, TransportError
        from openai import APIError
        from mobilerun.agent.common.events import ToolExecutionEvent
        from mobilerun.agent.droid.events import FinalizeEvent, ManagerInputEvent, ManagerPlanEvent
        from mobilerun.agent.executor.events import ExecutorActionEvent
        from mobilerun.agent.fast_agent.events import FastAgentEndEvent, FastAgentInputEvent, FastAgentToolCallEvent
        from mobilerun.tools.ui.provider import AndroidStateProvider
    except (ImportError, RuntimeError):
        emit("failed", code="runtime")
        return

    emit("phase", phase="device")
    problem = await check_device(request["serial"], inspect_portal=False)
    if problem:
        emit("failed", **problem)
        return

    trace = ToolTrace(request)
    status = None
    transport_error = None
    model_error = None
    model_step = 0
    model_pending = False

    async def model_response(response):
        nonlocal status
        status = None if response.is_success else response.status_code

    class ModelClient(AsyncClient):
        async def send(self, http_request, *args, **kwargs):
            nonlocal status, transport_error
            status = transport_error = None
            captured_id = await trace.capture_request(http_request)
            try:
                response = await super().send(http_request, *args, **kwargs)
                if response.is_success:
                    trace.successful_request_id = captured_id
                return response
            except TransportError as error:
                transport_error = type(error).__name__
                raise

    class ChatCompletionsModel(OpenAILike):
        # FastAgent checks these capabilities on the adapter itself.
        supports_native_tool_calls: ClassVar[bool] = True
        native_tool_api: ClassVar[str] = "chat_completions"

        async def achat(self, messages, **kwargs):
            nonlocal model_error, model_step, model_pending
            model_error = None
            trace.attach(agent)
            model_step = agent.shared_state.step_number
            model_pending = True
            emit("phase", phase="model")
            # Some compatible servers only implement tools and tool_choice.
            kwargs.pop("parallel_tool_calls", None)
            try:
                async with asyncio.timeout(60):
                    return await super().achat(messages, **kwargs)
            except Exception as error:
                model_error = type(error).__name__
                raise
            finally:
                model_pending = False

    reasoning = request.get("reasoning", False)
    config = MobileConfig(
        agent=AgentConfig(max_steps=request["maxSteps"], reasoning=reasoning, streaming=False),
        device=DeviceConfig(serial=request["serial"], portal_mode="required", auto_setup=False),
    )
    if reasoning:
        config.agent.manager.vision = request["vision"]
        config.agent.executor.vision = request["vision"]
    else:
        config.agent.fast_agent.vision = request["vision"]
    config.telemetry.enabled = False
    config.tracing.enabled = False
    config.logging.save_trajectory = "none"
    config.credentials.enabled = False
    config.mcp.enabled = False

    # SDK 0.7.4's recovery replaces all enabled accessibility services with
    # Portal. Let the device owner manage those settings, including recovery.
    AndroidStateProvider._portal_recovery = lambda self: None

    async with ModelClient(event_hooks={"response": [model_response]}, follow_redirects=False, timeout=60) as http:
        llm = ChatCompletionsModel(
            model=request["model"], api_base=request["url"], api_key=request["key"],
            is_chat_model=True, is_function_calling_model=True,
            max_retries=0, timeout=60, async_http_client=http,
        )
        emit("phase", phase="connecting")
        try:
            driver = await connect_driver(request["serial"])
        except PortalConnectionError as error:
            emit("failed", **error.problem)
            return
        except ConnectionError as error:
            emit("failed", code="device", exception=type(error).__name__)
            return
        agent = MobileAgent(
            goal=request["goal"], config=config, llms=llm, timeout=request["timeoutSeconds"],
            driver=driver,
        )
        handler = agent.run()
        finished_by_model = False
        observed_step = 0
        try:
            async for event in handler.stream_events():
                if isinstance(event, FastAgentInputEvent):
                    # Forwarded SDK events can arrive after the request starts.
                    observed_step += 1
                    if observed_step > model_step:
                        emit("phase", phase="observing")
                elif isinstance(event, ManagerInputEvent) and not model_step:
                    emit("phase", phase="observing")
                elif isinstance(event, ManagerPlanEvent) and event.answer.strip():
                    finished_by_model = True
                    emit("phase", phase="finishing")
                elif isinstance(event, (FastAgentToolCallEvent, ExecutorActionEvent)) and not model_pending:
                    emit("phase", phase="action")
                elif isinstance(event, FastAgentEndEvent) or (reasoning and isinstance(event, FinalizeEvent) and not model_error):
                    emit("phase", phase="finishing")
                elif isinstance(event, ToolExecutionEvent):
                    if event.tool_name == "complete":
                        finished_by_model |= event.success
                    elif request.get("version") != 2:
                        emit("step", action=ACTIONS.get(event.tool_name, "other"), success=event.success)
            result = await handler
        except asyncio.CancelledError:
            await handler.cancel_run()
            raise
        except Exception as error:
            is_model_error = status is not None or transport_error or model_error or isinstance(error, APIError)
            emit("failed", code="model" if is_model_error else "execution",
                 httpStatus=status, exception=transport_error or model_error or type(error).__name__)
            return

    if not result.success and (status is not None or transport_error or model_error):
        emit("failed", code="model", httpStatus=status, exception=transport_error or model_error)
    else:
        reason = str(result.reason or "") if finished_by_model or result.success else ""
        reason = reason.replace(request["key"], "[redacted]")
        emit("result", success=bool(result.success), message=reason[:2000])


def stdin_stop_check():
    fd = sys.stdin.fileno()
    if os.name != "nt":
        import select
        return lambda: bool(select.select([fd], [], [], 0)[0])

    import ctypes
    from ctypes import wintypes
    import msvcrt

    # A blocking CRT read on Windows can stall native module initialization
    # while the desktop keeps stdin open. Check the pipe handle without reading.
    peek = ctypes.WinDLL("kernel32", use_last_error=True).PeekNamedPipe
    peek.argtypes = (
        wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD,
        wintypes.LPDWORD, wintypes.LPDWORD, wintypes.LPDWORD,
    )
    peek.restype = wintypes.BOOL
    pipe = msvcrt.get_osfhandle(fd)
    available = wintypes.DWORD()

    def stopping():
        open_pipe = peek(pipe, None, 0, None, ctypes.byref(available), None)
        return not open_pipe or available.value > 0

    return stopping


async def run(request):
    stop_requested = stdin_stop_check()
    task = asyncio.create_task(execute(request))

    async def watch_stop():
        while not stop_requested():
            await asyncio.sleep(0.1)
        task.cancel()

    watcher = asyncio.create_task(watch_stop())
    try:
        await task
    except asyncio.CancelledError:
        pass
    except Exception as error:
        emit("failed", code="execution", exception=type(error).__name__)
    finally:
        watcher.cancel()


if __name__ == "__main__":
    if sys.argv[1:] == ["--check-runtime"]:
        check_runtime()
    else:
        request = json.loads(sys.stdin.buffer.readline(65_536))
        if request.get("version") not in (1, 2) or not re.fullmatch(r"[A-Za-z0-9_.:\[\]-]{1,256}", request["serial"]):
            raise ValueError("Invalid worker request")
        if request.get("operation") == "setup":
            asyncio.run(setup_device(request))
        else:
            asyncio.run(run(request))
