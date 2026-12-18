using JacRed.Infrastructure.Networking;
using JacRed.Infrastructure.Trackers;
using JacRed.Infrastructure.Trackers.Rutracker;
using JacRed.Models.Details;
using Newtonsoft.Json;
using Xunit;

namespace JacRed.Tests.Rutracker;

public sealed class QuickContinuationTests : IDisposable
{
    readonly string file = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
    DateTime now = new(2026,1,1,23,0,0,DateTimeKind.Utc);
    public void Dispose() => File.Delete(file);
    QuickState Read() => JsonConvert.DeserializeObject<QuickState>(File.ReadAllText(file));
    static TorrentDetails Row(int id) => new() { url = $"https://example.invalid/forum/viewtopic.php?t={id}", title = "private" };

    async Task Run(Func<QuickPage,bool> parse, bool resume = true)
    {
        var q = new RutrackerQuick(file, ["1"], new TrackerParseLock(),
            (_, p, _) => Task.FromResult(parse(p)), () => now);
        Assert.Equal("scheduled", q.Start(now, resume, default));
        await q.Worker;
    }

    [Fact]
    public async Task LastAttemptInterruptedAfterFiveOfFortySeven()
    {
        await Run(p => false, false);
        await Run(p => {
            var rows = p.SelectTopics(Enumerable.Range(1,47).Select(Row).ToList());
            foreach (var row in rows.Take(5)) p.Finish(row, row != rows[4]);
            p.Requests = 5;
            p.Failure(false, null, "unexpectedPage", null);
            p.PauseReason = "challenge";
            return true;
        });
        var s = Read();
        Assert.Equal(42,s.UnvisitedTopics);
        Assert.Equal(43,s.Remaining["1"].Count);
        Assert.Equal("5",s.Remaining["1"].Last());
        Assert.DoesNotContain("private",File.ReadAllText(file));
        Assert.DoesNotContain("example.invalid",File.ReadAllText(file));
        now = now.AddHours(2);
        // A daily submission must not discard the unfinished snapshot at midnight.
        await Run(p => {
            var rows = p.SelectTopics(Enumerable.Range(1,48).Reverse().Append(10).Select(Row).ToList());
            Assert.Equal(Enumerable.Range(6,42).Append(5).Select(i=>Row(i).url),rows.Select(r=>r.url));
            foreach (var row in rows) p.Finish(row,true);
            p.Requests=rows.Count;
            return true;
        },false);
        s = Read();
        Assert.Contains("1",s.Done);
        Assert.Empty(s.Remaining);
        Assert.Equal(2,s.Attempts["1"]);
        Assert.Equal(1,s.Resumes["1"]);
        Assert.Equal(48,s.Requests);
    }

    [Fact]
    public async Task MissingFromFreshListingCannotCountAsSuccess()
    {
        await Run(p => {
            p.SelectTopics([Row(1),Row(2),Row(3)]);
            p.PauseReason="rateLimit";
            return true;
        },false);
        now = now.AddHours(2);
        await Run(p => {
            var rows=p.SelectTopics([Row(1),Row(3)]);
            p.Finish(rows[0],true);
            p.Requests=1;
            p.PauseReason="challenge";
            return true;
        });
        Assert.Equal(new[]{"2","3"},Read().Remaining["1"]);
        now=now.AddHours(4);
        await Run(p => {
            var rows=p.SelectTopics([Row(4),Row(3)]);
            p.Finish(Assert.Single(rows),true);
            p.Cached=1;
            return true;
        });
        Assert.Equal(1,Read().DisappearedTopics);
        Assert.Empty(Read().Done);
    }

    [Fact]
    public async Task DependencyAfterPartialProgressPreservesCountersAndRemaining()
    {
        await Run(p => {
            var rows=p.SelectTopics([Row(1),Row(2),Row(3)]);
            p.Finish(rows[0],true);
            p.Requests=1;
            throw new SolverDependencyUnavailableException("offline");
        },false);
        Assert.Equal(new[]{"2","3"},Read().Remaining["1"]);
        now=now.AddHours(2);
        await Run(p => {
            var rows=p.SelectTopics([Row(1),Row(2),Row(3)]);
            p.Finish(rows[0],true);
            p.Cached=1;
            throw new SolverDependencyUnavailableException("offline");
        });
        var s=Read();
        Assert.Equal(new[]{"3"},s.Remaining["1"]);
        Assert.Equal(1,s.Cached);
        Assert.Equal(1,s.Requests);
        Assert.Equal("dependency",s.PauseReason);
    }

    [Fact]
    public async Task TwoContinuationsPerForumEvenWhenListingFails()
    {
        await Run(p=>false,false);
        await Run(p=>{
            p.SelectTopics([Row(1),Row(2)]);
            p.PauseReason="challenge";
            return true;
        });
        now=now.AddHours(2);
        await Run(p=>false);
        Assert.Equal(2,Read().Remaining["1"].Count);
        await Run(p=>false);
        var s=Read();
        Assert.Empty(s.Remaining);
        Assert.Equal(2,s.Resumes["1"]);
        Assert.Equal(1,s.ResumeLimitHits);
        Assert.Empty(s.Done);
        var q=new RutrackerQuick(file,["1"],new TrackerParseLock(),(_,_,_)=>throw new Exception(),()=>now);
        Assert.Equal("idle",q.Start(now,true,default));
    }
}
