# Open-AutoGLM source provenance

Repository: https://github.com/zai-org/Open-AutoGLM
Commit: 86f55382982fb054e8fc98ca80609dff8a2cdc3c
License: Apache-2.0 (see LICENSE).

The complete phone_agent Python package is copied from that commit. No upstream
source edits have been made. GUI-specific overrides live in ../agent_adapter.py
and ../worker.py, and apply only within a dedicated worker process. They enforce
strict parse/error handling, selected-serial ADB calls, cancellable actions and
in-memory screenshots instead of the SDK's fallback black-image path.
