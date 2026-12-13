using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Tracks;

if (args.Length != 0)
{
    if (args[0] == "slow")
    {
        File.WriteAllText(args[1], Environment.ProcessId.ToString());
        Console.Write("partial");
        await Task.Delay(TimeSpan.FromMinutes(1));
    }
    Console.Write("result");
    return args[0] == "fail" ? 1 : 0;
}

var pid = Path.GetTempFileName();
try
{
    var gate = Probe.Slot("file");
    await gate.WaitAsync();
    try
    {
        if (await Probe.Slot("file").WaitAsync(20)) throw new Exception("concurrent analysis");
    }
    finally { gate.Release(); }

    var self = Environment.ProcessPath!;
    if (await Probe.Run(self, ["success"], CancellationToken.None) != "result") throw new Exception("lost output");
    if (await Probe.Run(self, ["fail"], CancellationToken.None) != "") throw new Exception("cached failed output");
    if (await Probe.Run("missing-ffprobe", [], CancellationToken.None) != "") throw new Exception("missing executable");
    foreach (var abort in new[] {false, true})
    {
        File.WriteAllText(pid, "");
        using var cancel = new CancellationTokenSource();
        if (abort) cancel.CancelAfter(1000);
        var elapsed = Stopwatch.StartNew();
        var result = await Probe.Run(self, ["slow", pid], cancel.Token, abort ? 12000 : 1000);
        if (elapsed.ElapsedMilliseconds > 4000 || result != "") throw new Exception("deadline or partial output");
        var child = int.Parse(File.ReadAllText(pid));
        try
        {
            using var process = Process.GetProcessById(child);
            if (!process.HasExited) throw new Exception("child still running");
        }
        catch (ArgumentException) { }
    }
    if (Environment.GetEnvironmentVariable("TEST_FFPROBE") is string ffprobe)
    {
        string json = await Probe.Run(ffprobe, ["-v", "quiet", "-print_format", "json", "-show_streams",
            "-f", "lavfi", "-i", "sine=duration=0.1"], CancellationToken.None);
        if (!json.Contains("pcm_s16le")) throw new Exception("local FFprobe audio stream");
        Console.WriteLine("Local FFprobe detected generated audio");
    }
    Console.WriteLine("Probe success, failure, missing executable, timeout and request abort passed");
}
finally
{
    File.Delete(pid);
}
return 0;
