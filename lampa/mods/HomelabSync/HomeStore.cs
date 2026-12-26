using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;

namespace HomelabSync;

public class HomeEpisode
{
    public int season { get; set; }
    public int episode { get; set; }
    public string date { get; set; }
}

public class HomeSchedule
{
    public Dictionary<int, int> seasons { get; set; }
    public HomeEpisode aired { get; set; }
    // The next unwatched episode, sent only when it is not the last aired one.
    public HomeEpisode nextAired { get; set; }
}

public class HomeProgress
{
    public string card { get; set; }
    public int? season { get; set; }
    public int episode { get; set; }
    public double position { get; set; }
    public double duration { get; set; }
    public long observed { get; set; }
}

public class HomeQuery
{
    public HomeProgress[] native { get; set; }
    public Dictionary<string, HomeSchedule> schedules { get; set; }
}

public class HomeTile
{
    public string card { get; set; }
    public HomeEpisode next { get; set; }
}

public class HomeRows
{
    public int version => 1;
    public ResumeItem[] items { get; set; }
    public HomeTile[] watching { get; set; }
    public HomeTile[] fresh { get; set; }
}

public static class HomeStore
{
    // The TMDB schedule and TimeCode-only cards are hints for this response.
    // Always return the complete, unchanged ledger (including tombstones)
    // from the same read as the row decisions.
    public static HomeRows Read(string scope, HomeQuery query)
    {
        var items = ResumeStore.Read(scope);
        var seen = items.Select(i => i.card).ToHashSet();
        var candidates = items.Where(i => !i.deleted).Select(i => new HomeProgress {
            card = i.card, season = i.season, episode = i.episode, position = i.position,
            duration = i.duration, observed = i.observed
        }).Concat((query.native ?? Array.Empty<HomeProgress>()).Where(i =>
            i?.card != null && Regex.IsMatch(i.card, @"^(tv|movie)_[0-9]{1,11}\z") && seen.Add(i.card)));
        var watching = new List<HomeTile>();
        var fresh = new List<HomeTile>();
        foreach (var item in candidates.OrderByDescending(i => i.observed))
        {
            if (!(item.duration > 0) || item.position < 0) continue;
            var tile = new HomeTile {card = item.card};
            if (item.position / item.duration < .9)
            {
                if (item.position > 1) watching.Add(tile);
                continue;
            }
            if (!item.card.StartsWith("tv_") || item.season is null or < 0 or > 9999 || item.episode is < 1 or > 99999) continue;
            int season = item.season.Value;
            var schedule = query.schedules?.GetValueOrDefault(item.card);
            var sizes = schedule?.seasons;
            int? count = sizes != null && sizes.TryGetValue(season, out int size) ? size : null;
            if (count == 0) continue;
            var next = new HomeEpisode {season = season, episode = item.episode + 1};
            if (count > 0 && item.episode >= count)
            {
                if (season == 0) continue;
                next.season = sizes.Where(p => p.Key > season && p.Key <= 9999 && p.Value > 0)
                    .Select(p => p.Key).DefaultIfEmpty().Min();
                if (next.season == 0) continue;
                next.episode = 1;
            }
            tile.next = next;
            // A provider can split TMDB's season. Only apply the air-date
            // boundary when the numbering agrees.
            var aired = schedule?.aired;
            if (next.season > 0 && (sizes == null || count.HasValue) && aired != null)
            {
                if (next.season > aired.season || next.season == aired.season && next.episode > aired.episode) continue;
                // «Новая» is about this very episode. Without its own date (an older
                // client) it stays in the ordinary row.
                var known = next.season == aired.season && next.episode == aired.episode ? aired : schedule.nextAired;
                if (known?.season == next.season && known.episode == next.episode &&
                    DateTimeOffset.TryParseExact(known.date, "yyyy-MM-dd", CultureInfo.InvariantCulture,
                    DateTimeStyles.AssumeUniversal, out var date) && date.ToUnixTimeMilliseconds() > item.observed)
                {
                    fresh.Add(tile);
                    continue;
                }
            }
            watching.Add(tile);
        }
        return new HomeRows {items = items, fresh = fresh.Take(20).ToArray(), watching = watching.Take(Math.Max(0, 20 - fresh.Count)).ToArray()};
    }
}
