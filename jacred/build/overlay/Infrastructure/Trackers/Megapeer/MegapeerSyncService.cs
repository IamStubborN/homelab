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

namespace JacRed.Infrastructure.Trackers.Megapeer
{
    public class MegapeerSyncService : IParseAllStarter
    {
        const string TrackerName = "megapeer";
        string IParseAllStarter.TrackerName => TrackerName;
        Task<string> IParseAllStarter.ParseAllTaskAsync() => ParseAllTaskAsync();
        const string TaskParsePath = "Data/temp/megapeer_taskParse.json";
        static string CyclePath => ParseAllCycleStore.CyclePathForTracker(TrackerName);

        static Dictionary<string, List<TaskParse>> taskParse = new Dictionary<string, List<TaskParse>>();

        static readonly TrackerParseLock _parseLock = new TrackerParseLock();
        static readonly TrackerWorkFlag _parseAllTaskWork = new TrackerWorkFlag();
        static readonly TrackerWorkFlag _updateTasksWork = new TrackerWorkFlag();
        static readonly TrackerLatestParseLock _parseLatestLock = new TrackerLatestParseLock();

        static readonly string[] Categories = { "80", "79", "6", "5", "55", "57", "76" };

        static MegapeerSyncService()
        {
            if (IO.File.Exists(TaskParsePath))
                taskParse = JsonConvert.DeserializeObject<Dictionary<string, List<TaskParse>>>(IO.File.ReadAllText(TaskParsePath));
        }

        static void PersistTaskParse()
        {
            try { ParseAllCycleStore.WriteJsonAtomic(TaskParsePath, taskParse); }
            catch { }
        }

        static MegapeerAccess Access => MegapeerAccess.Current;

        public Task<string> ParseAsync(int page, CancellationToken cancellationToken = default)
        {
            if (Access.Skip()) return Task.FromResult("paused");
            return TrackerSyncHelpers.RunParseAsync(TrackerName, _parseLock, checkDisabled: true, async () =>
            {
                int parsed = 0, categories = 0, missing = 0;
                DateTime newest = default;
                try
                {
                    foreach (string cat in Categories)
                    {
                        var result = await MegapeerParser.ParsePageAsync(cat, page, cancellationToken);
                        parsed += result.count;
                        missing += result.missing;
                        if (result.newest > newest) newest = result.newest;
                        categories++;
                    }
                }
                catch (MegapeerStop stop)
                {
                    ParserLog.Write(TrackerName, $"Parse stopped: {stop.Reason}, categories={categories}");
                    return stop.Reason == "paused" ? "paused" : $"error {stop.Reason}";
                }

                if (parsed == 0 || categories != Categories.Length) return "error empty";
                if (missing > 0)
                {
                    ParserLog.Write(TrackerName, $"Partial categories={categories} parsed={parsed} missing={missing}");
                    CrawlMetrics.Current.Record(TrackerName, "partialRefreshes");
                    return $"partial categories={categories} parsed={parsed} missing={missing}";
                }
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
                // Commit only after every listing and page count passed validation.
                var next = taskParse.ToDictionary(kv => kv.Key, kv => kv.Value.ToList());
                try
                {
                    foreach (string cat in Categories)
                    {
                        var (_, last) = await MegapeerParser.ReadPageAsync(cat, null, ct);
                        if (!next.TryGetValue(cat, out var pages)) next[cat] = pages = new();

                        var existing = pages.Select(p => p.page).ToHashSet();
                        for (int page = 0; page <= last; page++)
                            if (!existing.Contains(page)) pages.Add(new TaskParse(page));
                        MegapeerParser.PrunePagesBeyondMax(pages, last);
                        next[cat] = pages.OrderBy(p => p.page).ToList();
                    }
                }
                catch (MegapeerStop stop)
                {
                    TrackerSyncHelpers.MarkIncomplete(TrackerName, "UpdateTasksParse");
                    ParserLog.Write(TrackerName, $"Map unchanged: {stop.Reason}");
                    return;
                }
                ct.ThrowIfCancellationRequested();
                ParseAllCycleStore.WriteJsonAtomic(TaskParsePath, next);
                taskParse = next;
                ParserLog.Write(TrackerName, $"Map updated: {next.Count} categories, {next.Values.Sum(x => x.Count)} pages");
            }, TimeSpan.FromMinutes(25)));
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
                        bool complete;
                        try { complete = (await MegapeerParser.ParsePageAsync(item.cat, item.val.page, ct, fullScan: true)).missing == 0; }
                        catch (MegapeerStop stop) when (stop.IsPageFailure)
                        {
                            ParseAllCycleStore.NoteAttempt(TrackerName, item.val, cycle, ok: false);
                            throw;
                        }
                        ParseAllCycleStore.NoteAttempt(TrackerName, item.val, cycle, ok: complete);

                        done++;
                        TrackerSyncHelpers.ReportProgress(TrackerName, "ParseAllTask", done, pending.Length, item.cat, item.val.page);
                        ParseAllCycleStore.PersistAfterPageIfNeeded(CyclePath, cycle, TaskParsePath, taskParse, persistCycle: true, done, pending.Length);
                    }
                }
                catch (MegapeerStop stop)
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

                    int missing = 0;
                    var cycle = ParseAllCycleStore.LoadFlatActiveCycle(TrackerName, taskParse);

                    foreach (var task in taskParse.ToArray())
                    {
                        var pagesToParse = task.Value.OrderBy(x => x.page).Take(pages).ToArray();

                        foreach (var val in pagesToParse)
                        {
                            await TrackerSyncHelpers.WaitWhileHourlyParseBusy(_parseLock, cancellationToken, TrackerName);
                            var result = await MegapeerParser.ParsePageAsync(task.Key, val.page, cancellationToken);
                            if (result.missing > 0)
                            {
                                missing += result.missing;
                                continue;
                            }
                            ParseAllCycleStore.MarkDoneInCycle(val, cycle);
                            log.AppendLine($"{task.Key} - {val.page}");
                        }
                    }

                    PersistTaskParse();
                    ParseAllCycleStore.SaveState(CyclePath, cycle);
                    if (missing > 0) return $"partial missing={missing}";
                    ParserLog.Write(TrackerName, $"ParseLatest completed successfully (took {sw.Elapsed.TotalSeconds:F1}s)");
                }
                catch (MegapeerStop stop)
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
