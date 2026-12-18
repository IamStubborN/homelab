using System;
using System.Linq;
using System.Text.RegularExpressions;
using System.Web;
using MonoTorrent;

namespace JacRed.Infrastructure.Trackers.Rutracker;

internal static class RutrackerTopic
{
    const RegexOptions Options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.NonBacktracking;

    // Consume whole tags so attributes from different elements cannot be combined.
    // Ignore markup examples embedded in scripts and comments.
    static readonly Regex Tags = new(
        """<!--.*?(?:-->|\z)|<script\b.*?(?:</script\s*>|\z)|<style\b.*?(?:</style\s*>|\z)|<textarea\b.*?(?:</textarea\s*>|\z)|<title\b.*?(?:</title\s*>|\z)|<template\b.*?(?:</template\s*>|\z)|<[a-z](?:[^"'<>]|"[^"]*"|'[^']*')*>""",
        Options | RegexOptions.Singleline);

    static readonly Regex Attributes = new(
        """\s+([^\s"'=<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))""", Options);

    static readonly Regex Hash = new(
        @"\Axt=urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})\z", Options);

    internal static string Read(string html, out string reason)
    {
        reason = "emptyResponse";
        if (string.IsNullOrWhiteSpace(html)) return null;

        bool topic = html.Contains("post_body", StringComparison.OrdinalIgnoreCase);
        if (!topic && (html.Contains("/cdn-cgi/challenge-platform/", StringComparison.OrdinalIgnoreCase)
            || html.Contains("cf-chl-", StringComparison.OrdinalIgnoreCase)))
        {
            reason = "challenge";
            return null;
        }

        reason = topic ? "noMagnet" : "unexpectedPage";
        if (!html.Contains("magnet:", StringComparison.OrdinalIgnoreCase)) return null;

        reason = "unrecognizedMagnet";
        string selected = null, hash = null;
        foreach (Match tag in Tags.Matches(html))
        {
            if (tag.Length < 4 || !char.IsWhiteSpace(html[tag.Index + 2])
                || char.ToLowerInvariant(html[tag.Index + 1]) != 'a') continue;

            string href = null, classes = null;
            foreach (Match attr in Attributes.Matches(tag.Value))
            {
                string key = attr.Groups[1].Value;
                string value = attr.Groups[2].Value + attr.Groups[3].Value + attr.Groups[4].Value;
                if (key.Equals("href", StringComparison.OrdinalIgnoreCase)) href ??= value;
                if (key.Equals("class", StringComparison.OrdinalIgnoreCase)) classes ??= value;
            }

            if (href == null || classes == null ||
                !classes.Split((char[])null, StringSplitOptions.RemoveEmptyEntries)
                    .Contains("magnet-link", StringComparer.OrdinalIgnoreCase)) continue;

            string link = HttpUtility.HtmlDecode(href);
            if (!link.StartsWith("magnet:?", StringComparison.OrdinalIgnoreCase)) continue;
            reason = "invalidMagnet";
            if (link.Any(char.IsControl)) continue;
            var xt = link[8..].Split('&').Where(s => s.StartsWith("xt=urn:btih:", StringComparison.OrdinalIgnoreCase)).ToArray();
            if (xt.Length != 1 || !Hash.IsMatch(xt[0])) continue;
            string candidate;
            try { candidate = MagnetLink.Parse(link).InfoHashes.V1OrV2.ToHex(); }
            catch (Exception) { continue; }
            if (hash != null && hash != candidate)
            {
                reason = "ambiguousMagnet";
                return null;
            }
            hash = candidate;
            selected ??= link;
        }
        if (selected != null) reason = null;
        return selected;
    }
}
