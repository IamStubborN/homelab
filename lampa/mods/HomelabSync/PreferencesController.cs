using Microsoft.AspNetCore.Mvc;
using Shared;
using Shared.Services;
using System;
using System.Text.Json;
using System.Threading.Tasks;

namespace HomelabSync;

public class PreferencesController : BaseController
{
    [HttpGet, Route("homelab-sync/preferences")]
    public ActionResult Preferences()
    {
        Response.Headers["Cache-Control"] = "no-store";
        if (requestInfo.user_uid == null) return Unauthorized();
        var values = PreferencesStore.Read(DataArea.Compose(requestInfo.user_uid, Request.Query["profile_id"]));
        // Preserve false, zero and nested JSON values across Lampac serializer configurations.
        return ContentTo(JsonSerializer.Serialize(new { version = 1, values }), "application/json; charset=utf-8");
    }

    [HttpPost, Route("homelab-sync/preferences")]
    public async Task<ActionResult> SavePreferences()
    {
        Response.Headers["Cache-Control"] = "no-store";
        if (requestInfo.user_uid == null) return Unauthorized();
        const int limit = 131072;
        if (Request.ContentLength > limit) return StatusCode(413);
        var buffer = new byte[limit + 1];
        int count = 0;
        while (count < buffer.Length)
        {
            int read = await Request.Body.ReadAsync(buffer.AsMemory(count), HttpContext.RequestAborted);
            if (read == 0) break;
            count += read;
        }
        if (count > limit) return StatusCode(413);
        JsonElement patch;
        try { patch = JsonSerializer.Deserialize<JsonElement>(buffer.AsSpan(0, count)); }
        catch (JsonException) { return BadRequest(); }
        var scope = DataArea.Compose(requestInfo.user_uid, Request.Query["profile_id"]);
        if (!PreferencesStore.Save(scope, patch, Request.Query["initial"] == "1")) return BadRequest();
        return Preferences();
    }
}
