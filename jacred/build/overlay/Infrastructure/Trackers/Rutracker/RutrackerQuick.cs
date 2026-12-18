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

internal sealed class QuickPage
{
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
    public Dictionary<string, int> Attempts = new();
    public HashSet<string> Done = new();
    public DateTime? RetryAfterUtc;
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
    internal Task Worker { get; private set; } = Task.CompletedTask;

    QuickState Load()
    {
        if (!File.Exists(path)) return null;
        var state = JsonConvert.DeserializeObject<QuickState>(File.ReadAllText(path));
        if (state?.Attempts == null || state.Done == null || state.Day == default)
            throw new InvalidDataException();
        // Older checkpoints only stored a total. Preserve the count without inventing a cause.
        state.MissingReasons ??= new();
        if (state.Missing > 0 && state.MissingReasons.Count == 0)
            state.MissingReasons["legacy"] = state.Missing;
        return state;
    }

    bool Pending(QuickState state, string id) =>
        !state.Done.Contains(id) && state.Attempts.GetValueOrDefault(id) < Budget;

    internal object Status()
    {
        var s = Load() ?? new QuickState();
        return new { running = !Worker.IsCompleted, day = s.Day == default ? null : s.Day.ToString("yyyy-MM-dd"), total = ids.Length,
            completed = ids.Count(s.Done.Contains), pending = ids.Count(id => Pending(s, id)),
            exhausted = ids.Count(id => !s.Done.Contains(id) && !Pending(s, id)),
            s.RetryAfterUtc, s.ListingMs, s.TopicMs, s.Requests, missingAttempts = s.Missing, missingReasons = s.MissingReasons, s.Cached };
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
            // Preserve unvisited work even across midnight. Once all forums have had a turn,
            // a new daily start supersedes old retries. Resume never creates a fresh cycle.
            if (s == null || (!resumeOnly && s.Day < today && ids.All(s.Attempts.ContainsKey)))
            {
                if (resumeOnly) return "idle";
                s = new QuickState { Day = today };
            }
            // Unvisited forums come first. Retry failed forums on a later submission.
            var pending = ids.Where(id => Pending(s,id)).OrderBy(id => s.Attempts.GetValueOrDefault(id)).ToArray();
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

    async Task Run(QuickState s, string[] pending, CancellationToken token)
    {
        CrawlMetrics.Current.Record(Scope, "started");
        s.RetryAfterUtc = null;
        int consecutiveFailures = 0;
        foreach (var id in pending)
        {
            token.ThrowIfCancellationRequested();
            var page = new QuickPage();
            bool valid;
            try { valid = await parse(id, page, token); }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { throw; }
            catch (SolverDependencyUnavailableException)
            {
                s.RetryAfterUtc = utcNow().AddHours(2);
                ParseAllCycleStore.WriteJsonAtomic(path, s);
                CrawlMetrics.Current.Record(Scope, "deferred");
                return;
            }
            catch (Exception ex)
            {
                ParserLog.Write("rutracker", $"Quick forum={id} error={ex.GetType().Name}");
                valid = false;
            }
            token.ThrowIfCancellationRequested();
            bool ok = valid && page.Rows > 0 && page.Missing == 0;
            s.Attempts[id] = s.Attempts.GetValueOrDefault(id) + 1;
            if (ok) s.Done.Add(id);
            s.ListingMs += page.ListingMs;
            s.TopicMs += page.TopicMs;
            s.Requests += page.Requests;
            s.Missing += page.Missing;
            foreach (var (reason, count) in page.Reasons)
                s.MissingReasons[reason] = s.MissingReasons.GetValueOrDefault(reason) + count;
            s.Cached += page.Cached;
            consecutiveFailures = !valid || page.Rows == 0 || (page.Requests > 0 && page.Requests == page.Missing) ? consecutiveFailures + 1 : 0;
            if (consecutiveFailures >= 3) s.RetryAfterUtc = utcNow().AddHours(2);
            ParseAllCycleStore.WriteJsonAtomic(path, s);
            CrawlMetrics.Current.Record(Scope, ok ? "forumsOK" : "forumsIncomplete");
            foreach (var (reason, count) in page.Reasons)
            {
                CrawlMetrics.Current.Record(Scope, reason, count);
                ParserLog.Write("rutracker", $"Quick missing forum={id} reason={reason} count={count}");
            }
            ParserLog.Write("rutracker", $"Quick forum={id} ok={ok} rows={page.Rows} cached={page.Cached} requests={page.Requests} missing={page.Missing} listingMs={page.ListingMs} topicMs={page.TopicMs}");
            if (s.RetryAfterUtc.HasValue) break;
        }
        bool complete = ids.All(s.Done.Contains);
        CrawlMetrics.Current.Record(Scope, complete ? "completed" : "partial");
        ParserLog.Write("rutracker", $"Quick complete={complete} forums={ids.Count(s.Done.Contains)}/{ids.Length} missingAttempts={s.Missing}");
    }
}
