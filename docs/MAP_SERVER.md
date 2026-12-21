# Personal map server for trailOS

Proposed on 2026-12-21 for [offline regions](https://github.com/abaltazapinto/trailOS/issues/24) and [GPX guidance](https://github.com/abaltazapinto/trailOS/issues/23). No provider, format or server has been selected or deployed.

## What the rider should be able to do

At home, open a saved GPX, choose Outdoor and download the area around the route over Wi-Fi. On the trail, switch off the Raspberry Pi, disable all networking on the phone and reopen the route. The phone should still show the terrain, track and current position once GPS has a fix.

## Responsibilities

- **Home Lab** — A Raspberry Pi 5 hosts versioned regional map data. Start on the home network. Consider private access via Tailscale later. Prepare data on another machine if the Pi is too slow. Keep deployment configuration in the Home Lab once a prototype is chosen.
- **trailOS** — Calculate coverage on the phone from the GPX plus a margin for detours. Show the region, zoom range, style, age and expected size before download. Keep raw GPX files and recorded activities local. Region requests can still reveal approximate locations.
- **Offline use** — Store all required tiles, style, fonts, sprites and terrain resources locally. Verify coverage and integrity before showing “Ready offline”. Keep the previous verified version during updates. In offline-only mode, show missing coverage explicitly and keep the track accessible. Deleting a map must preserve routes and activities.

## First experiment

Start with the Valongo GPX. Repeat in Maia and Samorinha before considering mainland Portugal. Preserve the urban Dark style. Prioritise paths, contours, hillshade and daylight legibility for Outdoor. Treat orthophotos as an optional layer requiring separate rights and storage estimates.

Compare two delivery methods with the existing MapLibre renderer.

| Method | Question to resolve |
| --- | --- |
| Pi serves tiles to a mobile offline pack | Can the phone retain every style dependency across a cold start? |
| Pi serves a downloadable regional archive | Can the installed Android renderer read the local file without a running server? |

Evaluate Martin or TileServer GL under Docker Compose, MBTiles or PMTiles, OpenStreetMap extracts and elevation data such as Copernicus DEM. Verify compatibility, attribution and offline distribution rights for each source. Measure preparation time, peak Pi memory, storage, transfer time and phone rendering performance before choosing.

## Galaxy A56 acceptance test

1. Download Valongo over Wi-Fi. Interrupt the transfer and confirm the incomplete map is flagged. Resume or retry.
2. Turn off the Pi, enable airplane mode, disable Wi-Fi and cold-start trailOS. Pan and zoom along the route and across the coverage boundary.
3. Outdoors, verify GPS movement against the GPX when guidance is available. Test locked-screen behaviour separately under [issue 12](https://github.com/abaltazapinto/trailOS/issues/12).
4. Remove the region and confirm the GPX and History remain intact. Record results and limitations before claiming mountain readiness.
