using System.Collections.Generic;
using System.Linq;
using JacRed.Models.Details;

namespace JacRed.Infrastructure.Trackers.Rutracker;

internal sealed partial class QuickPage
{
    internal List<string> Outstanding;
    internal int Absent;

    // ParseTorrentsFromPage generates canonical topic URLs ending in a decimal ID.
    // Always use fresh listing data for writes. Never reconstruct URLs from disk.
    static string Id(TorrentDetails row) => row.url[(row.url.LastIndexOf('=') + 1)..];

    internal List<TorrentDetails> SelectTopics(List<TorrentDetails> rows)
    {
        var current = rows.DistinctBy(Id).ToDictionary(Id);
        if (Outstanding == null)
            Outstanding = current.Keys.ToList();
        // Keep absent IDs through a second pause. A later listing might contain them again.
        var selected = Outstanding.Where(current.ContainsKey).Select(id => current[id]).ToList();
        Absent = Outstanding.Count - selected.Count;
        Rows = selected.Count;
        return selected;
    }

    internal void Finish(TorrentDetails row, bool success)
    {
        string id = Id(row);
        Outstanding.Remove(id);
        // Try untouched rows before retrying the topic that caused the pause.
        if (!success) Outstanding.Add(id);
    }
}
