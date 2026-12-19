"""Patch the two device prompts and KinoPub's HLS and search logic at image build."""
from pathlib import Path
import sys


def replace(source, old, new, count=1):
    if source.count(old) != count:
        raise ValueError(f"Unexpected KinoPub source near {old!r}, review the upstream change")
    return source.replace(old, new)


def patch(root):
    # Use the verified activation site, not arbitrary HTML from the device response.
    online = root / "OnlinePaid/KinoPub"
    for path in (online / "Controller.cs", root / "Kit/Controllers/BindController.cs"):
        text = path.read_text(encoding="utf-8")
        text = replace(text, "https://kino.pub/device", "https://kino.watch/device", 2)
        text = replace(text, "kino.pub", "kino.watch")
        path.write_text(text, encoding="utf-8")

    path = online / "Service.cs"
    text = path.read_text(encoding="utf-8")
    # SearchItem.imdb is nullable and numeric, whereas Lampa sends padded tt IDs.
    text = replace(text, "        #region goSearch", """        long imdb = 0;
        if (imdb_id?.StartsWith("tt", StringComparison.Ordinal) == true)
            long.TryParse(imdb_id.AsSpan(2), System.Globalization.NumberStyles.None, null, out imdb);

        #region goSearch""")
    text = replace(text, '$"tt{item.imdb}" == imdb_id', '(imdb > 0 && item.imdb == imdb)')
    # Keep the first-seen order and existing deduplication, including late arrivals.
    text = replace(text, "foreach (var a in root.item.seasons.First(i => i.number == s).episodes[0].audios)",
                   """var seasonEpisodes = root.item.seasons.First(i => i.number == s).episodes;
                    foreach (var a in seasonEpisodes.SelectMany(ep => ep.audios ?? Array.Empty<Audio>()))""")
    text = replace(text, "foreach (var episode in root.item.seasons.First(i => i.number == s).episodes)",
                   "foreach (var episode in seasonEpisodes)")
    # Skip only the missing track. A later episode may carry it at a different index.
    text = replace(text, "foreach (var a in episode.audios)",
                   "foreach (var a in episode.audios ?? Array.Empty<Audio>())")
    text = replace(text, "if (voice_index == -1)\n                                break;",
                   "if (voice_index == -1)\n                                continue;")
    path.write_text(text, encoding="utf-8")


if __name__ == "__main__":
    patch(Path(sys.argv[1]))
