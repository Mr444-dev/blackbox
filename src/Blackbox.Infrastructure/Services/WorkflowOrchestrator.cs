using System.Text.Json;
using Blackbox.Core.Domain;
using Blackbox.Core.Domain.Events;
using Blackbox.Core.Outbox;
using Blackbox.Core.Observability;
using Blackbox.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace Blackbox.Infrastructure.Services;

public interface IWorkflowOrchestrator
{
    Task<WorkflowInstance> StartWorkflowAsync(string correlationId, string payloadJson, CancellationToken ct = default);
    Task<ResourceReservation> ReserveResourceAsync(Guid workflowId, string resourceId, int quantity, CancellationToken ct = default);
    Task<WorkflowInstance> CompleteWorkflowAsync(Guid workflowId, CancellationToken ct = default);
    Task<WorkflowInstance> FailWorkflowAsync(Guid workflowId, string reason, CancellationToken ct = default);
}

public class WorkflowOrchestrator : IWorkflowOrchestrator
{
    private readonly BlackboxDbContext _dbContext;
    private readonly IResourceRepository _resourceRepository;
    private readonly ILogger<WorkflowOrchestrator> _logger;

    public WorkflowOrchestrator(
        BlackboxDbContext dbContext,
        IResourceRepository resourceRepository,
        ILogger<WorkflowOrchestrator> logger)
    {
        _dbContext = dbContext;
        _resourceRepository = resourceRepository;
        _logger = logger;
    }

    public async Task<WorkflowInstance> StartWorkflowAsync(string correlationId, string payloadJson, CancellationToken ct = default)
    {
        // 1. Idempotency Check: if this correlation ID was already processed, return existing workflow
        var existing = await _dbContext.Workflows
            .AsNoTracking()
            .FirstOrDefaultAsync(w => w.CorrelationId == correlationId, ct);

        if (existing != null)
        {
            EnsureIdempotencyPayloadMatches(existing, payloadJson);
            _logger.LogInformation("Idempotent hit: Workflow with correlationId {CorrelationId} already exists (Status: {Status}).", 
                correlationId, existing.Status);
            return existing;
        }

        // 2. Begin atomic transaction (Workflow creation + Outbox message)
        await using var transaction = await _dbContext.Database.BeginTransactionAsync(ct);
        try
        {
            var workflow = WorkflowInstance.Create(correlationId, payloadJson);
            await _dbContext.Workflows.AddAsync(workflow, ct);

            StageWorkflowEvents(workflow);
            await _dbContext.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);

            BlackboxObservability.WorkflowsCreatedCounter.Add(1);
            _logger.LogInformation("Workflow {WorkflowId} successfully created with correlationId {CorrelationId}.", 
                workflow.Id, correlationId);
            return workflow;
        }
        catch (DbUpdateException ex) when (
            ex.InnerException is PostgresException
            {
                SqlState: PostgresErrorCodes.UniqueViolation
            })
        {
            // Another request won the race after our initial idempotency read.
            await transaction.RollbackAsync(CancellationToken.None);
            _dbContext.ChangeTracker.Clear();
            var winner = await _dbContext.Workflows
                .AsNoTracking()
                .FirstOrDefaultAsync(w => w.CorrelationId == correlationId, ct);
            if (winner is not null)
            {
                EnsureIdempotencyPayloadMatches(winner, payloadJson);
                _logger.LogInformation("Concurrent idempotent request resolved to workflow {WorkflowId} for {CorrelationId}.", winner.Id, correlationId);
                return winner;
            }

            throw;
        }
        catch (Exception ex)
        {
            await transaction.RollbackAsync(CancellationToken.None);
            _dbContext.ChangeTracker.Clear();
            _logger.LogError(ex, "Transaction rolled back during workflow start for correlationId {CorrelationId}.", correlationId);
            throw;
        }
    }

    private static void EnsureIdempotencyPayloadMatches(WorkflowInstance workflow, string payloadJson)
    {
        if (!WorkflowPayloadComparer.AreEquivalent(workflow.PayloadJson, payloadJson))
        {
            throw new WorkflowInvariantException(
                "IdempotencyKeyPayloadMismatch",
                "The idempotency key has already been used with a different payload.");
        }
    }

    public async Task<ResourceReservation> ReserveResourceAsync(Guid workflowId, string resourceId, int quantity, CancellationToken ct = default)
    {
        await using var transaction = await _dbContext.Database.BeginTransactionAsync(ct);
        try
        {
            var workflow = await LockWorkflowAsync(workflowId, ct);

            // 1. Advance workflow state machine to Validated if needed, then Reserved
            if (workflow.Status == WorkflowStatus.Created)
            {
                workflow.Validate();
            }

            workflow.Reserve();

            // Acquire inventory only after the workflow lock and transition check.
            var resource = await _resourceRepository.GetByIdForUpdateAsync(resourceId, ct);
            if (resource == null)
                throw new InvalidOperationException($"Resource '{resourceId}' does not exist in inventory.");

            // 3. Apply business capacity invariant
            var reservation = resource.Reserve(workflowId, quantity);

            // 4. Persist resource updates & reservation
            await _resourceRepository.UpdateAsync(resource, ct);
            await _resourceRepository.AddReservationAsync(reservation, ct);

            StageWorkflowEvents(workflow);
            var outboxMsg = OutboxMessage.Create(
                topic: "blackbox.resource.events",
                messageKey: resourceId,
                eventType: "ResourceReserved.v1",
                payload: JsonSerializer.Serialize(new ResourceReservedEvent(workflowId, resourceId, quantity))
            );
            await _dbContext.OutboxMessages.AddAsync(outboxMsg, ct);

            await _dbContext.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);

            _logger.LogInformation("Reserved {Quantity} units of {ResourceId} for workflow {WorkflowId}.", 
                quantity, resourceId, workflowId);
            return reservation;
        }
        catch (Exception ex)
        {
            await transaction.RollbackAsync(CancellationToken.None);
            _dbContext.ChangeTracker.Clear();
            _logger.LogWarning(ex, "Reservation failed for workflow {WorkflowId} and resource {ResourceId}.", workflowId, resourceId);
            throw;
        }
    }

    public async Task<WorkflowInstance> CompleteWorkflowAsync(Guid workflowId, CancellationToken ct = default)
    {
        await using var transaction = await _dbContext.Database.BeginTransactionAsync(ct);
        try
        {
            var workflow = await LockWorkflowAsync(workflowId, ct);

            if (workflow.Status == WorkflowStatus.Reserved)
            {
                workflow.StartProcessing();
            }

            workflow.Complete();
            await SettleReservationsAsync(workflowId, ReservationStatus.Consumed, ct);

            StageWorkflowEvents(workflow);
            await _dbContext.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);

            return workflow;
        }
        catch (Exception ex)
        {
            await transaction.RollbackAsync(CancellationToken.None);
            _dbContext.ChangeTracker.Clear();
            _logger.LogError(ex, "Transaction rolled back during workflow completion for workflow {WorkflowId}.", workflowId);
            throw;
        }
    }

    public async Task<WorkflowInstance> FailWorkflowAsync(Guid workflowId, string reason, CancellationToken ct = default)
    {
        await using var transaction = await _dbContext.Database.BeginTransactionAsync(ct);
        try
        {
            var workflow = await LockWorkflowAsync(workflowId, ct);

            workflow.Fail(reason);
            await SettleReservationsAsync(workflowId, ReservationStatus.Released, ct);

            StageWorkflowEvents(workflow);
            await _dbContext.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);

            return workflow;
        }
        catch (Exception ex)
        {
            await transaction.RollbackAsync(CancellationToken.None);
            _dbContext.ChangeTracker.Clear();
            _logger.LogError(ex, "Transaction rolled back during workflow failure for workflow {WorkflowId}.", workflowId);
            throw;
        }
    }

    // Every state transition takes the workflow lock first. An inventory lock
    // alone cannot serialize two requests for different SKUs on the same order.
    private async Task<WorkflowInstance> LockWorkflowAsync(Guid id, CancellationToken ct)
    {
        if (!_dbContext.Database.IsRelational())
            return await _dbContext.Workflows.SingleOrDefaultAsync(w => w.Id == id, ct)
                ?? throw new WorkflowNotFoundException(id);

        // A saga can reuse this context across steps. A tracking query would
        // return the previous step's entity even after waiting on another writer.
        var current = await _dbContext.Workflows
            .FromSqlInterpolated($"SELECT * FROM workflows WHERE id = {id} FOR UPDATE")
            .AsNoTracking()
            .SingleOrDefaultAsync(ct) ?? throw new WorkflowNotFoundException(id);

        var tracked = _dbContext.Workflows.Local.FindEntry(id);
        if (tracked is not null)
        {
            if (tracked.State != EntityState.Unchanged)
                throw new InvalidOperationException("Cannot replace a workflow with unsaved changes.");
            tracked.State = EntityState.Detached;
        }
        _dbContext.Workflows.Attach(current);
        return current;
    }

    // The caller holds the workflow lock. Use a consistent SKU order even
    // for legacy orders that accumulated multiple active reservations.
    private async Task SettleReservationsAsync(Guid id, ReservationStatus outcome, CancellationToken ct)
    {
        var reservations = await _dbContext.ResourceReservations
            .Where(r => r.WorkflowId == id && r.Status == ReservationStatus.Active)
            .OrderBy(r => r.ResourceId)
            .ToListAsync(ct);
        if (outcome == ReservationStatus.Consumed && reservations.Count == 0)
            throw new WorkflowInvariantException("MissingReservation", "Completion requires active inventory.");

        foreach (var reservation in reservations)
        {
            var resource = await _resourceRepository.GetByIdForUpdateAsync(reservation.ResourceId, ct);
            if (resource is null || resource.AllocatedQuantity < reservation.Quantity)
                throw new WorkflowInvariantException("InventoryMismatch", "Reservation exceeds allocated inventory.");

            if (outcome == ReservationStatus.Consumed)
                resource.ConsumeReservation(reservation);
            else
                resource.ReleaseReservation(reservation);

            await _resourceRepository.UpdateAsync(resource, ct);
        }
    }

    private void StageWorkflowEvents(WorkflowInstance workflow)
    {
        foreach (var domainEvent in workflow.DomainEvents)
        {
            _dbContext.OutboxMessages.Add(OutboxMessage.Create(
                "blackbox.workflow.events", workflow.Id.ToString(), domainEvent.EventType,
                JsonSerializer.Serialize(domainEvent, domainEvent.GetType())));
        }
        workflow.ClearDomainEvents();
    }
}

public sealed class WorkflowNotFoundException(Guid id)
    : InvalidOperationException($"Workflow {id} does not exist.");
