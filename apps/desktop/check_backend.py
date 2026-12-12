"""Check that the frozen backend starts and can use existing desktop profile keys."""

from base64 import b64encode
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from threading import Timer
from urllib.request import Request, urlopen

executable = Path(__file__).resolve().parent / "dist" / "backend" / (
    "queflow-api.exe" if sys.platform == "win32" else "queflow-api"
)
transport_key = "native-smoke-fixture"
launch = {
    "sessionKey": "native-smoke-session-key-only-for-tests",
    # Existing desktop profiles hold standard Base64 and can contain '+' and '/'.
    "modelKey": b64encode(bytes([255, 239, 254, 15]) * 8).decode(),
    "transportKey": transport_key,
}

with tempfile.TemporaryDirectory(prefix="queflow-runtime-") as directory:
    with subprocess.Popen(
        [str(executable), directory], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
    ) as process:
        deadline = Timer(75, process.kill)
        deadline.start()
        try:
            process.stdin.write(json.dumps(launch) + "\n")
            process.stdin.flush()
            port = json.loads(process.stdout.readline())["port"]
            assert port > 0
            origin = f"http://127.0.0.1:{port}"
            headers = {"X-Queflow-Desktop": transport_key, "Content-Type": "application/json"}
            workspace = {
                "workspace_name": "Desktop smoke workspace",
                "slug": "native-smoke",
                "display_name": "Smoke tester",
                "email": "smoke@example.com",
                "password": "native-smoke-password-only-for-tests",
            }
            with urlopen(Request(origin + "/auth/signup", json.dumps(workspace).encode(), headers), timeout=10) as response:
                headers["X-Auth-Token"] = json.load(response)["access_token"]
            with urlopen(Request(origin + "/ai/setup", headers=headers), timeout=10) as response:
                assert json.load(response)["available"], "Desktop model key storage is unavailable"
            print("Bundled API started and can use an existing desktop model key.")
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=10)
            finally:
                deadline.cancel()
                if process.poll() is None:
                    process.kill()
        if process.returncode:
            raise subprocess.CalledProcessError(process.returncode, [str(executable), directory])
