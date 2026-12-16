-- One row per UTC creation day, including events with no Inbox receipt.
-- Restrict to the two domain topics. A receipt can predate the publisher's
-- database commit. Count the two facts independently.
COPY (
    SELECT (o.created_at AT TIME ZONE 'UTC')::date AS created_day_utc,
           count(*) AS outbox_rows,
           count(*) FILTER (WHERE o.status = 'Pending') AS pending,
           count(*) FILTER (WHERE o.status = 'Failed') AS failed,
           count(*) FILTER (WHERE o.status = 'Published') AS published,
           count(*) FILTER (WHERE o.retry_count > 0) AS rows_with_failures,
           count(*) FILTER (WHERE i.payload = o.payload) AS matched_receipts,
           count(*) FILTER (WHERE i.payload <> o.payload) AS mismatched_receipts,
           count(*) FILTER (WHERE i.id IS NULL) AS missing_receipts,
           count(*) FILTER (WHERE i.payload = o.payload AND i.created_at < o.created_at) AS reversed_clocks,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM i.created_at - o.created_at) * 1000)
               FILTER (WHERE i.payload = o.payload AND i.created_at >= o.created_at) AS median_receipt_ms,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM i.created_at - o.created_at) * 1000)
               FILTER (WHERE i.payload = o.payload AND i.created_at >= o.created_at) AS p95_receipt_ms
    FROM outbox_messages o
    LEFT JOIN inbox_messages i
        ON i.consumer_name = 'blackbox-inbox-v2' AND i.message_id = o.payload ->> 'EventId'
    WHERE o.topic IN ('blackbox.workflow.events', 'blackbox.resource.events')
    GROUP BY 1
    ORDER BY 1
) TO STDOUT WITH (FORMAT CSV, HEADER TRUE);
