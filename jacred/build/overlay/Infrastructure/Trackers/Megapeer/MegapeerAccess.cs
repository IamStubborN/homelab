using JacRed.Infrastructure.Parsing;
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using JacRed.Infrastructure.Logging;
using Newtonsoft.Json;

namespace JacRed.Infrastructure.Trackers.Megapeer;

internal sealed class MegapeerStop(string reason) : Exception(reason)
{
    internal string Reason { get; } = reason;
    // The server answered, but not with a usable page. Blocks and network errors concern the whole site.
    internal bool IsPageFailure => Reason is "http404" or "http410" or "invalidPage" or "emptyPage"
        || Reason.StartsWith("http5", StringComparison.Ordinal);
    internal bool IsItemFailure => Reason is "http404" or "http410" or "invalidMetadata";
}

// The same IP policy applies to listings and metadata downloads. Check again
// inside the slot so queued work never retries a rejected request.
internal sealed class MegapeerAccess
{
    const string Scope = "megapeer";
    internal static readonly MegapeerAccess Current =
        new("Data/temp/megapeer-resume.json", () => DateTimeOffset.UtcNow);

    readonly SemaphoreSlim slot = new(1, 1);
    readonly Func<DateTimeOffset> now;
    readonly string path;
    long resumeTicks;
    long previous;
    long lastListing;
    int delayIndex;

    internal DateTimeOffset ResumeUtc => new(Interlocked.Read(ref resumeTicks), TimeSpan.Zero);
    internal bool Paused => now() < ResumeUtc;

    internal MegapeerAccess(string path, Func<DateTimeOffset> now)
    {
        this.path = path;
        this.now = now;
        try
        {
            if (File.Exists(path))
                resumeTicks = JsonConvert.DeserializeObject<DateTimeOffset?>(File.ReadAllText(path))?.UtcTicks
                    ?? throw new InvalidDataException();
        }
        catch (Exception ex) { StateError(ex); }
    }

    void StateError(Exception ex)
    {
        Interlocked.Exchange(ref resumeTicks, DateTimeOffset.MaxValue.UtcTicks);
        JacRedLog.Warning(JacRedLogCategories.Trackers,
            $"megapeer: suspended, cooldown unavailable ({ex.GetType().Name})");
    }

    internal bool Skip()
    {
        if (!Paused) return false;
        CrawlMetrics.Current.Record(Scope, "pausedJobs");
        return true;
    }

    // Keep existing FileDB keys, but send network requests over verified HTTPS.
    internal static Uri SecureUri(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.UserInfo.Length != 0 ||
            (uri.Scheme != "https" && uri.Scheme != "http"))
            throw new MegapeerStop("invalidOrigin");
        if (uri.Scheme == "https" || uri.IsLoopback) return uri;
        return new UriBuilder(uri) { Scheme = "https", Port = uri.IsDefaultPort ? -1 : uri.Port }.Uri;
    }

    internal Task<T> GetAsync<T>(string url, bool listing, Func<byte[], T> parse, CancellationToken token) =>
        ReadAsync(async () =>
        {
            var uri = SecureUri(url);
            using var client = new HttpClient(new HttpClientHandler
            {
                AllowAutoRedirect = false,
                UseCookies = false,
                AutomaticDecompression = DecompressionMethods.All,
                Proxy = AppInit.conf.Megapeer.useproxy ? Networking.HttpClient.webProxy() : null
            }) { Timeout = TimeSpan.FromSeconds(15), MaxResponseContentBufferSize = 10_000_000 };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("JacRed/3.21.1");
            using var response = await client.GetAsync(uri, token);
            byte[] data = await response.Content.ReadAsByteArrayAsync(token);
            return Decode((int)response.StatusCode, data, parse);
        }, listing, token);

    // Match the error label, not a number inside a Ray ID, timestamp or script.
    static readonly Regex DenialCode = new(
        @"(?:\berror(?:\s+code)?\b\s*:?\s*(?:</?(?:span|strong|b)\b[^>]*>\s*)*|\bcf-error-code\b[^>]*>\s*)1006\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);

    static readonly Regex Scripts = new(
        @"<script\b.*?(?:</script\s*>|\z)",
        RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);

    static bool IsCloudflareDenial(byte[] body)
    {
        string head = Encoding.ASCII.GetString(body, 0, Math.Min(body.Length, 16384));
        if (head.Trim().Equals("error code: 1006", StringComparison.OrdinalIgnoreCase)) return true;
        head = Scripts.Replace(head, " ");
        return head.Contains("cloudflare", StringComparison.OrdinalIgnoreCase) && DenialCode.IsMatch(head);
    }

    internal static T Decode<T>(int status, byte[] body, Func<byte[], T> parse)
    {
        if (status == 403 && IsCloudflareDenial(body))
            throw new MegapeerStop("cloudflare1006");
        if (status != 200) throw new MegapeerStop($"http{status}");
        // An HTML challenge can replace a listing or an individual .torrent.
        if (body.Length > 0 && body[0] != (byte)'d')
        {
            var head = Encoding.ASCII.GetString(body, 0, Math.Min(body.Length, 16384));
            if (!MegapeerParser.LooksLikeBrowsePage(head) &&
                (Networking.CloudflareClearance.IsChallengeBody(head) ||
                 head.Contains("captcha", StringComparison.OrdinalIgnoreCase)))
                throw new MegapeerStop("challenge");
        }
        return parse(body);
    }

    static async Task WaitSince(long stamp, int milliseconds, CancellationToken token)
    {
        if (stamp == 0) return;
        double remaining;
        while ((remaining = milliseconds - Stopwatch.GetElapsedTime(stamp).TotalMilliseconds) > 0)
            await Task.Delay((int)Math.Ceiling(remaining), token);
    }

    internal async Task<T> ReadAsync<T>(Func<Task<T>> fetch, bool listing, CancellationToken token)
    {
        await slot.WaitAsync(token);
        try
        {
            if (Skip()) throw new MegapeerStop("paused");
            int rpm = Math.Clamp(AppInit.conf.Megapeer.reqMinute, 1, 5);
            await WaitSince(previous, (int)Math.Ceiling(60000d / rpm), token);
            if (listing) await WaitSince(lastListing, delayIndex * 30000, token);
            token.ThrowIfCancellationRequested();
            try { return await fetch(); }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { throw; }
            catch (HttpRequestException ex) when (ex.HttpRequestError == HttpRequestError.SecureConnectionError)
            {
                throw new MegapeerStop("tlsError");
            }
            catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException or IOException)
            {
                throw new MegapeerStop("transportError");
            }
            finally
            {
                previous = Stopwatch.GetTimestamp();
                if (listing)
                {
                    lastListing = previous;
                    delayIndex = delayIndex % 3 + 1;
                }
            }
        }
        catch (MegapeerStop ex) when (!listing && ex.IsItemFailure)
        {
            CrawlMetrics.Current.Record(Scope, ex.Reason);
            throw;
        }
        catch (MegapeerStop ex) when (ex.Reason != "paused")
        {
            int hours = ex.Reason is "cloudflare1006" or "http403" or "http429" or "challenge" ? 72 : 1;
            var until = now().AddHours(hours);
            Interlocked.Exchange(ref resumeTicks, until.UtcTicks);
            try { ParseAllCycleStore.WriteJsonAtomic(path, until); }
            catch (Exception failure) { StateError(failure); }
            CrawlMetrics.Current.Record(Scope, ex.Reason);
            string reason = ex.Reason == "cloudflare1006" ? "HTTP 403 Cloudflare 1006" : ex.Reason;
            ParserLog.Write(Scope, $"Stopped: {reason}, paused until {ResumeUtc:O}");
            throw;
        }
        finally { slot.Release(); }
    }
}
