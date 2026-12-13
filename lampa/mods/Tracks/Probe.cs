using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Tracks;

internal static class Probe
{
    // Serialize cache misses for the same file without keeping user keys alive.
    private static readonly SemaphoreSlim[] slots = new SemaphoreSlim[32];

    static Probe()
    {
        for (int i = 0; i < slots.Length; i++)
            slots[i] = new SemaphoreSlim(1, 1);
    }

    internal static SemaphoreSlim Slot(string key) => slots[(uint)key.GetHashCode() % slots.Length];

    internal static async Task<string> Run(string executable, string[] arguments,
        CancellationToken aborted, int timeoutMs = 12000)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(aborted);
        deadline.CancelAfter(timeoutMs);
        using var process = new Process();
        process.StartInfo.UseShellExecute = false;
        process.StartInfo.RedirectStandardOutput = true;
        process.StartInfo.StandardOutputEncoding = Encoding.UTF8;
        process.StartInfo.FileName = executable;
        foreach (var argument in arguments)
            process.StartInfo.ArgumentList.Add(argument);

        bool started = false;
        try
        {
            deadline.Token.ThrowIfCancellationRequested();
            started = process.Start();
            if (!started) return "";
            string output = await process.StandardOutput.ReadToEndAsync(deadline.Token);
            await process.WaitForExitAsync(deadline.Token);
            return process.ExitCode == 0 ? output : "";
        }
        catch (Exception ex) when (ex is OperationCanceledException or Win32Exception or IOException or InvalidOperationException)
        {
            return "";
        }
        finally
        {
            if (started && !process.HasExited)
            {
                try { process.Kill(entireProcessTree: true); }
                catch (InvalidOperationException) { } // Exited between HasExited and Kill.
                catch (Exception ex) when (ex is Win32Exception or AggregateException or NotSupportedException)
                {
                    if (!process.HasExited) process.Kill();
                }
                process.WaitForExit(500);
            }
        }
    }
}
