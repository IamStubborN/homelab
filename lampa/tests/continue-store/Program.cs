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
    await HistoryRouteTests.Run();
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
    ResumeItem Current() => ResumeStore.Read(scope).Single(item => item.card == "movie_42");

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
    var series = Change("0", 115);
    series.card = "tv_2"; series.season = 1; series.episode = 2;
    var version = Save(series);
    var query = new HomeQuery {
        native = new[] {new HomeProgress {card = "movie_3", position = 12, duration = 100, observed = now}},
        schedules = new() { ["tv_2"] = new HomeSchedule {
            seasons = new() { [1] = 2, [2] = 1 },
            aired = new HomeEpisode {season = 2, episode = 1, date = "2099-01-01"}
        }}
    };
    var home = HomeStore.Read(scope, query);
    Check(home.fresh.Single().next.season == 2 && home.watching.Length == 2 &&
          home.items.Single(i => i.card == series.card).revision == version.revision, "two rows share original versions");
    query.schedules["tv_2"].seasons[2] = 3;
    query.schedules["tv_2"].aired.episode = 3;
    var behind = HomeStore.Read(scope, query);
    Check(behind.fresh.Length == 0 && behind.watching.Single(i => i.card == "tv_2").next.season == 2, "a later new episode does not make the next one new");
    query.schedules["tv_2"].nextAired = new HomeEpisode {season = 2, episode = 1, date = "2099-01-01"};
    Check(HomeStore.Read(scope, query).fresh.Single().next.episode == 1, "the next episode with its own later air date is new");
    query.schedules["tv_2"].nextAired.date = "2001-01-01";
    Check(HomeStore.Read(scope, query).fresh.Length == 0, "an old next episode stays in the watching row");
    query.schedules["tv_2"].aired.season = 1;
    Check(HomeStore.Read(scope, query).fresh.Length == 0 && ResumeStore.Read(scope).Length == 2, "announced episode hidden, native never saved");
    Check(HomeStore.Read("other", new HomeQuery()).items.Length == 0, "rows isolated by profile");
    var native = new HomeQuery {native = Enumerable.Range(1, 300).Select(id =>
        new HomeProgress {card = "movie_" + id, position = 90, duration = 100, observed = now + id}).ToArray()};
    var empty = HomeStore.Read("other", native);
    Check(empty.fresh.Length == 0 && empty.watching.Length == 0, "300 finished movies filtered on server");
    foreach (var progress in native.native) progress.position = 10;
    var active = HomeStore.Read("other", native);
    Check(active.watching.Length == 20 && active.watching.First().card == "movie_300", "20 newest cards");
    native.native = new[] {new HomeProgress {card = "tv_9", position = 95, duration = 100, observed = now, season = 0, episode = 2}};
    native.schedules = new() { ["tv_9"] = new HomeSchedule {seasons = new() { [0] = 2, [1] = 5 }} };
    Check(HomeStore.Read("other", native).watching.Length == 0, "specials stay separate");
    native.native[0].season = 3;
    Check(HomeStore.Read("other", native).watching.Single().next.episode == 3, "provider season missing in TMDB");
    var yearly = Change("0", 115);
    yearly.card = "tv_7"; yearly.season = 2024; yearly.episode = 5;
    Check(ResumeStore.Save("yearly", yearly).ok && HomeStore.Read("yearly", new HomeQuery { schedules = new() {
        ["tv_7"] = new HomeSchedule {seasons = new() { [2024] = 5, [2025] = 3 }} }}).watching.Single().next.season == 2025, "season numbered by year");
    Check(Save(new ResumeItem {card = series.card, deleted = true, baseRevision = version.revision}).ok &&
          HomeStore.Read(scope, query).watching.Length == 2, "projection leaves dismissal predecessor intact");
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
