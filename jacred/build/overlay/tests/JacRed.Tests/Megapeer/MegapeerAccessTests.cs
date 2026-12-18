using System.Text;
using JacRed.Infrastructure.Trackers.Megapeer;
using Xunit;

namespace JacRed.Tests.Megapeer;

public sealed class MegapeerAccessTests : IDisposable
{
    static MegapeerAccessTests() => Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);

    readonly string file = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
    DateTimeOffset now = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    MegapeerAccess Open() => new(file, () => now);
    public void Dispose() => File.Delete(file);

    [Theory]
    [InlineData(403, "error code: 1006\n", "cloudflare1006", 72)]
    [InlineData(403, "Forbidden", "http403", 72)]
    [InlineData(429, "", "http429", 72)]
    [InlineData(500, "", "http500", 1)]
    [InlineData(503, "", "http503", 1)]
    [InlineData(302, "", "http302", 1)]
    public async Task DeniedResponsePreservesCauseAndDeadline(int status, string body, string reason, int hours)
    {
        var gate = Open();
        Assert.False(gate.Paused);
        Task<int> Fetch() => Task.FromResult(MegapeerAccess.Decode(status, Encoding.ASCII.GetBytes(body), _ => 1));
        var stop = await Assert.ThrowsAsync<MegapeerStop>(() => gate.ReadAsync(Fetch, true, default));
        Assert.Equal(reason, stop.Reason);
        Assert.Equal(now.AddHours(hours), Open().ResumeUtc);
        now = now.AddHours(hours).AddTicks(-1);
        Assert.True(Open().Paused);
        now = now.AddTicks(1);
        Assert.Equal(42, await Open().ReadAsync(() => Task.FromResult(42), true, default));
        Assert.False(Open().Paused);
    }

    [Fact]
    public async Task ConcurrentJobsDoNotRetryAfterBlockedMetadata()
    {
        var gate = Open();
        int calls = 0;
        var pending = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        Task<int> Fetch() { calls++; return pending.Task; }
        var a = gate.ReadAsync(Fetch, false, default);
        var b = gate.ReadAsync(Fetch, true, default);
        pending.SetException(new MegapeerStop("http403"));
        Assert.Equal("http403", (await Assert.ThrowsAsync<MegapeerStop>(() => a)).Reason);
        Assert.Equal("paused", (await Assert.ThrowsAsync<MegapeerStop>(() => b)).Reason);
        Assert.Equal(1, calls);
    }

    [Fact]
    public async Task NetworkErrorsDoNotMasqueradeAsHttp500()
    {
        var gate = Open();
        var error = await Assert.ThrowsAsync<MegapeerStop>(() =>
            gate.ReadAsync(() => Task.FromException<int>(new HttpRequestException()), true, default));
        Assert.Equal("transportError", error.Reason);
        Assert.Equal(now.AddHours(1), Open().ResumeUtc);
    }

    [Fact]
    public async Task CancellationDoesNotStartCooldown()
    {
        var gate = Open();
        using var cts = new CancellationTokenSource();
        Task<int> Fetch() { cts.Cancel(); return Task.FromCanceled<int>(cts.Token); }
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => gate.ReadAsync(Fetch, true, cts.Token));
        Assert.False(Open().Paused);
    }

    [Fact]
    public void CorruptStateFailsClosed()
    {
        File.WriteAllText(file, "{");
        Assert.True(Open().Paused);
    }

    [Fact]
    public void NetworkUsesHttpsWithoutChangingPath()
    {
        Assert.Equal("https://example.org/browse.php?cat=80",
            MegapeerAccess.SecureUri("http://example.org/browse.php?cat=80").AbsoluteUri);
        Assert.Throws<MegapeerStop>(() => MegapeerAccess.SecureUri("file:///tmp/test"));
    }

    [Theory]
    [InlineData("<div id=\"logo\"></div>", "emptyPage")]
    [InlineData("<html>challenge-platform/h/orchestrate/chl_page</html>", "challenge")]
    [InlineData("", "invalidPage")]
    public void NoRowsCannotConfirmPage(string html, string reason)
    {
        var stop = Assert.Throws<MegapeerStop>(() =>
            MegapeerParser.DecodePage(Encoding.UTF8.GetBytes(html), "79", false));
        Assert.Equal(reason, stop.Reason);
    }

    [Fact]
    public void ValidRowsRequiredAndPagerMustSurviveForMapRefresh()
    {
        var html = FixtureLoader.Read("Megapeer/browse_79.html");
        var encoding = Encoding.GetEncoding(1251);
        var (rows, last) = MegapeerParser.DecodePage(encoding.GetBytes(html), "79", true);
        Assert.True(rows.Count >= 40);
        Assert.Equal(10, last);
        Assert.Equal(0, MegapeerParser.LastPageFromHtml(">Всего: 50"));
        var bad = encoding.GetBytes(html.Replace(">Всего:", ">Missing:"));
        Assert.Equal("missingPager", Assert.Throws<MegapeerStop>(() => MegapeerParser.DecodePage(bad, "79", true)).Reason);
    }

    [Theory]
    [InlineData("http404")]
    [InlineData("http410")]
    [InlineData("invalidMetadata")]
    public async Task SingleUnavailableFileDoesNotSuspendTracker(string reason)
    {
        var gate = Open();
        var error = await Assert.ThrowsAsync<MegapeerStop>(() =>
            gate.ReadAsync(() => Task.FromException<int>(new MegapeerStop(reason)), false, default));
        Assert.Equal(reason, error.Reason);
        Assert.False(gate.Paused);
        Assert.False(Open().Paused);
    }

    [Fact]
    public void MetadataChallengeIsNotAnItemFailure()
    {
        var error = Assert.Throws<MegapeerStop>(() =>
            MegapeerAccess.Decode(200, "<html>challenge-platform/h/orchestrate/chl_page</html>"u8.ToArray(), _ => "invalid"));
        Assert.Equal("challenge", error.Reason);
    }

    [Fact]
    public void NormalListingCanContainPassiveScript()
    {
        var html = "<div id=\"logo\"></div><script src=\"/cdn-cgi/challenge-platform/scripts/jsd/main.js\"></script>";
        Assert.Equal(42, MegapeerAccess.Decode(200, Encoding.ASCII.GetBytes(html), _ => 42));
    }
}
