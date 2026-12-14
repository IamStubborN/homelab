using HomelabSync;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc.Routing;
using Microsoft.AspNetCore.Routing;
using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;

static class HistoryRouteTests
{
    public static async Task Run()
    {
        const string file = "binding.sha256";
        const string profile = "cub-33-1";
        if (HistoryRoute.Load(file, _ => "fixture") != null) throw new Exception("Opt-in required");
        File.WriteAllText(file, "bad");
        if (HistoryRoute.Load(file, _ => "fixture") != null) throw new Exception("Bad selector accepted");
        File.WriteAllText(file, Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes("fixture\n" + profile))));
        var filter = HistoryRoute.Load(file, http => http.User.Identity.Name);

        async Task Check(string route, bool alias, string scope = profile, string uid = "fixture", bool fail = false)
        {
            var http = new DefaultHttpContext();
            if (uid != null)
                http.User = new System.Security.Claims.ClaimsPrincipal(new System.Security.Principal.GenericIdentity(uid));
            var request = http.Request;
            request.QueryString = new QueryString("?uid=fixture&since=42" + (scope == null ? "" : "&profile_id=" + scope));
            var original = request.Query;
            var url = request.QueryString;
            var action = new ActionContext(http, new RouteData(), new ActionDescriptor {
                AttributeRouteInfo = new AttributeRouteInfo { Template = route }
            });
            var executing = new ResourceExecutingContext(action, Array.Empty<IFilterMetadata>(), Array.Empty<Microsoft.AspNetCore.Mvc.ModelBinding.IValueProviderFactory>());
            int calls = 0;
            try
            {
                await filter.OnResourceExecutionAsync(executing, () => {
                    calls++;
                    if (request.Query["profile_id"] != (alias ? default : original["profile_id"]) ||
                        request.Query["since"] != "42" || request.QueryString != url)
                        throw new Exception("Wrong history route for " + route);
                    if (fail) throw new OperationCanceledException();
                    return Task.FromResult(new ResourceExecutedContext(action, Array.Empty<IFilterMetadata>()));
                });
            }
            catch (OperationCanceledException) when (fail) { }
            if (calls != 1 || request.Query != original) throw new Exception("Query not restored");
        }

        foreach (string route in new[] { "timecode/dump", "timecode/changelog", "timecode/all", "timecode/add",
            "timecode/set", "homelab-sync/home", "homelab-sync/resume", "homelab-sync/resume/v2" })
            await Check(route, true);
        await Check("/timecode/dump", true, fail: true);
        foreach (string route in new[] { "homelab-sync/preferences", "homelab-sync/quality", "timecode/areas", "other" })
            await Check(route, false);
        foreach (string id in new[] { null, "guest", "cub-33-2", "cub-44-1", "manual-cub-33-1", "1",
            "cub-33-1&profile_id=cub-33-1" })
            await Check("timecode/dump", false, id);
        await Check("timecode/dump", false, uid: "other");
        await Check("timecode/dump", false, uid: null);
    }
}
