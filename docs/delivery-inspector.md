# Follow an order through Blackbox

## Read the console in one minute

Select **Change payload, reuse ID**. The first attempt committed revision 1. The next offset carried an identical copy. The last offset carried revision 2 under the same ID. Select each log row to see which key was checked and why the outcome changed. Switch to **Consumer + Kafka offset** and compare the two write counts. Switching modes recalculates the entire synthetic history, including earlier attempts.

![Three delivery attempts with one quarantined conflict](console-conflict.jpg)

## Inspect a real trace

Use **Local trace → Explore sample trace** for a synthetic example. For a real workflow, export the authenticated trace endpoint and open the JSON locally. The UI never needs credentials. Clear the trace before sharing a screen.

The optional `window` object describes only the returned Outbox rows. Its five counts sum to `window.count`. The client recomputes these counts, rejects inconsistent summaries and still accepts earlier v1 files that omitted the summary.

| Category | Evidence in the snapshot | First check |
| --- | --- | --- |
| matched | The consumer receipt has equal JSON | Compare projection state separately. |
| mismatched | Same key, unequal JSON | Inspect the producer and conflict records before considering a replay. |
| publishedWithoutReceipt | Published, no matching consumer receipt yet | Take a second snapshot. An observation gap alone cannot prove message loss. |
| failedWithoutReceipt | Failed dispatch with no receipt | Examine the dispatcher retry history. |
| awaitingDispatch | Pending or processing with no receipt | Check lease expiry and whether a worker is running. |

A receipt can arrive before the dispatcher records success. Receipt evidence takes precedence. The API computes counts from the existing PostgreSQL query without a separate count query. The 101st row only signals truncation. Never compare a truncated window directly with the workflow-wide projection counter.

## Compare two failure windows

Run `python -m http.server 8000 --bind 127.0.0.1 --directory demo` from the repository root.
Open [the inspector](http://127.0.0.1:8000). Its initial trace represents one logical event published twice on one partition.

| Action | What changes | Durable effect in the model |
| --- | --- | --- |
| Republish first event | New offset, same event ID and JSON | The second insert encounters the unique receipt. Only one projection update survives. |
| Change payload, reuse ID | Same ID with different content | The original receipt stays intact. A conflict goes to quarantine once per event and consumer. |
| Roll back, then retry | Same record and offset, two attempts | The first attempt leaves no receipt. The retry can apply it. |
| Choose the offset rule | Recompute all attempts with an intentionally weaker key | A republish counts twice. A retry of the same rolled back record still applies once. |

The CSV records one **attempt** per row, including rollbacks. The last cumulative value gives committed updates. Never sum that column. IDs are compact synthetic labels. The demo has no network connection to the worker.

## Inspect a local workflow

Start [the Compose stack](../README.md#run-locally). Pass your local key to the shell as `BLACKBOX_API_KEY`. Use a new order or copy the ID from Swagger.

```bash
curl -fsS -H "X-API-Key: $BLACKBOX_API_KEY" \
  "http://localhost:5000/api/v1/workflows/$WORKFLOW_ID/trace" -o workflow-trace.json
```

Open the file below the simulator. The API reads one PostgreSQL statement snapshot and returns up to 100 Outbox rows in creation order. The projection count is for the whole workflow. An unknown workflow returns HTTP 404. The file remains local. Keep it private since it includes operational IDs.

* **Pending with a matching receipt.** Kafka may already have delivered the event before the publisher saved its acknowledgement. Check the publication transaction before retrying.
* **Published with no receipt.** Check the consumer group and quarantine records. Missing data at one instant cannot establish message loss.
* **Payload differs.** Investigate the original event and the stored receipt. Reusing an ID for a corrected event conflicts with the original content.

Resource records use the SKU as their Kafka key. The query follows `payload.WorkflowId` so it includes both resource and workflow topics. The lease migration adds an expression index on this field, creation time and row ID. Inspect the query plan before using it as a polling endpoint on a large database.

The trace also reports units reserved, consumed and released for this workflow. The SQL aggregates reservations before joining event rows, so multiple events cannot multiply a stock count. The inspector flags open reservations on terminal workflows for manual reconciliation. It never writes to the database or repairs historical allocations.

## What if a client retries a shipment?

The saga endpoint identifies a request by correlation ID and compares a versioned digest of its SKU, quantity, decimal amount, exact destination string and simulated failure flag. Equivalent decimal scales produce the same identity. A changed request under the same key returns HTTP 409. So do keys from the older constant saga payload, whose original inputs cannot be recovered. Inspect those orders before deciding how to proceed.

An identical retry after reservation returns HTTP 409 with the current workflow ID, state and trace path. A caller racing the initial reservation may instead get `RESERVATION_REJECTED` with that ID. A workflow still in `Created` can attempt the reservation again. The carrier and payment steps are simulations. The digest reduces plaintext propagation but remains sensitive. It does not authenticate a caller or provide durable recovery of external side effects.

## Export actual database cohorts for Tableau

The Compose job in [GitHub Actions](https://github.com/Mr444-dev/blackbox/actions/workflows/ci.yml) records its synthetic workload before shutdown. Open the job summary or download the `delivery-cohorts` artifact within 14 days. The first snapshot follows the first observed publication, receipt and projection. The second follows a ten second pause. Use the timestamps to calculate the actual interval. The publisher keeps running between observations.

The [first single capture](https://github.com/Mr444-dev/blackbox/actions/runs/49801283251) showed 25 matching receipts and 60 pending publications across 85 Outbox rows. That raised a question. Does the backlog clear if the stack stays up? Compare both files **within a single run** by event type. Check that the Outbox population stayed constant before interpreting a change in coverage. Never add counts from repeated observations of the same population.

Each row covers one UTC creation day and one event type. Filter to a single `snapshot_utc` when combining repeated extracts. Otherwise you can count a single event several times. Use `event_type` for the breakdown and show `timed_receipts` next to latency. A p95 computed from two receipts simply describes those two samples.

From the repository root in Bash, with PostgreSQL running, use

```bash
docker compose exec -T postgres psql -X -q -U blackbox_user -d blackbox_db -v ON_ERROR_STOP=1 \
  < scripts/delivery-cohorts.sql > delivery-cohorts.csv
```

In Tableau put `created_day_utc` on columns and stack `matched_receipts`, `mismatched_receipts` and `missing_receipts` on rows. Their sum should equal `outbox_rows`. Compute coverage as `SUM([matched_receipts])/SUM([outbox_rows])`. Keep pending rows in the denominator. The export contains aggregated metrics and allowlisted event labels. It omits order IDs, payloads, keys and exception messages.

The timers measure elapsed time from Outbox creation to Inbox insertion across application clocks. Negative intervals appear in `reversed_clocks` and are excluded from quantiles. Missing and mismatched receipts are also excluded. A blank percentile has no eligible observations. Daily p95 values cannot be averaged to get a period p95. Export time matters because recent cohorts can still fill in. These rows cannot establish Kafka lag, duplicate delivery counts or end user latency.
