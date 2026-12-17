using Blackbox.Core.Outbox;
using Blackbox.Infrastructure.Messaging;
using Blackbox.Infrastructure.Persistence;
using Dapper;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace Blackbox.Infrastructure.Services;

public interface IOutboxProcessor
{
    Task<int> ProcessPendingMessagesAsync(int batchSize = 50, CancellationToken ct = default);
}

public class OutboxProcessor : IOutboxProcessor
{
    private readonly BlackboxDbContext _dbContext;
    private readonly IEventPublisher _eventPublisher;
    private readonly ILogger<OutboxProcessor> _logger;

    public OutboxProcessor(
        BlackboxDbContext dbContext,
        IEventPublisher eventPublisher,
        ILogger<OutboxProcessor> logger)
    {
        _dbContext = dbContext;
        _eventPublisher = eventPublisher;
        _logger = logger;
    }

    public async Task<int> ProcessPendingMessagesAsync(int batchSize = 50, CancellationToken ct = default)
    {
        // Never let an outer transaction silently extend across a broker call.
        if (_dbContext.Database.CurrentTransaction is not null || System.Transactions.Transaction.Current is not null)
            throw new InvalidOperationException("Dispatch requires its own transaction boundary.");

        var deferred = new List<Guid>();
        var published = 0;
        for (var i = 0; i < batchSize; i++)
        {
            ct.ThrowIfCancellationRequested();
            var lease = Guid.NewGuid();
            var claim = await ClaimAsync(lease, deferred, ct);
            if (claim is null) break;

            Exception? failure = null;
            try
            {
                await _eventPublisher.PublishAsync(claim.Topic, claim.MessageKey, claim.Payload, ct);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                // Publication is uncertain. Let the lease expire without charging a retry.
                throw;
            }
            catch (Exception ex)
            {
                failure = ex;
                deferred.Add(claim.Id);
                _logger.LogError(ex, "Broker error for outbox message {MessageId} on {Topic}.", claim.Id, claim.Topic);
            }

            // SQL failure after a broker acknowledgement must never count as a broker failure.
            if (await CompleteAsync(claim, lease, failure, ct) && failure is null)
                published++;
        }
        return published;
    }

    private sealed record Dispatch(Guid Id, string Topic, string MessageKey, string Payload, string? WorkflowId);

    private Task<Dispatch?> ClaimAsync(Guid lease, List<Guid> deferred, CancellationToken ct)
    {
        // One autocommit statement. The reader is buffered and closed before network I/O.
        const string sql = """
            WITH candidate AS (
                SELECT id FROM outbox_messages
                WHERE status IN ('Pending', 'Processing')
                  AND (available_at IS NULL OR available_at <= statement_timestamp())
                  AND id <> ALL (@excluded::uuid[])
                ORDER BY created_at, id
                LIMIT 1 FOR UPDATE SKIP LOCKED
            )
            UPDATE outbox_messages AS o
            SET status = 'Processing', lease_id = @lease,
                available_at = statement_timestamp() + interval '60 seconds'
            FROM candidate
            WHERE o.id = candidate.id
            RETURNING o.id AS "Id", o.topic AS "Topic", o.message_key AS "MessageKey", o.payload::text AS "Payload",
                      o.payload ->> 'WorkflowId' AS "WorkflowId"
            """;
        return _dbContext.Database.GetDbConnection().QuerySingleOrDefaultAsync<Dispatch>(
            new CommandDefinition(sql, new { lease, excluded = deferred.ToArray() }, cancellationToken: ct));
    }

    private async Task<bool> CompleteAsync(Dispatch claim, Guid lease, Exception? failure, CancellationToken ct)
    {
        await using var tx = await _dbContext.Database.BeginTransactionAsync(ct);
        var rows = await _dbContext.OutboxMessages.FromSqlInterpolated($"""
            SELECT * FROM outbox_messages
            WHERE id = {claim.Id} AND lease_id = {lease} AND status = 'Processing'
              AND available_at > statement_timestamp()
            FOR UPDATE
            """).AsNoTracking().ToListAsync(ct);
        var message = rows.SingleOrDefault();
        if (message is null)
        {
            _logger.LogWarning("The lease for dispatch {MessageId} expired or changed. Ignoring late completion.", claim.Id);
            return false;
        }

        // A caller may have created the event in this context before the atomic SQL claim.
        var local = _dbContext.OutboxMessages.Local.FindEntry(claim.Id);
        if (local is not null)
        {
            local.CurrentValues.SetValues(message);
            local.OriginalValues.SetValues(message);
            message = local.Entity;
        }
        else
        {
            _dbContext.OutboxMessages.Attach(message);
        }

        if (failure is null)
        {
            message.MarkPublished();
        }
        else
        {
            var now = await _dbContext.Database.SqlQueryRaw<DateTime>("SELECT statement_timestamp() AS \"Value\"").SingleAsync(ct);
            message.MarkRetryableFailure(failure.Message, maxAttempts: 5, databaseTime: now);
            if (message.Status == OutboxStatus.Failed)
            {
                _dbContext.DeadLetterMessages.Add(DeadLetterMessage.Create(
                    Guid.TryParse(claim.WorkflowId, out var workflowId) ? workflowId : null,
                    "OutboxProcessor", message.Payload,
                    $"Outbox dispatch exceeded retry threshold: {failure.Message}", failure.StackTrace));
            }
        }

        await _dbContext.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return true;
    }
}
