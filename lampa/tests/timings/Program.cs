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
