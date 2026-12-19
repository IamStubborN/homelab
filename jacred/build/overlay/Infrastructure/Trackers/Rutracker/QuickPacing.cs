using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;

namespace JacRed.Infrastructure.Trackers.Rutracker;

// Additional waits only. Neither this class nor the playback marker changes
// the configured request spacing, solver admission or Retry-After deadlines.
internal sealed class QuickPacing
{
    public int Level;
    public int FastStreak;
    public long AddedMs;
    public int PlaybackWaits;

    internal int ExtraMs => Level switch { <= 0 => 0, 1 => 250, 2 => 750, _ => 1500 };

    internal void Observe(long elapsedMs, bool usable)
    {
        if (!usable || elapsedMs >= 15000)
        {
            Level = Math.Min(3, Level + (elapsedMs >= 45000 ? 2 : 1));
            FastStreak = 0;
        }
        else if (elapsedMs >= 5000) FastStreak = 0;
        else if (Level > 0 && ++FastStreak >= 3)
        {
            Level--;
            FastStreak = 0;
        }
    }

    internal static bool Playing(DateTime now, string marker = "/run/lampa-priority/playback-active")
    {
        try
        {
            var age = now - File.GetLastWriteTimeUtc(marker);
            return age >= TimeSpan.Zero && age < TimeSpan.FromSeconds(90);
        }
        catch (IOException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }

    internal async Task Wait(CancellationToken token)
    {
        bool playback = Playing(DateTime.UtcNow);
        int delay = ExtraMs + (playback ? 1500 : 0);
        if (delay == 0) return;
        await Task.Delay(delay, token);
        AddedMs += delay;
        if (playback) PlaybackWaits++;
    }
}
