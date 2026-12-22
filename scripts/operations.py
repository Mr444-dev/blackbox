"""Run only on the disposable Compose stack. No order payloads or credentials in the export."""
import concurrent.futures
import json
import os
import subprocess
import time
import urllib.request
import uuid
from pathlib import Path

BASE = "http://127.0.0.1:5000/api/v1/"
HEADERS = {"X-API-Key": os.environ["BLACKBOX_API_KEY"], "Content-Type": "application/json"}


def call(path, body=None, **headers):
    request = urllib.request.Request(BASE + path, headers=HEADERS | headers,
        data=None if body is None else json.dumps(body).encode())
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.load(response), response.headers.get("X-Trace-Id")


def compose(*args):
    return subprocess.check_output(["docker", "compose", *args], text=True, timeout=60)


def measure(path):
    start = time.perf_counter_ns()
    result, trace = call(path)
    assert result["workflowId"] in ids and trace
    return round((time.perf_counter_ns() - start) / 1e6, 3)


if __name__ == "__main__":
    if os.getenv("GITHUB_ACTIONS") != "true":
        raise SystemExit("Use the disposable Operations drill workflow")
    ids = []
    requests = {}
    compose("stop", "worker")
    try:
        for index in range(12):
            order, trace = call("workflows", {"payloadJson": "{}"},
                **{"X-Idempotency-Key": str(uuid.uuid4())})
            key = order["id"]
            ids.append(key)
            requests[key] = [dict(action="Create", trace=trace)]
            if index < 5:
                _, trace = call(f"workflows/{key}/reserve",
                    {"resourceId": "SKU-PHONE-002", "quantity": 1})
                requests[key].append(dict(action="Reserve", trace=trace))
            if index < 3:
                _, trace = call(f"workflows/{key}/complete", {})
                requests[key].append(dict(action="Complete", trace=trace))
        paused, _ = call("operations")
        assert paused["delivery"]["queued"] > 0
    finally:
        compose("start", "worker")
    observations = []
    for _ in range(90):
        state, _ = call("operations")
        observations.append({"at":state["at"],"queued":state["delivery"]["queued"],
            "published":state["delivery"]["published"],"inbox":state["inbox"]})
        if not state["delivery"]["queued"] and state["inbox"] == paused["delivery"]["queued"]:
            break
        time.sleep(1)
    else:
        raise RuntimeError("Inbox did not catch up")
    partitions = []
    for _ in range(6):
        lines = compose("exec","-T","kafka","/opt/kafka/bin/kafka-consumer-groups.sh",
            "--bootstrap-server","kafka:9092","--describe","--group","blackbox-inbox-v2")
        partitions = []
        for line in lines.splitlines():
            parts=line.split()
            if len(parts)>=6 and parts[0]=="blackbox-inbox-v2" and all(x.isdigit() for x in parts[2:6]):
                partitions.append(dict(topic=parts[1],partition=int(parts[2]),
                    committed=int(parts[3]),end=int(parts[4]),lag=int(parts[5])))
        if partitions and all(x["lag"]==0 for x in partitions):
            break
        time.sleep(2)
    assert partitions, "No committed Kafka offsets"
    paths = [f"workflows/{key}/trace" for key in ids]
    traces = [call(path)[0] for path in paths]
    assert all(t["events"] and t["window"]["matched"]==len(t["events"]) for t in traces)
    for path in paths:
        measure(path)
    batches = []
    for concurrency in (1, 8):
        start = time.perf_counter()
        with concurrent.futures.ThreadPoolExecutor(concurrency) as pool:
            samples=list(pool.map(measure,paths*20))
        batches.append(dict(clients=concurrency,ms=samples,seconds=time.perf_counter()-start))
    result=dict(run=os.environ["GITHUB_RUN_ID"],revision=os.environ["GITHUB_SHA"],
        paused=paused,recovered=state,observations=observations,partitions=partitions,
        requests=requests,traces=traces,batches=batches)
    Path("capture.json").write_text(json.dumps(result,indent=2)+"\n")
    print(state["delivery"],partitions)
