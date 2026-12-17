"""Private, versioned stdio bridge to the pinned Open-AutoGLM SDK."""
from __future__ import annotations

import base64
import contextlib
import importlib.util
import io
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
import uuid

if __name__ == "__main__":
    sys.modules["worker"] = sys.modules[__name__]

BASE_URL = "https://open.bigmodel.cn/api/paas/v4"
MODEL = "autoglm-phone"
MAX_LINE = 65536
SDK_ROOT = Path(__file__).resolve().parent / "vendor"
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(SDK_ROOT))


class Abort(BaseException):
    """Escapes SDK handlers which otherwise convert errors into finish()."""
    def __init__(self, code: str, **diagnostic):
        self.code = code
        self.diagnostic = diagnostic


class Discard(io.TextIOBase):
    def write(self, value):
        return len(value)


def adb_operation(args):
    """A fixed operation label, never user-supplied command arguments."""
    command = list(args[3:])
    for action in ("ADB_INPUT_B64", "ADB_CLEAR_TEXT"):
        if command[:5] == ["shell", "am", "broadcast", "-a", action]:
            return "input/broadcast/" + action
    for prefix, label in (
        (["shell", "input", "swipe"], "input/swipe"),
        (["shell", "input", "tap"], "input/tap"),
        (["shell", "input", "keyevent"], "input/keyevent"),
        (["exec-out", "screencap"], "screencap"),
        (["shell", "-T", "screencap"], "screencap"),
        (["shell", "ime"], "ime"),
        (["shell", "am", "broadcast"], "input/broadcast"),
        (["shell", "dumpsys"], "dumpsys"),
        (["shell", "pm", "list", "packages"], "package/list"),
        (["shell", "cmd", "package", "resolve-activity"], "package/resolve-launcher"),
        (["shell", "monkey"], "app/launch"),
    ):
        if command[:len(prefix)] == prefix:
            return label
    return "adb"


def screenshot_blocked(data):
    if isinstance(data, str):
        data = data.encode("utf-8", errors="replace")
    return any(marker in data[:2048].lower() for marker in (
        b"permission denied", b"permission denial", b"securityexception", b"flag_secure",
    ))


def read_message(stream):
    line = stream.readline(MAX_LINE + 1)
    if not line or len(line.encode("utf-8")) > MAX_LINE or not line.endswith("\n"):
        raise Abort("protocol_error")
    try:
        value = json.loads(line)
    except (ValueError, TypeError):
        raise Abort("protocol_error") from None
    if not isinstance(value, dict) or type(value.get("version")) is not int or value.get("version") != 1:
        raise Abort("protocol_error")
    return value


class Session:
    def __init__(self, start, output):
        self.start = start
        self.task_id = start.get("task_id", "")
        self.serial = start.get("serial", "")
        self.adb = start.get("adb_path", "")
        self.key = start.get("api_key", "")
        self.output = output
        self.sequence = 0
        self.lock = threading.RLock()
        self.cancel = threading.Event()
        self.response = threading.Condition(self.lock)
        self.pending = None
        self.decision = None
        self.failure = None
        self.max_steps = start.get("max_steps", 30)
        self.timeout_seconds = start.get("timeout_seconds", 600)
        if (type(self.max_steps) is not int or not 1 <= self.max_steps <= 500
                or type(self.timeout_seconds) is not int or not 60 <= self.timeout_seconds <= 7200
                or self.timeout_seconds % 60 != 0):
            raise Abort("protocol_error")
        self.deadline = time.monotonic() + self.timeout_seconds
        self.original_run = subprocess.run
        self.original_ime = None
        self.phase = "preparing"

    def validate(self, preflight=False):
        for value in (self.task_id, self.serial, self.adb):
            if not isinstance(value, str) or not value or len(value) > 4096 or "\0" in value:
                raise Abort("protocol_error")
        if not Path(self.adb).is_absolute():
            raise Abort("protocol_error")
        if not preflight:
            task = self.start.get("task")
            if not isinstance(task, str) or not task.strip() or len(task) > 8000:
                raise Abort("protocol_error")
            if not isinstance(self.key, str) or not self.key or len(self.key) > 4096:
                raise Abort("protocol_error")
            if self.start.get("base_url", BASE_URL) != BASE_URL or self.start.get("model", MODEL) != MODEL:
                raise Abort("protocol_error")

    def clean(self, value):
        # Redact before bounding: truncating through a key would expose its prefix.
        value = str(value)
        return (value.replace(self.key, "[redacted]") if self.key else value)[:6000]

    def emit(self, event_type, **payload):
        with self.lock:
            if event_type == "phase_changed":
                self.phase = payload["phase"]
            self.sequence += 1
            event = dict(version=1, task_id=self.task_id, seq=self.sequence, type=event_type, payload=payload)
            encoded = json.dumps(event, ensure_ascii=False)
            if len(encoded.encode("utf-8")) > MAX_LINE - 1:
                raise Abort("protocol_error")
            self.output.write(encoded + "\n")
            self.output.flush()

    def fail(self, error):
        # Diagnostics deliberately exclude exception messages, model bodies,
        # command arguments and stderr: these can contain user text or images.
        diagnostic = dict(phase=self.phase, **error.diagnostic)
        diagnostic = {name: self.clean(value)[:80] if isinstance(value, str) else value for name, value in diagnostic.items()}
        self.emit("task_failed", code=error.code, diagnostic=diagnostic)

    def check(self):
        if self.cancel.is_set():
            raise Abort(self.failure or "stopped")
        if time.monotonic() >= self.deadline:
            raise Abort("limit_reached")

    def control(self, message):
        with self.response:
            if message.get("task_id") != self.task_id:
                return
            if message.get("type") == "stop":
                self.cancel.set()
                self.response.notify_all()
            elif message.get("type") == "respond" and self.pending and message.get("intervention_id") == self.pending and type(message.get("decision")) is bool:
                self.decision = message["decision"]
                self.response.notify_all()

    def read_controls(self, stream):
        try:
            while True:
                self.control(read_message(stream))
        except Abort:
            with self.response:
                self.failure = "protocol_error"
                self.cancel.set()
                self.response.notify_all()

    def intervene(self, kind, message):
        with self.response:
            self.check()
            self.pending = uuid.uuid4().hex
            self.decision = None
            self.emit("intervention_required", id=self.pending, kind=kind, message=self.clean(message))
            until = time.monotonic() + 300
            while self.decision is None:
                self.check()
                if time.monotonic() >= until:
                    raise Abort("limit_reached")
                self.response.wait(0.1)
            answer = self.decision
            self.pending = None
            self.decision = None
            if not answer:
                self.cancel.set()
                raise Abort("stopped")
            self.check()
            self.emit("phase_changed", phase="executing")
            return True

    def run_adb(self, args, **kwargs):
        """All SDK subprocess calls must target the task serial and be checked."""
        if not isinstance(args, (list, tuple)) or len(args) < 4:
            raise Abort("action_failed")
        if str(args[0]) not in ("adb", self.adb) or args[1:3] != ["-s", self.serial]:
            raise Abort("action_failed")
        if kwargs.pop("shell", False):
            raise Abort("action_failed")
        timeout = min(float(kwargs.pop("timeout", 15)), 15)
        kwargs.pop("check", None)
        capture = kwargs.pop("capture_output", False)
        if capture:
            kwargs["stdout"] = subprocess.PIPE
            kwargs["stderr"] = subprocess.PIPE
        if os.name == "nt":
            kwargs["creationflags"] = kwargs.get("creationflags", 0) | subprocess.CREATE_NO_WINDOW
        command = [self.adb, *args[1:]]
        # adb joins shell arguments on the Android side. Its normal argument
        # forwarding drops this empty string, leaving --es msg without a value.
        # Quote only the SDK's known empty warmup payload; never build a host
        # shell command or alter actual base64 text / unrelated arguments.
        if command[3:] == ["shell", "am", "broadcast", "-a", "ADB_INPUT_B64", "--es", "msg", ""]:
            command[-1] = "''"
        try:
            # Stop and launch share this gate. A stop which wins cannot launch ADB.
            with self.lock:
                self.check()
                child = subprocess.Popen(command, **kwargs)
            until = time.monotonic() + timeout
            try:
                while True:
                    self.check()
                    remaining = until - time.monotonic()
                    if remaining <= 0:
                        raise Abort("action_failed", reason="adb_timeout", operation=adb_operation(args))
                    try:
                        out, err = child.communicate(timeout=min(0.1, remaining))
                        break
                    except subprocess.TimeoutExpired:
                        continue
            except BaseException:
                child.kill()
                child.communicate()
                raise
            if child.returncode != 0:
                operation = adb_operation(args)
                reason = "adb_nonzero"
                if operation == "screencap" and (screenshot_blocked(err or b"") or screenshot_blocked(out or b"")):
                    reason = "screenshot_blocked"
                if operation.startswith("input/broadcast"):
                    diagnostic = (err or out or "")
                    if isinstance(diagnostic, bytes):
                        diagnostic = diagnostic.decode("utf-8", errors="replace")
                    if 'Argument expected after "msg"' in diagnostic:
                        reason = "broadcast_missing_argument"
                    elif "SecurityException" in diagnostic or "Permission Denial" in diagnostic:
                        reason = "broadcast_permission"
                raise Abort("action_failed", reason=reason, operation=operation, exitCode=child.returncode)
            return subprocess.CompletedProcess(command, child.returncode, out, err)
        except (OSError, ValueError) as error:
            raise Abort("device_unavailable", reason="adb_launch", exception=type(error).__name__) from None

    def adb_call(self, *args, text=True, timeout=15):
        return self.run_adb([self.adb, "-s", self.serial, *args], capture_output=True, text=text, timeout=timeout, **({"encoding":"utf-8", "errors":"replace"} if text else {}))

    def preflight(self):
        checks = []
        try:
            for module in ("openai", "PIL", "requests"):
                good = importlib.util.find_spec(module) is not None
                checks.append(dict(name=module, ok=good))
                if not good:
                    raise Abort("dependency_missing")
            online = self.adb_call("get-state").stdout.strip() == "device"
            checks.append(dict(name="device", ok=online))
            if not online:
                raise Abort("device_unavailable")
            keyboard = "com.android.adbkeyboard/.AdbIME" in self.adb_call("shell", "ime", "list", "-s").stdout
            checks.append(dict(name="keyboard", ok=keyboard))
            if not keyboard:
                raise Abort("keyboard_missing")
            return dict(ready=True, checks=checks, error_code=None)
        except Abort as error:
            return dict(ready=False, checks=checks, error_code="device_unavailable" if error.code == "action_failed" else error.code)

    def restore_keyboard(self):
        if not self.original_ime or self.original_ime == "null":
            return
        kwargs = dict(capture_output=True, timeout=3)
        if os.name == "nt":
            kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
        try:
            self.original_run([self.adb, "-s", self.serial, "shell", "ime", "set", self.original_ime], **kwargs)
        except Exception:
            pass  # Best effort cleanup; never leak diagnostics or change terminal outcome.


def execute(session):
    from agent_adapter import run_agent
    session.emit("task_started")
    result = session.preflight()
    if not result["ready"]:
        raise Abort(result["error_code"])
    session.original_ime = session.adb_call("shell", "settings", "get", "secure", "default_input_method").stdout.strip()
    # Process-local patch only: each task owns a dedicated Python process.
    subprocess.run = session.run_adb
    try:
        run_agent(session)
    finally:
        subprocess.run = session.original_run
        session.restore_keyboard()


def main():
    for stream in (sys.stdin, sys.stdout):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="strict")
    output, source = sys.stdout, sys.stdin
    session = None
    try:
        start = read_message(source)
        session = Session(start, output)
        preflight = sys.argv[1:] == ["--preflight"]
        if sys.argv[1:] not in ([], ["--preflight"]) or start.get("type") != "start":
            raise Abort("protocol_error")
        session.validate(preflight)
        # SDK prints can contain screenshots, text and model reasoning. Discard,
        # rather than redirecting them to stderr where crash reporters may persist them.
        with contextlib.redirect_stdout(Discard()), contextlib.redirect_stderr(Discard()):
            if preflight:
                session.emit("preflight", **session.preflight())
                return 0
            threading.Thread(target=session.read_controls, args=(source,), daemon=True).start()
            execute(session)
        return 0
    except Abort as error:
        if session is None:
            session = Session({}, output)
        if error.code == "stopped":
            session.emit("task_stopped")
        elif error.code == "limit_reached":
            session.emit("task_finished", outcome="limit_reached", message="")
        else:
            session.fail(error)
        return 0
    except ImportError:
        if session is None:
            session = Session({}, output)
        session.fail(Abort("dependency_missing", reason="dependency_missing"))
        return 0
    except Exception as error:
        if session is None:
            session = Session({}, output)
        session.fail(Abort("dependency_missing" if importlib.util.find_spec("openai") is None else "action_failed", reason="worker_exception", exception=type(error).__name__))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
