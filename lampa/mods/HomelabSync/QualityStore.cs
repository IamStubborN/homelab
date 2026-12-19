using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;

namespace HomelabSync;

// One observation: the height a source claimed for a row and the height found by a manifest
// probe or seen while playing it.
public class QualityReport
{
    public int version { get; set; }
    public int[] available { get; set; } = Array.Empty<int>();
    public int selected { get; set; }
    public int? startupMs { get; set; }
    public int stalls { get; set; }
    public string error { get; set; }
    public string card { get; set; }
    public string provider { get; set; }
    public int season { get; set; }
    public string voice { get; set; }
    public int claimed { get; set; }
    public int measured { get; set; }
    public string source { get; set; }
}
public class QualityFact
{
    public int claimed { get; set; }
    public long probeAt { get; set; }
    public long playAt { get; set; }
    public Dictionary<int, long> availableUntil { get; set; } = new();
    public int probe { get; set; }
    public int play { get; set; }
    public long at { get; set; }
}
public class QualityTitle
{
    public long at { get; set; }
    public Dictionary<string, QualityFact> rows { get; set; } = new();
}
public class QualitySample
{
    public long at { get; set; }
    public string error { get; set; }
    public int? startupMs { get; set; }
    public int stalls { get; set; }
}
public class ProviderRating
{
    // total and inflated are distinct rows with a claimed maximum (v1 contract).
    public int samples { get; set; }
    public int score { get; set; }
    public long at { get; set; }
    public int successes { get; set; }
    public int? startupMs { get; set; }
    public int stalls { get; set; }
    public Dictionary<string, int> errors { get; set; } = new() { ["source"] = 0, ["decode"] = 0 };
    public int total { get; set; }
    public int inflated { get; set; }
}
public class QualityData
{
    public int version { get; set; } = 2;
    public Dictionary<string, List<QualitySample>> samples { get; set; } = new();
    public Dictionary<string, QualityTitle> titles { get; set; } = new();
}

// Facts about sources, not about people: shared by every profile of this Lampac.
public static class QualityStore
{
    static readonly object gate = new();
    static readonly int[] Heights = { 0, 360, 480, 576, 720, 1080, 1440, 2160 };
    const int MaxTitles = 2000, MaxRows = 120;
    const long Ttl = 60L * 24 * 3600 * 1000, ProbeTtl = 7L * 24 * 3600 * 1000;
    const long Window = 30L * 24 * 3600 * 1000;
    static string FileName => Path.Combine("database", "homelab-sync-quality-v2.json");
    static object legacy;

    // Old playback reports cannot distinguish a downshift from a false claim.
    // Count them for the audit, leaving the original file intact for rollback.
    static object Legacy()
    {
        var path = Path.Combine("database", "homelab-sync-quality.json");
        try
        {
            var old = File.Exists(path) ? JsonSerializer.Deserialize<QualityData>(File.ReadAllText(path)) : null;
            var rows = old?.titles?.Values.Where(t => t?.rows != null).SelectMany(t => t.rows.Values).Where(f => f != null).ToList() ?? new();
            return new { play = rows.Count(f => f.play > 0), probe = rows.Count(f => f.probe > 0),
                ambiguous = rows.Count(f => f.play > 0 && f.play < f.claimed) };
        }
        catch (Exception error) when (error is JsonException || error is IOException || error is UnauthorizedAccessException)
        { return new { unreadable = true }; }
    }
    static QualityData cache;

    static bool Match(string text, string pattern) => text != null && System.Text.RegularExpressions.Regex.IsMatch(text, pattern);
    public static bool Valid(QualityReport report) =>
        report != null && Match(report.card, @"^(tv|movie)_[1-9][0-9]{0,10}$") && Match(report.provider, @"^[a-zA-Z0-9_.\-]{1,80}$") &&
        report.season >= 0 && report.season <= 9999 && report.voice != null && report.voice.Length <= 200 &&
        report.version is 0 or 1 or 2 && Heights.Contains(report.claimed) && Heights.Contains(report.measured) &&
        report.available != null && report.available.Length <= 7 && report.available.All(h => h > 0 && Heights.Contains(h)) &&
        Heights.Contains(report.selected) && (report.selected == 0 || report.selected >= Math.Max(report.claimed, report.available.DefaultIfEmpty().Max())) &&
        report.startupMs is null or (>= 0 and <= 300000) && report.stalls is >= 0 and <= 100 &&
        (report.source == "error" ? report.version == 2 && report.measured == 0 && report.error is "source" or "decode" :
            report.error == null && report.measured > 0 && report.source is "probe" or "play");
    // Two variants of one voice that name different qualities (4K and 1080p) stay apart.
    static string Key(QualityReport report) => report.provider.ToLowerInvariant() + "|" + report.season + "|" + report.voice.Trim().ToLowerInvariant() + "|" + report.claimed;
    // The lower measurement wins: a manifest can name a height its picture does not have.
    public static int Effective(QualityFact fact, long now)
    {
        var play = now - fact.playAt < Ttl ? fact.play : 0;
        var probe = now - fact.probeAt < ProbeTtl ? fact.probe : 0;
        return play > 0 && (probe == 0 || play < probe) ? play : probe;
    }

    static QualityData Load()
    {
        if (cache != null) return cache;
        try { cache = File.Exists(FileName) ? JsonSerializer.Deserialize<QualityData>(File.ReadAllText(FileName)) : null; }
        catch (Exception error) when (error is JsonException || error is IOException || error is UnauthorizedAccessException)
        {
            try { File.Move(FileName, FileName + ".corrupt-" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), true); } catch (IOException) { }
        }
        cache ??= new QualityData();
        cache.titles ??= new();
        cache.samples ??= new();
        return cache;
    }

    // A definite source error counts against availability. Decoder errors can be
    // device-specific. A fast, uninterrupted start earns a bonus, never a penalty.
    static ProviderRating Rate(IEnumerable<QualitySample> history, long now)
    {
        var result = new ProviderRating();
        double points = 0;
        int timed = 0, duration = 0;
        foreach (var sample in history)
        {
            long age = now - sample.at;
            if (age < 0 || age >= Window) continue;
            if (sample.error != null) result.errors[sample.error]++;
            if (sample.error == "decode") continue;
            result.samples++;
            result.at = Math.Max(result.at, sample.at);
            double weight = 1 - (double)age / Window;
            if (sample.error == "source") { points -= 50 * weight; continue; }
            result.successes++;
            result.stalls += sample.stalls;
            if (sample.startupMs.HasValue) { duration += sample.startupMs.Value; timed++; }
            points += weight * (30 + (sample.startupMs <= 5000 ? 10 : 0) + (sample.stalls == 0 ? 10 : 0));
        }
        if (timed > 0) result.startupMs = duration / timed;
        if (result.samples >= 3) result.score = (int)Math.Round(points / result.samples);
        return result;
    }

    public static object Read(string card) => ReadAt(card, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());

    internal static object ReadAt(string card, long now)
    {
        lock (gate)
        {
            var data = Load();
            var rows = new Dictionary<string, object>();
            var providers = data.samples.ToDictionary(p => p.Key, p => Rate(p.Value, now));
            foreach (var title in data.titles)
            foreach (var pair in title.Value.rows)
            {
                var fact = pair.Value;
                int height = Effective(fact, now);
                if (height == 0) continue;
                bool playback = now - fact.playAt < Ttl && height == fact.play;
                if (title.Key == card)
                {
                    var available = fact.availableUntil.Where(p => p.Value > now).Select(p => p.Key).OrderByDescending(h => h).ToArray();
                    rows[pair.Key] = new { height, fact.claimed, available, source = playback ? "play" : "probe" };
                }
                if (fact.claimed <= 0 || now - (playback ? fact.playAt : fact.probeAt) >= Window) continue;
                var provider = pair.Key[..pair.Key.IndexOf('|')];
                if (!providers.TryGetValue(provider, out var rating)) providers[provider] = rating = new ProviderRating();
                rating.total++;
                if (height < fact.claimed) rating.inflated++;
            }
            legacy ??= Legacy();
            return new { version = 1, rows, providers, legacy };
        }
    }

    public static bool Save(QualityReport report)
    {
        if (!Valid(report)) return false;
        // Older players and probes may report the default or selected stream as the maximum.
        if (report.version < 2) return true;
        lock (gate)
        {
            var data = Load();
            long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (report.source != "probe")
            {
                var provider = report.provider.ToLowerInvariant();
                if (!data.samples.TryGetValue(provider, out var history))
                {
                    if (data.samples.Count >= 256)
                        data.samples.Remove(data.samples.OrderBy(p => p.Value.Last().at).First().Key);
                    data.samples[provider] = history = new();
                }
                history.Add(new QualitySample { at = now, error = report.error, startupMs = report.startupMs, stalls = report.stalls });
                if (history.Count > 100) history.RemoveAt(0);
            }
            if (report.source != "error") SaveFact(data, report, now);
            if (!flushing) { flushing = true; System.Threading.Tasks.Task.Delay(3000).ContinueWith(_ => Flush()); }
            return true;
        }
    }

    static void SaveFact(QualityData data, QualityReport report, long now)
    {
        if (!data.titles.TryGetValue(report.card, out var title)) data.titles[report.card] = title = new QualityTitle();
        var key = Key(report);
        if (!title.rows.TryGetValue(key, out var fact))
        {
            if (title.rows.Count >= MaxRows) title.rows.Remove(title.rows.OrderBy(r => r.Value.at).First().Key);
            title.rows[key] = fact = new QualityFact();
        }
        if (report.claimed > 0) fact.claimed = report.claimed;
        if (report.source == "play") { fact.play = report.measured; fact.playAt = now; }
        else { fact.probe = report.measured; fact.probeAt = now; }
        // A narrower map cannot invalidate or refresh an option it does not mention.
        long until = now + (report.source == "play" ? Ttl : ProbeTtl);
        foreach (var height in report.available)
            if (!fact.availableUntil.TryGetValue(height, out long previous) || until > previous)
                fact.availableUntil[height] = until;
        fact.at = title.at = now;
        if (data.titles.Count > MaxTitles)
            foreach (var old in data.titles.OrderBy(t => t.Value.at).Take(data.titles.Count - MaxTitles).Select(t => t.Key).ToList()) data.titles.Remove(old);
    }

    static bool flushing;
    static void Flush()
    {
        lock (gate)
        {
            flushing = false;
            try
            {
                Directory.CreateDirectory("database");
                var temporary = FileName + ".tmp";
                try
                {
                    using (var stream = new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None))
                    { JsonSerializer.Serialize(stream, cache); stream.Flush(true); }
                    File.Move(temporary, FileName, true);
                }
                finally { if (File.Exists(temporary)) File.Delete(temporary); }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
