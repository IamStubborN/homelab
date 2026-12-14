using Microsoft.Extensions.DependencyInjection;
using Shared.Models.Base;
using System.IO;
using Shared.Models.Module;
using Shared.Models.Module.Interfaces;

namespace HomelabSync;

public class ModInit : IModuleLoaded, IModuleConfigure
{
    public static string modpath;
    public void Loaded(InitspaceModel module) { modpath = module.path; }
    public void Configure(ConfigureModel app)
    {
        var route = HistoryRoute.Load(Path.Combine("database", "homelab-sync-history.sha256"),
            http => http.Features.Get<RequestModel>()?.user_uid);
        if (route != null) app.mvcBuilder.AddMvcOptions(options => options.Filters.Add(route));
    }
    public void Dispose() { }
}
