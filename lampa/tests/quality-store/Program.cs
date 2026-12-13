using HomelabSync;
using System;
using System.IO;
using System.Text.Json;

void Check(bool ok, string description)
{
    if (!ok) throw new Exception(description);
    Console.WriteLine(description);
}
var root = Directory.CreateTempSubdirectory();
var cwd = Environment.CurrentDirectory;
try
{
    Environment.CurrentDirectory = root.FullName;
    Directory.CreateDirectory("database");
    const string oldFile = "database/homelab-sync-quality.json";
    const string key = "test|0|voice|2160";
    long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), day = 86400000;
    string old = """{"version":1,"titles":{"movie_1":{"rows":{"test|0|voice|2160":{"claimed":2160,"play":1080,"at":TIME}}}}}""".Replace("TIME", now.ToString());
    File.WriteAllText(oldFile, old);
    JsonElement Read() => JsonSerializer.SerializeToElement(QualityStore.Read("movie_1"));
    JsonElement Stats() => Read().GetProperty("providers").GetProperty("test");
    int Number(string name) => Stats().GetProperty(name).GetInt32();
    QualityReport Report(string source = "play", int value = 2160) => new() {
        version = 2, card = "movie_1", voice = "Voice", provider = "Test", claimed = 2160,
        source = source, measured = value, available = new[] {2160,1080}
    };
    Check(Read().GetProperty("legacy").GetProperty("play").GetInt32() == 1 && !Read().GetProperty("rows").TryGetProperty(key, out _), "legacy playback counted separately");
    var lower = Report("play", 1080); lower.selected = 1080;
    Check(!QualityStore.Save(lower), "user downshift cannot be reported as the maximum");
    var bad = Report("error", 0); bad.error = "network";
    Check(!QualityStore.Save(bad), "network errors have no vote");
    var success = Report(); success.startupMs = 2000; success.stalls = 1;
    Check(QualityStore.Save(success) && QualityStore.Save(success) && Number("score") == 0, "two successes stay neutral");
    Check(QualityStore.Save(success) && Number("score") > 0 && Number("successes") == 3 && Number("startupMs") == 2000 && Number("stalls") == 3, "three successes contribute timing and stability");
    var before = Number("score");
    var error = Report("error", 0); error.error = "decode";
    Check(QualityStore.Save(error) && Number("score") == before, "device decoder error is diagnostic only");
    error.error = "source";
    Check(QualityStore.Save(error) && Number("score") < before && Stats().GetProperty("errors").GetProperty("source").GetInt32() == 1, "source failure counts against reliability");
    Check(QualityStore.Save(Report("probe")), "probe accepted");
    var single = Report(); single.available = new[] {2160};
    Check(QualityStore.Save(single), "playback may see a narrower quality map than a probe");
    var row = Read().GetProperty("rows").GetProperty(key);
    Check(row.GetProperty("available")[1].GetInt32() == 1080 && row.GetProperty("height").GetInt32() == 2160, "4K measurement retains lower option");
    var fact = new QualityFact {claimed=2160, play=1080, playAt=now-day*61, probe=2160, probeAt=now};
    Check(QualityStore.Effective(fact, now) == 2160, "probe never refreshes an expired playback");
    fact.playAt=now; fact.play=2160; fact.probe=720; fact.probeAt=now-day*8;
    Check(QualityStore.Effective(fact, now) == 2160, "playback never refreshes an expired probe");
    int ScoreAfter(long days) => JsonSerializer.SerializeToElement(QualityStore.ReadAt("movie_1", now + day*days))
        .GetProperty("providers").GetProperty("test").GetProperty("score").GetInt32();
    Check(ScoreAfter(15) > 0 && ScoreAfter(15) < Number("score"), "recent votes weigh more");
    Check(ScoreAfter(31) == 0, "old observations lose their vote");
    var untrusted = Report("play", 720); untrusted.version = 0;
    Check(QualityStore.Save(untrusted) && Read().GetProperty("rows").GetProperty(key).GetProperty("height").GetInt32() == 2160,
        "an old client cannot cast a vote for a downshift");
    var narrower = Report("probe"); narrower.available = new[] {2160};
    Check(QualityStore.Save(narrower) && Read().GetProperty("rows").GetProperty(key).GetProperty("available").GetArrayLength() == 2,
        "a repeated probe and play with narrower maps do not erase the lower option");
    var v1Probe = Report("probe", 720); v1Probe.version = 0; v1Probe.available = Array.Empty<int>();
    Check(QualityStore.Save(v1Probe) && Read().GetProperty("rows").GetProperty(key).GetProperty("height").GetInt32() == 2160,
        "a v1 probe of the default choice cannot overwrite v2 measurements");
    System.Threading.Thread.Sleep(3400);
    Check(File.ReadAllText(oldFile) == old && File.Exists("database/homelab-sync-quality-v2.json"), "old database unchanged after flush");
}
finally { Environment.CurrentDirectory = cwd; root.Delete(true); }
