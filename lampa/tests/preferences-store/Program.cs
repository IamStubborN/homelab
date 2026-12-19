using HomelabSync;
using System;
using System.IO;
using System.Text.Json;
using System.Threading.Tasks;

var original = Environment.CurrentDirectory;
var folder = Directory.CreateTempSubdirectory("preferences-");
try
{
    Environment.CurrentDirectory = folder.FullName;
    void Check(bool ok) { if (!ok) throw new Exception("invalid preference store result"); }
    bool Save(string scope, string json, bool initial = false) =>
        PreferencesStore.Save(scope, JsonSerializer.Deserialize<JsonElement>(json), initial);
    Check(Save("A", """{"language":"en","tmdb_lang":"uk","sources":{"quality":1080,"subs":true}}"""));
    Check(Save("A", """{"language":"ru","video_quality_default":"720"}""", true));
    Check(PreferencesStore.Read("A")["language"].GetString() == "en");
    Check(PreferencesStore.Read("A")["video_quality_default"].GetString() == "720");
    Check(PreferencesStore.Read("B").Count == 0);
    Parallel.Invoke(() => Check(Save("A", """{"language":"uk"}""")),
        () => Check(Save("A", """{"subtitles_start":false,"intro_auto":true}""")));
    Check(PreferencesStore.Read("A")["language"].GetString() == "uk");
    Check(!PreferencesStore.Read("A")["subtitles_start"].GetBoolean());
    Check(Save("A", """{"homelab_gst_track_preferences":{"online:tv_23":{"subtitles":{"off":true}}}}"""));
    Check(Save("A", """{"player_segments_skip":"none"}"""));
    Check(!PreferencesStore.Read("A")["intro_auto"].GetBoolean());
    Check(Save("A", """{"intro_auto":true}"""));
    Check(PreferencesStore.Read("A")["player_segments_skip"].GetString() == "auto");
    Check(Save("A", """{"player_segments_skip":"user"}""", true));
    Check(PreferencesStore.Read("A")["intro_auto"].GetBoolean());
    foreach (var invalid in new[] {
        """{"player":"bad","language":"fr"}""", """{"intro_auto":1}""", """{"player_segments_skip":"always"}""",
        """{"player_segments_skip":"none","intro_auto":true}""",
        """{"sources":{"quality":-1,"subs":false}}""", """{"language":"http://example.org"}""",
        """{"homelab_gst_track_preferences":{"online:tv_23":{"audio":{"url":"https://example.org"}}}}""",
        """{"spoilers":true,"spoilers":false}""", "[]", "null"
    }) Check(!Save("A", invalid));
    Check(PreferencesStore.Read("A")["language"].GetString() == "uk");
    var damaged = Directory.GetFiles(Path.Combine("database", "homelab-sync-preferences"), "*.json");
    Check(damaged.Length == 1);
    File.WriteAllText(damaged[0], "{\"language\":");
    Check(PreferencesStore.Read("A").Count == 0);
    Check(Save("A", """{"language":"ru"}""") && PreferencesStore.Read("A")["language"].GetString() == "ru");
    Check(Directory.GetFiles(Path.GetDirectoryName(damaged[0]), "*.corrupt-*").Length == 1);
    Console.WriteLine("Preference validation, scope separation and concurrent patches passed");
}
finally
{
    Environment.CurrentDirectory = original;
    folder.Delete(true);
}
