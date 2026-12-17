using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;

namespace Blackbox.Api;

internal static class FulfillmentIdentity
{
    private static bool ValidText(string? value, int limit) =>
        !string.IsNullOrWhiteSpace(value) && value.Length <= limit && !value.Contains('\0');

    internal static bool Valid(RunSagaRequest request) =>
        ValidText(request.CorrelationId, 128) && ValidText(request.ResourceId, 64) &&
        ValidText(request.DestinationAddress, 1024) && request.Quantity > 0 && request.Amount > 0;

    internal static string Payload(RunSagaRequest request)
    {
        // The workflow payload is also carried by the creation event. Avoid
        // propagating the destination in clear text. This digest identifies
        // retries only and must be treated as potentially identifying data.
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new
        {
            sku = request.ResourceId,
            quantity = request.Quantity,
            amount = request.Amount.ToString("G29", CultureInfo.InvariantCulture),
            destination = request.DestinationAddress,
            simulatePaymentFailure = request.SimulatePaymentFailure
        });
        return JsonSerializer.Serialize(new
        {
            saga = "fulfillment",
            version = 1,
            fingerprint = Convert.ToHexString(SHA256.HashData(bytes))
        });
    }
}
