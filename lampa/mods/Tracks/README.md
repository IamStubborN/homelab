# Tracks

Dynamic Lampac module that probes a stream with `ffprobe` and serves the client
script that lists its audio and subtitle tracks. It implements `IModuleLoaded`
only (no `IModuleOnline`). Compose mounts this directory read-only at
`/lampac/mods/Tracks`.

## Behavior on load

- stores its directory in `Tracks.modpath`;
- reads the `Tracks` section of `init.conf` (`ModuleConf`) and reloads it when
  `init.conf` changes;
- inserts its `limit_map` at the start of `CoreInit.conf.WAF.limit_map`;
- creates `database/tracks`, where probe results for torrent streams are cached
  per magnet hash.

## Configuration

`init.conf` section `Tracks`. Defaults: `tsuri = null` (when set, it replaces
the host of TorrServer `/stream/` URLs before probing) and one WAF rule,
`^/ffprobe` limited to 10 requests per second.

## HTTP

| Route | Purpose |
|-------|---------|
| `tracks.js`, `tracks/js/{token}` | Client script, optionally with a route token. |
| `ffprobe?media=…` | Runs `ffprobe` on a TorrServer, DLNA or Lampac proxy stream URL; rate-limited by the WAF rule. |

## Files

| File | Purpose |
|------|---------|
| `manifest.json` | Lampac module manifest: enabled, dynamic, compiled sources. |
| `ModInit.cs` | Load hook, configuration and WAF registration. |
| `ModuleConf.cs` | Configuration model (`tsuri` plus the base WAF settings). |
| `Controller.cs` | `tracks.js` and `ffprobe` routes. |
| `plugin.js` | Client script served by `tracks.js`. |
| `Tracks.csproj` | Project file; references Lampac's `Shared` project. |

## Direct playback compatibility

Desktop browsers identified as `browser` by Lampa use the unified adapter
when both scripts and the panel translation API are present. TVs and other
clients keep the Tracks adapter by default. An explicit device choice wins.
When WebKit exposes paired forced and full subtitles, the menu identifies
the forced variants and preserves native selection indices.
Both adapters use Lampa's `PlayerPanel.setTranslate` for direct audio where
available, preserving external audio and its selection across buffering. The
bundled adapter in `torrserver-audio.js` also uses it for native subtitles.
Both probe the playback URL returned by `Torserver.toPlayUrl` when available. Both builds share one registration, the single-file metadata view,
webOS labeling and an in-memory cache of eight successful probes. For a new
playback, inspect `Lampa.HomelabDirectTracks.owner()` in the device console.

- Pilot on one device with `Lampa.Storage.set('homelab_direct_tracks', 'unified')`.
  Close playback and reopen the same file.
- Return to the original adapter with `Lampa.Storage.set('homelab_direct_tracks', 'legacy')`
  and reopen playback. This setting never changes an active menu.
- Keep both scripts enabled until manual sign-off on all target devices.
  Update both builds together and reload cached scripts before comparison.
  The bundled adapter can run alone against same-origin `/ffprobe`.
  Token routes and alternate Lampac origins still need the endpoint configuration
  supplied by `tracks.js`. Keep the server module and its WAF rule enabled.

Check direct playback in both modes on webOS, Chromium, WebKit and the native
players in use. Verify AAC with unsupported DTS, a file with all codecs
playable, external audio alongside native tracks, two subtitles followed by
Off, webOS TrueHD and PGS filtering, and single-file metadata followed by
playback without a second probe. Check the remote, exit and reopen during a
probe, then check GStreamer, ASS, external tracks and HLS recovery separately.

## Probe checks

`Probe.cs` limits FFprobe to 12 seconds and stops the process tree on request
cancellation. Cache misses for the same file are serialized with a bounded
pool of 32 locks. A waiter times out after 13 seconds. A failed analysis is
suppressed for 15 seconds. The client timeout is 15 seconds.
FFprobe may only use HTTP(S). The viewer's account parameters are added only to
addresses of this Lampac, never to a TorrServer or a provider.
Check the deployed Lampac dynamic compiler, Shared libraries, FFprobe binary,
read/write access to `database/tracks` and the authenticated route separately.

From the Lampa directory run `node tools/build.cjs` after editing
`src/tracks.js`, `src/shared/direct-tracks.js` or
`src/torrserver-audio/09-tracks-direct.js`. Run
`node --test tests/direct-tracks.test.cjs tests/build.test.cjs` and
`dotnet run --project tests/tracks-probe` with .NET 10.
