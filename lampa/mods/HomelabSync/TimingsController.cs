using Microsoft.AspNetCore.Mvc;
using Shared;
using Shared.Services;
using System.Threading.Tasks;

namespace HomelabSync;

public class TimingsController : BaseController
{
    static readonly Timings service = new();

    [HttpGet, Route("homelab-sync/timings")]
    public async Task<ActionResult> LookupTimings([FromQuery] int id, [FromQuery] int season,
        [FromQuery] int episode, [FromQuery] string imdb = "", [FromQuery] int anime = 0,
        [FromQuery] double duration = 0)
    {
        Response.Headers["Cache-Control"] = "no-store";
        if (requestInfo.user_uid == null) return Unauthorized();
        var query = new TimingQuery(id, season, episode, imdb ?? "", anime == 1, duration);
        if (!ModelState.IsValid || !query.Valid || anime is < 0 or > 1) return BadRequest();
        var segments = await service.Lookup(query).WaitAsync(HttpContext.RequestAborted);
        return Json(new { version = 1, id, season, episode, duration, segments });
    }
}
