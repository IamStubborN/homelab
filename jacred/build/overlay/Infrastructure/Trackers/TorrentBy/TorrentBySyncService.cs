using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using JacRed.Infrastructure.Parsing;
using JacRed.Models.tParse;
using IO = System.IO;
using Newtonsoft.Json;

namespace JacRed.Infrastructure.Trackers.TorrentBy
{
    public class TorrentBySyncService : IParseAllStarter
    {
        const string TrackerName = "torrentby";
        string IParseAllStarter.TrackerName => TrackerName;
        Task<string> IParseAllStarter.ParseAllTaskAsync() => ParseAllTaskAsync();
        const string TaskParsePath = "Data/temp/torrentby_taskParse.json";
        static string CyclePath => ParseAllCycleStore.CyclePathForTracker(TrackerName);

        static Dictionary<string, List<TaskParse>> taskParse = new Dictionary<string, List<TaskParse>>();

        static readonly TrackerParseLock _parseLock = new TrackerParseLock();
        static readonly TrackerWorkFlag _parseAllTaskWork = new TrackerWorkFlag();
        static readonly TrackerWorkFlag _updateTasksWork = new TrackerWorkFlag();
        static readonly TrackerLatestParseLock _parseLatestLock = new TrackerLatestParseLock();

        static TorrentBySyncService()
        {
            if (IO.File.Exists(TaskParsePath))
                taskParse = JsonConvert.DeserializeObject<Dictionary<string, List<TaskParse>>>(IO.File.ReadAllText(TaskParsePath));
        }

        static void PersistTaskParse()
        {
            try { ParseAllCycleStore.WriteJsonAtomic(TaskParsePath, taskParse); }
            catch { }
        }

        static TorrentByAccess Access => TorrentByAccess.Current;

        public Task<string> ParseAsync(int page, CancellationToken cancellationToken = default)
        {
            if (Access.Skip()) return Task.FromResult("paused");
            return TrackerSyncHelpers.RunParseAsync(TrackerName, _parseLock, checkDisabled: true, async () =>
            {
                int parsed = 0, categories = 0;
                DateTime newest = default;
                try
                {
                    foreach (string cat in TorrentByCategories.Ids)
                    {
                        var result = await TorrentByParser.ParsePageAsync(cat, page, cancellationToken);
                        parsed += result.count;
                        if (result.newest > newest) newest = result.newest;
                        categories++;
                    }
                }
                catch (TorrentByStop stop)
                {
                    ParserLog.Write(TrackerName, $"Parse stopped: {stop.Reason}, categories={categories}");
                    return stop.Reason == "paused" ? "paused" : $"error {stop.Reason}";
                }

                if (parsed == 0) return "error empty";
                var report = $"ok categories={categories} parsed={parsed}";
                ParserLog.Write(TrackerName, $"{report} newest={newest:yyyy-MM-dd}");
                CrawlMetrics.Current.Record(TrackerName, "completeRefreshes");
                return report;
            }, cancellationToken);
        }

        public Task<string> UpdateTasksParseAsync(CancellationToken cancellationToken = default)
        {
            if (Access.Skip()) return Task.FromResult("paused");
            return Task.FromResult(TrackerSyncHelpers.RunUpdateTasksParseInBackground(TrackerName, _updateTasksWork, checkDisabled: true, async ct =>
            {
                // Commit only after every listing and tail probe passed validation.
                var next = taskParse.ToDictionary(kv => kv.Key, kv => kv.Value.ToList());
                string host = AppInit.conf.TorrentBy.rqHost().TrimEnd('/');
                try
                {
                    foreach (string cat in TorrentByCategories.Ids)
                    {
                        int last = await DiscoverLastPageAsync(host, cat, ct);
                        if (!next.TryGetValue(cat, out var pages)) next[cat] = pages = new();
                        if (last == 0 && pages.Any(p => p.page > 0))
                            throw TorrentByStop.InvalidListing("missingPager");

                        var existing = pages.Select(p => p.page).ToHashSet();
                        for (int page = 0; page <= last; page++)
                            if (!existing.Contains(page)) pages.Add(new TaskParse(page));
                        TorrentByPagination.PrunePagesBeyondMax(pages, last);
                        next[cat] = pages.OrderBy(p => p.page).ToList();
                    }
                }
                catch (TorrentByStop stop)
                {
                    TrackerSyncHelpers.MarkIncomplete(TrackerName, "UpdateTasksParse");
                    ParserLog.Write(TrackerName, $"Map unchanged: {stop.Reason}");
                    return;
                }
                ct.ThrowIfCancellationRequested();
                ParseAllCycleStore.WriteJsonAtomic(TaskParsePath, next);
                taskParse = next;
                ParserLog.Write(TrackerName, $"Map updated: {next.Count} categories, {next.Values.Sum(x => x.Count)} pages");
            }, TimeSpan.FromMinutes(90)));
        }

        static async Task<int> DiscoverLastPageAsync(string host, string cat, CancellationToken ct)
        {
            int last = 0;
            int page = 0;
            for (int hop = 0; ; hop++)
            {
                string url = page == 0 ? $"{host}/{cat}/" : $"{host}/{cat}/?page={page}";
                string html = await Access.GetAsync(url, ct);
                if (page == 0 && !TorrentByParser.HasListingRows(html))
                    throw TorrentByStop.InvalidListing("emptyCategory");

                var pager = TorrentByPagination.ParsePager(html);
                // Reject unreasonable bounds before allocating slots from an external pager.
                if (pager.MaxPageIndex > 10000 || (page > 0 && pager.MaxPageIndex < page))
                    throw TorrentByStop.InvalidListing("invalidPager");
                last = Math.Max(last, pager.MaxPageIndex);
                if (!pager.HasTrailingEllipsis) break;
                if (hop >= TorrentByPagination.MaxEllipsisHops || pager.EllipsisJumpPage is not int jump || jump <= page)
                    throw TorrentByStop.InvalidListing("invalidPager");
                page = jump;
            }

            return await TorrentByPagination.ShrinkToLastNonEmptyAsync(last, async (p, token) =>
            {
                string html = await Access.GetAsync($"{host}/{cat}/?page={p}", token);
                return TorrentByParser.HasListingRows(html);
            }, ct);
        }

        public Task<string> ParseAllTaskAsync(CancellationToken cancellationToken = default)
        {
            if (Access.Skip()) return Task.FromResult("paused");
            return Task.FromResult(TrackerSyncHelpers.RunParseAllTaskInBackground(TrackerName, _parseAllTaskWork, checkDisabled: true, async ct =>
            {
                try
                {
                    var (cycle, mapCount, pendingCount) = ParseAllCycleStore.BeginFlatFullRun(TrackerName, taskParse);
                    ParserLog.Write(TrackerName, $"ParseAllTask start {ParseAllCycleStore.FormatStartLog(cycle, pendingCount, mapCount)}");

                    var pending = taskParse.ToArray()
                        .SelectMany(t => t.Value.Where(v => ParseAllCycleStore.IsPendingInCycle(v, cycle)).Select(v => (cat: t.Key, val: v)))
                        // Pages that failed before go last, so they cannot hold back the rest.
                        .OrderBy(item => item.val.parseAllFailCount)
                        .ToArray();
                    int done = 0;
                    TrackerSyncHelpers.ReportProgress(TrackerName, "ParseAllTask", 0, pending.Length);

                    foreach (var item in pending)
                    {
                        ct.ThrowIfCancellationRequested();
                        await TrackerSyncHelpers.WaitWhileHourlyParseBusy(_parseLock, ct, TrackerName);
                        try { await TorrentByParser.ParsePageAsync(item.cat, item.val.page, ct); }
                        catch (TorrentByStop stop) when (stop.IsPageFailure)
                        {
                            ParseAllCycleStore.NoteAttempt(TrackerName, item.val, cycle, ok: false);
                            throw;
                        }
                        ParseAllCycleStore.NoteAttempt(TrackerName, item.val, cycle, ok: true);

                        done++;
                        TrackerSyncHelpers.ReportProgress(TrackerName, "ParseAllTask", done, pending.Length, item.cat, item.val.page);
                        ParseAllCycleStore.PersistAfterPageIfNeeded(CyclePath, cycle, TaskParsePath, taskParse, persistCycle: true, done, pending.Length);
                    }
                }
                catch (TorrentByStop stop)
                {
                    // The origin was not readable. Only an answer about this page spends its failure budget.
                    TrackerSyncHelpers.MarkIncomplete(TrackerName);
                    ParserLog.Write(TrackerName, $"Full scan stopped: {stop.Reason}");
                }
                finally
                {
                    PersistTaskParse();
                }
            }));
        }

        public async Task<string> ParseLatestAsync(int pages = 5, CancellationToken cancellationToken = default)
        {
            if (Access.Skip()) return "paused";
            return await TrackerSyncHelpers.RunParseLatestAsync(TrackerName, _parseLatestLock, checkDisabled: true, async () =>
            {
                var log = new StringBuilder();

                try
                {
                    var sw = Stopwatch.StartNew();
                    ParserLog.Write(TrackerName, $"Starting ParseLatest pages={pages}");

                    var cycle = ParseAllCycleStore.LoadFlatActiveCycle(TrackerName, taskParse);

                    foreach (var task in taskParse.ToArray())
                    {
                        var pagesToParse = task.Value.OrderBy(x => x.page).Take(pages).ToArray();

                        foreach (var val in pagesToParse)
                        {
                            await TrackerSyncHelpers.WaitWhileHourlyParseBusy(_parseLock, cancellationToken, TrackerName);
                            await TorrentByParser.ParsePageAsync(task.Key, val.page, cancellationToken);
                            ParseAllCycleStore.MarkDoneInCycle(val, cycle);
                            log.AppendLine($"{task.Key} - {val.page}");
                        }
                    }

                    PersistTaskParse();
                    ParseAllCycleStore.SaveState(CyclePath, cycle);
                    ParserLog.Write(TrackerName, $"ParseLatest completed successfully (took {sw.Elapsed.TotalSeconds:F1}s)");
                }
                catch (TorrentByStop stop)
                {
                    PersistTaskParse();
                    ParserLog.Write(TrackerName, $"Latest stopped: {stop.Reason}");
                    return stop.Reason == "paused" ? "paused" : $"error {stop.Reason}";
                }

                return log.Length == 0 ? "idle" : log.ToString();
            }, cancellationToken);
        }
    }
}
