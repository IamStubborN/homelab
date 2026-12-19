using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Shared;
using Shared.Attributes;
using Shared.Services;
using Shared.Services.Utilities;
using System;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web;

namespace Tracks;

public class TracksController : BaseController
{
    [HttpGet, AllowAnonymous]
    [Staticache(cacheMinutes: 10, always: true, setHeadersNoCache: true)]
    [Route("tracks.js")]
    [Route("tracks/js/{token}")]
    public ActionResult Tracks(string token)
    {
        string plugin = FileCache.ReadAllText($"{ModInit.modpath}/plugin.js", "tracks.js")
            .Replace("{localhost}", host)
            .Replace("{token}", HttpUtility.UrlEncode(token));

        return ContentTo(plugin, "application/javascript; charset=utf-8");
    }


    [HttpGet]
    [Route("ffprobe")]
    async public Task<ActionResult> Ffprobe(string media, bool showerror)
    {
        if (string.IsNullOrWhiteSpace(media) || !media.StartsWith("http") || media.Contains("/transcoding/"))
            return ContentTo("{}");

        string magnethash = null;

        if (media.Contains("/dlna/stream"))
        {
            string path = Regex.Match(media, "\\?path=([^&]+)").Groups[1].Value;
            if (string.IsNullOrWhiteSpace(path))
                return ContentTo(showerror ? "path" : "{}");

            magnethash = HttpUtility.UrlDecode(path);
        }
        else if (media.Contains("/stream/") || media.Contains("/lite/pidtor/"))
        {
            media = Regex.Replace(media, "[^a-z0-9_:\\-\\/\\.\\=\\?\\&\\%\\@]+", "", RegexOptions.IgnoreCase);

            if (media.Contains("/stream/") && ModInit.conf.tsuri != null)
                media = Regex.Replace(media, "^https?://[^/]+", ModInit.conf.tsuri, RegexOptions.IgnoreCase);
        }
        else if (media.Contains("/proxy/") && media.Contains(".mkv"))
        {
            string hash = Regex.Match(media, "/proxy/([^\n\r]+\\.mkv)").Groups[1].Value;
            media = ProxyLink.Decrypt(hash.AsSpan(), null)?.uri;
            if (string.IsNullOrWhiteSpace(media))
                return ContentTo(showerror ? "media" : "{}");
        }

        string outPut = null;
        #region getFolder
        static string getFolder(string magnethash)
        {
            return $"database/tracks/{magnethash}";
        }
        #endregion

        if (media.Contains("/stream/"))
        {
            magnethash = Regex.Match(media, "link=([a-z0-9]+)").Groups[1].Value;
            string index = Regex.Match(media, @"index=([0-9]+)", RegexOptions.IgnoreCase).Groups[1].Value;

            if (!string.IsNullOrWhiteSpace(magnethash))
                magnethash = $"{magnethash}_{index}";
        }
        else if (media.Contains("/lite/pidtor/"))
        {
            magnethash = Regex.Match(media, "/lite/pidtor/s([a-z0-9]+)").Groups[1].Value;
            string index = Regex.Match(media, @"tsid=([0-9]+)", RegexOptions.IgnoreCase).Groups[1].Value;

            if (!string.IsNullOrWhiteSpace(magnethash))
                magnethash = $"{magnethash}_{index}";
        }

        if (string.IsNullOrEmpty(magnethash))
            magnethash = media;

        // A cache key must never remain a user-controlled filesystem path.
        magnethash = CrypTo.md5(magnethash);

        var slot = Probe.Slot(magnethash);
        if (!await slot.WaitAsync(TimeSpan.FromSeconds(13), HttpContext.RequestAborted))
            return ContentTo("{}");
        try
        {
            string failureKey = "tracks:failed:" + magnethash;
            if (hybridCache.TryGetValue(failureKey, out string failed))
                return ContentTo("{}");

            if (System.IO.File.Exists(getFolder(magnethash)))
                outPut = await BrotliTo.DecompressAsync(getFolder(magnethash));

            if (string.IsNullOrWhiteSpace(outPut))
            {
                if (!Uri.TryCreate(media, UriKind.Absolute, out var uri) ||
                    (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
                    return ContentTo(showerror ? "uri" : "{}");

                string exe = CoreInit.Win32NT ? "data/ffprobe.exe" : System.IO.File.Exists("data/ffprobe") ? "data/ffprobe" : "ffprobe";
                outPut = await Probe.Run(exe, new[] {
                    "-v", "quiet", "-protocol_whitelist", "http,https,tcp,tls,crypto",
                    "-print_format", "json", "-show_format", "-show_streams",
                    // Account parameters identify the viewer to this Lampac; no other host may see them.
                    string.Equals(uri.Authority, HttpContext.Request.Host.Value, StringComparison.OrdinalIgnoreCase)
                        ? AccsDbInvk.Args(uri.AbsoluteUri, HttpContext) : uri.AbsoluteUri
                }, HttpContext.RequestAborted);
                if (HttpContext.RequestAborted.IsCancellationRequested)
                    return ContentTo("{}");

                if (Regex.Replace(outPut, "[\n\r\t ]+", "") == "{}")
                    outPut = string.Empty;

                if (!string.IsNullOrWhiteSpace(outPut))
                {
                    await BrotliTo.CompressAsync(getFolder(magnethash), outPut);
                }
                else
                {
                    // Back off briefly after failure, including when a second caller was waiting.
                    hybridCache.Set(failureKey, "failed", DateTime.Now.AddSeconds(15), inmemory: true);
                }
            }
        }
        finally
        {
            slot.Release();
        }

        return ContentTo(string.IsNullOrEmpty(outPut) ? (showerror ? "probe failed" : "{}") : outPut);
    }
}
