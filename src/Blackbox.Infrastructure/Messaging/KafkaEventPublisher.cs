using System.Diagnostics;
using System.Text;
using Confluent.Kafka;
using Microsoft.Extensions.Logging;

namespace Blackbox.Infrastructure.Messaging;

public interface IEventPublisher
{
    Task PublishAsync(string topic, string messageKey, string payload, CancellationToken cancellationToken = default);
}

public class KafkaEventPublisher : IEventPublisher
{
    private readonly IProducer<string, string> _producer;
    private readonly ILogger<KafkaEventPublisher> _logger;

    public KafkaEventPublisher(ILogger<KafkaEventPublisher> logger, IProducer<string, string> producer)
    {
        _logger = logger;
        _producer = producer;
    }

    public async Task PublishAsync(string topic, string messageKey, string payload, CancellationToken cancellationToken = default)
    {
        // The asynchronous Outbox starts a separate trace. The envelope's EventId
        // correlates this operation to the originating workflow.
        using var publish = new Activity("blackbox.kafka.publish")
            .SetIdFormat(ActivityIdFormat.W3C).Start();
        publish.SetTag("messaging.destination.name", topic);
        var message = new Message<string, string>
        {
            Headers = new Headers { { "traceparent", Encoding.ASCII.GetBytes(publish.Id!) } },
            Key = messageKey,
            Value = payload,
            Timestamp = new Timestamp(DateTime.UtcNow)
        };

        var started = Stopwatch.GetTimestamp();
        var deliveryResult = await _producer.ProduceAsync(topic, message, cancellationToken);
        _logger.LogInformation(
            "BlackboxPublish {TraceId} {SpanId} {Topic} {Partition} {Offset} {ElapsedUs}",
            publish.TraceId, publish.SpanId, topic, deliveryResult.Partition.Value,
            deliveryResult.Offset.Value, (long)Stopwatch.GetElapsedTime(started).TotalMicroseconds);
        _logger.LogInformation("Delivered message to {Topic} [Partition: {Partition}, Offset: {Offset}].",
            deliveryResult.Topic, deliveryResult.Partition.Value, deliveryResult.Offset.Value);
    }
}
