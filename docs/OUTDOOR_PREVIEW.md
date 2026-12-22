# Outdoor route preview architecture

[Issue #24](https://github.com/abaltazapinto/trailOS/issues/24) Phase 1 builds on [PR #30](https://github.com/abaltazapinto/trailOS/pull/30). It covers **online** native Android route previews. The Galaxy A56 browser test confirms the original Valongo web map. Native Android acceptance against the new service is pending. Defer offline downloads until that test passes. Live guidance belongs to [#23](https://github.com/abaltazapinto/trailOS/issues/23).

## Decision

Keep a single MapLibre React Native 11.5.1 renderer. The server owns cartography and regional releases. The phone owns GPX geometry, coverage checks and map selection. The server can add a region or change a layer without a new app build.

| Component | Responsibility |
| --- | --- |
| Home Lab | Build the regional extracts and serve the [catalog and native styles](examples/maps/README.md) with all their assets. |
| `OutdoorSettings` | Accept a private HTTPS catalog URL on the device. Save, replace or forget it through [Expo SecureStore](https://docs.expo.dev/versions/v57.0.0/sdk/securestore.md). |
| `PreviewMap` and `outdoorProvider` | Load only on selection, match the GPX locally, check the selected style and report failures. |
| `RouteMap` | Render the checked style object with the existing camera, markers and local GPX sources using [native MapLibre](https://maplibre.org/maplibre-react-native/docs/components/map/). Use a darker route line on light terrain. |

Recorder and Activity Detail keep their Dark default. The change adds no native dependency, recording changes, location permission, route storage fields or WebView.

## Phone flow

1. Open a saved GPX in **Routes**. Each new preview starts on Dark. Public OpenFreeMap tile requests can reveal the approximate route area and time even before the rider switches.
2. Select **Outdoor**. On first use, paste the full catalog URL and tap **Save and open Outdoor**. Use **Server** to replace or forget it.
3. The phone requests the catalog without sending the GPX, coordinates or route bounds. Only a full match triggers a regional style request. The provider can infer the region and the map area being viewed.
4. Switching to Dark or leaving the preview cancels a pending lookup. Catalog and style share a 12-second deadline. Coverage errors, failed lookups and reported native load failures show the local GPX and endpoint dots on a blank background. The background needs no remote glyphs. Tap **Outdoor** to retry or **Dark** to switch explicitly.

| Coverage | Decision |
| --- | --- |
| Full | The first rectangle containing every segment and isolated point wins. Edges count. |
| Partial | No single region covers the route, but a point or a leg intersects a region. This includes crossings with both ends outside and routes spanning two regions. Show GPX only. |
| Missing | No point or leg intersects any region. Gaps between separate GPX segments never count as legs. Show GPX only. |

Checks use straight legs in longitude and latitude. There is no stitching, detour margin or antimeridian wrapping. Rectangle containment cannot verify tile availability. Panning outside bounds, missing assets or zooming below the source minimum may leave partial detail without a native error event.

## Infrastructure and compatibility evidence

The [Valongo browser service](https://github.com/abaltazapinto/engineering-toolbox/tree/HEAD/Homelab/valongo-topo) on port 8788 constructs its style in JavaScript. It uses a single hillshade PNG, an extent request and GeoJSON contours. Keep that service independent. The planned `engineering-toolbox/Homelab/maps` service on port **8789** supplies standalone style JSON, tiled elevation and tiled contours. It can reuse Martin and Caddy. The [example contract](examples/maps/README.md) specifies paths and fields for the new service.

Read-only checks on the local prototype archives on 2026-12-22 gave these results. They describe the sampled build, not a deployed release.

- Both basemap MBTiles match the catalog bounds and expose `forest`, `water`, `streams` and `roads` at source zooms 10–15.
- Arouca–Freita contour MBTiles cover every XYZ tile intersecting the catalog rectangle at z11–14. Decoded MVT layers use `contour` and numeric `ele` values from 20 to 1330 in 10 m steps. The style labels multiples of 50.
- The Arouca–Freita DEM archive contains 512 × 512 WebP tiles. The prototype decodes them as Terrarium. All intersecting z8–12 tiles were present. At z13, 12 of 99 tiles were missing. At z14, 48 of 396 were missing. The example caps **only the DEM** at z12. Check all coordinates again before increasing that maximum or supplying filled tiles. The contour and street layers retain their own zoom ranges.
- Valongo's z14 maximum follows the previous terrain build. Verify the new Valongo DEM and contour archives before publishing. Both style examples passed MapLibre style validation. Device decoding, rendering and performance remain unverified.

## Transport and privacy review

[Expo SDK 57 targets API 36](https://docs.expo.dev/versions/v57.0.0/). [Android's default network security configuration](https://developer.android.com/privacy-and-security/security-config) disables cleartext for targets 28 and up and trusts system CAs. A tailnet tunnel still presents an HTTP URL to Android. A user-installed private CA alone is insufficient by default. Keep cleartext disabled and certificate validation intact.

Use [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) for private HTTPS over a loopback upstream on port 8789. Review tailnet grants, keep the service off public interfaces and leave Funnel disabled. [Tailscale HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) publish the certificate hostname in public transparency logs. Use a non-sensitive machine name or a privately routed name under an existing system-trusted wildcard certificate if the exact hostname must stay private.

- The real URL belongs in the masked device input. Keep it out of Git, build variables, screenshots and shared logs. Avoid secrets in paths. HTTPS checks do not prove a host is private. Configure a trusted server.
- Catalog and style requests omit credentials and reject redirects. Style paths resolve against the catalog origin. The app checks direct resource URLs before passing inline JSON to MapLibre. This guards against accidental public tile, glyph or data dependencies.
- Native MapLibre makes subsequent resource requests. The server must serve these directly without redirects. Attribution links are user-opened content and must also be reviewed. Device diagnostics, network infrastructure and native caches may contain URLs. Forgetting the server deletes its SecureStore entry without clearing caches.
- The phone keeps raw GPX and activity data local. Neither connection security nor successful online rendering implies offline readiness.

## Galaxy A56 acceptance checklist

- [ ] Check the actual tailnet certificate, catalog, styles, credits, glyphs, names, vector tiles, contours and DEM responses for **both** regions. Confirm no dependency redirects or third-party requests from Outdoor.
- [ ] In a release-like native preview build, open an authorized GPX in each region. Switch Dark → Outdoor → Dark. Check fit, gestures, daylight contrast, paths, hillshade, contours, labels, attribution, separate segments, isolated points and S/F markers.
- [ ] Check a partial route, a route crossing between regions and one outside both. Verify the full GPX remains visible and the messages distinguish missing from partial coverage.
- [ ] Test unreachable server, bad certificate, slow response, retry and switching to Dark during lookup. Check missing terrain at several zooms independently of GPX coverage.
- [ ] Reopen the plan. Check Dark starts first, Outdoor reuses the setting, and forgetting the server prompts for setup next time. Confirm Recorder and Activity Detail remain on Dark.
