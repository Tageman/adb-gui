# PhoneAgent worker

This private Python process reuses the pinned Open-AutoGLM SDK in `vendor/`.
The fixed service is Zhipu AutoGLM Phone. Model defaults and environment variables
cannot change its model or API address. No real model/device requests are made by
the unit tests.

## Development

Create a dedicated virtual environment with Python 3.10 or newer, then run:

```powershell
python -m venv .phone-agent-venv
.phone-agent-venv/Scripts/python.exe -m pip install -r phone-agent-worker/requirements.txt
$env:ADB_GUI_PHONE_AGENT_PYTHON = (Resolve-Path .phone-agent-venv/Scripts/python.exe).Path
pnpm tauri dev
```

The override is intended for debug builds only. The native manager supplies the
absolute ADB path, selected serial and session key over stdin, never via argv.
ADB Keyboard (`com.android.adbkeyboard/.AdbIME`) must be installed/enabled on the
selected Android device. Preflight checks only dependencies, exact device state
and keyboard availability; it never invokes a model.

## Windows distribution

Run `powershell -File scripts/prepare-phone-agent-runtime.ps1` explicitly before
building an installer. This downloads Python 3.12.10's x64 embeddable distribution
and installs the fully pinned `requirements-lock.txt` client dependencies into
`src-tauri/resources/phone-agent-runtime/`. A build Python with pip and network
access is required. The script prepares a sibling `.preparing` directory, validates
imports, writes `.ready`, and only then moves it to the final destination. Failed
preparation can be retried in staging. It refuses an existing final runtime rather
than silently overwriting it. No pip, model runtime, model weights or package downloads occur
when the application starts. Include Python's LICENSE and the dependencies'
license metadata in the distribution. This preparation script and clean-machine
installer behavior still require release validation.

Unix release packaging must provide an equivalent private interpreter and
dependencies with its native manager's expected `python3` path; this Windows
preparation script does not create a macOS/Linux distribution.

## Tests

```powershell
python -m unittest discover -s phone-agent-worker/tests -v
```

The stdlib guard/protocol tests run without client packages. SDK integration tests
require the pinned requirements. Test against fake ADB/model outputs; real-device
validation is separate and needs an explicitly authorized task and API key.

## Protocol and lifecycle

Screenshots remain in memory. Capture retries at most twice after the initial
attempt (exec-out, exec-out, shell -T), using cancellation-aware backoff. A known
PNG-header CRLF expansion can be reversed once, followed by PNG CRC/structure
verification and complete pixel decoding. Permission/security failures stop
immediately. Failed captures never become black or cached images; diagnostics
contain only method, attempt, byte count and payload kind, not capture content.

ADB Keyboard's SDK warmup sends an empty base64 string. `adb shell` drops an
ordinary empty argv value and Android rejects the remaining `--es msg` with
exit255. The worker preserves only this exact known payload as remote `''`.
This is still an argv-only host launch, not shell=True; nonempty base64 and
other commands are unchanged. Actual nonzero exits remain failures. Broadcast
diagnostics use fixed action/reason labels rather than raw stderr or input text.

UTF-8 JSONL, version 1, max 64 KiB per line. First message is `start`, subsequent
messages are `stop` or `respond`. `--preflight` reads a start-shaped message and
returns a single `preflight` event. Each event has `task_id`, monotonic `seq`,
`type` and `payload`. The native manager owns final cleanup and publishes task
snapshots after reaping the process.

The start record includes `max_steps` (1–500) and `timeout_seconds` (60–7200,
whole minutes). Missing legacy fields default to 30/600; invalid types and bounds
are rejected before execution. Values are frozen per Session and drive the SDK
AgentConfig, outer step loop and monotonic deadline. The native supervisor uses
the same captured limits; preference changes only affect the next task.

SDK stdout/stderr are discarded because they may contain model reasoning,
screenshots or user text. Only bounded structured results and error codes cross
the protocol. Domain aborts intentionally derive from BaseException so the SDK's
broad Exception handlers cannot convert failures into successful finish actions.
All ADB subprocesses are checked and pinned to the task serial. A stop and ADB
launch share a lock; already-dispatched actions cannot be undone. The host must
terminate the complete worker process tree if the cooperative stop grace expires.
The adapter normalizes known answer/XML and code-fence envelopes and selects the
final body after a complete leading think block, including bare calls without
answer tags; upstream marker precedence must not select a
thinking example. A valid finish ends execution immediately. An empty, syntactically
invalid or structurally invalid response allows one format-correction model
request using the same screenshot/context, without replaying actions or consuming
another agent step. This can add one model request (with the existing bounded
transport retries) to a decision. The rejected response and correction prompt are
not added to retained SDK history. Invalid parameters/unsupported actions remain
errors without correction. Cancellation/deadlines gate every request, including
correction; protocol_retrying is the visible phase during this request.
The final response still must parse as one literal AST do()/finish() call, without
the SDK's legacy string slicing. Layout
newlines remain layout; raw newlines inside string data are escaped separately.
For finish only, a SyntaxError can fall back to a complete anchored quoted-message
envelope: its message is inert display text, supporting unescaped inner quotes
and Chinese quotes/fullwidth delimiters as the upstream slicing parser does.
Unclosed quotes/parentheses, extra calls/parameters and trailing prose are rejected.
Device actions retain literal AST validation. Fixed finish_incomplete/finish_syntax
diagnostics distinguish truncation from other termination format failures.
Malformed finish prefixes, multiple actions, executable expressions and invalid
parameters remain errors. Parse diagnostics expose only bounded reason/action/
parameter labels, never reply text or reasoning. Interact uses the existing
takeover callback; Note/Call_API remain unsupported SDK placeholders and the
runtime prompt declares this. Secret redaction precedes output truncation so a
truncation boundary cannot expose a partial API key.
Input-method restoration is best-effort, with a short timeout, including after
cooperative cancellation. Hard process termination can prevent restoration.
