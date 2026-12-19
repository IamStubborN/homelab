using JacRed.Infrastructure.Trackers.TorrentBy;
using Xunit;

namespace JacRed.Tests.TorrentBy;

public sealed class TorrentByAccessTests : IDisposable
{
    readonly string file = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
    DateTimeOffset now = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
    const string Valid = "<table class='ttable_headinner'><tr class='ttable_col'></tr></table>";
    const string Captcha = "<form><img src='/captcha.php'><input name='code'></form>";
    TorrentByAccess Open() => new(file, () => now);
    public void Dispose() => File.Delete(file);

    [Fact]
    public async Task InitialPauseSurvivesRestartThenChallengeResetsIt()
    {
        var gate = Open();
        var original = now;
        int requests = 0;
        Task<string> Fetch() { requests++; return Task.FromResult(Captcha); }
        now = now.AddHours(72).AddSeconds(-1);
        gate = Open();
        await Assert.ThrowsAsync<TorrentByStop>(() => gate.ReadAsync(Fetch, 8, default));
        Assert.Equal(0, requests);
        now = now.AddSeconds(1);
        Assert.False(gate.Paused);
        var stop = await Assert.ThrowsAsync<TorrentByStop>(() => gate.ReadAsync(Fetch, 8, default));
        Assert.Equal("captcha", stop.Reason);
        Assert.Equal(1, requests);
        gate = Open();
        Assert.Equal(original.AddHours(144), gate.ResumeUtc);
        now = now.AddHours(72);
        Assert.Equal(Valid, await gate.ReadAsync(() => Task.FromResult(Valid), 8, default));
        Assert.False(Open().Paused);
    }

    [Fact]
    public async Task ConcurrentJobsStopAfterFirstChallenge()
    {
        var gate = Open();
        now = now.AddHours(73);
        var reply = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        int calls = 0;
        Task<string> Fetch() { calls++; return reply.Task; }
        var a = gate.ReadAsync(Fetch, 8, default);
        var b = gate.ReadAsync(Fetch, 8, default);
        reply.SetResult(Captcha);
        await Assert.ThrowsAsync<TorrentByStop>(() => a);
        await Assert.ThrowsAsync<TorrentByStop>(() => b);
        Assert.Equal(1, calls);
    }

    [Theory]
    [InlineData(8,7500)]
    [InlineData(1,60000)]
    [InlineData(7,8572)]
    [InlineData(-1,7500)]
    [InlineData(60,7500)]
    public void LimitIsNeverFasterThanEightPerMinute(int setting, int ms)
        => Assert.Equal(ms, TorrentByAccess.IntervalMs(setting));

    [Theory]
    [InlineData("<html>error</html>", "invalidPage")]
    [InlineData("<form>Введите проверочный код</form>", "captcha")]
    [InlineData("<form><img src='captcha.png'></form>ttable_headinner", "captcha")]
    [InlineData("", "invalidPage")]
    public async Task RejectsInvalidPages(string html, string reason)
    {
        var gate = Open();
        now = now.AddHours(72);
        var stop = await Assert.ThrowsAsync<TorrentByStop>(() =>
            gate.ReadAsync(() => Task.FromResult(html), 8, default));
        Assert.Equal(reason, stop.Reason);
        Assert.True(Open().Paused);
    }

    [Theory]
    [InlineData(HttpRequestError.SecureConnectionError, "tlsError")]
    [InlineData(HttpRequestError.NameResolutionError, "transportError")]
    [InlineData(HttpRequestError.ConnectionError, "transportError")]
    public async Task HandshakeFailureIsDistinctAndKeepsShortCooldown(HttpRequestError error, string expected)
    {
        var gate = Open();
        now = now.AddHours(73);
        var stop = await Assert.ThrowsAsync<TorrentByStop>(() =>
            gate.ReadAsync(() => throw new HttpRequestException(error, "private"), 8, default));
        Assert.Equal(expected, stop.Reason);
        Assert.Equal(now.AddHours(1), Open().ResumeUtc);
        Assert.DoesNotContain("private", stop.Message);
    }

    [Fact]
    public void BrokenStateCannotEnableRequests()
    {
        File.WriteAllText(file,"not json");
        Assert.True(Open().Paused);
    }

    [Fact]
    public async Task CancelledRequestDoesNotStartCooldown()
    {
        var gate = Open();
        now = now.AddHours(73);
        using var cts = new CancellationTokenSource();
        cts.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            gate.ReadAsync(() => Task.FromResult(Valid), 8, cts.Token));
        Assert.False(Open().Paused);
    }
}
