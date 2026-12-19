using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace HomelabSync;

public static class PreferencesStore
{
    static readonly object Gate = new();
    static string Folder => Path.Combine("database", "homelab-sync-preferences");
    static string PathFor(string scope) => Path.Combine(Folder,
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(scope))) + ".json");

    static bool Bool(JsonElement value) => value.ValueKind is JsonValueKind.True or JsonValueKind.False;
    static bool Text(JsonElement value, string pattern) =>
        value.ValueKind == JsonValueKind.String && Regex.IsMatch(value.GetString(), pattern);
    static bool Object(JsonElement value, int max, Func<string, JsonElement, bool> valid)
    {
        if (value.ValueKind != JsonValueKind.Object) return false;
        var seen = new HashSet<string>();
        foreach (var pair in value.EnumerateObject())
            if (!seen.Add(pair.Name) || seen.Count > max || !valid(pair.Name, pair.Value)) return false;
        return true;
    }
    static bool Track(string key, JsonElement choice) =>
        key is "audio" or "subtitles" && Object(choice, 4, (name, value) => name switch {
            "off" or "external" => Bool(value),
            "language" => Text(value, @"^[\w. -]{0,32}\z"),
            "title" => value.ValueKind == JsonValueKind.String && value.GetString().Length <= 200,
            _ => false
        });
    static bool Valid(string key, JsonElement value) => key switch {
        "player_segments_skip" => Text(value, @"^(auto|user|none)\z"),
        "intro_auto" or "spoilers" or "subtitles_start" => Bool(value),
        "language" or "tmdb_lang" or "subtitles_lang" => Text(value, @"^[a-zA-Z_-]{2,16}\z"),
        "video_quality_default" => Text(value, @"^(360|480|720|1080|1440|2160)\z"),
        "online_balanser" => Text(value, @"^[a-zA-Z0-9._-]{1,80}\z"),
        "sources" => Object(value, 2, (name, field) => name switch {
            "quality" => field.ValueKind == JsonValueKind.Number && field.TryGetInt32(out int q) && q is 0 or 720 or 1080 or 2160,
            "subs" => Bool(field),
            _ => false
        }) && value.TryGetProperty("quality", out _) && value.TryGetProperty("subs", out _),
        "homelab_gst_track_preferences" => Object(value, 50, (id, tracks) =>
            Regex.IsMatch(id, @"^([a-fA-F0-9]{40}|online:(movie|tv)_[0-9]{1,12})\z") && Object(tracks, 2, Track)),
        _ => false
    };

    public static Dictionary<string, JsonElement> Read(string scope)
    {
        lock (Gate)
        {
            var path = PathFor(scope);
            if (!File.Exists(path)) return new();
            try { return JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(File.ReadAllText(path)) ?? new(); }
            catch (JsonException)
            {
                // Keep the unreadable file for inspection, as ResumeStore does,
                // instead of failing every read and write for this scope.
                try { File.Move(path, path + ".corrupt-" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), true); } catch (IOException) { }
                return new();
            }
        }
    }

    // Merge only edited keys. First-run imports fill gaps, even if another device
    // finished its setup in the time between this client's read and write.
    public static bool Save(string scope, JsonElement changes, bool initial)
    {
        if (!Object(changes, 12, Valid) || !changes.EnumerateObject().Any()) return false;
        lock (Gate)
        {
            Directory.CreateDirectory(Folder);
            var path = PathFor(scope);
            if (!File.Exists(path) && Directory.EnumerateFiles(Folder, "*.json").Take(500).Count() >= 500) return false;
            var data = Read(scope);
            // Keep the native three-way choice atomic with the older boolean
            // setting. An initial import must never override either one.
            const string mode = "player_segments_skip", toggle = "intro_auto";
            bool hasMode = changes.TryGetProperty(mode, out var selected);
            bool hasToggle = changes.TryGetProperty(toggle, out var automatic);
            if (hasMode && hasToggle && (selected.GetString() == "auto") != automatic.GetBoolean()) return false;
            if ((hasMode || hasToggle) && (!initial || !data.ContainsKey(mode) && !data.ContainsKey(toggle)))
            {
                string choice = hasMode ? selected.GetString() : automatic.GetBoolean() ? "auto" : "user";
                data[mode] = JsonSerializer.SerializeToElement(choice);
                data[toggle] = JsonSerializer.SerializeToElement(choice == "auto");
            }
            foreach (var change in changes.EnumerateObject())
                if (change.Name != mode && change.Name != toggle && (!initial || !data.ContainsKey(change.Name)))
                    data[change.Name] = change.Value;
            var temp = path + ".tmp";
            try
            {
                using (var stream = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None))
                { JsonSerializer.Serialize(stream, data); stream.Flush(true); }
                File.Move(temp, path, true);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
            return true;
        }
    }
}
