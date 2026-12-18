using JacRed.Infrastructure.Trackers;
using JacRed.Infrastructure.Trackers.Rutracker;
using Xunit;
using JacRed.Infrastructure.Networking;

namespace JacRed.Tests.Rutracker;

public sealed class RutrackerQuickTests : IDisposable
{
    readonly string file = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
    readonly TrackerParseLock gate = new();
    readonly string[] ids = ["1", "2", "3", "4"];
    DateTime now = new(2026,1,1,0,0,0,DateTimeKind.Utc);
    public void Dispose() => File.Delete(file);

    RutrackerQuick Open(Func<string,QuickPage,CancellationToken,Task<bool>> read) =>
        new(file, ids, gate, read, () => now);

    [Fact]
    public async Task SingleWorkerPreservesSuccessAcrossRestartAndRetriesMissingOnly()
    {
        var signal = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var calls = new List<string>();
        var q = Open(async (id,p,t) => {
            calls.Add(id);
            p.Rows = 1;
            p.Missing = id == "2" ? 1 : 0;
            return await signal.Task;
        });
        Assert.Equal("idle",q.Start(now,true,default));
        Assert.Equal("scheduled",q.Start(now,false,default));
        Assert.Equal("work",q.Start(now,false,default));
        signal.SetResult(true);
        await q.Worker;
        Assert.Equal(ids,calls);
        calls.Clear();
        q = Open((id,p,t) => { calls.Add(id); p.Rows=1; return Task.FromResult(true); });
        Assert.Equal("scheduled",q.Start(now,true,default));
        await q.Worker;
        Assert.Equal(new[]{"2"},calls);
        Assert.Equal("idle",q.Start(now,false,default));
        Assert.Equal("idle",q.Start(now.AddDays(1),true,default));
        Assert.Equal("scheduled",q.Start(now.AddDays(1),false,default));
        await q.Worker;
        Assert.Equal(5,calls.Count);
    }

    [Fact]
    public async Task FailedListingsSuspendAndResumeUnvisitedFirst()
    {
        var calls = new List<string>();
        var q = Open((id,p,t) => {calls.Add(id); return Task.FromResult(true);});
        q.Start(now,false,default);
        await q.Worker;
        Assert.Equal(3,calls.Count);
        Assert.Equal("idle",q.Start(now,true,default));
        now = now.AddHours(2);
        Assert.Equal("scheduled",q.Start(now,true,default));
        await q.Worker;
        Assert.Equal("4",calls[3]);
        now = now.AddHours(2);
        Assert.Equal("idle", q.Start(now,true,default));
        now = now.AddHours(2);
        Assert.Equal("scheduled", q.Start(now,true,default));
        await q.Worker;
        Assert.All(ids,id=>Assert.Equal(2,calls.Count(x=>x==id)));
        Assert.Equal("idle",q.Start(now,false,default));
    }

    [Fact]
    public async Task InterruptedCategoryStaysPending()
    {
        using var cts = new CancellationTokenSource();
        var q=Open((id,p,t)=>{ p.Rows=1; if(id=="2")cts.Cancel(); return Task.FromResult(true); });
        q.Start(now,false,cts.Token);
        await q.Worker;
        Assert.False(gate.IsBusy);
        var calls=new List<string>();
        q=Open((id,p,t)=>{p.Rows=1;calls.Add(id);return Task.FromResult(true);});
        q.Start(now,true,default);
        await q.Worker;
        Assert.Equal(new[]{"2","3","4"},calls);
    }

    [Fact]
    public async Task BrokenForumCannotStarveOthers()
    {
        var calls = new List<string>();
        var q = Open((id,p,t) => {
            calls.Add(id);
            if (id=="2") throw new FormatException();
            p.Rows=1;
            return Task.FromResult(true);
        });
        q.Start(now,false,default);
        await q.Worker;
        Assert.Equal(ids,calls);
        calls.Clear();
        q.Start(now,true,default);
        await q.Worker;
        Assert.Equal(new[]{"2"},calls);
        Assert.Equal("idle",q.Start(now,true,default));
    }

    [Fact]
    public async Task OldPartialDayCannotBlockNextDailyScan()
    {
        var calls = new List<string>();
        var q=Open((id,p,t)=>{ calls.Add(id);p.Rows=1;p.Missing=id=="1"?1:0;return Task.FromResult(true); });
        q.Start(now,false,default);
        await q.Worker;
        calls.Clear();
        q.Start(now.AddDays(1),false,default);
        await q.Worker;
        Assert.Equal(ids,calls);
    }

    [Fact]
    public async Task DependencyOutageKeepsFullBudget()
    {
        async Task<bool> Read(string id, QuickPage page, CancellationToken token)
        {
            await CloudflareClearance.CallSolverAsync("http://example.invalid", new(), 1000, false,
                () => throw new HttpRequestException("offline"));
            return false;
        }
        var q = Open(Read);
        q.Start(now,false,default);
        await q.Worker;
        Assert.Equal("idle",q.Start(now,true,default));
        Assert.Null(await CloudflareClearance.CallSolverAsync("http://example.invalid", new(), 1000, false,
            () => throw new HttpRequestException("offline")));
        now = now.AddHours(2);
        var calls = new List<string>();
        q = Open((id,p,t) => { calls.Add(id);p.Rows=1;p.Missing=1;return Task.FromResult(true); });
        for (int i=0;i<2;i++)
        {
            Assert.Equal("scheduled",q.Start(now,true,default));
            await q.Worker;
        }
        Assert.All(ids,id=>Assert.Equal(2,calls.Count(x=>x==id)));
    }
}
