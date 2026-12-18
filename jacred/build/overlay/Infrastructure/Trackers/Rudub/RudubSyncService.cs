using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using JacRed.Infrastructure.Networking;
using JacRed.Infrastructure.Parsing;
using JacRed.Infrastructure.Persistence;

namespace JacRed.Infrastructure.Trackers.Rudub;

// Public catalogue only. Never forward legacy account credentials to the new site.
public class RudubSyncService
{
    const string Name = RudubParser.TrackerName;
    public const int MaxLimitPages = 100;
    static readonly TrackerParseLock ParseLock = new();

    internal static void ResolvePageRange(int from, int to, int limit, out int start, out int end)
    {
        start = Math.Max(0, from);
        end = to >= 0 ? to : start;
        if (from == 0 && to == 0 && limit > 0) end = Math.Min(limit, MaxLimitPages) - 1;
        if (start > end) (start, end) = (end, start);
    }

    public Task<string> ParseAsync(int parseFrom = 0, int parseTo = 0, int limit_page = 0)
    {
        ResolvePageRange(parseFrom, parseTo, limit_page, out int start, out int end);
        if (end >= MaxLimitPages) return Task.FromResult("error invalid range");
        return TrackerSyncHelpers.RunParseAsync(Name, ParseLock, checkDisabled: true, () => Import(start, end));
    }

    static async Task<string> Import(int start, int end)
    {
        var settings = AppInit.conf.Rudub;
        string host = settings?.rqHost()?.TrimEnd('/');
        if (!Uri.TryCreate(host, UriKind.Absolute, out var uri)
            || !(uri.Scheme == "https" || (uri.Scheme == "http" && uri.IsLoopback))
            || uri.UserInfo.Length != 0 || uri.AbsolutePath != "/" || uri.Query.Length != 0 || uri.Fragment.Length != 0)
            return "config missing";

        using var client = new System.Net.Http.HttpClient(new System.Net.Http.HttpClientHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            AutomaticDecompression = System.Net.DecompressionMethods.All,
            Proxy = settings.useproxy ? HttpClient.webProxy() : null
        }) { MaxResponseContentBufferSize = 4_000_000, Timeout = TimeSpan.FromSeconds(25) };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("JacRed/3.21.1");

        int cards = 0, parsed = 0, changed = 0, failed = 0, requests = 0;
        var seen = new HashSet<int>();
        using var budget = new CancellationTokenSource(TimeSpan.FromMinutes(27));
        var ct = budget.Token;
        async Task Pace()
        {
            ct.ThrowIfCancellationRequested();
            if (requests++ > 0)
                await Task.Delay(settings.reqMinute > 0 ? (int)Math.Ceiling(60000d / settings.reqMinute) : settings.parseDelay, ct);
        }

        async Task<string> Get(string path)
        {
            await Pace();
            return await client.GetStringAsync(host + path, ct);
        }

        try
        {
            for (int page = start; page <= end; page++)
            {
                string listing = await Get(page == 0 ? "/latest/" : $"/lastnews/page/{page + 1}/");
                foreach (var (id, day) in RudubCatalog.Listing(listing))
                {
                    if (!seen.Add(id)) continue;
                    cards++;
                    try
                    {
                        var rows = RudubCatalog.Releases(host, id, day, await Get($"/article/{id}"));
                        foreach (var row in rows)
                        {
                            await Pace();
                            using var request = new System.Net.Http.HttpRequestMessage(System.Net.Http.HttpMethod.Get, row.downloadUri);
                            request.Headers.Referrer = new Uri($"{host}/article/{id}");
                            using var response = await client.SendAsync(request, ct);
                            response.EnsureSuccessStatusCode();
                            byte[] bytes = await response.Content.ReadAsByteArrayAsync(ct);
                            if (!RudubParser.IsValidBencodedTorrent(bytes)) throw new InvalidDataException();
                            row.magnet = BencodeTo.MagnetNoTrackers(bytes);
                            row.sizeName = BencodeTo.SizeName(bytes);
                            if (string.IsNullOrEmpty(row.magnet) || string.IsNullOrEmpty(row.sizeName))
                                throw new InvalidDataException();

                            await FileDB.AddOrUpdate(new[] { row }, (t, db) =>
                            {
                                if (db.TryGetValue(t.url, out var previous) && previous.magnet == t.magnet
                                    && previous.title == t.title && previous.sizeName == t.sizeName)
                                    return Task.FromResult(false);
                                changed++;
                                return Task.FromResult(true);
                            });
                            parsed++;
                        }
                    }
                    catch (Exception ex) when (!ct.IsCancellationRequested)
                    {
                        failed++;
                        ParserLog.Write(Name, $"Season unavailable ({ex.GetType().Name})");
                        if (failed >= 3) throw;
                    }
                }
            }
        }
        catch (Exception ex)
        {
            ParserLog.Write(Name, $"Import interrupted ({ex.GetType().Name})");
            return "error import interrupted";
        }

        ParserLog.Write(Name, $"cards={cards} parsed={parsed} changed={changed} failed={failed}");
        return failed > 0 || parsed == 0 ? "error incomplete catalogue" : $"ok parsed={parsed} changed={changed}";
    }
}
