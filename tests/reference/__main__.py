"""Shared entry point for the PyInstaller binary and the Python zipapp."""

import os
import sys
from threading import Timer

from packagekit_backend import Backend
from protocol import Failure, encode, result


def collect(action):
    backend = None
    try:
        if action == "invalid":
            raise Failure("INVALID_ACTION")
        backend = Backend()
        cancel = Timer(85, backend.cancel.cancel)
        cancel.start()
        try:
            data = backend.run(action)
        finally:
            cancel.cancel()
        return result(action, backend.name, **data)
    except Failure as failure:
        code = failure.code
        if backend and backend.cancel.is_cancelled():
            code = "TIMEOUT"
    except Exception:
        # Never forward tracebacks, repository URLs or raw D-Bus diagnostics.
        code = "INTERNAL_ERROR"
    return result(action, backend.name if backend else None, code=code)


def main():
    action = sys.argv[1] if len(sys.argv) == 2 and sys.argv[1] in ("doctor", "scan") else "invalid"
    # The Agent merges stderr into stdout. Isolate native GLib warnings too.
    output = os.dup(1)
    with open(os.devnull, "wb") as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)

    def timeout():
        os.write(output, encode(result(action, code="TIMEOUT")))
        os._exit(1)

    # A wedged native call may ignore Gio.Cancellable.
    watchdog = Timer(90, timeout)
    watchdog.start()
    payload = collect(action)
    wire = encode(payload)
    watchdog.cancel()
    watchdog.join()
    with os.fdopen(output, "wb") as stream:
        stream.write(wire)
    return 0 if payload["status"] == "ok" else 1


if __name__ == "__main__":
    sys.exit(main())
