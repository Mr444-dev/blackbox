using System.Diagnostics;
using System.Text;
using Blackbox.Infrastructure.Services;
using Confluent.Kafka;

namespace Blackbox.Worker;

public sealed class KafkaInboxConsumer : BackgroundService
{
    // The v2 group uses logical domain EventIds rather than broker coordinates for deduplication.
    private const string ConsumerName = InboxMessageProcessor.ConsumerGroup;
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<KafkaInboxConsumer> _logger;
    private readonly string _bootstrapServers;

    public KafkaInboxConsumer(
        IServiceScopeFactory scopeFactory,
        IConfiguration configuration,
        ILogger<KafkaInboxConsumer> logger)
    {
        _scopeFactory = scopeFactory;
        _logger = logger;
        _bootstrapServers = configuration["Kafka:BootstrapServers"]
            ?? throw new InvalidOperationException("Kafka:BootstrapServers must be configured.");
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await Task.Yield();
        var config = new ConsumerConfig
        {
            BootstrapServers = _bootstrapServers,
            GroupId = ConsumerName,
            AutoOffsetReset = AutoOffsetReset.Earliest,
            EnableAutoCommit = false,
            EnableAutoOffsetStore = false
        };

        using var consumer = new ConsumerBuilder<string, string>(config).Build();
        consumer.Subscribe(["blackbox.workflow.events", "blackbox.resource.events"]);
        _logger.LogInformation("Inbox consumer subscribed to workflow and resource event topics.");

        while (!stoppingToken.IsCancellationRequested)
        {
            ConsumeResult<string, string>? record;
            try
            {
                record = consumer.Consume(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }

            if (record is null || record.IsPartitionEOF)
                continue;

            var transportMessageId = $"{record.Topic}:{record.Partition.Value}:{record.Offset.Value}";
            var payload = record.Message.Value ?? string.Empty;
            var messageId = InboxMessageProcessor.ResolveMessageId(payload, transportMessageId);
            try
            {
                using var consume = new Activity("blackbox.kafka.consume")
                    .SetIdFormat(ActivityIdFormat.W3C);
                // Old records and nonstandard publishers may omit the tracing header.
                if (record.Message.Headers is { } headers &&
                    headers.TryGetLastBytes("traceparent", out var raw) && raw is { Length: 55 } &&
                    ActivityContext.TryParse(Encoding.ASCII.GetString(raw), null, out var parent))
                    consume.SetParentId(parent.TraceId, parent.SpanId, parent.TraceFlags);
                consume.Start();
                var started = Stopwatch.GetTimestamp();
                await using var scope = _scopeFactory.CreateAsyncScope();
                var processor = scope.ServiceProvider.GetRequiredService<IInboxMessageProcessor>();
                var result = await processor.ProcessAsync(
                    ConsumerName,
                    transportMessageId,
                    payload,
                    stoppingToken);

                if (result == InboxProcessingResult.Processed)
                {
                    _logger.LogInformation("Processed Kafka event {MessageId} into the workflow event projection.", messageId);
                }
                else if (result == InboxProcessingResult.ReceiptRecorded)
                {
                    _logger.LogInformation(
                        "Recorded Kafka receipt {MessageId}; no EventId was present for workflow projection.",
                        messageId);
                }
                else if (result == InboxProcessingResult.Duplicate)
                {
                    _logger.LogInformation(
                        "Skipping duplicate Kafka delivery for event {MessageId}; committing its offset.",
                        messageId);
                }
                else
                {
                    _logger.LogWarning(
                        "Quarantined Kafka message {MessageId}; committing its offset after durable quarantine.",
                        messageId);
                }

                // Commit only after the projection, duplicate check, or quarantine has committed in PostgreSQL.
                consumer.Commit(record);
                _logger.LogInformation(
                    "BlackboxConsume {TraceId} {SpanId} {ParentId} {MessageId} {ElapsedUs}",
                    consume.TraceId, consume.SpanId, consume.ParentSpanId, messageId,
                    (long)Stopwatch.GetElapsedTime(started).TotalMicroseconds);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                _logger.LogError(ex, "Failed to persist Kafka message {MessageId}; seeking it for redelivery.", messageId);
                consumer.Seek(record.TopicPartitionOffset);
                await Task.Delay(TimeSpan.FromSeconds(2), stoppingToken);
            }
        }
    }
}
