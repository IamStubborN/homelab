using JacRed.Infrastructure.Trackers;
using JacRed.Infrastructure.Trackers.Rutracker;
using Newtonsoft.Json;
using Xunit;

namespace JacRed.Tests.Rutracker;

public class QuickPriorityTests
{
    [Fact]
    public void InterleavePreviousSuccessesWithPersistentFailures()
    {
        string[] ids = ["a","b","c","d","e","f","g"];
        var s = new QuickState();
        Assert.Equal(ids,RutrackerQuick.OrderGroup(ids,s));
        s.RecentlyCompleted.UnionWith(["a","b"]);
        s.LastSuccessUtc["a"] = new DateTime(2026,1,3);
        s.LastSuccessUtc["b"] = new DateTime(2026,1,2);
        s.LastSuccessUtc["c"] = new DateTime(2026,1,1);
        Assert.Equal(new[]{"d","e","b","f","g","a","c"},RutrackerQuick.OrderGroup(ids,s));
    }

    [Theory]
    [InlineData(true,"invalidListing","<table><a href='https://private.invalid/a'>private</a>","listing_shapeC")]
    [InlineData(false,"unexpectedPage","<form id='private'><script>private</script>","topic_shape3")]
    [InlineData(false,"unexpectedPage","Такая тема удалена","topic_removedHint")]
    [InlineData(false,"unexpectedPage","Тема закрыта","topic_lockedHint")]
    [InlineData(true,"noRows","<tr class='torTopic'>","listing_rowMarker")]
    [InlineData(true,"invalidListing","<html>Maintenance</html>","listing_maintenanceHint")]
    public void UnknownDocumentsYieldOnlyBoundedHints(bool listing,string reason,string body,string expected)
    {
        var p = new QuickPage();
        p.Failure(listing,body,reason,null);
        Assert.Equal(1,p.Signals[expected]);
        Assert.DoesNotContain("private",JsonConvert.SerializeObject(p.Signals));
        Assert.Null(p.PauseReason);
    }

    [Theory]
    [InlineData("ERR_CERT_AUTHORITY_INVALID", "browserTls")]
    [InlineData("ERR_NAME_NOT_RESOLVED", "browserDns")]
    [InlineData("ERR_CONNECTION_TIMED_OUT", "browserTimeout")]
    [InlineData("ERR_CONNECTION_RESET", "browserConnection")]
    public void BrowserHintsAreBoundedAndDoNotChangePause(string code, string signal)
    {
        var page = new QuickPage();
        page.Failure(true, $"<div id='main-frame-error'><p class='error-code'>{code} private</p></div>", "invalidListing", null);
        Assert.Equal(1, page.Signals["listing_browserError"]);
        Assert.Equal(1, page.Signals["listing_" + signal]);
        Assert.Equal("invalidListing", page.ListingFailure);
        Assert.Null(page.PauseReason);
        page.Failure(false, $"<p>{code}</p>", "unexpectedPage", null);
        Assert.DoesNotContain("topic_browserError", page.Signals.Keys);
        Assert.DoesNotContain(code, JsonConvert.SerializeObject(page.Signals));
    }

    [Fact]
    public void BrowserUrlSurvivesEmptyResponseWithoutBeingStored()
    {
        using var e = new JacRed.Infrastructure.Networking.FetchEvidence();
        e.Observe(200, null, "https://example.org/", "chrome-error://chromewebdata/");
        var page = new QuickPage();
        page.Failure(false, null, "unexpectedPage", e);
        Assert.Equal(1, page.Signals["topic_browserError"]);
        e.Observe(200, null, "https://example.org/", "https://example.org/");
        Assert.False(e.BrowserErrorPage);
    }

    [Fact]
    public async Task ExtraDelayIsBoundedAndRecoversGradually()
    {
        var p = new QuickPacing();
        Assert.Equal(0,p.ExtraMs);
        p.Observe(15000,true);
        Assert.Equal(250,p.ExtraMs);
        p.Observe(45000,true);
        Assert.Equal(1500,p.ExtraMs);
        p.Observe(1,false);
        Assert.Equal(1500,p.ExtraMs);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => p.Wait(new CancellationToken(true)));
        Assert.Equal(0,p.AddedMs);
        for (int i=0;i<2;i++) p.Observe(10,true);
        Assert.Equal(1500,p.ExtraMs);
        p.Observe(5000,true);
        for (int i=0;i<3;i++) p.Observe(10,true);
        Assert.Equal(750,p.ExtraMs);
        for (int i=0;i<6;i++) p.Observe(1,true);
        Assert.Equal(0,p.ExtraMs);
    }

    [Fact]
    public void PlaybackMarkerExpiresAndFutureTimestampIsIgnored()
    {
        var path = Path.GetTempFileName();
        try
        {
            var stamp = File.GetLastWriteTimeUtc(path);
            Assert.True(QuickPacing.Playing(stamp.AddSeconds(89),path));
            Assert.False(QuickPacing.Playing(stamp.AddSeconds(90),path));
            Assert.False(QuickPacing.Playing(stamp.AddSeconds(-1),path));
        }
        finally { File.Delete(path); }
        Assert.False(QuickPacing.Playing(DateTime.UtcNow,path));
    }

    [Fact]
    public async Task DailyStartKeepsOldSuccessAndPaceAcrossRestart()
    {
        string path=Path.GetTempFileName();
        try
        {
            var now = new DateTime(2026,1,1,0,0,0,DateTimeKind.Utc);
            var calls = new List<string>();
            int day = 0;
            RutrackerQuick Open() => new(path,["a","b","c","d"],new TrackerParseLock(),(id,p,_) =>
            {
                calls.Add(id);
                now=now.AddMinutes(1);
                p.Rows=1;
                if (day==0 && id=="d") p.Pace.Observe(16000,true);
                return Task.FromResult(day==0 ? id!="c" : id!="a");
            },()=>now);
            var q=Open();
            File.Delete(path);
            Assert.Equal("scheduled",q.Start(now,false,default));
            await q.Worker;
            var first=JsonConvert.DeserializeObject<QuickState>(File.ReadAllText(path));
            Assert.Equal(3,first.LastSuccessUtc.Count);
            calls.Clear();
            now=now.AddDays(1);
            day++;
            q=Open();
            Assert.Equal("scheduled",q.Start(now,false,default));
            await q.Worker;
            Assert.Equal(new[]{"c","a","b","d"},calls);
            var second=JsonConvert.DeserializeObject<QuickState>(File.ReadAllText(path));
            Assert.Equal(first.LastSuccessUtc["a"],second.LastSuccessUtc["a"]);
            Assert.Equal(4,second.LastSuccessUtc.Count);
            Assert.Equal(1,second.Pace.Level);
        }
        finally { File.Delete(path); }
    }
}
