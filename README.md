# Blackbox

**C# · .NET 10 · PostgreSQL · Kafka**

**The queue is empty. Can the order ship?** I stopped the worker, submitted 12 synthetic orders and restarted it. Both Kafka partitions caught up, but a failed carrier dispatch still held inventory.

[**Live stock desk ↗**](https://portfolio.michaelrusinek.workers.dev/demos/blackbox/session.html) · [**Watch 28 s · Recovery drill**](https://portfolio.michaelrusinek.workers.dev/media/blackbox.mp4) · [Case study](https://portfolio.michaelrusinek.workers.dev/work/blackbox/) · [Architecture](#what-i-built) · [Raw data](demo/capture.json)

[![Order console with Kafka offsets and the failed dispatch](docs/operations.jpg)](https://portfolio.michaelrusinek.workers.dev/media/blackbox.mp4)

## How it works

<a href="demo/capture.json">
  <picture>
    <source media="(max-width: 700px)" srcset="docs/overview/mobile.svg">
    <img width="100%" src="docs/overview/overview.svg" alt="PostgreSQL to Kafka to Inbox. Worker restart. Counts from the same drill. Queued 28, Received 28, Dead letters 1.">
  </picture>
</a>

The two 28s describe the same events at different times. The dead letter belongs to the carrier workflow. [Open the recorded console](https://portfolio.michaelrusinek.workers.dev/demos/blackbox/) and choose **Kafka & DLQ → Failed dispatch** to see why transport health alone cannot settle the order.

**Read the code** · [Claim an outbox message](src/Blackbox.Infrastructure/Services/OutboxProcessor.cs) → [Consume from Kafka](src/Blackbox.Worker/KafkaInboxConsumer.cs) → [Apply the inbox transaction](src/Blackbox.Infrastructure/Services/InboxMessageProcessor.cs)

## Try a reservation

Start with 12 units. Reserve three and retry the same request. Nine should remain. Cancel to recover the stock or ship to commit it. The [edge service](session-worker.js) serializes writes in one SQLite backed Durable Object per session. A random capability stays in session storage. Sessions expire after 15 minutes and accept up to 32 orders. This standalone exercise does not publish to Kafka. For the full .NET pipeline use Docker Compose below.

### Try the full stack in a disposable workspace

Run `python scripts/try_stack.py` from a checkout with Docker Compose v2 and Python 3.10 or later. Open the printed local URL and paste the temporary key into the monitor. In the terminal enter **pause**, **create**, **retry**, **reserve**, **complete**, then **trace**. Resume with **resume** and inspect the trace again after delivery. The retry repeats the creation key and checks that the original ID comes back.

**quit** tears down this session and its database volume. Keep the terminal open until cleanup finishes. Ports are bound to loopback. A forced process kill can leave resources behind. Only the API is intended for host access, with Kafka clients running inside Compose. CI runs a fresh create, retry, reserve, complete and trace cycle.

[Run locally](#run-locally) · [Recorded API](https://portfolio.michaelrusinek.workers.dev/api/blackbox/v1/orders) · [Measurement guide](docs/operations.md)

## Worker recovery

| Question | Evidence |
| --- | --- |
| Did the worker recover? | [Replay the observed queue and receipt counts](demo/capture.json) from [GitHub Actions](https://github.com/Mr444-dev/blackbox/actions/runs/51203326945). |
| Can I follow one event? | Select an order and inspect its producer and consumer span IDs, partition, offset and receipt. |
| What did concurrency cost? | Eight clients increased throughput from 452 to 1,082 reads/s. The p95 increased from 2.39 to 19.51 ms. [Measurement method](docs/operations.md#read-performance). |
| Can I see current orders? | Open [the local Development console](http://127.0.0.1:5000/live.html) after starting Compose. The public console reads a fixed recording. |

[Case study](https://portfolio.michaelrusinek.workers.dev/work/blackbox/) · [Hugging Face replay](https://huggingface.co/spaces/Mr444dev/blackbox-delivery-inspector) · [Kaggle notebook](https://www.kaggle.com/code/michaelrusinek/blackbox-why-kafka-receipts-went-from-34-to-85) · [Trace contract](docs/delivery-inspector.md)

## Walk through a delivery incident

1. Open the **Replay** tab and choose **Change payload, reuse ID**. Inspect the quarantined attempt.
2. Switch from **Consumer + EventId** to **Consumer + Kafka offset**. The same three deliveries now produce three writes instead of one.
3. Open **Local trace** and choose **Explore sample trace**. Filter by missing receipts or mismatched payloads before looking at individual timestamps.

The replay and the sample are simulations. The [measured evidence](docs/measurements/49801958877/) comes from a separate CI workload. At the first read, 41 of the 51 missing receipts belonged to workflow creation. All 51 appeared by the second read. The two snapshots cannot identify the exact time each receipt arrived.

## What I built

I built this .NET 10 prototype to follow an order through two separate failure boundaries. ASP.NET Core takes the request, PostgreSQL owns the order and stock, and a background worker sends events to Kafka. A second worker builds a read model. The carrier is a local simulator.

```mermaid
flowchart LR
    A[HTTP request] --> B[Workflow and stock]
    subgraph W[PostgreSQL write transaction]
      B --> C[Outbox]
    end
    C --> D[Publisher]
    D --> K[Kafka]
    K --> I[Consumer]
    subgraph R[PostgreSQL receipt transaction]
      N{Existing receipt?} -->|No| P[Insert receipt and update projection]
      N -->|Identical| S[Skip write]
      N -->|Conflict| Q[Quarantine]
    end
    I --> N
```

| Decision | Failure it addresses | Read the implementation |
| --- | --- | --- |
| Unique correlation key and JSON comparison | A client retries creation after losing the response. A changed order returns 409. | [Orchestrator](src/Blackbox.Infrastructure/Services/WorkflowOrchestrator.cs) |
| Lock the workflow before inventory | Two requests try to reserve different SKUs for one order. Completion consumes stock. Failure releases it. | [Inventory repository](src/Blackbox.Infrastructure/Persistence/ResourceRepository.cs) |
| Commit the event with the state change | The broker is unavailable at request time. The dispatcher retries after 2, 4, 8 and 16 seconds and quarantines after the fifth broker error. | [Outbox](src/Blackbox.Infrastructure/Services/OutboxProcessor.cs) |
| Commit the receipt and projection before the Kafka offset | The process stops after the database commit. A retry finds the stored receipt by consumer and event ID. | [Inbox](src/Blackbox.Infrastructure/Services/InboxMessageProcessor.cs) |

A worker atomically claims one Outbox row using `FOR UPDATE SKIP LOCKED`, then commits the claim before contacting Kafka. An expiring lease fences a delayed worker from acknowledging a row reclaimed after a timeout. Broker failures use persisted exponential backoff and eventually create a dead letter record. Delivery remains at least once. If Kafka accepted a record just before the worker lost its acknowledgement, a retry can publish it again. The consumer's `(consumer_name, message_id)` unique index protects its database projection. It does not make an external carrier call exactly once.

## How can 60 publications have 61 receipts?

In a [Compose run after the lease change](docs/measurements/50003990020/), the consumer had already recorded 61 matching events when PostgreSQL showed 60 Outbox rows marked `Published`. The two commits run independently once Kafka accepts the event. Ten seconds later, both counts reached 85. I keep both counters because subtracting receipts from the published count would have reported a backlog of **−1**.

## Inspect the evidence

[Blackbox CI on revision db1a9b9](https://github.com/Mr444-dev/blackbox/actions/runs/50003990020) recorded 71 unit tests, 14 PostgreSQL integration tests and 32 Playwright API scenarios passing. The workflow also checked Kafka delivery. These figures describe that revision. See [current CI](https://github.com/Mr444-dev/blackbox/actions/workflows/ci.yml) and the [verification history](ENGINEERING_STATUS.md) for scope.

**Why I measure twice.** During [one passing CI run](https://github.com/Mr444-dev/blackbox/actions/runs/49801283251), the database had 85 outgoing events, 25 matching receipts and 60 publications still pending. Checking only that the consumer had written something hid most of the queue. The Compose job now captures the same tables again after a ten second pause. Download the two CSV files from the `delivery-cohorts` artifact or reproduce them with the [SQL query](scripts/delivery-cohorts.sql). All traffic in this exercise is synthetic.

* Run the [browser inspector](demo/) to compare republishing with retrying a rolled back transaction. Export the synthetic attempts as CSV.
* Use [the trace API](src/Blackbox.Api/WorkflowTrace.cs) to inspect a local workflow without exposing the order body.
* Read [the measurement guide](docs/delivery-inspector.md) to export real PostgreSQL cohorts for Tableau and interpret missing receipts and clock skew.

## The first reading missed 51 receipts

I kept the stack running after the API scenarios finished. In [run 49801958877](https://github.com/Mr444-dev/blackbox/actions/runs/49801958877), each event type had the same Outbox count at both readings. The number of matching receipts changed.

| PostgreSQL observation | Outgoing events | Matching receipts | Still pending | Creation events timed | Creation p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| First | 85 | 34 | 51 | 22 of 63 | 933 ms |
| 10.148 s later | 85 | 85 | 0 | 63 of 63 | 1,136 ms |

![Matching receipts by event type for both observations](docs/measurements/49801958877/Blackbox_Receipts.png)

The early p95 left out 41 creation events. When those events became visible the p95 rose by about 203 ms. The sample changed, so that increase alone cannot establish a slowdown. The follow up only bounds when the backlog cleared. Both observations come from one synthetic workload.

[Read the executed notebook](docs/measurements/49801958877/Blackbox_Kafka_Receipts.ipynb) · [Download the Tableau data](docs/measurements/49801958877/Blackbox_Tableau.csv) · [Understand the SQL](docs/delivery-inspector.md#export-actual-database-cohorts-for-tableau)

## Operations

Start the [Docker Compose stack](#run-locally) to run the API, worker, Kafka and PostgreSQL. [The Kubernetes guide](deploy/k8s/) covers the split between the two deployments, service accounts, secret references, readiness and recovery. Cluster rollout is a separate exercise. Only Development seeds the demo inventory.

## Requirements

- .NET SDK 10
- Docker Desktop or Docker Engine with Compose v2
- Node.js 22 and npm, for Playwright tests

## Run locally

1. Copy `.env.example` to `.env` and replace both values with local development secrets. Generate an API key with at least 32 random bytes, for example in PowerShell 7: `[Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))`. The default host ports are API `5000`, PostgreSQL `15432`, and Kafka `29092`; change the corresponding `BLACKBOX_*_PORT` value in `.env` if a port is occupied. Process-level `BLACKBOX_*_PORT` variables override `.env`, which is useful for running an isolated stack beside another local instance.

   If this PostgreSQL volume was initialized by an earlier Blackbox version that used EF Core `EnsureCreated`, stop the old API and Worker, take a verified backup, and start only PostgreSQL before running the adoption script:

   ```powershell
   docker compose stop api worker
   docker compose up -d postgres
   Get-Content -Raw .\scripts\adopt-ensurecreated-schema.sql | docker compose exec -T postgres psql -U blackbox_user -d blackbox_db -v ON_ERROR_STOP=1
   ```

   The script checks the known legacy schema and records the baseline migration without changing application rows. It aborts if the schema differs or migration history already exists. Do not run it against a fresh or unknown database; new databases are migrated automatically.

2. Start the stack from the repository root:

   ```bash
   docker compose up --build
   ```

3. Wait until the API readiness check responds:

   ```bash
   curl http://localhost:5000/health/ready
   ```

4. Call the API using the key from `.env`:

   ```bash
   curl -X POST http://localhost:5000/api/v1/workflows \
     -H "X-API-Key: YOUR_LOCAL_KEY" \
     -H "X-Idempotency-Key: demo-order-001" \
     -H "Content-Type: application/json" \
     -d '{"payloadJson":"{\"orderId\":\"demo-order-001\"}"}'
   ```

Swagger and experimental endpoints are available only in Development. Application endpoints require `X-API-Key`. `/health` is a liveness probe; `/health/ready` checks PostgreSQL connectivity. The API fails startup if a migration or seed initialization fails. The local Compose credentials are for an isolated developer demo only.

The Compose stack creates its two Kafka topics with a one-shot `kafka-init` service. If you run the Worker against a separately managed Kafka cluster, provision `blackbox.workflow.events` and `blackbox.resource.events` before starting the Worker.

Stop the stack with `docker compose down`. Add `--volumes` only when you intentionally want to remove the local PostgreSQL data.

## Example API flow

1. `POST /api/v1/workflows` with `X-API-Key` and `X-Idempotency-Key` creates the workflow and Outbox event atomically.
2. `POST /api/v1/workflows/{id}/reserve` reserves stock under a PostgreSQL row lock.
3. Compose creates the `blackbox.workflow.events` and `blackbox.resource.events` Kafka topics. The worker publishes Outbox events, records Inbox receipts keyed by stable `EventId`, and updates the workflow-event projection in the same PostgreSQL transaction.
4. `POST /api/v1/workflows/{id}/complete` advances the workflow state machine.


### Redelivery demo (same EventId, new Kafka offset)

On an isolated demo stack with no other writers, after creating a workflow through the API and waiting for the worker to log `Processed Kafka event`, republish the exact persisted `WorkflowCreated.v1` payload as a new Kafka record. The command prints the payload first; note its `EventId` for the verification query below:

```bash
event_json="$(docker compose exec -T postgres psql -U blackbox_user -d blackbox_db -Atc "SELECT payload::text FROM outbox_messages WHERE event_type = 'WorkflowCreated.v1' ORDER BY created_at DESC LIMIT 1")"
printf '%s\n' "$event_json"
printf '%s\n' "$event_json" | docker compose exec -T kafka /opt/kafka/bin/kafka-console-producer.sh --bootstrap-server kafka:9092 --topic blackbox.workflow.events
```

Use a fresh stack with only your own order for this example. The worker should log `Skipping duplicate Kafka delivery`. Replace `<EventId>` with the ID from the payload above and verify the stored receipt:

```sql
SELECT message_id, COUNT(*) AS receipts
FROM inbox_messages
WHERE consumer_name = 'blackbox-inbox-v2'
  AND message_id = '<EventId>'
GROUP BY message_id;
```

The result should contain one receipt. Verify the projection effect remained single as well:

```sql
SELECT workflow_id, event_count, last_event_id, last_event_type
FROM workflow_event_projections
WHERE last_event_id = '<EventId>';
```

The sequential PostgreSQL integration test models a worker restart between DB commit and Kafka offset commit with a fresh DbContext; it does not restart a live Kafka worker. Concurrent-delivery, out-of-order events, mismatched-payload, duplicate-property, poison-JSON, migration, and schema-adoption tests cover the related database behavior, including preservation of a pre-existing workflow during schema adoption. Poison-message quarantine deduplicates retries of the same consumer and Kafka offset while retaining separate records for identical payloads at different offsets. The Playwright/Compose CI job checks that a live Kafka event produces both an Inbox receipt and a projection row.

Reusing the same idempotency key with a different JSON value returns `409 Conflict`. Object key order and insignificant whitespace do not change the payload value, so a PostgreSQL `jsonb` round trip does not break retries.
Workflow payloads must contain valid JSON, must not contain a U+0000 null character (which PostgreSQL `jsonb` cannot store), and are limited to 256 KiB; invalid JSON receives `400 Bad Request` and oversized payloads receive `413 Payload Too Large`.

See the endpoint handlers in [`src/Blackbox.Api/Program.cs`](src/Blackbox.Api/Program.cs) and the orchestration logic in [`WorkflowOrchestrator.cs`](src/Blackbox.Infrastructure/Services/WorkflowOrchestrator.cs).

## Recorded demo

<p align="center"><a href="docs/media/blackbox-workflow-demo.webm"><img src="docs/media/blackbox-workflow-demo.gif" alt="Blackbox workflow lifecycle demo"></a></p>

[Watch the full workflow demo (WebM)](docs/media/blackbox-workflow-demo.webm). The recording shows the Development Swagger UI creating a workflow, reading it back, reserving inventory, and completing it against the local API and PostgreSQL-backed stack. The API key is supplied to the recorder at runtime and is not included in the video.

The walkthrough pauses before each important click, keeps a highlighted pointer visible, and briefly uses a pointer spotlight that can be toggled with two Ctrl taps. Red arrows and target rings identify the current control. Eight numbered screenshots are included below and regenerated alongside the video.

Each recording run creates a new workflow and reserves one `SKU-DESK-003` unit in the local development database. The completed workflow and reservation remain stored, so use disposable demo data when re-recording. The API key is injected by the recorder and is never written into the screenshots or video.

<details>
<summary>View the walkthrough step by step</summary>

| Step | Screenshot |
| :--- | :--- |
| 1. Open workflow creation | <img src="docs/media/blackbox-demo-steps/01-create-endpoint.png" alt="Step 1: open the workflow creation endpoint, highlighted with a red arrow" width="720"> |
| 2. Enter a valid workflow request | <img src="docs/media/blackbox-demo-steps/02-create-request.png" alt="Step 2: enter the workflow request JSON, highlighted with a red arrow" width="720"> |
| 3. Create the workflow | <img src="docs/media/blackbox-demo-steps/03-created-200.png" alt="Step 3: verify the created workflow response" width="720"> |
| 4. Read back the persisted workflow | <img src="docs/media/blackbox-demo-steps/04-readback-200.png" alt="Step 4: read back the persisted workflow response" width="720"> |
| 5. Prepare the inventory reservation | <img src="docs/media/blackbox-demo-steps/05-reserve-request.png" alt="Step 5: enter the inventory reservation request" width="720"> |
| 6. Confirm the reservation | <img src="docs/media/blackbox-demo-steps/06-reservation-active.png" alt="Step 6: verify the active inventory reservation" width="720"> |
| 7. Prepare workflow completion | <img src="docs/media/blackbox-demo-steps/07-complete-request.png" alt="Step 7: submit the workflow completion request" width="720"> |
| 8. Confirm completion | <img src="docs/media/blackbox-demo-steps/08-completed-200.png" alt="Step 8: verify the completed workflow response" width="720"> |

</details>

To record it again, start the local stack, install the Playwright dependency, and run the script from the repository root. It reads `BLACKBOX_API_KEY` from the process environment or the Git-ignored `.env` file and requires the API readiness endpoint to pass. The script uses Brave when available at its default Windows path and otherwise uses Playwright-managed Chromium. The on-screen note explains why the key is absent from the visible request example.

```powershell
npm ci --prefix tests/blackbox-e2e
node scripts/record-demo.mjs
```

The script writes the WebM recording, a PNG poster, and eight annotated PNG screenshots. The short animated GIF is an excerpt; refresh it after a new recording with the FFmpeg command below. Set `BLACKBOX_BRAVE_PATH` if Brave is installed somewhere other than its default Windows location.

On a machine without Brave, install the Playwright browser once with `npm --prefix tests/blackbox-e2e exec -- playwright install chromium`.

If you re-record the video, refresh the animated README preview with FFmpeg:

```bash
ffmpeg -y -ss 15 -i docs/media/blackbox-workflow-demo.webm -t 18 -vf "fps=3,scale=800:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=96[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3" -loop 0 docs/media/blackbox-workflow-demo.gif
```

## Design Decisions and Trade-offs

- PostgreSQL is the source of truth for workflow and outbox state; Kafka delivery is at least once, so duplicates remain possible and consumers need idempotency.
- The Inbox projection is a derived read model. It does not mutate or replace authoritative workflow status, and it does not make Kafka delivery exactly once.
- The API uses one shared API key for a local portfolio demo; production identity, scoped authorization, key rotation, rate limiting, and TLS are out of scope. Keys shorter than 32 UTF-8 bytes are rejected.
- Carrier outcomes are simulated in process; no partner account or API credential is required. The Polly pipeline is created by a scoped service, so breaker state is not retained across API requests. Do not treat it as a production circuit-breaker integration.
- Experimental in-memory, evaluation, AI recommendation, and cryptography endpoints are not mapped when `ASPNETCORE_ENVIRONMENT` is `Production`; the default Compose profile is `Development` so the portfolio demonstrations remain available locally.
- EF Core migrations initialize new databases. Databases previously created with `EnsureCreated` need the checked legacy-schema adoption step below before this version starts; take a verified backup first.

## Testing

```bash
dotnet test tests/Blackbox.UnitTests/Blackbox.UnitTests.csproj
dotnet test tests/Blackbox.IntegrationTests/Blackbox.IntegrationTests.csproj
```

The PostgreSQL suite includes `InboxProcessor_RedeliveredEventAtNewKafkaOffset_ShouldPersistOneReceipt`, which verifies that the same logical event delivered at a new offset creates one durable receipt.

Integration tests use Testcontainers and require a working Docker daemon. Without `BLACKBOX_TESTCONTAINERS=true`, xUnit marks them skipped by design. With the flag enabled, a missing or unreachable Docker daemon fails the test run; skipped tests are not counted as passing PostgreSQL verification.

```powershell
$env:BLACKBOX_TESTCONTAINERS = "true"
dotnet test tests/Blackbox.IntegrationTests/Blackbox.IntegrationTests.csproj
```

For the API tests, start the Compose stack first, then run:

```powershell
$env:BLACKBOX_API_KEY = "YOUR_LOCAL_KEY"
$env:BLACKBOX_API_URL = "http://localhost:5000"
cd tests/blackbox-e2e
npm ci
npx playwright install chromium
npm test
```

### Repeatable local E2E run on Windows

The Playwright scenarios use shared seed inventory, so rerunning them against a database already changed by an earlier suite can produce misleading capacity failures. Use the isolated runner to create a fresh, uniquely named Compose project and disposable PostgreSQL volume for every run:

```powershell
.\scripts\verify-local.ps1
```

The runner preserves existing non-placeholder values in the Git-ignored `.env`, generates missing local secrets, waits for API readiness, and runs the complete Playwright suite. By default it removes only the temporary project and its volume after the run. To keep the stack available for a demo or failure investigation:

```powershell
.\scripts\verify-local.ps1 -KeepStack
```

The script prints the isolated Compose project name and a matching `docker compose -p ... down` command. That command stops containers without deleting the volume.

GitHub Actions builds Release, runs the .NET tests, starts the full Compose stack, waits for readiness, runs Playwright, and checks that Outbox events reached Kafka and produced both an Inbox receipt and workflow-event projection. Failures fail the workflow.

## Documentation

- [Engineering status and verified checks](ENGINEERING_STATUS.md)
- [Architecture notes](docs/architecture/)
- [Kubernetes deployment prerequisites](deploy/k8s/README.md)
- [Terraform deployment and state handling](deploy/terraform/README.md)
- [Project direction and roadmap](docs/PROJECT_PLAN.md)
- [Chaos test plan](docs/chaos/CHAOS_ENGINEERING_LAB.md)
- [Performance lab plan](docs/benchmarks/SQL_PERFORMANCE_LAB.md)
- [Mutation testing](docs/benchmarks/MUTATION_TESTING_REPORT.md)

Architecture and lab documents distinguish implemented behavior from proposed work. Performance numbers and chaos-test outcomes are not claimed without reproducible run evidence.

## Repository map

| Path | Purpose |
|---|---|
| `src/Blackbox.Core` | Domain entities, state rules, contracts, and scenario verification |
| `src/Blackbox.Infrastructure` | EF Core persistence, resource locking, Kafka producer, outbox processing, carrier simulator |
| `src/Blackbox.Api` | HTTP API, API key authentication, liveness/readiness endpoints |
| `src/Blackbox.Worker` | Outbox publisher and Kafka Inbox consumer |
| `tests/Blackbox.UnitTests` | Fast domain/service tests |
| `tests/Blackbox.IntegrationTests` | PostgreSQL Testcontainers tests |
| `tests/blackbox-e2e` | Playwright API scenarios |
| `docker-compose.yml` | PostgreSQL, Kafka, API, and worker for local development |

## Code Tour

- [`Program.cs`](src/Blackbox.Api/Program.cs) — HTTP routes, API-key boundary, liveness, and readiness.
- [`WorkflowOrchestrator.cs`](src/Blackbox.Infrastructure/Services/WorkflowOrchestrator.cs) — workflow state transitions and transactional persistence.
- `src/Blackbox.Infrastructure/Services/OutboxProcessor.cs` — pending message publication and retry/DLQ handling.
- `tests/Blackbox.IntegrationTests/TransactionalOutboxTests.cs` — PostgreSQL-backed outbox behavior when Testcontainers are enabled.
- `tests/blackbox-e2e/specs/` — API scenarios driven by Playwright.

## Performance

The repository contains performance lab plans, but no benchmark result is claimed here until it is reproducible from the checked-in workload and environment.

## Known limitations

Development includes educational cryptography and in-memory experiments. The signature and KEM demos are unsuitable for security. See [their limitations](docs/architecture/POST_QUANTUM_CRYPTOGRAPHY.md).

- EF Core migrations create and evolve the schema. The initial baseline matches the schema produced by the former `EnsureCreated` bootstrap; an existing database must pass the explicit adoption script before startup. Back up persistent data before schema changes. This remains a portfolio prototype, not a production deployment plan.
- The Inbox durably deduplicates receipts and updates a workflow-event read model in the same PostgreSQL transaction. The projection is not canonical workflow state. Local Compose verified delivery, a new-offset duplicate, a content conflict, and malformed JSON, but did not inject a worker crash between database commit and offset commit.
- Inbox poison/conflict messages are persisted in the DLQ with their Kafka transport ID. There is no operator-controlled Inbox quarantine replay API yet; the existing replay route only supports carrier simulator records.
- Failed broker calls persist the next eligible time. A five failure limit sends a row to quarantine. Permanent broker errors currently follow the same schedule.
- API key authentication is a simple portfolio example. Production deployment needs managed secrets, key rotation, scoped identities/authorization policies, rate limits, and TLS.
- CRDT and audit ledger modules are in-memory demonstrations; multiple API replicas do not share their state.
- The default Compose stack is local development, not a hardened production deployment.

## Roadmap

See [`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md). Next reliability milestones are failure injection around the Kafka offset commit, outage recovery under concurrent dispatch, and an operator-safe Kafka DLQ replay path.

## Copyright and reuse

Original project code and documentation by Michał Rusinek (Mr444-dev) are not offered under an open-source license; all rights are reserved. See [LICENSE](LICENSE). Third-party dependencies and assets remain under their respective licenses.
