# Order operations and recovery

[Console](https://portfolio.michaelrusinek.workers.dev/demos/blackbox/) · [Recording](operations.mp4) · [Raw snapshot](../demo/capture.json) · [Original CI execution](https://github.com/Mr444-dev/blackbox/actions/runs/51203326945)

## Choose the right view

| View | Source | Writes |
| --- | --- | --- |
| Public Orders, Kafka & DLQ, Performance | Fixed synthetic workload from a disposable Compose stack | None |
| Replay | Browser simulation of alternative receipt keys | In memory only |
| Local trace | User selected workflow export or a labelled sample | None |
| Local operations | Authenticated API running in Development | Read only |

## Read the recording

The worker was stopped before the first order. The API accepted 12 workflows and reserved one unit for five of them. Three orders completed. One carrier request succeeded on the third attempt. A separate failing request left one dead letter and a reservation that still needs attention.

At the paused snapshot, PostgreSQL contained 28 queued Outbox rows. After restart, the first sample with an empty queue and all 28 Inbox receipts was 5.27 seconds later. Polling gives an upper bound from the paused observation, including worker startup. The slider replays discrete observations at presentation speed. It does not interpolate counters.

The Kafka consumer group reported 23 committed offsets on the workflow partition and 5 on the resource partition. Both lag readings were zero. **The carrier dead letter remained.** A caught up consumer does not establish order completion.

| Symptom | What to inspect before intervening |
| --- | --- |
| Queued count rises | Check worker availability, claim leases and broker acknowledgements. |
| Published rises while Inbox stays flat | Inspect the relevant topic and consumer group offset, then compare event IDs. |
| Same ID and different content | Review the producer before replaying. Preserve both the original receipt and the conflict. |
| Zero lag and an unreplayed dead letter | Check the carrier's status and whether a previous request could have succeeded. Confirm the reservation before retrying. |

## Tracing boundary

The HTTP response exposes an ASP.NET Core trace ID in `X-Trace-Id`. Each asynchronous publish starts a separate W3C activity. Kafka carries its `traceparent` to the consumer, which records a child span. The capture joins the parent and child by trace ID and span ID, then links them to the workflow by EventId. All 28 recorded events had a corresponding pair. The HTTP request and the Kafka pair do not share one continuous trace.

Orange measures producer call duration. Green measures consumer handling through offset commit. Bars compare measured durations within one workflow. The two operations can overlap. Adding them does not yield order latency. PostgreSQL may record the receipt before the dispatcher records its own acknowledgement.

## Read performance

![Client latency and throughput](performance.jpg)

| Concurrent clients | Reads | p50 | p95 | p99 | Reads/s |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 240 | 2.17 ms | 2.39 ms | 3.41 ms | 452.1 |
| 8 | 240 | 5.99 ms | 19.51 ms | 29.31 ms | 1081.8 |

The runner made 12 warmup reads and then two sequential batches against the authenticated trace endpoint. Each batch traversed the same 12 IDs 20 times. The harness uses a closed loop, new loopback HTTP connections and Python JSON decoding. Quantiles use nearest rank. Throughput divides completed requests by elapsed batch time. Errors fail the drill. These are single-run observations on a hosted runner with warm data. They do not measure write capacity, sustained saturation, production networking or an SLO.

## Run locally

Start Compose following the root README. Open [the local console](http://127.0.0.1:5000/live.html) and supply the development key only on that loopback page. The console keeps the key in memory, sends it only to same-origin API routes, and clears the view on disconnect. The credential itself retains the permissions of the local API key. Do not expose this environment publicly.

The console polls `GET /api/v1/operations` every five seconds and reads the selected workflow separately. The operations endpoint evaluates one PostgreSQL statement and returns the most recent 50 workflows with global inventory and delivery counters. The selected trace is a later observation. Each request requires authorization. The aggregates scan tables and are intended for a bounded demo database. A larger installation should precompute rollups and use scoped operator credentials.

## Reproduce the drill

Run [Operations drill](https://github.com/Mr444-dev/blackbox/actions/workflows/operations.yml) with manual dispatch on main. It creates a disposable stack, stops and starts only its worker, verifies matching receipts, collects Kafka group offsets and exports the samples as an artifact. Do not target a shared stack. Inspect the artifact before publishing it. The public fixture contains only generated identifiers, operational counters, timestamps and timings. No request bodies, carrier addresses or API keys are required for the replay.

The [cloud orders endpoint](https://portfolio.michaelrusinek.workers.dev/api/blackbox/v1/orders) serves the reviewed recording. Query `?status=Completed` or append `/{id}/trace` to inspect one order. The adjacent `/delivery` and `/performance` endpoints expose the observed partitions and raw samples. The cloud handler has no write route or access to the developer database.

