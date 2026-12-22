using Blackbox.Infrastructure.Persistence;
using Blackbox.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;

namespace Blackbox.Api;

internal static class Operations
{
    // One PostgreSQL statement gives the order list and counters the same visibility
    // boundary. Broker offsets are sampled separately, never inferred from row counts.
    internal static async Task<IResult> ReadAsync(
        BlackboxDbContext db, HttpResponse response, CancellationToken ct)
    {
        response.Headers.CacheControl = "no-store";
        var snapshot = await db.Database.SqlQuery<string>($"""
            SELECT jsonb_build_object(
                'schema', 'blackbox.operations.v1',
                'at', statement_timestamp(),
                'orders', COALESCE((
                    SELECT jsonb_agg(jsonb_build_object(
                        'id', id, 'status', status, 'version', version, 'created', created_at)
                        ORDER BY created_at DESC, id)
                    FROM (SELECT id, status, version, created_at FROM workflows
                          ORDER BY created_at DESC, id LIMIT 50) recent
                ), '[]'::jsonb),
                'inventory', (SELECT jsonb_build_object(
                    'available', COALESCE(sum(available_quantity), 0),
                    'allocated', COALESCE(sum(allocated_quantity), 0),
                    'consumed', COALESCE(sum(consumed_quantity), 0)) FROM resources),
                'delivery', (SELECT jsonb_build_object(
                    'queued', count(*) FILTER (WHERE status IN ('Pending','Processing')),
                    'published', count(*) FILTER (WHERE status = 'Published'),
                    'failed', count(*) FILTER (WHERE status = 'Failed'),
                    'retries', COALESCE(sum(retry_count), 0)) FROM outbox_messages),
                'inbox', (SELECT count(*) FROM inbox_messages
                          WHERE consumer_name = {InboxMessageProcessor.ConsumerGroup}),
                'deadLetters', (SELECT count(*) FROM dead_letter_messages WHERE replayed_at IS NULL)
            )::text AS "Value"
            """).SingleAsync(ct);
        return Results.Content(snapshot, "application/json");
    }
}
