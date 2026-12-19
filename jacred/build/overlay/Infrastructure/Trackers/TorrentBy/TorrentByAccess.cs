using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using JacRed.Infrastructure.Logging;
using Newtonsoft.Json;

namespace JacRed.Infrastructure.Trackers.TorrentBy;

internal sealed class TorrentByStop(string reason) : Exception(reason)
{
    internal string Reason { get; } = reason;
    // The server answered, but not with a usable page. Blocks and network errors concern the whole site.
    internal bool IsPageFailure => Reason is "http404" or "http410" or "invalidPage" or "noReleases"
        || Reason.StartsWith("http5", StringComparison.Ordinal);

    internal static TorrentByStop InvalidListing(string reason)
    {
        CrawlMetrics.Current.Record("torrentby", reason);
        return new TorrentByStop(reason);
    }
}

// All four endpoints share one queue. A concurrent caller must check the
// deadline after acquiring the slot, including after a blocked response.
internal sealed class TorrentByAccess
{
    const string Scope = "torrentby";
    internal static TorrentByAccess Current { get; } =
        new("Data/temp/torrentby-resume.json", () => DateTimeOffset.UtcNow);

    readonly SemaphoreSlim slot = new(1, 1);
    readonly Func<DateTimeOffset> utcNow;
    readonly string path;
    long resumeTicks;
    long previous;

    internal DateTimeOffset ResumeUtc => new(Interlocked.Read(ref resumeTicks), TimeSpan.Zero);
    internal bool Paused => utcNow() < ResumeUtc;

    internal TorrentByAccess(string path, Func<DateTimeOffset> utcNow)
    {
        this.path = path;
        this.utcNow = utcNow;
        try
        {
            if (!File.Exists(path))
                Pause(72);
            else
                resumeTicks = JsonConvert.DeserializeObject<DateTimeOffset?>(File.ReadAllText(path))?.UtcTicks
                    ?? throw new InvalidDataException();
        }
        catch (Exception ex) { StateError(ex); }
    }

    void StateError(Exception ex)
    {
        Interlocked.Exchange(ref resumeTicks, DateTimeOffset.MaxValue.UtcTicks);
        JacRedLog.Warning(JacRedLogCategories.Trackers,
            $"torrentby: suspended, cooldown state unavailable ({ex.GetType().Name})");
    }

    void Pause(int hours)
    {
        var until = utcNow().AddHours(hours);
        Interlocked.Exchange(ref resumeTicks, until.UtcTicks);
        try { ParseAllCycleStore.WriteJsonAtomic(path, until); }
        catch (Exception ex) { StateError(ex); }
    }

    internal static int IntervalMs(int perMinute) =>
        (int)Math.Ceiling(60000d / (perMinute <= 0 ? 8 : Math.Min(8, perMinute)));

    internal bool Skip()
    {
        if (!Paused) return false;
        CrawlMetrics.Current.Record(Scope, "pausedJobs");
        return true;
    }

    internal Task<string> GetAsync(string url, CancellationToken token)
    {
        var settings = AppInit.conf.TorrentBy;
        return ReadAsync(async () =>
        {
            var uri = new Uri(url);
            if (uri.Scheme != "https" && !(uri.Scheme == "http" && uri.IsLoopback))
                throw new TorrentByStop("invalidOrigin");
            using var client = new HttpClient(new HttpClientHandler
            {
                AllowAutoRedirect = false,
                UseCookies = false,
                AutomaticDecompression = DecompressionMethods.All,
                Proxy = settings.useproxy ? Networking.HttpClient.webProxy() : null
            }) { Timeout = TimeSpan.FromSeconds(15), MaxResponseContentBufferSize = 10_000_000 };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("JacRed/3.21.1");
            using var response = await client.GetAsync(uri, token);
            if (response.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.TooManyRequests)
                throw new TorrentByStop("denied");
            if (!response.IsSuccessStatusCode) throw new TorrentByStop($"http{(int)response.StatusCode}");
            return await response.Content.ReadAsStringAsync(token);
        }, settings.reqMinute, token);
    }

    internal async Task<string> ReadAsync(Func<Task<string>> fetch, int perMinute, CancellationToken token)
    {
        await slot.WaitAsync(token);
        try
        {
            if (Skip()) throw new TorrentByStop("paused");
            while (previous != 0)
            {
                var elapsed = Stopwatch.GetElapsedTime(previous);
                int interval = IntervalMs(perMinute);
                if (elapsed.TotalMilliseconds >= interval) break;
                await Task.Delay(interval - (int)elapsed.TotalMilliseconds, token);
            }
            token.ThrowIfCancellationRequested();
            string html;
            try { html = await fetch(); }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { throw; }
            catch (HttpRequestException ex) when (ex.HttpRequestError == HttpRequestError.SecureConnectionError)
            {
                // A TLS handshake failure is not an HTTP response or proof of a challenge.
                throw new TorrentByStop("tlsError");
            }
            catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException or IOException)
            {
                throw new TorrentByStop("transportError");
            }
            finally { previous = Stopwatch.GetTimestamp(); }

            if (html != null && html.Contains("<form", StringComparison.OrdinalIgnoreCase) &&
                (html.Contains("captcha", StringComparison.OrdinalIgnoreCase) ||
                 html.Contains("проверочный код", StringComparison.OrdinalIgnoreCase)))
                throw new TorrentByStop("captcha");
            if (!TorrentByParser.IsListingPage(html)) throw new TorrentByStop("invalidPage");
            return html;
        }
        catch (TorrentByStop ex) when (ex.Reason != "paused")
        {
            Pause(ex.Reason is "captcha" or "denied" ? 72 : 1);
            CrawlMetrics.Current.Record(Scope, ex.Reason);
            JacRedLog.Warning(JacRedLogCategories.Trackers,
                $"torrentby: {ex.Reason}, paused until {ResumeUtc:O}");
            throw;
        }
        finally { slot.Release(); }
    }
}
