"""Disposable, loopback-only Blackbox stack. Requires Python 3.10+ and Docker Compose v2."""
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import urllib.error
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[1]


def free_ports():
    sockets = [socket.socket() for _ in range(3)]
    try:
        for sock in sockets:
            sock.bind(("127.0.0.1", 0))
        return [str(sock.getsockname()[1]) for sock in sockets]
    finally:
        for sock in sockets:
            sock.close()


def run():
    api, db, broker = free_ports()
    name = "stock" + secrets.token_hex(8)
    key = secrets.token_hex(32)
    env = dict(os.environ, BLACKBOX_API_PORT=api, BLACKBOX_POSTGRES_HOST_PORT=db,
               BLACKBOX_KAFKA_HOST_PORT=broker, BLACKBOX_API_KEY=key,
               BLACKBOX_POSTGRES_PASSWORD=secrets.token_hex(24))
    command = ["docker", "compose", "-p", name, "-f", "docker-compose.yml"]

    def compose(*args):
        subprocess.run([*command, *args], cwd=ROOT, env=env, check=True)

    def call(path, body=None, retry=None):
        headers = {"X-API-Key": key, "Content-Type": "application/json"}
        if retry:
            headers["X-Idempotency-Key"] = retry
        request = urllib.request.Request(
            f"http://127.0.0.1:{api}/api/v1/{path}",
            data=json.dumps(body).encode() if body is not None else None,
            headers=headers)
        with urllib.request.urlopen(request, timeout=15) as response:
            return json.loads(response.read() or b"null")

    smoke = "--smoke" in sys.argv
    print("Temporary Compose project", name, flush=True)
    try:
        compose("up", "--detach", "--build")
        if not smoke:
            print(f"Open http://127.0.0.1:{api}/live.html\nTemporary key: {key}")
        order = None
        actions = iter(["create", "retry", "reserve", "complete", "trace", "quit"])
        while True:
            action = next(actions) if smoke else input(
                "create / retry / reserve / complete / trace / pause / resume / quit > ").strip()
            if action == "quit":
                break
            try:
                if action in ("pause", "resume"):
                    compose("stop" if action == "pause" else "start", "worker")
                elif action == "create":
                    new_key = str(uuid.uuid4())
                    order = call("workflows", {"payloadJson": "{}"}, new_key)["id"]
                    request_key = new_key
                    print("Created", order)
                elif not order:
                    print("Create an order first.")
                elif action == "retry":
                    if call("workflows", {"payloadJson": "{}"}, request_key)["id"] != order:
                        raise RuntimeError("The repeated request returned a different order")
                    print("Same order", order)
                elif action == "trace":
                    data = call(f"workflows/{order}/trace")
                    if data["workflowId"] != order:
                        raise RuntimeError("Unexpected trace")
                    print(json.dumps(data, indent=2))
                elif action in ("reserve", "complete"):
                    body = {"resourceId": "SKU-PHONE-002", "quantity": 1} if action == "reserve" else {}
                    call(f"workflows/{order}/{action}", body)
                    print("Accepted", action)
                else:
                    print("Unknown command.")
            except urllib.error.URLError as exc:
                if smoke:
                    raise
                print("Request failed", exc)
    finally:
        # Only the random project created above is eligible for cleanup.
        compose("down", "--volumes")


if __name__ == "__main__":
    try:
        run()
    except (KeyboardInterrupt, EOFError):
        print("Session ended.")

