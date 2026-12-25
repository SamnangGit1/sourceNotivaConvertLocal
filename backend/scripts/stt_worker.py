"""Long-lived line-protocol worker to keep the local Whisper model loaded."""

import json
import sys
import time

# Windows defaults stdout/stderr to the active ANSI code page. The line protocol
# carries Khmer directly, so make both streams explicitly UTF-8 before imports
# or diagnostic output can write to them.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="strict")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="strict")

from stt_runtime import get_model_status, transcribe


def main() -> None:
    model_started = time.perf_counter()
    try:
        model_status = get_model_status()
        ready_ms = int((time.perf_counter() - model_started) * 1000)
        print(f"step=model_ready duration_ms={ready_ms} model={model_status['model']} cache={model_status['cache']}", file=sys.stderr, flush=True)
        print(json.dumps({"type": "ready", **model_status, "initializedMs": ready_ms}), flush=True)
    except Exception as error:
        print(json.dumps({"type": "startup_error", "error": str(error)}, ensure_ascii=False), flush=True)
        raise

    for line in sys.stdin:
        started = time.perf_counter()
        request = {}
        try:
            request = json.loads(line)
            language = request.get("language")
            result = transcribe(request["audioPath"], language if language != "auto" else None)
            response = {"id": request["id"], **result}
        except Exception as error:
            response = {"id": request.get("id"), "error": str(error)}
            print(f"step=request error={error!r}", file=sys.stderr, flush=True)
        json_started = time.perf_counter()
        encoded = json.dumps(response, ensure_ascii=False)
        print(encoded, flush=True)
        print(f"step=json_response duration_ms={int((time.perf_counter() - json_started) * 1000)}", file=sys.stderr, flush=True)
        print(f"step=total_request duration_ms={int((time.perf_counter() - started) * 1000)}", file=sys.stderr, flush=True)


if __name__ == "__main__":
    main()
