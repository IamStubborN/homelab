using JacRed.Infrastructure.Networking;
using JacRed.Infrastructure.Indexers;
using JacRed.Models.Api;
using JacRed.Infrastructure.Trackers;
using JacRed.Infrastructure.Trackers.Rudub;
using JacRed.Infrastructure.Trackers.Anibelka;
using Xunit;

namespace JacRed.Tests.Trackers;

public class HomeCrawlTests
{
    const string Site = "https://example.org";
    const string Card = """
        <h1>Пример — 2 сезон (2025)</h1>
        <div class="page__original-title">Test &amp; Example</div>
        <div class="page__season-text">2 сезон <span data-rudub-season-ep>3</span></div>
        <section class="page__torrent"><a href="/dl/42/1080/">HD</a>
        <a href="/dl/42/720/">SD</a><a href="/dl/42/2160/">4K</a></section>
        """;

    [Fact]
    public void EmptyForumRequiresRecognizablePage()
    {
        Assert.False(AnibelkaParser.IsForumPage("<html>error</html>"));
        Assert.False(AnibelkaParser.IsForumPage(null));
        Assert.True(AnibelkaParser.IsForumPage("<a href='viewforum.php?f=1'>Forum</a> phpBB"));
    }

    [Fact]
    public void PublicReleasesKeepSeparateQualities()
    {
        var rows = RudubCatalog.Releases(Site, 42, DateTime.Today, Card);
        Assert.Equal(new[] {1080, 2160}, rows.Select(t => t.quality).OrderBy(q => q));
        Assert.Equal(2, rows.Select(t => t.url).Distinct().Count());
        Assert.All(rows, t => {
            Assert.Equal("Пример", t.name);
            Assert.Equal("Test & Example", t.originalname);
            Assert.Equal(2025, t.relased);
            var items = new List<Result> { new Result { Title = t.title } };
            Assert.Single(SeasonEpisodeFilter.Filter(items, 2, 3));
            Assert.Empty(SeasonEpisodeFilter.Filter(items, 2, 4));
        });
    }

    [Fact]
    public void EmptySeasonAndSpecials()
    {
        Assert.Empty(RudubCatalog.Releases(Site, 42, DateTime.Today, "<section class='page__torrent'></section>"));
        var html = Card.Replace("<span data-rudub-season-ep>3", "<span class='rudub-special-badge'>SPECIAL 01");
        Assert.All(RudubCatalog.Releases(Site, 42, DateTime.Today, html), t => Assert.Contains("SPECIAL 01", t.title));
    }

    [Fact]
    public void MissingLayoutFailsButAnEmptySectionDoesNot()
    {
        Assert.Throws<InvalidDataException>(() => RudubCatalog.Releases(Site, 42, DateTime.Today, "<html/>"));
        Assert.Empty(RudubCatalog.Releases(Site, 42, DateTime.Today, Card.Replace("/dl/42/", "/dl/98/")));
        Assert.Empty(RudubCatalog.Releases(Site, 42, DateTime.Today, Card.Replace("/dl/", "https://example.net/dl/")));
        Assert.Throws<InvalidDataException>(() => RudubCatalog.Listing("<h1>Temporarily unavailable</h1>"));
    }

    [Fact]
    public async Task BudgetIsBoundedAndCancellationStopsRetries()
    {
        int calls = 0;
        Task<int> Fail(CancellationToken _) { calls++; throw new SolverDependencyUnavailableException("test"); }
        await Assert.ThrowsAsync<SolverDependencyUnavailableException>(() =>
            TrackerSyncHelpers.RetryBrowserDependencyAsync("test-map", Fail, default, TimeSpan.Zero, "UpdateTasksParse", 1));
        Assert.Equal(2, calls);
        using var cts = new CancellationTokenSource();
        cts.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            TrackerSyncHelpers.RetryBrowserDependencyAsync("test-map", Fail, cts.Token, TimeSpan.Zero, "UpdateTasksParse", 1));
        Assert.Equal(2, calls);
    }

    [Fact]
    public async Task QueuedRequestRecordsWaitAndDuration()
    {
        static long Total(string name) =>
            CrawlMetrics.Current.Snapshot(1).GetValueOrDefault("solver")?.GetValueOrDefault(name) ?? 0;
        var gate = new CrawlSolverAdmission();
        var release = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        long waits = Total("queueWaits"), milliseconds = Total("queueWaitMs");
        var first = gate.RunAsync(() => release.Task);
        var second = gate.RunAsync(() => Task.FromResult(2));
        try
        {
            Assert.False(second.IsCompleted);
            await Task.Delay(25);
        }
        finally { release.SetResult(1); }
        await Task.WhenAll(first, second).WaitAsync(TimeSpan.FromSeconds(5));
        Assert.True(Total("queueWaits") > waits);
        Assert.True(Total("queueWaitMs") > milliseconds);
    }

    [Fact]
    public void CountersSurviveReopenAndExpire()
    {
        string path = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
        try
        {
            var today = new DateTime(2026, 12, 18);
            var metrics = new CrawlMetrics(path, () => today);
            metrics.Record("solver", "queueWaits");
            metrics.Record("solver", "queueWaits");
            metrics = new CrawlMetrics(path, () => today);
            Assert.Equal(2, metrics.Snapshot(30)["solver"]["queueWaits"]);
            today = today.AddDays(30);
            Assert.Empty(metrics.Snapshot(30));
        }
        finally { File.Delete(path); }
    }
}
