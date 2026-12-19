using System.Net;
using System.Reflection;
using System.Text;
using JacRed.Infrastructure.Networking;
using JacRed.Infrastructure.Trackers;
using JacRed.Infrastructure.Trackers.Megapeer;
using JacRed.Infrastructure.Trackers.Rutracker;
using JacRed.Infrastructure.Trackers.TorrentBy;
using JacRed.Models.Details;
using JacRed.Models.tParse;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Xunit;

namespace JacRed.Tests.Trackers;

[CollectionDefinition("crawl-failures", DisableParallelization = true)]
public sealed class CrawlFailureCollection;

/// <summary>One page or session that always fails must not hold back the rest of a crawl.</summary>
[Collection("crawl-failures")]
public sealed class CrawlFailureTests : IDisposable
{
    readonly string file = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
    DateTime now = new(2026, 1, 1, 0, 20, 0, DateTimeKind.Utc);
    public void Dispose() => File.Delete(file);

    static TorrentDetails Row(int id) => new() { url = "https://example.test/forum/viewtopic.php?t=" + id };
    QuickState Read() => JsonConvert.DeserializeObject<QuickState>(File.ReadAllText(file));

    async Task RunHourly(int hours, string[] ids, Func<string, QuickPage, bool> read)
    {
        for (int h = 0; h < hours; h++, now = now.AddHours(1))
        {
            var quick = new RutrackerQuick(file, ids, new TrackerParseLock(), (id, page, _) => Task.FromResult(read(id, page)), () => now);
            quick.Start(now, now.Hour != 0, default);
            await quick.Worker;
        }
    }

    [Fact]
    public async Task ForumThatAlwaysBreaksTheBrowserDoesNotFreezeTheOthers()
    {
        var calls = new Dictionary<string, int>();
        await RunHourly(24 * 7, ["1", "2", "3", "4"], (id, page) =>
        {
            calls[id] = calls.GetValueOrDefault(id) + 1;
            if (id == "1") throw new SolverDependencyUnavailableException("timeout");
            page.Rows = page.Cached = 1;
            return true;
        });
        foreach (var id in new[] { "2", "3", "4" }) Assert.True(calls[id] >= 4, $"forum {id}: {calls[id]}");
        Assert.True(Read().Day > new DateTime(2026, 1, 4));
    }

    [Fact]
    public async Task TopicThatAlwaysBreaksTheBrowserIsTriedAfterTheOthersAndThenGivenUp()
    {
        var calls = new Dictionary<string, int>();
        var finished = new HashSet<string>();
        await RunHourly(24 * 7, ["1", "2", "3"], (id, page) =>
        {
            calls[id] = calls.GetValueOrDefault(id) + 1;
            foreach (var row in page.SelectTopics([Row(int.Parse(id + "1")), Row(int.Parse(id + "2")), Row(int.Parse(id + "3"))]))
            {
                if (row.url.EndsWith("=11")) { page.Finish(row, false); throw new SolverDependencyUnavailableException("timeout"); }
                page.Cached++;
                page.Finish(row, true);
                finished.Add(row.url);
            }
            return true;
        });
        Assert.Contains(Row(12).url, finished);
        Assert.Contains(Row(13).url, finished);
        Assert.True(calls["2"] >= 4 && calls["3"] >= 4);
        Assert.True(Read().Day > new DateTime(2026, 1, 4));
    }

    [Fact]
    public async Task DeadTopicsNextToCachedRowsDoNotPauseTheTracker()
    {
        string[] ids = ["1", "2", "3", "4", "5"];
        await RunHourly(1, ids, (_, page) =>
        {
            page.Rows = 50; page.Cached = 49; page.Requests = 1;
            page.RecordMissing("noMagnet");
            return true;
        });
        Assert.Null(Read().PauseReason);
        Assert.Equal(5, Read().Attempts.Count);
        File.Delete(file);
        now = now.Date;
        await RunHourly(1, ids, (_, page) =>
        {
            page.Rows = 50; page.Cached = 49; page.Requests = 1;
            page.RecordMissing("emptyResponse");
            return true;
        });
        Assert.Equal("forumFailures", Read().PauseReason);
    }

    [Fact]
    public void OnlyARefusalBySiteStopsOtherRutrackerJobs()
    {
        var quick = new RutrackerQuick(file, ["1"], new TrackerParseLock(), (_, _, _) => Task.FromResult(true), () => now);
        Assert.False(quick.AccessPaused);
        foreach (var (reason, paused) in new[] { ("rateLimit", true), ("accessDenied", true), ("challenge", true), ("dependency", false), ("forumFailures", false) })
        {
            var state = new QuickState { Day = now.Date };
            state.Pause(reason, now);
            File.WriteAllText(file, JsonConvert.SerializeObject(state));
            Assert.Equal(paused, quick.AccessPaused);
        }
        var old = new QuickState { Day = now.Date };
        old.Pause("rateLimit", now.AddDays(-1));
        File.WriteAllText(file, JsonConvert.SerializeObject(old));
        Assert.False(quick.AccessPaused);
    }

    [Theory]
    [InlineData("")]
    [InlineData("{}")]
    [InlineData("{\"Attempts\":null}")]
    [InlineData("{")]
    public void DamagedCheckpointDoesNotBreakOtherRutrackerJobs(string text)
    {
        File.WriteAllText(file, text);
        var quick = new RutrackerQuick(file, ["1"], new TrackerParseLock(), (_, _, _) => Task.FromResult(true), () => now);
        Assert.False(quick.AccessPaused);
    }

    [Fact]
    public async Task RutrackerJobsAnswerPausedWhileTheSiteRefusesUs()
    {
        const string path = "Data/temp/rutracker-quick.json";
        var state = new QuickState { Day = DateTime.UtcNow.Date };
        state.Pause("rateLimit", DateTime.UtcNow);
        Directory.CreateDirectory("Data/temp");
        Assert.False(File.Exists(path));
        File.WriteAllText(path, JsonConvert.SerializeObject(state));
        try
        {
            var service = new RutrackerSyncService(null);
            Assert.Equal("paused", await service.ParseAllTaskAsync());
            Assert.Equal("paused", await service.UpdateTasksParseAsync());
        }
        finally { File.Delete(path); }
    }

    static void ResetAdmission()
    {
        var admission = typeof(CloudflareClearance).GetField("_crawlAdmission", BindingFlags.Static | BindingFlags.NonPublic)!.GetValue(null)!;
        admission.GetType().GetField("retryAfter", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(admission, DateTime.MinValue);
    }

    [Fact]
    public async Task RutrackerFullScanPassesAForumThatBreaksTheBrowser()
    {
        var requested = new List<string>();
        var (listener, url) = Serve(context =>
        {
            var body = JObject.Parse(new StreamReader(context.Request.InputStream).ReadToEnd());
            if ((string)body["cmd"] != "request.get") return (200, "{\"status\":\"ok\"}");
            string forum = ((string)body["url"]).Split("f=")[1];
            requested.Add(forum);
            return forum == "1" ? (500, "{\"status\":\"error\",\"message\":\"Error: tab crashed\"}")
                : (200, "{\"status\":\"ok\",\"solution\":{\"status\":200,\"response\":\"<html>page</html>\"}}");
        });
        var solver = AppInit.conf.flaresolverr;
        var site = AppInit.conf.Rutracker;
        var map = typeof(RutrackerSyncService).GetField("taskParse", BindingFlags.Static | BindingFlags.NonPublic)!;
        var saved = (solver.enable, solver.url, solver.crawlUrl, fetch: AppInit.conf.cffetch.enable, site.host, site.alias, site.reqMinute,
            map: map.GetValue(null), delay: TrackerSyncHelpers.BrowserRetryDelay);
        try
        {
            (solver.enable, solver.url, solver.crawlUrl, AppInit.conf.cffetch.enable) = (true, url + "/v1", "", false);
            (site.host, site.alias, site.reqMinute) = ("http://rt.example.test", null, 6000);
            TrackerSyncHelpers.BrowserRetryDelay = _ => TimeSpan.Zero;
            CloudflareClearance.MarkGuarded("rt.example.test");
            var bad = new TaskParse(0);
            map.SetValue(null, new Dictionary<string, List<TaskParse>> { ["1"] = [bad], ["2"] = [new TaskParse(0)], ["3"] = [new TaskParse(0)] });
            var service = new RutrackerSyncService(null);
            async Task Night()
            {
                ResetAdmission();
                requested.Clear();
                Assert.Equal("ok", await service.ParseAllTaskAsync());
                while (TrackerSyncHelpers.HasActiveJob("rutracker")) await Task.Delay(5);
            }
            await Night();
            Assert.Equal(["1"], requested);
            Assert.Equal(1, bad.parseAllFailCount);
            await Night();
            Assert.Equal(["2", "3", "1"], requested);
        }
        finally
        {
            (solver.enable, solver.url, solver.crawlUrl, AppInit.conf.cffetch.enable) = (saved.enable, saved.url, saved.crawlUrl, saved.fetch);
            (site.host, site.alias, site.reqMinute) = (saved.host, saved.alias, saved.reqMinute);
            map.SetValue(null, saved.map);
            TrackerSyncHelpers.BrowserRetryDelay = saved.delay;
            ResetAdmission();
            listener.Stop();
        }
    }

    [Fact]
    public async Task BrowserRetriesEndAndSpendOnePageFailure()
    {
        var cycle = ParseAllCycleStore.CreateCycle("f", 1);
        var page = new TaskParse(7);
        int calls = 0;
        await Assert.ThrowsAsync<SolverDependencyUnavailableException>(() => TrackerSyncHelpers.RetryBrowserDependencyAsync<bool>(
            "give-up-test", _ => { calls++; throw new SolverDependencyUnavailableException("timeout"); }, default, TimeSpan.Zero,
            gaveUp: () => ParseAllCycleStore.NoteAttempt("give-up-test", page, cycle, ok: false)));
        Assert.Equal(7, calls);
        Assert.Equal(1, page.parseAllFailCount);
        Assert.True(ParseAllCycleStore.IsPendingInCycle(page, cycle));
        var total = Enumerable.Range(0, 6).Aggregate(TimeSpan.Zero, (sum, n) => sum + TrackerSyncHelpers.BrowserRetryDelay(n));
        Assert.InRange(total.TotalMinutes, 30, 60);
        Assert.True(TrackerSyncHelpers.BrowserRetryDelay(99) < TrackerSyncHelpers.ParseAllStallTimeout);
    }

    static (HttpListener listener, string url) Serve(Func<HttpListenerContext, (int status, string body)> answer)
    {
        var probe = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        int port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();
        var listener = new HttpListener();
        listener.Prefixes.Add($"http://127.0.0.1:{port}/");
        listener.Start();
        _ = Task.Run(async () =>
        {
            while (true)
            {
                HttpListenerContext context;
                try { context = await listener.GetContextAsync(); } catch { return; }
                var (status, body) = answer(context);
                context.Response.StatusCode = status;
                context.Response.OutputStream.Write(Encoding.UTF8.GetBytes(body));
                context.Response.Close();
            }
        });
        return (listener, $"http://127.0.0.1:{port}");
    }

    [Theory]
    [InlineData("Error: tab crashed", 1, 1)]
    [InlineData("Error solving the challenge. Timeout after 60.0 seconds.", 2, 2)]
    public async Task CrashedCrawlSessionIsDestroyedBeforeTheNextPage(string message, int recycleAfter, int failures)
    {
        bool dead = false;
        int destroyed = 0;
        var (listener, url) = Serve(context =>
        {
            var command = (string)JObject.Parse(new StreamReader(context.Request.InputStream).ReadToEnd())["cmd"];
            if (command == "sessions.destroy") { dead = false; destroyed++; }
            if (command != "request.get") return (200, "{\"status\":\"ok\"}");
            return dead
                ? (500, new JObject { ["status"] = "error", ["message"] = message }.ToString())
                : (200, "{\"status\":\"ok\",\"solution\":{\"status\":200,\"response\":\"<html>page</html>\"}}");
        });
        var solver = AppInit.conf.flaresolverr;
        var saved = (solver.enable, solver.url, solver.crawlUrl, solver.recycleAfterTimeouts, fetch: AppInit.conf.cffetch.enable);
        try
        {
            (solver.enable, solver.url, solver.crawlUrl, solver.recycleAfterTimeouts) = (true, url + "/v1", "", recycleAfter);
            AppInit.conf.cffetch.enable = false;
            string page = $"https://crash{failures}.example.test/";
            void Wait() => ResetAdmission(); // stands for the 60 s backoff of the shared pool
            using (CloudflareClearance.UseCrawlLane())
            {
                Wait();
                Assert.NotNull(await CloudflareClearance.FetchAsync(page));
                dead = true;
                for (int i = 0; i < failures; i++)
                {
                    await Assert.ThrowsAsync<SolverDependencyUnavailableException>(() => CloudflareClearance.FetchAsync(page));
                    // While the pool backs off nothing is sent, and the decision is kept.
                    await Assert.ThrowsAsync<SolverDependencyUnavailableException>(() => CloudflareClearance.FetchAsync(page));
                    Assert.Equal(0, destroyed);
                    Wait();
                }
                Assert.NotNull(await CloudflareClearance.FetchAsync(page));
                Assert.Equal(1, destroyed);
            }
        }
        finally
        {
            (solver.enable, solver.url, solver.crawlUrl, solver.recycleAfterTimeouts, AppInit.conf.cffetch.enable) = saved;
            listener.Stop();
        }
    }

    [Fact]
    public async Task OneBrokenTorrentByPageIsTriedLastAndThenSkipped()
    {
        var requested = new List<string>();
        var (listener, url) = Serve(context =>
        {
            string path = context.Request.RawUrl!;
            requested.Add(path[^1..]);
            return (path.EndsWith("page=1") ? 500 : 200, "<table class='ttable_headinner'></table>");
        });
        var settings = AppInit.conf.TorrentBy;
        var map = typeof(TorrentBySyncService).GetField("taskParse", BindingFlags.Static | BindingFlags.NonPublic)!;
        var resume = typeof(TorrentByAccess).GetField("resumeTicks", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var previous = typeof(TorrentByAccess).GetField("previous", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var saved = (settings.host, settings.alias, AppInit.conf.disable_trackers, map: map.GetValue(null));
        try
        {
            (settings.host, settings.alias, AppInit.conf.disable_trackers) = (url, null, null);
            var pages = Enumerable.Range(1, 3).Select(n => new TaskParse(n)).ToList();
            map.SetValue(null, new Dictionary<string, List<TaskParse>> { ["movies"] = pages });
            var service = new TorrentBySyncService();
            async Task Night()
            {
                resume.SetValue(TorrentByAccess.Current, 0L);
                requested.Clear();
                Assert.Equal("ok", await service.ParseAllTaskAsync());
                while (TrackerSyncHelpers.HasActiveJob("torrentby"))
                {
                    previous.SetValue(TorrentByAccess.Current, 0L); // no pacing between test pages
                    await Task.Delay(5);
                }
            }
            await Night();
            Assert.Equal(["1"], requested);
            Assert.Equal(1, pages[0].parseAllFailCount);
            await Night();
            Assert.Equal(["2", "3", "1"], requested);
            await Night();
            Assert.Equal(["1"], requested);
            Assert.NotNull(pages[0].parseAllSkippedCycleId);
        }
        finally
        {
            (settings.host, settings.alias, AppInit.conf.disable_trackers) = (saved.host, saved.alias, saved.disable_trackers);
            map.SetValue(null, saved.map);
            listener.Stop();
        }
    }

    [Theory]
    [InlineData("http500", true)]
    [InlineData("http404", true)]
    [InlineData("invalidPage", true)]
    [InlineData("http403", false)]
    [InlineData("http429", false)]
    [InlineData("challenge", false)]
    [InlineData("captcha", false)]
    [InlineData("denied", false)]
    [InlineData("tlsError", false)]
    [InlineData("transportError", false)]
    [InlineData("paused", false)]
    public void BlocksAndNetworkErrorsNeverSpendAPageFailure(string reason, bool page)
    {
        Assert.Equal(page, new TorrentByStop(reason).IsPageFailure);
        Assert.Equal(page, new MegapeerStop(reason).IsPageFailure);
    }
}
