using HomelabSync;
using System;
using System.IO;
using System.Linq;
using System.Text.Json;

var original = Directory.GetCurrentDirectory();
var temporary = Directory.CreateTempSubdirectory("resume-test-");
try
{
    Directory.SetCurrentDirectory(temporary.FullName);
    const string scope = "fixture";
    long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    ResumeItem Change(string revision, int position, long when = 0) => new ResumeItem {
        card = "movie_42", timeline = "42", torrent = new string('b', 40), index = 1, duration = 120,
        position = position, observed = when == 0 ? now : when, baseRevision = revision
    };
    void Check(bool success, string name)
    {
        if (!success) throw new Exception(name);
        Console.WriteLine("PASS " + name);
    }
    SaveResult Save(ResumeItem change) => ResumeStore.Save(scope, change);
    ResumeItem Current() => ResumeStore.Read(scope).Single();

    Check(Save(Change(null, 10)) == null, "v2 requires predecessor");
    SaveResult Legacy(ResumeItem change) => ResumeStore.Save("legacy", change, true);
    Check(!Legacy(Change(null, 10)).stale && !Legacy(Change(null, 11, now + 1)).stale, "legacy progress");
    Check(Legacy(Change(null, 12, now - 380000)).stale && Legacy(Remove(null)).stale, "legacy retry and blind dismissal blocked");
    var first = Save(Change("0", 10));
    Check(first.ok && Current().revision == first.revision, "create");
    Check(ResumeStore.Save(scope, Change(null, 20, now + 1), true).stale, "legacy cannot replace versioned data");
    var second = Save(Change(first.revision, 70));
    Check(Save(Change(first.revision, 20, now - 380000)).stale && Current().position == 70, "380s late write");
    Check(Save(Change(first.revision, 20, now + 380000)).stale, "fast clock");
    ResumeItem Remove(string revision) => new ResumeItem { card = "movie_42", deleted = true, baseRevision = revision, observed = now };
    Check(Save(Remove(first.revision)).stale && Current().position == 70, "stale delete");
    var deleted = Save(Remove(second.revision));
    Check(Current().deleted && Save(Change(second.revision, 70)).stale, "retry after deletion");
    Check(Save(Remove(second.revision)).revision == deleted.revision && Current().deleted, "lost delete response");
    var rewind = Save(Change(deleted.revision, 5, now - 380000));
    var retry = Save(Change(deleted.revision, 5, now - 380000));
    Check(rewind.ok && !retry.stale && retry.revision == rewind.revision && rewind.observed == retry.observed &&
        rewind.observed >= now && Current().position == 5, "offline restart and idempotent retry after skew correction");
    Check(Save(Remove(second.revision)).stale && !Current().deleted, "old delete replay");
    var results = Enumerable.Range(11, 10).AsParallel().Select(position => Save(Change(rewind.revision, position))).ToArray();
    Check(results.Count(result => !result.stale) == 1, "concurrent writers");
    var file = Directory.GetFiles("database", "*.json", SearchOption.AllDirectories).Single(path => File.ReadAllText(path).Contains(Current().revision));
    File.WriteAllText(file, JsonSerializer.Serialize(new[] { Change(null, 40) }));
    var legacy = Current();
    Check(legacy.revision != null && legacy.revision == Current().revision && !Save(Change(legacy.revision, 10)).stale &&
        Current().position == 10, "legacy data remains usable");
    for (int id = 100; id < 150; id++)
    {
        var seed = Change("0", 40);
        seed.card = "movie_" + id;
        ResumeStore.Save("full", seed);
    }
    var delayed = ResumeStore.Save("full", Change("0", 23, now - 240000));
    var rows = ResumeStore.Read("full");
    Check(rows.Length == 50 && rows.Any(row => row.revision == delayed.revision) &&
        !ResumeStore.Save("full", Change(delayed.revision, 26)).stale, "a 51st delayed card keeps its acknowledged revision");
}
finally
{
    Directory.SetCurrentDirectory(original);
    temporary.Delete(true);
}
