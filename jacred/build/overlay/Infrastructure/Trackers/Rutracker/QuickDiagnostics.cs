using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using JacRed.Infrastructure.Networking;

namespace JacRed.Infrastructure.Trackers.Rutracker;

internal sealed partial class QuickPage
{
    internal string ListingFailure, PauseReason;
    internal DateTime? RetryUtc;
    internal readonly Dictionary<string, int> Signals = new();
    int transientTopics;

    // These are signatures in returned documents, not origin HTTP status codes.
    static readonly Regex EmptyShell = new(
        @"^\s*<html[^>]*>\s*(?:<head>\s*</head>)?\s*<body[^>]*>\s*</body>\s*</html>\s*$",
        RegexOptions.IgnoreCase | RegexOptions.NonBacktracking | RegexOptions.CultureInvariant);

    // Require two agreeing markers. Only inspect the start of failed documents.
    const RegexOptions HtmlOptions = RegexOptions.IgnoreCase | RegexOptions.NonBacktracking | RegexOptions.CultureInvariant;
    static readonly Regex ErrorTitle = new(
        @"<title\b[^>]*>\s*(?:[^<|]*\|\s*)?(403|429|500|502|503|504|52[0-6])\b[^<]*</title\s*>", HtmlOptions);
    static readonly Regex ErrorHeading = new(
        @"<h1\b[^>]*>\s*(\d{3})\b[^<]*</h1\s*>", HtmlOptions);
    static readonly Regex EdgeError = new(
        @"<[^>]+\sid\s*=\s*['""]cf-error-details['""][^>]*>[\s\S]*?\bError\s+code\s+(\d{3})\b", HtmlOptions);

    internal static string HtmlErrorHint(string html)
    {
        if (string.IsNullOrEmpty(html)) return null;
        string start = html.Length <= 32768 ? html : html[..32768];
        int body = start.IndexOf("<body", StringComparison.OrdinalIgnoreCase);
        if (body < 0 || start.Contains("post_body", StringComparison.OrdinalIgnoreCase)
            || start.Contains("post-body", StringComparison.OrdinalIgnoreCase)
            || start.Contains("torTopic", StringComparison.OrdinalIgnoreCase)) return null;
        var title = ErrorTitle.Match(start);
        if (!title.Success || title.Index + title.Length > body) return null;
        string code = title.Groups[1].Value;
        if (EdgeError.Match(start, body).Groups[1].Value == code ||
            ErrorHeading.Match(start, body).Groups[1].Value == code)
            return "html" + code;
        return null;
    }

    internal static string Classify(string html, string fallback, FetchEvidence evidence)
    {
        if (evidence?.Cause != null) return evidence.Cause;
        if (string.IsNullOrWhiteSpace(html)) return "emptyResponse";
        if (fallback is not ("unexpectedPage" or "invalidListing" or "challenge")) return fallback;
        bool Has(string marker) => html.Contains(marker, StringComparison.OrdinalIgnoreCase);
        if (Has("Too Many Requests") || Has("слишком много запросов")) return "rateLimit";
        if (Has("403 Forbidden") || Has(">Forbidden<") || Has("Access denied") || Has("доступ запрещен")) return "accessDenied";
        if (Has("503 Service") || Has("Service Unavailable") || Has("технические работы")) return "unavailable";
        if (Has("502 Bad Gateway") || Has("504 Gateway Time")) return "serverError";
        if (Has("404 Not Found")) return "notFound";
        if (Has("type=\"password\"") || Has("type='password'")) return "loginForm";
        if (html.Length < 2048 && EmptyShell.IsMatch(html)) return "emptyShell";
        if (evidence?.ChangedPath == true) return "redirect";
        return fallback;
    }

    internal void Failure(bool listing, string html, string fallback, FetchEvidence evidence)
    {
        string reason = Classify(html, fallback, evidence);
        if (listing) ListingFailure = reason;
        else RecordMissing(reason);

        void Count(string key) => Signals[key] = Signals.GetValueOrDefault(key) + 1;
        string size = evidence?.Size ?? (html == null ? "unknown" : FetchEvidence.Bucket(html));
        Count("size_" + size);
        if (evidence?.ChangedPath == true) Count("changedPath");

        // A solver may return the browser's own network error page with HTTP 200.
        // Signals are hints only. Preserve the reason, retry budget and existing backoff.
        string prefix = listing ? "listing_" : "topic_";
        if (HtmlErrorHint(html) is string hint) Count(prefix + hint);
        if (evidence?.BrowserErrorPage == true ||
            (html != null && html.Contains("main-frame-error", StringComparison.OrdinalIgnoreCase)
                && html.Contains("error-code", StringComparison.OrdinalIgnoreCase)))
        {
            bool Error(string code) => html?.Contains(code, StringComparison.OrdinalIgnoreCase) == true;
            Count(prefix + "browserError");
            if (Error("ERR_CERT_") || Error("ERR_SSL_")) Count(prefix + "browserTls");
            else if (Error("ERR_NAME_NOT_RESOLVED") || Error("DNS_PROBE_")) Count(prefix + "browserDns");
            else if (Error("ERR_TIMED_OUT") || Error("ERR_CONNECTION_TIMED_OUT")) Count(prefix + "browserTimeout");
            else if (Error("ERR_CONNECTION_") || Error("ERR_TUNNEL_CONNECTION_FAILED")) Count(prefix + "browserConnection");
        }

        if (reason is "unexpectedPage" or "invalidListing" or "noRows")
        {
            // Fixed, low-cardinality structural groups. Never hash or persist provider content.
            bool Has(string marker) => html.Contains(marker, StringComparison.OrdinalIgnoreCase);
            int shape = (Has("<form") ? 1 : 0) | (Has("<script") ? 2 : 0)
                      | (Has("<table") ? 4 : 0) | (Has("<a ") ? 8 : 0);
            Count(prefix + "shape" + shape.ToString("X"));
            if (Has("torTopic") || Has("tt-")) Count(prefix + "rowMarker");
            if (Has("post_body") || Has("post-body")) Count(prefix + "postMarker");
            if (Has("такой темы не существует") || Has("тема удалена") || Has("topic does not exist"))
                Count(prefix + "removedHint");
            if (Has("тема закрыта") || Has("topic is locked")) Count(prefix + "lockedHint");
            if (Has("maintenance") || Has("профилактические работы")) Count(prefix + "maintenanceHint");
            if (Has("captcha")) Count(prefix + "captchaHint");
        }

        if (evidence?.RetryUtc > DateTime.UtcNow) RetryUtc = evidence.RetryUtc;
        if (reason is "rateLimit" or "accessDenied" or "challenge" || RetryUtc.HasValue)
            PauseReason = reason;
        else if (!listing)
        {
            bool transient = reason is "emptyResponse" or "emptyBody" or "emptyShell"
                or "unavailable" or "serverError" or "unexpectedPage" or "loginForm" or "redirect";
            transientTopics = transient ? transientTopics + 1 : 0;
            if (transientTopics >= 3) PauseReason = "topicFailures";
        }
    }

    internal void TopicSucceeded() => transientTopics = 0;
}
