using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace HomelabSync;

internal record TimingQuery(int id, int season, int episode, string imdb, bool anime, double duration)
{
    internal bool Valid => id > 0 && season is > 0 and <= 9999 && episode is > 0 and <= 99999
        && duration is 0 or >= 30 and <= 86400
        && (string.IsNullOrEmpty(imdb) || Regex.IsMatch(imdb, @"\Att[0-9]{7,8}\z"));
}

internal record TimingSegment(string type, double start, double end, bool trusted, string source);

// Only display lookups, no database, export, cookies or forwarding of account/stream data.
// https://skipdb.tv/terms and https://api.introdb.app/open-data/ (ODbL).
// TheIntroDB forbids shared aggregation. Anime Skip is opt-in with a private client ID.
internal sealed class Timings
{
    static readonly HttpClient client = new(new HttpClientHandler { UseCookies = false, AllowAutoRedirect = false })
    {
        MaxResponseContentBufferSize = 4 * 1024 * 1024
    };

    readonly Func<string, CancellationToken, Task<string>> get;
    readonly Func<string, CancellationToken, Task<string>> animeSkip;
    readonly Dictionary<TimingQuery, Entry> cache = new();
    readonly Queue<long> starts = new();
    class Entry
    {
        public Task<TimingSegment[]> task;
        public long expires;
    }

    internal Timings(Func<string, CancellationToken, Task<string>> fetch = null,
        Func<string, CancellationToken, Task<string>> graph = null)
    {
        get = fetch ?? ((url, token) => client.GetStringAsync(url, token));
        animeSkip = graph;
        if (fetch != null || graph != null) return;
        var id = Environment.GetEnvironmentVariable("ANIME_SKIP_CLIENT_ID");
        if (string.IsNullOrEmpty(id) || !Regex.IsMatch(id, @"\A[A-Za-z0-9_-]{1,128}\z")) return;
        animeSkip = async (body, token) => {
            using var request = new HttpRequestMessage(HttpMethod.Post, "https://api.anime-skip.com/graphql");
            request.Headers.Add("X-Client-ID", id);
            request.Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json");
            using var response = await client.SendAsync(request, token);
            response.EnsureSuccessStatusCode();
            return await response.Content.ReadAsStringAsync(token);
        };
    }

    internal Task<TimingSegment[]> Lookup(TimingQuery q)
    {
        if (!q.Valid) throw new ArgumentException(nameof(q));
        lock (cache)
        {
            long now = Environment.TickCount64;
            if (cache.TryGetValue(q, out var hit) && (hit.expires > now || !hit.task.IsCompleted)) return hit.task;
            // Each miss makes at most one SkipDB call. Stay below SkipDB's 120/min.
            while (starts.Count > 0 && starts.Peek() <= now - 60000) starts.Dequeue();
            if (starts.Count >= 60 || cache.Values.Count(x => !x.task.IsCompleted) >= 8)
                return Task.FromResult(Array.Empty<TimingSegment>());
            starts.Enqueue(now);
            if (cache.Count >= 512)
                cache.Remove(cache.Where(p => p.Value.task.IsCompleted).OrderBy(p => p.Value.expires).First().Key);
            var entry = new Entry();
            entry.task = Collect(q, entry);
            cache[q] = entry;
            return entry.task;
        }
    }

    async Task<TimingSegment[]> Collect(TimingQuery q, Entry entry)
    {
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(4));
        var sources = new List<Task<List<TimingSegment>>>();
        bool failed = false;
        var absent = new HashSet<string>();
        async Task<List<TimingSegment>> Read(Func<List<TimingSegment>, CancellationToken, Task> parse)
        {
            var rows = new List<TimingSegment>();
            try { await parse(rows, limit.Token); }
            catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException or JsonException or System.IO.IOException)
            {
                failed = true;
                rows.Clear();
            }
            return rows;
        }

        if (!string.IsNullOrEmpty(q.imdb))
        {
            string key = $"?imdb_id={q.imdb}&season={q.season}&episode={q.episode}";
            string length = q.duration > 0 ? "&duration=" + q.duration.ToString(CultureInfo.InvariantCulture) : "";
            sources.Add(Read(async (rows, token) => {
                using var doc = JsonDocument.Parse(await get("https://api.skipdb.tv/api/segments" + key + length, token));
                ParseTv(q, doc.RootElement, rows, true);
            }));
            sources.Add(Read(async (rows, token) => {
                using var doc = JsonDocument.Parse(await get("https://api.introdb.app/segments" + key, token));
                ParseTv(q, doc.RootElement, rows, false, absent);
            }));
        }
        if (q.anime)
        {
            var mapping = MapAnime(q, limit.Token);
            sources.Add(Read(async (rows, token) => {
                var ids = await mapping;
                if (ids.mal > 0) await AniSkip(q, ids.mal, rows, token);
            }));
            if (animeSkip != null && q.duration > 0) sources.Add(Read(async (rows, token) => {
                var ids = await mapping;
                if (ids.anilist > 0) await AnimeSkip(q, ids.anilist, rows, token);
            }));
        }
        var candidates = (await Task.WhenAll(sources)).SelectMany(x => x).ToList();
        var selected = Select(candidates, q.duration, absent);
        lock (cache)
            entry.expires = Environment.TickCount64 + (failed ? 30000 : selected.Length == 0 ? 300000 : 3600000);
        return selected;
    }

    static JsonElement Field(JsonElement obj, string name) =>
        obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(name, out var field) ? field : default;
    static double Number(JsonElement obj, string name) =>
        Field(obj, name) is { ValueKind: JsonValueKind.Number } n && n.TryGetDouble(out double value) ? value : double.NaN;
    static string Text(JsonElement obj, string name) =>
        Field(obj, name) is { ValueKind: JsonValueKind.String } s ? s.GetString() : "";

    static void ParseTv(TimingQuery q, JsonElement root, List<TimingSegment> rows, bool skip, HashSet<string> absent = null)
    {
        if (Text(root, "imdb_id") != q.imdb || Number(root, "season") != q.season ||
            Number(root, "episode") != q.episode) return;
        if (skip) root = Field(root, "segments");
        else if (Text(root, "media_type") != "tv" || Field(root, "is_movie").ValueKind != JsonValueKind.False) return;
        foreach (var name in new[] { "recap", "intro", "outro", "post_credits" })
        {
            if (!skip && Field(root, "no_" + name).ValueKind == JsonValueKind.True)
            {
                absent.Add(name == "outro" ? "credits" : name);
                continue;
            }
            var item = Field(root, name);
            string match = Text(item, "match");
            if (skip && match is not ("exact" or "shifted" or "agnostic")) continue;
            bool confident = Number(item, "confidence") is >= 0.9 and <= 1;
            if (name == "post_credits" && (skip || !confident || !(Number(item, "submission_count") >= 2))) continue;
            bool exact = skip && confident && match == "exact" && Field(item, "adjusted").ValueKind == JsonValueKind.False;
            string type = name switch { "outro" => "credits", "post_credits" => "postcredits", _ => name };
            Add(rows, q.duration, type, Number(item, "start_ms") / 1000, Number(item, "end_ms") / 1000,
                exact, skip ? "SkipDB" : "IntroDB");
        }
    }

    async Task<(int mal, int anilist)> MapAnime(TimingQuery q, CancellationToken token)
    {
        using var map = JsonDocument.Parse(await get($"https://api.ani.zip/mappings?themoviedb_id={q.id}", token));
        var ids = Field(map.RootElement, "mappings");
        var key = q.episode.ToString(CultureInfo.InvariantCulture);
        var ep = Field(Field(map.RootElement, "episodes"), key);
        if (Text(ids, "type") != "TV" || Field(ids, "themoviedb_id").ToString() != q.id.ToString(CultureInfo.InvariantCulture)
            || Number(ep, "seasonNumber") != q.season || Number(ep, "episodeNumber") != q.episode ||
            Field(ep, "episode").ToString() != key) return default;
        int Id(string name) => Field(ids, name) is { ValueKind: JsonValueKind.Number } field &&
            field.TryGetInt32(out int id) && id > 0 ? id : 0;
        return (Id("mal_id"), Id("anilist_id"));
    }

    async Task AniSkip(TimingQuery q, int mal, List<TimingSegment> rows, CancellationToken token)
    {
        string length = q.duration.ToString(CultureInfo.InvariantCulture);
        using var doc = JsonDocument.Parse(await get($"https://api.aniskip.com/v2/skip-times/{mal}/{q.episode}" +
            "?types[]=op&types[]=ed&types[]=recap&episodeLength=" + length, token));
        var results = Field(doc.RootElement, "results");
        if (Field(doc.RootElement, "found").ValueKind != JsonValueKind.True || results.ValueKind != JsonValueKind.Array) return;
        foreach (var item in results.EnumerateArray().Take(32))
        {
            var type = Text(item, "skipType") switch { "op" => "intro", "ed" => "credits", "recap" => "recap", _ => null };
            var span = Field(item, "interval");
            if (type == null || (q.duration > 0 && !(Math.Abs(Number(item, "episodeLength") - q.duration) <= 2))) continue;
            Add(rows, q.duration, type, Number(span, "startTime"), Number(span, "endTime"), false, "AniSkip");
        }
    }

    // Anime Skip uses AniList IDs, not MAL. Fetch only the selected episode's timestamps.
    async Task AnimeSkip(TimingQuery q, int anilist, List<TimingSegment> rows, CancellationToken token)
    {
        async Task<JsonDocument> Query(string query, string id) =>
            JsonDocument.Parse(await animeSkip(JsonSerializer.Serialize(new { query, variables = new { id } }), token));
        using var shows = await Query("query($id:String!){findShowsByExternalId(service:ANILIST,serviceId:$id){episodes{id season number}}}",
            anilist.ToString(CultureInfo.InvariantCulture));
        var matches = Field(Field(shows.RootElement, "data"), "findShowsByExternalId");
        if (Field(shows.RootElement, "errors").ValueKind != JsonValueKind.Undefined ||
            matches.ValueKind != JsonValueKind.Array || matches.GetArrayLength() != 1) return;
        var episodes = Field(matches[0], "episodes");
        if (episodes.ValueKind != JsonValueKind.Array) return;
        bool Same(JsonElement item) => Text(item, "season") == q.season.ToString(CultureInfo.InvariantCulture) &&
            Text(item, "number") == q.episode.ToString(CultureInfo.InvariantCulture);
        var found = episodes.EnumerateArray().Where(Same).Take(2).ToArray();
        if (found.Length != 1 || !Guid.TryParse(Text(found[0], "id"), out var id)) return;
        using var doc = await Query("query($id:ID!){findEpisode(episodeId:$id){id season number baseDuration timestamps{at type{name}}}}", id.ToString());
        var episode = Field(Field(doc.RootElement, "data"), "findEpisode");
        var stamps = Field(episode, "timestamps");
        if (Field(doc.RootElement, "errors").ValueKind != JsonValueKind.Undefined ||
            Text(episode, "id") != id.ToString() || !Same(episode) ||
            !(Math.Abs(Number(episode, "baseDuration") - q.duration) <= 2) ||
            stamps.ValueKind != JsonValueKind.Array || stamps.GetArrayLength() > 128) return;
        var ordered = stamps.EnumerateArray().OrderBy(t => Number(t, "at")).ToArray();
        // A stamp marks the start of a section. Mixed intros/credits may contain plot.
        for (int i = 0; i < ordered.Length; i++)
        {
            string type = Text(Field(ordered[i], "type"), "name") switch {
                "Intro" or "New Intro" => "intro", "Recap" => "recap",
                "Credits" or "New Credits" => "credits", _ => null
            };
            if (type == null || i + 1 == ordered.Length && type != "credits") continue;
            double end = i + 1 == ordered.Length ? q.duration : Number(ordered[i + 1], "at");
            Add(rows, q.duration, type, Number(ordered[i], "at"), end, false, "Anime Skip");
        }
    }

    static void Add(List<TimingSegment> rows, double duration, string type, double start, double end, bool exact, string source)
    {
        bool head = type is "intro" or "recap";
        if (duration > 0 && end > duration + 2) return;
        if (duration > 0) end = Math.Min(duration, end);
        if (!(start >= 0 && end <= 86400 && end - start >= 3 && end - start <= (head ? 300 : 900))) return;
        if (duration > 0 && (end - start >= duration / 2 ||
            (head ? end > duration / 2 : start < duration / 2))) return;
        rows.Add(new(type, start, end, exact && duration > 0, source));
    }

    static double Overlap(TimingSegment a, TimingSegment b) => Math.Min(a.end, b.end) - Math.Max(a.start, b.start);

    static TimingSegment[] Select(List<TimingSegment> rows, double duration, HashSet<string> absent)
    {
        var result = new List<TimingSegment>();
        var dropped = new List<TimingSegment>();
        var recap = rows.Where(s => s.type == "recap").OrderByDescending(s => s.trusted).FirstOrDefault();
        foreach (var group in rows.Where(s => s.type != "postcredits").GroupBy(s => s.type))
            foreach (var row in group.OrderByDescending(s => s.trusted))
            {
                bool intro = row.type == "intro";
                // Providers sometimes label the recap as an intro. The recap prompt already covers it.
                if (intro && recap != null && Overlap(row, recap) >= 0.9 * (row.end - row.start))
                {
                    dropped.Add(row);
                    continue;
                }
                // An episode can have several separate intros, but only one segment of any other type.
                if (result.Any(s => s.type == row.type && (!intro || Overlap(s, row) > 0))) continue;
                bool agreed = !absent.Contains(row.type) &&
                    group.All(s => Math.Abs(s.start - row.start) <= 2 && Math.Abs(s.end - row.end) <= 2);
                result.Add(row with { trusted = row.trusted && agreed });
            }
        // Require independent evidence of the same cut before offering a scene jump.
        var scene = rows.FirstOrDefault(s => s.type == "postcredits");
        var credits = result.FindIndex(s => s.type == "credits");
        if (scene != null && credits >= 0 && duration > 0 && scene.start >= result[credits].start + 3 &&
            scene.start <= result[credits].end + 2 && result[credits].trusted &&
            Math.Abs(result[credits].end - duration) <= 2)
        {
            result[credits] = result[credits] with { end = scene.start };
            result.Add(scene with { trusted = true });
        }
        if (credits >= 0) result[credits] = result[credits] with { trusted = false };
        // Conflicting labels stay manual, even when one of them was dropped.
        return result.OrderBy(s => s.start).Select(s => result.Concat(dropped).Any(other =>
            s.type != other.type && s.start < other.end && s.end > other.start)
                ? s with { trusted = false } : s).ToArray();
    }
}
