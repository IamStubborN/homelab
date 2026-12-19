using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using JacRed.Infrastructure.Parsing;
using JacRed.Infrastructure.Networking;
using Newtonsoft.Json;

namespace JacRed.Infrastructure.Trackers.Rutracker;

internal sealed partial class QuickPage
{
    internal QuickPacing Pace = new();
    internal int Rows, Cached, Requests, Missing;
    internal long ListingMs, TopicMs;
    internal readonly Dictionary<string, int> Reasons = new();

    internal void RecordMissing(string reason)
    {
        Missing++;
        Reasons[reason] = Reasons.GetValueOrDefault(reason) + 1;
    }
}

internal sealed class QuickState
{
    public DateTime Day;
    public Dictionary<string, DateTime> LastSuccessUtc = new();
    public QuickPacing Pace = new();
    public HashSet<string> RecentlyCompleted = new();
    public Dictionary<string, List<string>> Remaining = new();
    public Dictionary<string, int> Resumes = new();
    public int DisappearedTopics, ResumeLimitHits;
    public Dictionary<string, int> Attempts = new();
    public Dictionary<string, int> DependencyFailures = new();
    public HashSet<string> Done = new();
    public DateTime? RetryAfterUtc;
    public string PauseReason;
    public int PauseLevel, UnvisitedTopics;
    public Dictionary<string, int> ListingFailures = new();
    public Dictionary<string, int> ResponseSignals = new();

    internal void Pause(string reason, DateTime now, DateTime? retryUtc = null)
    {
        PauseLevel = Math.Clamp(PauseLevel + 1, 1, 3);
        PauseReason = reason;
        var until = now.AddHours(1 << PauseLevel);
        // A malformed upstream date must not disable future daily cycles indefinitely.
        RetryAfterUtc = retryUtc > now.AddDays(1) ? now.AddDays(1)
            : retryUtc > until ? retryUtc : until;
    }
    public long ListingMs, TopicMs;
    public int Requests, Missing, Cached;
    public Dictionary<string, int> MissingReasons = new();
}

// The cron request only submits work. The same lock also protects manual Parse.
internal sealed class RutrackerQuick(string path, string[] ids, TrackerParseLock gate,
    Func<string, QuickPage, CancellationToken, Task<bool>> parse, Func<DateTime> utcNow)
{
    const string Scope = "rutracker:Quick";
    const int Budget = 2;
    const int ResumeLimit = 2;
    const int DependencyLimit = 2;
    internal Task Worker { get; private set; } = Task.CompletedTask;

    QuickState Load()
    {
        if (!File.Exists(path)) return null;
        var state = JsonConvert.DeserializeObject<QuickState>(File.ReadAllText(path));
        if (state?.Attempts == null || state.Done == null || state.Day == default)
            throw new InvalidDataException();
        // Older checkpoints only stored a total. Preserve the count without inventing a cause.
        state.LastSuccessUtc ??= new();
        state.Pace ??= new();
        state.MissingReasons ??= new();
        if (state.Missing > 0 && state.MissingReasons.Count == 0)
            state.MissingReasons["legacy"] = state.Missing;
        return state;
    }

    bool Pending(QuickState state, string id) =>
        !state.Done.Contains(id) && (state.Attempts.GetValueOrDefault(id) < Budget || state.Remaining.ContainsKey(id));

    internal static IEnumerable<string> OrderGroup(IEnumerable<string> group, QuickState s)
    {
        // Use the previous cycle's actual outcomes, even if it ended more than
        // a day ago. Avoid clustering persistent failures at the head every day.
        var sorted = group.OrderBy(id => s.LastSuccessUtc.GetValueOrDefault(id)).ToArray();
        var stale = sorted.Where(id => !s.RecentlyCompleted.Contains(id)).ToArray();
        using var recent = sorted.Where(s.RecentlyCompleted.Contains).GetEnumerator();
        for (int i = 0; i < stale.Length; i++)
        {
            yield return stale[i];
            if (i % 2 == 1 && recent.MoveNext()) yield return recent.Current;
        }
        while (recent.MoveNext()) yield return recent.Current;
    }

    internal object Status()
    {
        var s = Load() ?? new QuickState();
        return new { running = !Worker.IsCompleted, day = s.Day == default ? null : s.Day.ToString("yyyy-MM-dd"), total = ids.Length,
            completed = ids.Count(s.Done.Contains), pending = ids.Count(id => Pending(s, id)),
            exhausted = ids.Count(id => !s.Done.Contains(id) && !Pending(s, id)),
            paceLevel = s.Pace.Level, extraDelayMs = s.Pace.ExtraMs, addedDelayMs = s.Pace.AddedMs,
            playbackWaits = s.Pace.PlaybackWaits, unknownFreshness = ids.Count(id => !s.LastSuccessUtc.ContainsKey(id)),
            oldestSuccessUtc = ids.Where(s.LastSuccessUtc.ContainsKey).Select(id => (DateTime?)s.LastSuccessUtc[id]).Min(),
            s.RetryAfterUtc, pauseReason = s.PauseReason, pauseLevel = s.PauseLevel,
            interruptedForums = s.Remaining.Count, remainingTopics = s.Remaining.Values.Sum(v => v.Count),
            resumedPasses = s.Resumes.Values.Sum(), resumeLimitHits = s.ResumeLimitHits, disappearedTopics = s.DisappearedTopics,
            unvisitedTopics = s.UnvisitedTopics, listingFailures = s.ListingFailures, responseSignals = s.ResponseSignals,
            s.ListingMs, s.TopicMs, s.Requests, missingAttempts = s.Missing, missingReasons = s.MissingReasons, s.Cached };
    }

    // The site itself refused us. Other RuTracker jobs must respect the same deadline.
    internal bool AccessPaused
    {
        get
        {
            QuickState s;
            try { s = Load(); }
            catch (Exception ex) when (ex is IOException or InvalidDataException or JsonException) { return false; }
            return s?.RetryAfterUtc > utcNow() && s.PauseReason is ("rateLimit" or "accessDenied" or "challenge");
        }
    }

    internal string Start(DateTime today, bool resumeOnly, CancellationToken stopping)
    {
        if (!gate.TryStart()) return "work";
        bool submitted = false;
        try
        {
            today = today.Date;
            var s = Load();
            if (s?.RetryAfterUtc > utcNow() || stopping.IsCancellationRequested) return "idle";
            // Preserve interrupted snapshots across midnight. Once all forums have had a turn,
            // a new daily start supersedes old retries. Resume never creates a fresh cycle.
            if (s == null || (!resumeOnly && s.Day < today && ids.All(s.Attempts.ContainsKey) && !ids.Any(s.Remaining.ContainsKey)))
            {
                if (resumeOnly) return "idle";
                s = new QuickState
                {
                    Day = today, PauseLevel = s?.PauseLevel ?? 0,
                    LastSuccessUtc = s?.LastSuccessUtc ?? new(),
                    RecentlyCompleted = s?.Done ?? new(),
                    Pace = new QuickPacing { Level = s?.Pace.Level ?? 0 }
                };
            }
            // Unvisited forums still take precedence over retries.
            var pending = ids.Where(id => Pending(s,id))
                .GroupBy(id => s.Attempts.GetValueOrDefault(id)).OrderBy(g => g.Key)
                .SelectMany(group => OrderGroup(group, s)).ToArray();
            if (pending.Length == 0) return "idle";
            ParseAllCycleStore.WriteJsonAtomic(path, s);
            // Preserve the existing incremental solver pool. Full scans and map refreshes
            // use the separate, serialized crawl pool. Never parallelize Quick requests.
            Worker = Task.Run(async () =>
            {
                using var limit = CancellationTokenSource.CreateLinkedTokenSource(stopping);
                limit.CancelAfter(TimeSpan.FromHours(20));
                try { await CloudflareClearance.WithDependencyErrorsAsync(() => Run(s, pending, limit.Token)); }
                catch (OperationCanceledException) when (limit.IsCancellationRequested)
                {
                    CrawlMetrics.Current.Record(Scope, "cancelled");
                }
                catch (Exception ex)
                {
                    ParserLog.Write("rutracker", $"Quick stopped: {ex.GetType().Name}");
                    CrawlMetrics.Current.Record(Scope, "failed");
                }
                finally { gate.End(); }
            });
            submitted = true;
            return "scheduled";
        }
        finally { if (!submitted) gate.End(); }
    }

    static void LogPause(QuickState state)
    {
        CrawlMetrics.Current.Record(Scope, "pause_" + state.PauseReason);
        ParserLog.Write("rutracker", $"Quick pause reason={state.PauseReason} level={state.PauseLevel} until={state.RetryAfterUtc:O}");
    }

    async Task Run(QuickState s, string[] pending, CancellationToken token)
    {
        CrawlMetrics.Current.Record(Scope, "started");
        s.RetryAfterUtc = null;
        s.PauseReason = null;
        int consecutiveFailures = 0;
        foreach (var id in pending)
        {
            token.ThrowIfCancellationRequested();
            var page = new QuickPage { Pace = s.Pace };
            long delayBefore = s.Pace.AddedMs;
            int playbackBefore = s.Pace.PlaybackWaits;
            void RecordPacing()
            {
                if (s.Pace.AddedMs > delayBefore)
                    CrawlMetrics.Current.Record(Scope, "addedDelayMs", s.Pace.AddedMs - delayBefore);
                if (s.Pace.PlaybackWaits > playbackBefore)
                    CrawlMetrics.Current.Record(Scope, "playbackWaits", s.Pace.PlaybackWaits - playbackBefore);
            }
            bool resuming = s.Remaining.TryGetValue(id, out var saved);
            page.Outstanding = saved?.ToList();
            bool valid;
            try { valid = await parse(id, page, token); }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { throw; }
            catch (SolverDependencyUnavailableException)
            {
                CrawlMetrics.Current.Record(Scope, "deferred");
                // A fresh listing was read: checkpoint its topics below, with the failed one last.
                if (page.Requests + page.Cached == 0 && (resuming || page.Rows == 0))
                {
                    if (resuming && page.Outstanding != null) s.Remaining[id] = page.Outstanding;
                    int failures = s.DependencyFailures[id] = s.DependencyFailures.GetValueOrDefault(id) + 1;
                    // An outage is not this forum's fault, but a page that always breaks the browser
                    // looks the same. After repeated failures let the other forums go first.
                    if (failures >= DependencyLimit)
                    {
                        s.DependencyFailures.Remove(id);
                        if (resuming)
                        {
                            s.Remaining.Remove(id);
                            s.ResumeLimitHits++;
                            CrawlMetrics.Current.Record(Scope, "resumeLimitHits");
                        }
                        else s.Attempts[id] = s.Attempts.GetValueOrDefault(id) + 1;
                    }
                    s.Pause("dependency", utcNow());
                    ParseAllCycleStore.WriteJsonAtomic(path, s);
                    RecordPacing();
                    LogPause(s);
                    return;
                }
                // A partially processed listing has committed rows. Checkpoint the rest.
                page.PauseReason = "dependency";
                valid = false;
            }
            catch (Exception ex)
            {
                ParserLog.Write("rutracker", $"Quick forum={id} error={ex.GetType().Name}");
                page.ListingFailure ??= page.Rows == 0 ? "exception" : null;
                valid = false;
            }
            token.ThrowIfCancellationRequested();
            s.DependencyFailures.Remove(id);
            bool ok = valid && page.Rows > 0 && page.Missing == 0 && page.Absent == 0
                && page.PauseReason == null && (page.Outstanding == null || page.Outstanding.Count == 0);
            if (resuming)
            {
                s.Resumes[id] = s.Resumes.GetValueOrDefault(id) + 1;
                CrawlMetrics.Current.Record(Scope, "resumedPasses");
            }
            else s.Attempts[id] = s.Attempts.GetValueOrDefault(id) + 1;

            // A continuation belongs to the original pass, even on the last regular attempt.
            // A bad listing during continuation must not discard the saved work immediately.
            s.Remaining.Remove(id);
            if (page.Outstanding?.Count > 0 && (page.PauseReason != null || (resuming && !valid)))
            {
                if (s.Resumes.GetValueOrDefault(id) < ResumeLimit)
                    s.Remaining[id] = page.Outstanding;
                else
                {
                    s.ResumeLimitHits++;
                    CrawlMetrics.Current.Record(Scope, "resumeLimitHits");
                }
            }
            if (page.Absent > 0 && !s.Remaining.ContainsKey(id))
            {
                s.DisappearedTopics += page.Absent;
                CrawlMetrics.Current.Record(Scope, "disappearedTopics", page.Absent);
            }
            if (ok)
            {
                s.Done.Add(id);
                s.LastSuccessUtc[id] = utcNow();
                s.PauseLevel = 0;
            }
            if (page.ListingFailure is string failure)
                s.ListingFailures[failure] = s.ListingFailures.GetValueOrDefault(failure) + 1;
            foreach (var (signal, count) in page.Signals)
                s.ResponseSignals[signal] = s.ResponseSignals.GetValueOrDefault(signal) + count;
            s.ListingMs += page.ListingMs;
            s.TopicMs += page.TopicMs;
            s.Requests += page.Requests;
            s.Missing += page.Missing;
            foreach (var (reason, count) in page.Reasons)
                s.MissingReasons[reason] = s.MissingReasons.GetValueOrDefault(reason) + count;
            s.Cached += page.Cached;
            int unvisited = Math.Max(0, page.Rows - page.Cached - page.Requests);
            s.UnvisitedTopics += unvisited;
            // Next to cached rows, a topic without a magnet is a dead release, not a failing site.
            bool onlyDeadTopics = page.Cached > 0 && page.Reasons.GetValueOrDefault("noMagnet") == page.Missing;
            consecutiveFailures = !valid || page.Rows == 0 || (page.Requests > 0 && page.Requests == page.Missing && !onlyDeadTopics)
                ? consecutiveFailures + 1 : 0;
            if (consecutiveFailures >= 3) page.PauseReason ??= "forumFailures";
            if (page.PauseReason != null)
                s.Pause(page.PauseReason, utcNow(), page.RetryUtc);
            ParseAllCycleStore.WriteJsonAtomic(path, s);
            RecordPacing();
            if (unvisited > 0) CrawlMetrics.Current.Record(Scope, "unvisitedTopics", unvisited);
            if (page.ListingFailure != null)
            {
                CrawlMetrics.Current.Record(Scope, "listing_" + page.ListingFailure);
                ParserLog.Write("rutracker", $"Quick listing forum={id} reason={page.ListingFailure}");
            }
            foreach (var (signal, count) in page.Signals)
                CrawlMetrics.Current.Record(Scope, signal, count);
            CrawlMetrics.Current.Record(Scope, ok ? "forumsOK" : "forumsIncomplete");
            foreach (var (reason, count) in page.Reasons)
            {
                CrawlMetrics.Current.Record(Scope, reason, count);
                ParserLog.Write("rutracker", $"Quick missing forum={id} reason={reason} count={count}");
            }
            ParserLog.Write("rutracker", $"Quick forum={id} ok={ok} rows={page.Rows} cached={page.Cached} requests={page.Requests} missing={page.Missing} listingMs={page.ListingMs} topicMs={page.TopicMs} unvisited={unvisited} resumed={resuming} remaining={s.Remaining.GetValueOrDefault(id)?.Count ?? 0} absent={page.Absent}");
            if (s.RetryAfterUtc.HasValue)
            {
                LogPause(s);
                break;
            }
        }
        bool complete = ids.All(s.Done.Contains);
        CrawlMetrics.Current.Record(Scope, complete ? "completed" : "partial");
        ParserLog.Write("rutracker", $"Quick complete={complete} forums={ids.Count(s.Done.Contains)}/{ids.Length} missingAttempts={s.Missing}");
    }
}
