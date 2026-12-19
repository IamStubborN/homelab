using System;
using System.Net.Http.Headers;
using System.Threading;
using Newtonsoft.Json.Linq;

namespace JacRed.Infrastructure.Networking;

// The incremental tracker opts in for one request. Never retain HTML, URLs or header values.
internal sealed class FetchEvidence : IDisposable
{
    static readonly AsyncLocal<FetchEvidence> slot = new();
    readonly FetchEvidence previous = slot.Value;
    internal static FetchEvidence Current => slot.Value;
    internal FetchEvidence() => slot.Value = this;
    public void Dispose() => slot.Value = previous;

    internal string Cause;
    internal string Size;
    internal bool ChangedPath;
    internal bool BrowserErrorPage;
    internal DateTime? RetryUtc;

    internal void Observe(int status, string html, string requested, string final, string retryAfter = null)
    {
        Cause = status switch
        {
            429 => "rateLimit", 401 or 403 => "accessDenied",
            404 or 410 => "notFound", 503 => "unavailable",
            >= 500 => "serverError", >= 400 => "clientError",
            >= 300 => "redirect", _ => null
        };
        Size = html == null ? null : Bucket(html);
        ChangedPath = Uri.TryCreate(requested, UriKind.Absolute, out var from)
            && Uri.TryCreate(final, UriKind.Absolute, out var to)
            && (from.Host != to.Host || from.AbsolutePath != to.AbsolutePath);
        BrowserErrorPage = final?.StartsWith("chrome-error://chromewebdata/", StringComparison.OrdinalIgnoreCase) == true;
        RetryUtc = null;
        if (RetryConditionHeaderValue.TryParse(retryAfter, out var retry))
            RetryUtc = retry.Date?.UtcDateTime ?? DateTime.UtcNow.Add(retry.Delta.Value);
    }

    internal void Solver(string url, JObject solution, int status, string html)
    {
        var headers = solution?["headers"] as JObject;
        Observe(status, html, url, solution?["url"]?.ToString(),
            headers?.GetValue("Retry-After", StringComparison.OrdinalIgnoreCase)?.ToString());
        if (status != 200) return;
        if (string.IsNullOrWhiteSpace(html)) Cause = "emptyBody";
        else if (CloudflareClearance.IsChallengeBody(html)) Cause = "challenge";
        else if (html.Length < 2000 && html.Contains("503 Service Temporarily Unavailable", StringComparison.OrdinalIgnoreCase))
            Cause = "unavailable";
    }

    internal static string Bucket(string html) => html.Length switch
    {
        0 => "empty", < 2048 => "small", < 32768 => "medium", _ => "large"
    };
}
