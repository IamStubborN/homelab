using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using JacRed.Infrastructure.Logging;
using Newtonsoft.Json;

namespace JacRed.Infrastructure.Trackers;

// Keep a small daily ledger independent of Docker log rotation. No URLs or session data.
internal sealed class CrawlMetrics
{
    internal static readonly CrawlMetrics Current = new("Data/temp/crawl-metrics.json", () => DateTime.UtcNow);
    readonly string path;
    readonly Func<DateTime> utcNow;
    readonly object sync = new();
    Dictionary<string, Dictionary<string, long>> days;
    bool warned;

    internal CrawlMetrics(string path, Func<DateTime> utcNow)
    {
        this.path = path;
        this.utcNow = utcNow;
    }

    void Load()
    {
        days ??= File.Exists(path)
            ? JsonConvert.DeserializeObject<Dictionary<string, Dictionary<string, long>>>(File.ReadAllText(path))
                ?? throw new InvalidDataException("Invalid metrics file")
            : new();
    }

    void Warn(Exception ex)
    {
        if (!warned)
            JacRedLog.Warning(JacRedLogCategories.Trackers, $"Cannot persist crawl metrics ({ex.GetType().Name})");
        warned = true;
    }

    internal void Record(string scope, string counter, long value = 1, long? waitMs = null)
    {
        lock (sync)
        {
            try
            {
                Load();
                var today = utcNow().Date;
                string day = today.ToString("yyyy-MM-dd");
                string oldest = today.AddDays(-34).ToString("yyyy-MM-dd");
                foreach (string older in days.Keys.Where(k => string.CompareOrdinal(k, oldest) < 0).ToArray())
                    days.Remove(older);
                if (!days.TryGetValue(day, out var bucket)) days[day] = bucket = new();
                string key = scope + "/" + counter;
                bucket[key] = bucket.GetValueOrDefault(key) + value;
                if (waitMs.HasValue)
                    bucket["solver/queueWaitMs"] = bucket.GetValueOrDefault("solver/queueWaitMs") + waitMs.Value;
                ParseAllCycleStore.WriteJsonAtomic(path, days);
                warned = false;
            }
            catch (Exception ex) { Warn(ex); } // Telemetry must not interrupt a crawl.
        }
    }

    internal Dictionary<string, Dictionary<string, long>> Snapshot(int count)
    {
        lock (sync)
        {
            var result = new Dictionary<string, Dictionary<string, long>>();
            try
            {
                Load();
                var today = utcNow().Date;
                for (int i = 0; i < Math.Clamp(count, 1, 35); i++)
                {
                    if (!days.TryGetValue(today.AddDays(-i).ToString("yyyy-MM-dd"), out var bucket)) continue;
                    foreach (var (key, value) in bucket)
                    {
                        int sep = key.LastIndexOf('/');
                        if (sep < 1) continue;
                        string scope = key[..sep], counter = key[(sep + 1)..];
                        if (!result.TryGetValue(scope, out var totals)) result[scope] = totals = new();
                        totals[counter] = totals.GetValueOrDefault(counter) + value;
                    }
                }
            }
            catch (Exception ex) { Warn(ex); }
            return result;
        }
    }

    internal bool Unavailable { get { lock (sync) return warned; } }
}
