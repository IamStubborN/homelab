using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text.RegularExpressions;
using JacRed.Models.Details;

namespace JacRed.Infrastructure.Trackers.Rudub;

internal static class RudubCatalog
{
    static readonly TimeSpan Timeout = TimeSpan.FromSeconds(1);
    const RegexOptions Options = RegexOptions.IgnoreCase | RegexOptions.Singleline;

    static string Read(string html, string pattern) =>
        WebUtility.HtmlDecode(Regex.Match(html, pattern, Options, Timeout).Groups[1].Value).Trim();

    internal static Dictionary<int, DateTime> Listing(string html)
    {
        var items = new Dictionary<int, DateTime>();
        foreach (Match m in Regex.Matches(html, @"<div\b[^>]*\bdata-release-day=[^>]+>", Options, Timeout))
        {
            string tag = m.Value;
            if (!tag.Contains("/TVSeason", StringComparison.OrdinalIgnoreCase)) continue;
            if (!int.TryParse(Read(tag, @"\bitemid=[""'][^""']*/article/(\d+)#main-entity"), out int id)
                || id <= 0 || !DateTime.TryParseExact(Read(tag, @"data-release-day=[""']([\d-]+)"),
                    "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day))
                throw new InvalidDataException("Malformed season listing");
            items.TryAdd(id, day);
        }
        if (items.Count is 0 or > 100) throw new InvalidDataException("Unrecognized listing");
        return items;
    }

    internal static List<RudubDetails> Releases(string host, int id, DateTime day, string html)
    {
        var section = Regex.Match(html, @"<section\b[^>]*\bpage__torrent\b[^>]*>(.*?)</section>", Options, Timeout);
        if (!section.Success) throw new InvalidDataException("Missing release section");
        var rows = new List<RudubDetails>();
        var seen = new HashSet<int>();
        var origin = new Uri(host);
        foreach (Match link in Regex.Matches(section.Groups[1].Value, @"\bhref=[""']([^""']+)[""']", Options, Timeout))
        {
            if (!Uri.TryCreate(origin, link.Groups[1].Value, out var url)
                || url.GetLeftPart(UriPartial.Authority) != origin.GetLeftPart(UriPartial.Authority)) continue;
            int quality = url.AbsolutePath switch
            {
                var p when p == $"/dl/{id}/1080/" => 1080,
                var p when p == $"/dl/{id}/2160/" => 2160,
                _ => 0
            };
            if (quality == 0 || !seen.Add(quality)) continue;

            string heading = Read(html, @"<h1\b[^>]*>([^<]+)</h1>");
            var match = Regex.Match(heading, @"^(.+?)\s+[—–-]\s+(\d+)\s+сезон(?:\s+\((\d{4})\))?", Options, Timeout);
            if (!match.Success) throw new InvalidDataException("Invalid season heading");
            string name = match.Groups[1].Value.Trim();
            string original = Read(html, @"<div[^>]*\bpage__original-title\b[^>]*>([^<]*)</div>");
            if (string.IsNullOrWhiteSpace(original)) original = name;
            int season = int.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture);
            int year = int.TryParse(match.Groups[3].Value, out int y) ? y : day.Year;
            string status = Read(html, @"<div[^>]*\bpage__season-text\b[^>]*>(.*?)</div>");
            string episodes = "";
            if (int.TryParse(Read(status, @"data-rudub-season-ep[^>]*>(\d+)"), out int ep) && ep > 0)
                episodes = $" S{season:00}E01" + (ep > 1 ? $"-E{ep:00}" : "");
            string special = Read(status, @"rudub-special-badge[^>]*>([^<]+)");
            if (!string.IsNullOrEmpty(special)) episodes += " " + special;

            rows.Add(new RudubDetails {
                trackerName = RudubParser.TrackerName, types = new[] { "serial" },
                url = $"{host}/article/{id}#{quality}", downloadUri = $"{host}/dl/{id}/{quality}/",
                title = $"{name} ({original}) ({year}) Сезон {season}{episodes} (HD{quality}p WEBRip)",
                name = name, originalname = original, relased = year, quality = quality,
                createTime = day, sid = 1
            });
        }
        return rows;
    }
}
