using HomelabSync;

void Check(bool ok, string description)
{
    if (!ok) throw new Exception(description);
    Console.WriteLine(description);
}

var show = new TimingQuery(10, 1, 2, "tt1234567", false, 1200);
Check(show.Valid && !(show with { imdb = "tt1234567&uid=X" }).Valid &&
    !(show with { duration = double.NaN }).Valid && !(show with { episode = 0 }).Valid, "validate inputs");

const string skip = """
{"imdb_id":"tt1234567","season":1,"episode":2,"segments":{
 "intro":{"start_ms":30000,"end_ms":60000,"match":"exact","adjusted":false,"confidence":0.93},
 "outro":{"start_ms":1120000,"end_ms":1200000,"match":"exact","adjusted":false,"confidence":0.95}}}
""";
const string intro = """
{"imdb_id":"tt1234567","season":1,"episode":2,"media_type":"tv","is_movie":false,
 "recap":{"start_ms":0,"end_ms":20000,"confidence":1},
 "post_credits":{"start_ms":1150000,"end_ms":1190000,"confidence":1,"submission_count":2}}
""";
var urls = new List<string>();
var gate = new TaskCompletionSource();
var service = new Timings(async (url, token) => {
    urls.Add(url);
    await gate.Task.WaitAsync(token);
    return url.Contains("skipdb.tv") ? skip : intro;
});
var first = service.Lookup(show);
var second = service.Lookup(show);
gate.SetResult();
var rows = await first;
await second;
await service.Lookup(show);
Check(urls.Count == 2 && urls.Any(u => u.Contains("duration=1200")) && urls.All(u => !u.Contains("uid")), "share pending and warm lookups");
Check(rows.Length == 4 && rows.Single(s => s.type == "intro").trusted && rows.Single(s => s.type == "postcredits").trusted && rows.Single(s => s.type == "credits").end == 1150, "combine providers and protect the confirmed post-credits scene");
Check(!(await service.Lookup(show with { duration = 0 })).Any(s => s.trusted || s.type == "postcredits"), "unknown cut never enables automatic skips or scenes");

Task<TimingSegment[]> Read(string a, string b) =>
    new Timings((url, _) => Task.FromResult(url.Contains("skipdb.tv") ? a : b)).Lookup(show);
Check((await Read(skip.Replace("episode\":2", "episode\":3"), "{")).Length == 0, "reject wrong episode and invalid JSON");
Check((await Read(skip.Replace("exact", "out-of-range"), intro)).Length == 1, "reject different cut and orphan scene");
Check(!(await Read(skip, intro.Replace("recap", "intro"))).Any(s => s.trusted && s.type == "intro"), "provider disagreement blocks auto");
Check(!(await Read(skip.Replace("0.93", "0.5"), "{}")).Any(s => s.trusted && s.type == "intro"), "low confidence stays manual");
Check((await Read(skip.Replace("60000", "1201000"), "{}")).Length == 1, "drop oversized intervals");
Check((await Read("{", intro)).Single().type == "recap", "partial failure preserves other source");

const string map = """
{"mappings":{"themoviedb_id":"10","mal_id":100,"type":"TV"},"episodes":{"2":{"seasonNumber":1,"episodeNumber":2,"episode":"2"}}}
""";
const string ani = """
{"found":true,"results":[{"skipType":"op","interval":{"startTime":0,"endTime":90},"episodeLength":1201},
 {"skipType":"ed","interval":{"startTime":1100,"endTime":1190},"episodeLength":1310},
 {"skipType":"recap","interval":{}}]}
""";
var anime = show with { anime = true, imdb = null };
var calls = new List<string>();
var aniskip = new Timings((url, _) => {
    calls.Add(url);
    return Task.FromResult(url.Contains("ani.zip") ? map : ani);
});
Check((await aniskip.Lookup(anime)).Single() is { type: "intro", trusted: false } &&
    calls.Last().Contains("/100/2?"), "match MAL number, validate cut and reject empty interval");
Check((await aniskip.Lookup(anime with { season = 2 })).Length == 0 &&
    calls.Count(u => u.Contains("aniskip.com")) == 1, "never guess a season mapping");
Check(!(await Read(skip.Replace("exact", "shifted"), intro)).Any(s => s.type == "postcredits"), "a shifted cut cannot confirm a scene");
Check(!(await Read(skip, intro.Replace("\"recap\"", "\"no_intro\":true,\"recap\""))).Any(s => s.trusted && s.type == "intro"), "confirmed absence blocks automatic skip");
var timeout = new Timings((url, _) => url.Contains("skipdb.tv")
    ? Task.FromException<string>(new TaskCanceledException()) : Task.FromResult(intro));
Check((await timeout.Lookup(show)).Single().type == "recap", "one timeout does not discard independent answers");
Check(!(await Read(skip, intro.Replace("20000,", "40000,"))).Any(s => s.type == "intro" && s.trusted), "overlap prevents auto");
Check(!(await Read(skip, intro.Replace("\"submission_count\":2", "\"submission_count\":1"))).Any(s => s.type == "postcredits"),
    "single submission is insufficient for a scene");
Check((await Read(skip.Replace("1120000", "1199000").Replace("1200000", "1202000"), "{}")).Length == 1,
    "validate minimum length after clipping a rounded endpoint");

const string listing = """
{"data":{"findShowsByExternalId":[{"episodes":[
  {"id":"00000000-0000-4000-8000-000000000001","season":"1","number":"2"}
]}]}}
""";
const string episode = """
{"data":{"findEpisode":{"id":"00000000-0000-4000-8000-000000000001","season":"1","number":"2","baseDuration":1200,
 "timestamps":[{"at":1100,"type":{"name":"Credits"}},{"at":20,"type":{"name":"Intro"}},
  {"at":0,"type":{"name":"Recap"}},{"at":100,"type":{"name":"Canon"}},{"at":1180,"type":{"name":"Must Watch"}}]}}}
""";
var mapped = map.Replace("\"mal_id\":100", "\"mal_id\":100,\"anilist_id\":321");
var queries = new List<string>();
Timings WithGraph(string shows, string details, string other = "{}") =>
    new Timings((url, _) => Task.FromResult(url.Contains("ani.zip") ? mapped : other),
        (body, _) => {
            queries.Add(body);
            return Task.FromResult(body.Contains("findShowsByExternalId") ? shows : details);
        });
var graph = WithGraph(listing, episode);
var parts = await graph.Lookup(anime);
await graph.Lookup(anime);
Check(queries.Count == 2 && queries[0].Contains("\"id\":\"321\"") && queries[1].Contains("00000000-0000-4000-8000-000000000001"),
    "use AniList and then the unique episode ID, reusing cached results");
Check(parts.Length == 3 && parts.All(p => p.source == "Anime Skip" && !p.trusted) &&
    parts[0] is { type: "recap", start: 0, end: 20 } && parts[1] is { type: "intro", start: 20, end: 100 } &&
    parts[2] is { type: "credits", end: 1180 }, "sort Anime Skip stamps, preserve post-credit content and stay manual");
await graph.Lookup(anime with { season = 2 });
await graph.Lookup(anime with { duration = 0 });
Check(queries.Count == 2, "skip Anime Skip when the mapping or cut is unknown");
const string ambiguous = """
{"data":{"findShowsByExternalId":[{"episodes":[
  {"id":"00000000-0000-4000-8000-000000000001","season":"1","number":"2"},
  {"id":"00000000-0000-4000-8000-000000000002","season":"1","number":"2"}
]}]}}
""";
Check((await WithGraph(ambiguous, episode).Lookup(anime)).Length == 0 &&
    queries.Count == 3, "reject ambiguous episode matches before fetching stamps");
Check((await WithGraph(listing, episode.Replace("1200", "1240")).Lookup(anime)).Length == 0, "reject a different cut");
Check((await WithGraph(listing, episode.Replace("Intro", "Mixed Intro")).Lookup(anime)).All(p => p.type != "intro"),
    "do not skip a mixed intro");
Check((await WithGraph(listing, "{", ani).Lookup(anime)).Single().source == "AniSkip",
    "a broken Anime Skip response does not hide AniSkip results");

// Real answers for one show: SkipDB labels the recap as an intro, IntroDB has the title sequence after it.
string Tv(string body) => "{\"imdb_id\":\"tt1234567\",\"season\":1,\"episode\":2," + body + "}";
string Part(string name, double start, double end, string match = "exact", double confidence = 0.9) =>
    FormattableString.Invariant($"\"{name}\":{{\"start_ms\":{start * 1000},\"end_ms\":{end * 1000},\"match\":\"{match}\",\"adjusted\":false,\"confidence\":{confidence}}}");
Task<TimingSegment[]> Two(double duration, string skipdb, string introdb) => new Timings((url, _) => Task.FromResult(
    url.Contains("skipdb.tv") ? Tv("\"segments\":{" + skipdb + "}") : Tv("\"media_type\":\"tv\",\"is_movie\":false," + introdb)))
    .Lookup(show with { duration = duration });
var mislabelled = await Two(3643.6, Part("intro", 7, 81.6) + "," + Part("recap", 6, 80), Part("intro", 88.909, 189) + "," + Part("recap", 5, 88));
Check(mislabelled.Length == 2 && mislabelled[0].type == "recap" && mislabelled[1] is { type: "intro", start: 88.909, end: 189, trusted: false },
    "a recap labelled as an intro does not hide the title sequence");
mislabelled = await Two(3234, Part("intro", 10.2, 86.9, "agnostic", 0.75) + "," + Part("recap", 0, 87, "agnostic", 0.77), Part("intro", 88, 194) + "," + Part("recap", 0, 87));
Check(mislabelled.Length == 2 && mislabelled[0].type == "recap" && mislabelled[1] is { type: "intro", start: 88, end: 194 },
    "the same holds for a cut SkipDB cannot confirm");
var pair = await Two(3000, Part("intro", 7, 60), Part("intro", 90, 190));
Check(pair.Length == 2 && pair.All(s => s.type == "intro" && !s.trusted) && pair[0].end == 60 && pair[1].start == 90,
    "separate intros are all offered, manually");
Check((await Two(3000, Part("intro", 7, 60), Part("intro", 9, 61))).Single() is { start: 7, trusted: true },
    "overlapping intros stay one prompt");
Check((await Two(3000, Part("intro", 57, 67), Part("recap", 4, 60))).Length == 2, "an intro that only touches the recap is kept");
mislabelled = await Two(3000, Part("intro", 7, 90) + "," + Part("recap", 6, 90), Part("intro", 88.9, 189));
Check(mislabelled.Length == 2 && mislabelled[1] is { type: "intro", start: 88.9, end: 189 }, "a mislabelled recap that runs into the title sequence is dropped first");
mislabelled = await Two(3000, Part("intro", 7, 81.6) + "," + Part("recap", 6, 80), "\"intro\":null");
Check(mislabelled.Single() is { type: "recap", trusted: false }, "dropping a mislabelled intro does not make the recap automatic");
mislabelled = await Two(3000, Part("intro", 7, 81.6) + "," + Part("recap", 6, 80), Part("intro", 88.9, 189) + "," + Part("recap", 6, 81));
Check(mislabelled.Length == 2 && mislabelled.All(s => !s.trusted), "nor does a title sequence after it");
