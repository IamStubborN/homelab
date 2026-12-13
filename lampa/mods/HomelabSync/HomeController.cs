using Microsoft.AspNetCore.Mvc;
using Shared;
using Shared.Services;
using System;
using System.Text.Json;
using System.Threading.Tasks;

namespace HomelabSync;

public class HomelabHomeController : BaseController
{
    // A read with bounded projection inputs. Never writes to either progress store.
    [HttpPost, Route("homelab-sync/home")]
    public async Task<ActionResult> HomeRows()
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
        HomeQuery query;
        try { query = JsonSerializer.Deserialize<HomeQuery>(buffer.AsSpan(0, count)); }
        catch (JsonException) { return BadRequest(); }
        if (query == null || query.native?.Length > 300 || query.schedules?.Count > 300) return BadRequest();
        return Json(HomeStore.Read(DataArea.Compose(requestInfo.user_uid, Request.Query["profile_id"]), query));
    }
}
