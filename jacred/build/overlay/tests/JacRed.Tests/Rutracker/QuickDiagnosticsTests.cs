using JacRed.Infrastructure.Networking;
using JacRed.Infrastructure.Trackers;
using JacRed.Infrastructure.Trackers.Rutracker;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Xunit;

namespace JacRed.Tests.Rutracker;

public class QuickDiagnosticsTests
{
    const string Url = "https://example.invalid/thread?token=private";

    [Fact]
    public void NormalScriptAloneDoesNotPauseQuick()
    {
        const string page = "<script src='/cdn-cgi/challenge-platform/h/g/scripts/jsd/main.js'></script>";
        using var e = new FetchEvidence();
        e.Solver(Url, new JObject(), 200, page);
        Assert.Null(e.Cause);
        e.Solver(Url, new JObject(), 200, page + "<div id='cf-chl-widget'></div>");
        Assert.Equal("challenge", e.Cause);
    }

    [Theory]
    [InlineData(429, null, "rateLimit")]
    [InlineData(403, "", "accessDenied")]
    [InlineData(503, null, "unavailable")]
    [InlineData(200, "<html>Too Many Requests</html>", "rateLimit")]
    [InlineData(200, "<html>Forbidden</html>", "accessDenied")]
    [InlineData(200, "503 Service Temporarily Unavailable", "unavailable")]
    [InlineData(200, "<title>Just a moment...</title>", "challenge")]
    [InlineData(200, "<form><input type='password'></form>", "loginForm")]
    [InlineData(200, "<html><head></head><body></body></html>", "emptyShell")]
    [InlineData(200, "", "emptyBody")]
    [InlineData(200, "<html>other</html>", "unexpectedPage")]
    public void ReportsFailureBeforeOrAfterFiltering(int status, string html, string expected)
    {
        using var e = new FetchEvidence();
        e.Solver(Url, new JObject(), status, html);
        Assert.Equal(expected, QuickPage.Classify(e.Cause == null ? html : null, "unexpectedPage", e));
    }

    [Fact]
    public async Task IsolatedAcrossAsyncRequests()
    {
        Assert.Null(FetchEvidence.Current);
        var tasks = Enumerable.Range(0, 10).Select(async i =>
        {
            using var e = new FetchEvidence();
            await Task.Yield();
            Assert.Same(e, FetchEvidence.Current);
            using (var child = new FetchEvidence()) Assert.Same(child, FetchEvidence.Current);
            Assert.Same(e, FetchEvidence.Current);
        });
        await Task.WhenAll(tasks);
        Assert.Null(FetchEvidence.Current);
    }

    [Fact]
    public void DistinguishesTransientErrorsFromMissingLinks()
    {
        var p = new QuickPage();
        void Fail() => p.Failure(false, null, "emptyResponse", null);
        Fail(); Fail();
        Assert.Null(p.PauseReason);
        p.TopicSucceeded();
        Fail(); Fail();
        Assert.Null(p.PauseReason);
        p.Failure(false, "<div class='post_body'>Too Many Requests</div>", "noMagnet", null);
        Fail(); Fail();
        Assert.Null(p.PauseReason);
        Fail();
        Assert.Equal("topicFailures", p.PauseReason);
    }

    [Fact]
    public void BackoffCapsAndHonorsLongerRetryAfter()
    {
        var s = new QuickState();
        var now = DateTime.UtcNow;
        foreach (var hours in new[] {2,4,8,8})
        {
            s.Pause("rateLimit", now);
            Assert.Equal(now.AddHours(hours), s.RetryAfterUtc);
        }
        using var e = new FetchEvidence();
        e.Solver(Url, JObject.Parse("{'headers':{'retry-after':'36000'}}"), 429, "");
        var page = new QuickPage();
        page.Failure(true, null, "invalidListing", e);
        s.Pause(page.PauseReason, now, page.RetryUtc);
        Assert.True(s.RetryAfterUtc >= now.AddHours(10));
        s.Pause("rateLimit", now, now.AddYears(50));
        Assert.Equal(now.AddDays(1), s.RetryAfterUtc);
    }

    [Fact]
    public async Task PausePersistsAcrossRestartAndHealthyForumResetsLevel()
    {
        string path = Path.GetTempFileName();
        File.Delete(path);
        try
        {
            var now = DateTime.UtcNow;
            int calls = 0;
            RutrackerQuick Open() => new(path, ["1","2","3","4"], new TrackerParseLock(), (id, p, _) =>
            {
                calls++;
                if (id == "3") { p.Rows = 1; return Task.FromResult(true); }
                using var e = new FetchEvidence();
                e.Observe(429, "private", Url, "https://example.invalid/blocked");
                p.Failure(true, null, "invalidListing", e);
                return Task.FromResult(false);
            }, () => now);
            var q = Open();
            Assert.Equal("scheduled", q.Start(now, false, default));
            await q.Worker;
            foreach (var hours in new[] {2,4,2})
            {
                var raw = File.ReadAllText(path);
                Assert.DoesNotContain("private", raw);
                Assert.DoesNotContain("example.invalid", raw);
                var state = JsonConvert.DeserializeObject<QuickState>(raw);
                Assert.Equal(now.AddHours(hours), state.RetryAfterUtc);
                Assert.Equal("rateLimit", state.PauseReason);
                Assert.Equal(0, state.Missing);
                Assert.Equal(state.ListingFailures["rateLimit"], state.ResponseSignals["changedPath"]);
                now = now.AddHours(hours).AddSeconds(-1);
                q = Open();
                Assert.Equal("idle", q.Start(now, true, default));
                if (calls == 4) break;
                now = now.AddSeconds(1);
                Assert.Equal("scheduled", q.Start(now, true, default));
                await q.Worker;
            }
            Assert.Equal(4, calls);
        }
        finally { File.Delete(path); }
    }
}
