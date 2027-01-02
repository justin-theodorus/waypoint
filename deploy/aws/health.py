"""The health check of a sync server in Docker, which has one where Kubernetes has two (ADR 0029).

Exits non-zero while the server cannot serve trips (/healthz). If only starting it again would help
(/livez), ends it, and the restart policy of its container starts it again.
"""

import os
import signal
import sys
from urllib.error import HTTPError, URLError
from urllib.request import urlopen

SERVER = "http://127.0.0.1:8000"
TIMEOUT_SECONDS = 5
# A server that is only busy gets this many chances, as on Kubernetes.
ATTEMPTS = 3
EVERY_OTHER_PROCESS = -1


def main() -> None:
    if not any(_is_alive() for _ in range(ATTEMPTS)):
        # All but this process and the first one, which then ends too, and with it the container.
        os.kill(EVERY_OTHER_PROCESS, signal.SIGKILL)
    try:
        urlopen(f"{SERVER}/healthz", timeout=TIMEOUT_SECONDS)
    except OSError as error:
        sys.exit(f"not ready: {error}")


def _is_alive() -> bool:
    try:
        urlopen(f"{SERVER}/livez", timeout=TIMEOUT_SECONDS)
    except (HTTPError, TimeoutError):
        return False
    except URLError as error:
        # Nobody listens while it is starting.
        return not isinstance(error.reason, TimeoutError)
    return True


if __name__ == "__main__":
    main()
