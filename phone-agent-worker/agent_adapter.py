"""Strict task adapter; upstream SDK remains unmodified in vendor/."""
from __future__ import annotations

import base64
import ast
from io import BytesIO
import math
import re
import socket
import ssl
import sys
import unicodedata

from worker import Abort, BASE_URL, MODEL, screenshot_blocked

ALLOWED = {"Launch", "Tap", "Type", "Type_Name", "Swipe", "Back", "Home", "Double Tap", "Long Press", "Wait", "Take_over", "Interact"}
UNSUPPORTED = {"Note", "Call_API"}
APP_ALIASES = {"多邻国": "Duolingo"}


def resolve_launch_app(name):
    """Exact normalized names/aliases/package IDs only; never guess another app."""
    from phone_agent.config.apps import APP_PACKAGES
    normalized = unicodedata.normalize("NFKC", name).strip()
    normalized = APP_ALIASES.get(normalized, normalized)
    matches = [(app, package) for app, package in APP_PACKAGES.items()
               if app.casefold() == normalized.casefold() or package == normalized]
    if not matches or len({package for _, package in matches}) != 1:
        return None
    return matches[0]


def model_diagnostics(error, attempt):
    """Report bounded transport facts, never exception messages or request data."""
    diagnostic = dict(reason="model_request", exception=type(error).__name__, attempt=attempt)
    status = getattr(error, "status_code", None)
    if type(status) is int:
        diagnostic["httpStatus"] = status
    service_code = getattr(error, "code", None)
    if type(service_code) is int:
        service_code = str(service_code)
    if isinstance(service_code, str) and len(service_code) <= 80 and all(c.isascii() and (c.isalnum() or c in "_.:-") for c in service_code):
        diagnostic["serviceCode"] = service_code
    current, seen = error, set()
    cause = "unknown"
    for _ in range(8):
        if current is None or id(current) in seen:
            break
        seen.add(id(current))
        name = type(current).__name__
        number = getattr(current, "winerror", None) or getattr(current, "errno", None)
        if type(number) is int:
            diagnostic["osCode"] = number
        if isinstance(current, ssl.SSLCertVerificationError):
            cause = "certificate"
        elif isinstance(current, socket.gaierror):
            cause = "dns"
        elif name == "ProxyError":
            cause = "proxy"
        elif isinstance(current, ConnectionResetError) or number in (54, 104, 10054):
            cause = "connection_reset"
        elif isinstance(current, ConnectionRefusedError) or number in (61, 111, 10061):
            cause = "connection_refused"
        elif isinstance(current, ssl.SSLError) and cause == "unknown":
            cause = "tls"
        diagnostic["causeException"] = name
        current = current.__cause__ or current.__context__
    if status is None:
        diagnostic["networkCause"] = cause
    return diagnostic


def parse_failure(reason, action=None, parameter=None, exception=None):
    diagnostic = dict(reason=reason)
    if isinstance(action, str) and action in ALLOWED | UNSUPPORTED | {"Finish"}:
        diagnostic["actionName"] = action
    if parameter in {"action", "element", "start", "end", "text", "app", "message", "duration"}:
        diagnostic["parameter"] = parameter
    if exception:
        diagnostic["exception"] = exception
    raise Abort("parse_failed", **diagnostic)


def unwrap_action(text):
    """Remove only known standalone wrappers, never extract a call from prose."""
    if not isinstance(text, str) or not text.strip():
        parse_failure("response_empty")
    text = text.strip()
    fence = "\x60" * 3

    def fenced(value):
        if value.startswith(fence):
            lines = value.splitlines()
            if len(lines) < 3 or lines[0].strip() not in {fence, fence + "python", fence + "py"} or lines[-1].strip() != fence:
                parse_failure("response_structure")
            return "\n".join(lines[1:-1]).strip()
        return value

    text = fenced(text)
    # The SDK cuts off an opening fence when splitting at do(action=.
    if re.match(r"^(do|finish)\s*\(", text) and text.endswith("\n" + fence):
        text = text[: -len(fence)].rstrip()
    if text.startswith("<answer>"):
        if not text.endswith("</answer>"):
            parse_failure("response_structure")
        text = text[len("<answer>") : -len("</answer>")].strip()
    elif re.match(r"^(do|finish)\s*\(", text) and text.endswith("</answer>"):
        text = text[: -len("</answer>")].rstrip()
    return fenced(text)


def escape_string_controls(text):
    """Preserve raw multiline string data without escaping layout whitespace."""
    output, quote, escaped = [], None, False
    for char in text:
        if quote:
            if escaped:
                output.append(char)
                escaped = False
            elif char == "\\":
                output.append(char)
                escaped = True
            elif char == quote:
                output.append(char)
                quote = None
            else:
                output.append({"\n": "\\n", "\r": "\\r", "\t": "\\t"}.get(char, char))
        else:
            output.append(char)
            if char in ("'", '"'):
                quote = char
    return "".join(output)


def parse_strict(text):
    """Accept one literal do()/finish() call after known envelope normalization."""
    expression = unwrap_action(text)
    try:
        try:
            node = ast.parse(expression, mode="eval").body
        except SyntaxError:
            node = ast.parse(escape_string_controls(expression), mode="eval").body
    except (SyntaxError, ValueError, RecursionError) as error:
        candidate = "Finish" if re.match(r"^finish\s*[(（]", expression) else None
        if candidate and isinstance(error, SyntaxError):
            value = parse_finish_text(expression)
            if value is not None:
                return value
        incomplete = isinstance(error, SyntaxError) and any(
            marker in error.msg for marker in ("unterminated", "was never closed", "unexpected EOF")
        )
        reason = ("finish_incomplete" if incomplete else "finish_syntax") if candidate else "response_syntax"
        parse_failure(reason, action=candidate, exception=type(error).__name__)
    if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Name) or node.func.id not in {"do", "finish"} or node.args:
        parse_failure("response_structure")
    kwargs = {}
    for keyword in node.keywords:
        if keyword.arg is None or keyword.arg in kwargs or keyword.arg == "_metadata":
            parse_failure("response_structure")
        try:
            kwargs[keyword.arg] = ast.literal_eval(keyword.value)
        except (ValueError, TypeError, SyntaxError, RecursionError):
            parse_failure("response_structure")
    if node.func.id == "finish" and set(kwargs) != {"message"}:
        parse_failure("response_structure")
    value = dict(kwargs, _metadata=node.func.id)
    if value.get("action") == "Type_Name":
        value["action"] = "Type"
    validate_action(value)
    return value


def parse_finish_text(expression):
    """Read a complete finish message as inert text, never evaluate its contents.

    The upstream SDK slices message text rather than parsing Python string syntax.
    Preserve that compatibility for unescaped inner quotes and Chinese delimiters,
    while requiring an entire single finish envelope and paired outer quotes.
    """
    match = re.fullmatch(r'finish\s*[(（]\s*message\s*[=＝]\s*(["\x27“‘])([\s\S]*)[)）]\s*', expression)
    if not match:
        return None
    opening, content = match.groups()
    closing = {'"': '"', "'": "'", '“': '”', '‘': '’'}[opening]
    content = content.rstrip()
    if not content.endswith(closing):
        return None
    message = content[:-1]
    # An escaped final quote is not a complete message delimiter.
    if (len(message) - len(message.rstrip("\\"))) % 2:
        return None
    # Reject extra parameters/calls rather than swallowing them as message text.
    if re.search(r'["\x27”’]\s*[,;]\s*(?:\w+\s*=|\*\*|(?:do|finish)\s*[(（])|["\x27”’]\s*[)）]\s*\S', message):
        return None
    return {"_metadata": "finish", "message": message}


def validate_action(action):
    if not isinstance(action, dict):
        parse_failure("response_structure")
    if action.get("_metadata") == "finish":
        if not isinstance(action.get("message"), str):
            parse_failure("action_parameter_invalid", "Finish", "message")
        return
    if action.get("_metadata") != "do":
        parse_failure("response_structure")
    if not isinstance(action.get("action"), str):
        parse_failure("action_parameter_invalid", parameter="action")
    if action["action"] not in ALLOWED:
        parse_failure("action_not_supported", action["action"])
    name = action["action"]
    for key in (["start", "end"] if name == "Swipe" else ["element"] if name in {"Tap", "Double Tap", "Long Press"} else []):
        value = action.get(key)
        if not isinstance(value, (list, tuple)) or len(value) != 2 or any(type(v) not in (int, float) or not math.isfinite(v) or not 0 <= v <= 999 for v in value):
            parse_failure("action_parameter_invalid", name, key)
    if name in {"Type", "Type_Name"} and (not isinstance(action.get("text"), str) or len(action["text"]) > 8000):
        parse_failure("action_parameter_invalid", name, "text")
    if name == "Launch" and not isinstance(action.get("app"), str):
        parse_failure("action_parameter_invalid", name, "app")
    if "message" in action and not isinstance(action["message"], str):
        parse_failure("action_parameter_invalid", name, "message")
    if name == "Wait":
        try:
            duration = float(str(action.get("duration", "1 seconds")).replace("seconds", "").strip())
        except ValueError:
            parse_failure("action_parameter_invalid", name, "duration")
        if not math.isfinite(duration) or not 0 <= duration <= 30:
            parse_failure("action_parameter_invalid", name, "duration")


def decode_screenshot(data):
    """Validate PNG bytes, undoing only a recognized newline conversion."""
    from PIL import Image, UnidentifiedImageError
    if data.startswith(b"\x89PNG\r\r\n\x1a\r\n"):
        data = data.replace(b"\r\n", b"\n")
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise UnidentifiedImageError("Expected PNG capture")
    with Image.open(BytesIO(data)) as image:
        if image.format != "PNG" or image.width < 1 or image.height < 1:
            raise ValueError("Invalid PNG capture")
        image.verify()
    with Image.open(BytesIO(data)) as image:
        image.load()
        width, height = image.size
    return data, width, height


def capture_screenshot(session, device_id, timeout=10):
    from phone_agent.adb.screenshot import Screenshot
    if device_id != session.serial:
        raise Abort("device_unavailable")
    methods = (
        ("exec-out", ("exec-out", "screencap", "-p")),
        ("exec-out", ("exec-out", "screencap", "-p")),
        ("shell-T", ("shell", "-T", "screencap", "-p")),
    )
    failure = None
    for attempt, (method, command) in enumerate(methods, 1):
        session.check()
        if attempt > 1:
            session.emit("phase_changed", phase="capture_retrying")
            session.cancel.wait(0.3 * (attempt - 1))
            session.check()
        session.emit("phase_changed", phase="observing")
        try:
            result = session.adb_call(*command, text=False, timeout=timeout)
        except Abort as error:
            if error.code != "action_failed" or error.diagnostic.get("reason") not in {"adb_nonzero", "adb_timeout"}:
                raise
            error.diagnostic.update(attempt=attempt, captureMethod=method)
            failure = error
            continue
        data = result.stdout or b""
        kind = "empty" if not data else "png" if data.startswith(b"\x89PNG") else "text" if data[:512].isascii() else "binary"
        diagnostic = dict(attempt=attempt, captureMethod=method, imageBytes=len(data), payloadKind=kind)
        if (not data.startswith(b"\x89PNG") and screenshot_blocked(data)) or screenshot_blocked(result.stderr or b""):
            raise Abort("action_failed", reason="screenshot_blocked", **diagnostic)
        try:
            data, width, height = decode_screenshot(data)
        except Exception as error:
            reason = "screenshot_empty" if kind == "empty" else "screenshot_text" if kind == "text" else "screenshot_invalid"
            failure = Abort("action_failed", reason=reason, exception=type(error).__name__, **diagnostic)
            continue
        session.check()
        return Screenshot(base64.b64encode(data).decode("ascii"), width, height)
    raise failure


def run_agent(session):
    import phone_agent.agent as agent_module
    from phone_agent.agent import AgentConfig, PhoneAgent
    from phone_agent.model import ModelConfig
    from phone_agent.device_factory import DeviceType, get_device_factory, set_device_type

    set_device_type(DeviceType.ADB)
    def strict_parse(text):
        session.emit("phase_changed", phase="parsing")
        return parse_strict(text)

    agent_module.parse_action = strict_parse

    def screenshot(device_id, timeout=10):
        return capture_screenshot(session, device_id, timeout)

    get_device_factory().module.get_screenshot = screenshot
    config = ModelConfig(base_url=BASE_URL, api_key=session.key, model_name=MODEL, max_tokens=2048)
    agent = PhoneAgent(config, AgentConfig(max_steps=session.max_steps, device_id=session.serial, verbose=False),
                       confirmation_callback=lambda message: session.intervene("confirmation", message),
                       takeover_callback=lambda message: session.intervene("takeover", message))
    agent.agent_config.system_prompt = (agent.agent_config.system_prompt or "") + (
        "\n当前客户端说明：Note 和 Call_API 在原 SDK 中仅为占位接口，本客户端不执行这两个动作。"
        "需要总结时请在 finish 的 message 中直接给出结果。需要用户选择时使用 Interact 或 Take_over，"
        "并在 message 中说明需要用户在手机上完成的操作。每次只返回一个完整动作。"
    )
    agent.model_client.client = agent.model_client.client.with_options(timeout=60, max_retries=0)
    sdk_request, sdk_execute = agent.model_client.request, agent.action_handler.execute

    def request_transport(messages, phase="model"):
        from openai import APIConnectionError, APITimeoutError
        for attempt in range(1, 4):
            session.check()
            session.emit("phase_changed", phase=phase)
            session.check()
            try:
                value = sdk_request(messages)
            except Exception as error:
                status = getattr(error, "status_code", None)
                code = "model_auth" if status in (401, 403) else "model_rate_limit" if status == 429 else "model_timeout" if "timeout" in type(error).__name__.lower() else "model_failed"
                diagnostic = model_diagnostics(error, attempt)
                if (isinstance(error, APIConnectionError) and not isinstance(error, APITimeoutError)
                        and diagnostic.get("networkCause") != "certificate" and attempt < 3):
                    session.emit("phase_changed", phase="retrying")
                    session.cancel.wait(attempt)  # Cancellation interrupts the 1s/2s backoff.
                    session.check()
                    continue
                raise Abort(code, **diagnostic) from None
            # The SDK searches markers inside thinking before looking for the answer.
            # Always use the body after a complete leading think block, even when
            # that body is a bare call with no answer tags.
            raw = value.raw_content.strip()
            if raw.startswith("<think>") and "</think>" in raw:
                value.action = raw.split("</think>", 1)[1].strip()
            elif raw.startswith("<answer>") and raw.endswith("</answer>"):
                value.action = raw
            session.check()
            return value

    def request(messages):
        current = messages
        for correction in range(2):
            value = request_transport(current, phase="protocol_retrying" if correction else "model")
            session.emit("phase_changed", phase="parsing")
            try:
                parse_strict(value.action)
            except Abort as error:
                if (correction or error.code != "parse_failed" or error.diagnostic.get("reason")
                        not in {"response_empty", "response_syntax", "response_structure", "finish_incomplete", "finish_syntax"}):
                    raise
                session.check()
                # Same screen and task; the rejected response is never executed,
                # persisted, or added to the SDK conversation history.
                current = [*messages, {
                    "role": "user", "content": (
                        "上一条响应未通过动作格式校验。请依据本轮已有截图重新给出一个完整响应。"
                        "如果任务目标已达到，请只返回 finish(message=\"完成说明\") 并停止后续操作；"
                        "否则只返回一个合法的 do(action=\"动作名称\", ...) 调用。"
                        "所有字符串参数必须使用配对引号，括号必须完整；不要附加解释或思考内容。"
                    ),
                }]
                continue
            session.check()
            return value

    def action(value, width, height):
        session.check()
        validate_action(value)
        name = value.get("action", "Finish")
        index = agent.step_count
        session.emit("action_proposed", index=index, action=name)
        session.emit("phase_changed", phase="executing")
        context = {}
        if name == "Launch":
            context["appName"] = value["app"]
            resolved = resolve_launch_app(value["app"])
            if resolved is None:
                raise Abort("action_failed", reason="app_name_unknown", **context)
            app_name, package = resolved
            context["package"] = package
            try:
                installed = session.adb_call("shell", "pm", "list", "packages", package).stdout
                if f"package:{package}" not in [line.strip() for line in installed.splitlines()]:
                    raise Abort("action_failed", reason="app_not_installed")
                launcher = session.adb_call("shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", package).stdout
                if not any(line.strip().startswith(package + "/") for line in launcher.splitlines()):
                    raise Abort("action_failed", reason="app_no_launcher")
                result = sdk_execute(dict(value, app=app_name), width, height)
            except Abort as error:
                error.diagnostic.update(context)
                raise
        elif name == "Interact":
            result = sdk_execute(dict(value, action="Take_over"), width, height)
        elif name == "Wait":
            try:
                duration = float(str(value.get("duration", "1 seconds")).replace("seconds", "").strip())
            except ValueError:
                raise Abort("parse_failed") from None
            if not math.isfinite(duration) or not 0 <= duration <= 30:
                raise Abort("parse_failed")
            if session.cancel.wait(duration):
                session.check()
            session.check()
            from phone_agent.actions.handler import ActionResult
            result = ActionResult(True, False)
        else:
            result = sdk_execute(value, width, height)
        session.check()
        if not result.success:
            raise Abort("action_failed", reason="sdk_action_rejected", **context)
        session.emit("action_finished", index=index, action=name, success=True, message=session.clean(context["appName"]) if context else None)
        return result

    agent.model_client.request, agent.action_handler.execute = request, action
    try:
        for index in range(session.max_steps):
            session.check()
            result = agent.step(session.start["task"] if index == 0 else None)
            if not result.success:
                raise Abort("action_failed")
            if result.finished:
                session.emit("task_finished", outcome="completed", message=session.clean(result.message or ""))
                return
        raise Abort("limit_reached")
    finally:
        agent.model_client.client.close()
