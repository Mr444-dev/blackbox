# When a receipt becomes visible first

During [run 50003990020](https://github.com/Mr444-dev/blackbox/actions/runs/50003990020) I sampled the disposable Docker Compose database twice. The API scenarios generated synthetic traffic. Both exports group events by UTC creation day and type. Each query sees a single PostgreSQL snapshot.

| Observation (UTC, 17 Dec 2026) | Outbox | Pending | Processing | Published | Matching receipts | Missing receipts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [07:51:31.726322](delivery-cohorts.csv) | 85 | 24 | 1 | 60 | 61 | 24 |
| [07:51:41.833251](delivery-followup.csv) | 85 | 0 | 0 | 85 | 85 | 0 |

## One possible ordering

```mermaid
sequenceDiagram
    participant W as Publisher
    participant P as PostgreSQL
    participant K as Kafka
    participant C as Consumer
    W->>P: Commit claim with lease
    W->>K: Publish event
    K-->>C: Deliver event
    C->>P: Commit receipt and projection
    Note over P: Receipt visible while claim is in progress
    W->>P: Record Published if lease is still valid
```

The [dispatcher](../../../src/Blackbox.Infrastructure/Services/OutboxProcessor.cs) releases the claim transaction before calling the broker. Once Kafka accepts the record, publication bookkeeping and consumption can finish in either order. The sequence above explains a possible overlap. The aggregate export cannot reconstruct the exact order for an individual message.

## Reproduce the arithmetic

1. Open the first CSV and locate `WorkflowCreated.v1`. Its group has 63 rows, 48 marked published and 49 matching receipts. The other five groups each have equal counts in those two columns.
2. Sum each count column across the six groups. The publication states account for all rows, with 24 pending, one processing, zero failed and 60 published. The [SQL query](../../../scripts/delivery-cohorts.sql) independently matches the consumer name, domain event ID and payload. The receipt side contains 61 matches, zero mismatches and 24 missing.
3. Repeat with the follow-up. Both totals reach 85. The 10.107 s interval separates observations. The moment the last receipt arrived is unknown.

For a new run, follow the [Compose and export guide](../../delivery-inspector.md#export-actual-database-cohorts-for-tableau). The timing of the first observation varies. Report missing and conflicting receipts directly, alongside publication state and the age of outstanding work. A pair of snapshots cannot establish a latency objective or prove recovery from worker loss.
