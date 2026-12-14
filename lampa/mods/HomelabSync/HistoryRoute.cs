using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.Primitives;
using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace HomelabSync;

// Alias one verified profile to the original household history. Keep the
// client identity intact for preferences, native slots and queued writes.
public sealed class HistoryRoute : IAsyncResourceFilter
{
    readonly string fingerprint;
    readonly Func<HttpContext, string> user;

    HistoryRoute(string fingerprint, Func<HttpContext, string> user)
    {
        this.fingerprint = fingerprint;
        this.user = user;
    }

    public static HistoryRoute Load(string file, Func<HttpContext, string> user)
    {
        if (!File.Exists(file)) return null;
        try
        {
            var value = File.ReadAllText(file).Trim();
            if (Regex.IsMatch(value, @"\A[A-F0-9]{64}\z")) return new HistoryRoute(value, user);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Keep unrelated services available and leave all histories isolated.
        }
        Console.Error.WriteLine("HomelabSync: history binding unavailable or invalid, using separate histories");
        return null;
    }

    public async Task OnResourceExecutionAsync(ResourceExecutingContext context, ResourceExecutionDelegate next)
    {
        var http = context.HttpContext;
        var route = context.ActionDescriptor.AttributeRouteInfo?.Template?.Trim('/');
        if (route is not ("timecode/all" or "timecode/add" or "timecode/dump" or
            "timecode/changelog" or "timecode/set" or "homelab-sync/home" or
            "homelab-sync/resume" or "homelab-sync/resume/v2") || !Matches(http))
        {
            await next();
            return;
        }

        // Only the controller sees the default profile. Preserve the actual
        // URL, the other query fields and the original feature for middleware.
        var query = new Dictionary<string, StringValues>(StringComparer.OrdinalIgnoreCase);
        foreach (var pair in http.Request.Query)
            if (!string.Equals(pair.Key, "profile_id", StringComparison.OrdinalIgnoreCase))
                query[pair.Key] = pair.Value;
        var original = http.Features.Get<IQueryFeature>();
        http.Features.Set<IQueryFeature>(new QueryFeature(new QueryCollection(query)));
        try { await next(); }
        finally { http.Features.Set(original); }
    }

    bool Matches(HttpContext http)
    {
        var profile = http.Request.Query["profile_id"];
        if (profile.Count != 1 || !Regex.IsMatch(profile[0] ?? "", @"\Acub-[1-9][0-9]*-[1-9][0-9]*\z")) return false;
        var uid = user(http);
        if (string.IsNullOrEmpty(uid)) return false;
        var bytes = Encoding.UTF8.GetBytes(uid + "\n" + profile[0]);
        return Convert.ToHexString(SHA256.HashData(bytes)) == fingerprint;
    }
}
