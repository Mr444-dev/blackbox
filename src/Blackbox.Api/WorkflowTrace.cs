using Blackbox.Infrastructure.Persistence;
using Blackbox.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;

namespace Blackbox.Api;

internal static class WorkflowTrace
{
    internal static async Task<IResult> ReadAsync(Guid id, BlackboxDbContext db, HttpResponse response, CancellationToken ct)
    {
        response.Headers.CacheControl = "no-store";
        // Use one statement so a concurrent commit cannot split the snapshot.
        // Resource events are keyed by SKU, so match the envelope's workflow ID.
        // Restrict output to operational fields. Never return the order payload.
        var rows = await db.Database.SqlQuery<TraceRow>($"""
            SELECT w.status AS "WorkflowStatus", w.version AS "Version",
                   COALESCE(p.event_count, 0) AS "Projected",
                   stock.active AS "ActiveUnits", stock.released AS "ReleasedUnits",
                   stock.consumed AS "ConsumedUnits",
                   o.payload ->> 'EventId' AS "EventId", o.event_type AS "EventType",
                   o.status AS "Dispatch", o.retry_count AS "Retries",
                   o.created_at AS "CreatedAt", o.published_at AS "PublishedAt",
                   i.created_at AS "ReceivedAt",
                   CASE WHEN i.id IS NULL THEN NULL ELSE i.payload = o.payload END AS "Matches"
            FROM workflows w
            CROSS JOIN LATERAL (
                SELECT COALESCE(SUM(quantity) FILTER (WHERE status = 'Active'), 0) AS active,
                       COALESCE(SUM(quantity) FILTER (WHERE status = 'Released'), 0) AS released,
                       COALESCE(SUM(quantity) FILTER (WHERE status = 'Consumed'), 0) AS consumed
                FROM resource_reservations
                WHERE workflow_id = w.id
            ) stock
            LEFT JOIN workflow_event_projections p ON p.workflow_id = w.id
            LEFT JOIN outbox_messages o ON o.payload ->> 'WorkflowId' = w.id::text
            LEFT JOIN inbox_messages i ON i.consumer_name = {InboxMessageProcessor.ConsumerGroup}
                AND i.message_id = o.payload ->> 'EventId'
            WHERE w.id = {id}
            ORDER BY o.created_at, o.id
            LIMIT 101
            """).ToListAsync(ct);

        if (rows.Count == 0)
            return Results.NotFound(new { error = $"Workflow {id} not found." });

        var workflow = rows[0];
        // Row 101 is a pagination sentinel. Never count it or a left-join placeholder.
        // Receipt evidence wins over dispatcher state: an acknowledgement may arrive
        // before the publisher records its own success.
        var visible = rows.Take(100).Where(row => row.CreatedAt.HasValue).ToArray();
        var matched = 0;
        var mismatched = 0;
        var publishedWithoutReceipt = 0;
        var failedWithoutReceipt = 0;
        var awaitingDispatch = 0;
        foreach (var row in visible)
        {
            switch (row.Matches, row.Dispatch)
            {
                case (true, _): matched++; break;
                case (false, _): mismatched++; break;
                case (null, "Published"): publishedWithoutReceipt++; break;
                case (null, "Failed"): failedWithoutReceipt++; break;
                default: awaitingDispatch++; break;
            }
        }

        return Results.Ok(new
        {
            schema = "blackbox.workflow.v1",
            workflowId = id,
            workflow.WorkflowStatus,
            workflow.Version,
            workflow.Projected,
            stock = new { workflow.ActiveUnits, workflow.ReleasedUnits, workflow.ConsumedUnits },
            truncated = rows.Count > 100,
            window = new
            {
                count = visible.Length, matched, mismatched,
                publishedWithoutReceipt, failedWithoutReceipt, awaitingDispatch
            },
            events = visible.Select(row => new
            {
                row.EventId, row.EventType, row.Dispatch, row.Retries,
                row.CreatedAt, row.PublishedAt, row.ReceivedAt, row.Matches
            })
        });
    }

    private sealed class TraceRow
    {
        public required string WorkflowStatus { get; init; }
        public int Version { get; init; }
        public long Projected { get; init; }
        public long ActiveUnits { get; init; }
        public long ReleasedUnits { get; init; }
        public long ConsumedUnits { get; init; }
        public string? EventId { get; init; }
        public string? EventType { get; init; }
        public string? Dispatch { get; init; }
        public int? Retries { get; init; }
        public DateTime? CreatedAt { get; init; }
        public DateTime? PublishedAt { get; init; }
        public DateTime? ReceivedAt { get; init; }
        public bool? Matches { get; init; }
    }
}
