# Offline topographic maps — research

**Issue:** [#24](https://github.com/abaltazapinto/trailOS/issues/24) · **Related:** [MAP_SERVER.md](../MAP_SERVER.md), [ADR-001](../architecture/ADR-001-personal-map-server.md)
**Date:** 2026-12-21 · **Type:** read-only investigation. Nothing was deployed and no application code was changed.

The question: how can trailOS show a topographic map for hiking, trail running and MTB with no network in remote mountains, while keeping the current Dark map?

Facts carry a source link. Lines marked **(estimate)** are my own arithmetic or engineering judgement and must be measured in the proof of concept. **(unverified)** means no official page confirming it was read.

## 1. Current state of trailOS

| Item | Value | Where |
|---|---|---|
| Renderer | `@maplibre/maplibre-react-native` 11.5.1 | `package.json` |
| Native SDKs bundled | MapLibre Android **13.6.1**, iOS **6.31.0** | `node_modules/@maplibre/maplibre-react-native/android/gradle.properties`, `MapLibreReactNative.podspec` |
| Map style | `https://tiles.openfreemap.org/styles/dark` (single constant `MAP_STYLE_URL`) | `src/components/RouteMap.tsx:15` |
| Runtime text font | Route markers use `text-font: ['Noto Sans Regular']` | `src/components/RouteMap.tsx` |
| Offline API present | `OfflineManager.createPack`, `getPacks`, `deletePack`, `invalidatePack`, `mergeOfflineRegions`, `setTileCountLimit`; pack status reports `completedTileSize` | `node_modules/.../src/modules/offline/*.ts` |

## 2. Findings by topic

### 2.1 MapLibre React Native 11.5.1 offline

- `createPack(options, progress, error)` "downloads the resources needed to use the given region offline". It takes `mapStyle`, `bounds`, `minZoom`, `maxZoom` and `metadata`. In the installed source, `minZoom` defaults to 10 and `maxZoom` to 20. — [offline-manager](https://maplibre.org/maplibre-react-native/docs/modules/offline-manager/)
- `invalidatePack` re-checks tiles against the server and is "more efficient than deleting the offline pack and downloading it again". `deletePack` frees resources not used by other packs. — same page
- `setTileCountLimit`: "Consult the Terms of Service for your map tile host before changing this value." No default is documented, so the app should set one explicitly. — same page
- `NetworkManager.setConnected(false)` is **Android only**: "the map will not make any network requests and will only use cached tiles." — [network-manager](https://maplibre.org/maplibre-react-native/docs/modules/network-manager/)
- `mergeOfflineRegions(path)` loads a prebuilt offline database from a file. — installed source

### 2.2 MBTiles and PMTiles

- **MBTiles** stores tiles in a SQLite database (v1.3, TMS row order). — [mbtiles-spec](https://github.com/mapbox/mbtiles-spec/blob/master/1.3/spec.md)
- **PMTiles** is "a single-file archive format for pyramids of tiled data". It is read-only and read in pieces using HTTP Range Requests. — [docs.protomaps.com/pmtiles](https://docs.protomaps.com/pmtiles/)
- **MapLibre Native support:**
  - `mbtiles://` is present in current releases (Android 13.8.0 and iOS 7.1.0 changelog entries). It was first added in Android 9.3.0 and iOS 5.10.0; those two versions come from a summary and weren't read word for word.
  - PMTiles arrived in Android 11.8.0 and iOS 6.10.0. **`pmtiles://asset://` (files bundled in the APK) only arrived in Android 13.7.1, newer than the 13.6.1 installed.**
  - No page confirms `pmtiles://file://` for files downloaded at runtime **(unverified)**.
  - Sources: [Android CHANGELOG](https://raw.githubusercontent.com/maplibre/maplibre-native/refs/heads/main/platform/android/CHANGELOG.md), [iOS CHANGELOG](https://raw.githubusercontent.com/maplibre/maplibre-native/refs/heads/main/platform/ios/CHANGELOG.md)
- **`pmtiles` CLI** ([docs](https://docs.protomaps.com/pmtiles/cli)):
  - `extract` takes `--bbox`, `--region` and `--maxzoom`, and works on remote URLs.
  - `verify` checks that an archive is "ordered correctly and has correct header information".
  - `convert` turns MBTiles into PMTiles.
  - `serve` serves tiles as ZXY URLs.

### 2.3 Providers

| Provider | What it offers | Offline / bulk rules | Licence and attribution | Source |
|---|---|---|---|---|
| **OpenFreeMap** | Vector tiles in the OpenMapTiles layout. Styles: Positron, Bright, Liberty, **Dark**, Fiord. No key. No raster, satellite or terrain. | Offline allowed **per user-started download of at most 3,000 tiles and 50 MB**, at most 4 parallel requests, unique User-Agent. | Project MIT. "OpenFreeMap © OpenMapTiles Data from OpenStreetMap" | [openfreemap.org](https://openfreemap.org/), [tos](https://openfreemap.org/tos/), [repo](https://github.com/hyperknot/openfreemap) |
| **OpenFreeMap self-host** | Ubuntu 24.04 deploy scripts. Planet is about 170 GB, needing a 200–400 GB disk. Weekly planet MBTiles and PMTiles downloads. | n/a | as above | [self_hosting.md](https://github.com/hyperknot/openfreemap/blob/main/docs/self_hosting.md) |
| **OpenTopoMap** | Raster PNG topo (OSM + SRTM). Vector tiles announced but not live. | Apps may use it as long as mass downloads don't overload the server. No availability guarantee. | CC-BY-SA. Garmin maps are CC-BY-NC-SA. | [about](https://opentopomap.org/about), [repo](https://github.com/der-stefan/OpenTopoMap) |
| **OSM tile servers** | Raster | "Offline use is not permitted on tile.openstreetmap.org." No prefetch. | ODbL | [tile policy](https://operations.osmfoundation.org/policies/tiles/) |
| **MapTiler Outdoor** | Vector and raster. Trails, terrain and contours. Dark variant. | Temporary personal cache only (§5.7). **Bulk download prohibited (§6.3)**, export outside the service prohibited (§6.2). Offline packs need a written agreement. Free tier is non-commercial: 100k requests and 5k sessions a month. | "© MapTiler © OpenStreetMap" | [terms/cloud](https://www.maptiler.com/terms/cloud/), [pricing](https://www.maptiler.com/cloud/pricing/), [outdoor](https://www.maptiler.com/maps/outdoor/) |
| **EOxCloudless** (satellite) | Sentinel-2 mosaic, raster | Not stated | CC BY-NC-SA 4.0. Commercial use needs a paid EOX licence. | [license](https://cloudless.eox.at/documentation/license) |
| **DGT** (Portugal's mapping agency) | LiDAR 2024 terrain models (MDT/MDS) at 50 cm and 2 m. No open mainland orthophoto download found; only Azores orthophotos (CC BY 4.0). | Download | CC BY 4.0 | [LiDAR dataset](https://dados.gov.pt/pt/datasets/dados-lidar-de-portugal-continental), [orthophoto search](https://dados.gov.pt/pt/datasets/?q=ortofotomapa) |

### 2.4 Contours and hillshading

- Neither OpenMapTiles ([schema](https://openmaptiles.org/schema/)) nor the Protomaps basemap ([layers](https://docs.protomaps.com/basemaps/layers)) contains contour lines. OpenMapTiles has `mountain_peak.ele` for peaks only.
- **MapLibre style spec:**
  - `raster-dem` "Only supports Mapbox Terrain RGB and Mapzen Terrarium". `tileSize` defaults to 512. The `custom` encoding is not supported on Android or iOS.
  - `hillshade`, with `hillshade-method` on Android 13.0+ / iOS 6.24+.
  - `color-relief` on Android 13.0+ / iOS 6.24+.
  - Sources: [sources](https://maplibre.org/maplibre-style-spec/sources/), [layers](https://maplibre.org/maplibre-style-spec/layers/)
- `maplibre-contour` draws contours on the fly but only in **maplibre-gl-js (web)**, so on the phone contours must be built ahead of time as vector tiles. — [repo](https://github.com/onthegomap/maplibre-contour)
- Building contours: `gdal_contour -i <interval> -a <attr>` ([GDAL](https://gdal.org/en/stable/programs/gdal_contour.html)), then `tippecanoe -o contours.mbtiles` ([tippecanoe](https://github.com/felt/tippecanoe)).

### 2.5 Terrain data (DEM)

- **Mapterhorn** ([data-access](https://mapterhorn.com/data-access), [attribution.json](https://download.mapterhorn.com/attribution.json), [download_urls.json](https://download.mapterhorn.com/download_urls.json)):
  - Format: "Terrarium-encoded terrain rgb tiles as lossless webp images with 512 pixel width."
  - Low zooms: `planet.pmtiles` covers z0–z12.
  - High zooms: z13+ comes in one archive per z6 tile, named `{z}-{x}-{y}.pmtiles`.
  - **Valongo** (lon −8.55, lat 41.19) falls in z6 tile x=30, y=23, so its archive is `6-30-23.pmtiles`: z13–z17, **about 75 GB** (size and zoom range come from a summary of the listing).
  - Portugal sources:
    - `pt`: "Digital Elevation Models of mainland Portugal", resolution 0.5 m, CC BY 4.0, producer "Direção-Geral do Território", accessed 2025. The link is the DGT catalogue "LiDAR - Modelos Digitais do Relevo"; the exact product year is **not confirmed**.
    - `ptmadeira`: 10 m, CC BY 4.0.
    - `glo30`: Copernicus 30 m.
- **Terrarium encoding:** `(R·256 + G + B/256) − 32768`, so heights are stored to 1/256 m (vertical precision is not the limit). — [joerd formats](https://github.com/tilezen/joerd/blob/master/docs/formats.md)
- **Copernicus GLO-30:** free licence. Attribution for modified data: "produced using Copernicus WorldDEM-30 … provided under COPERNICUS by the European Union and ESA; all rights reserved". Commercial terms are in the ESA licence PDF, **not read**. — [COP-DEM](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM), [AWS registry](https://registry.opendata.aws/copernicus-dem/)

### 2.6 Terrain resolution by zoom: source DEM vs delivered tile

A 512 px tile at zoom *z* has a ground pixel size of `40,075,016.686 / (512 · 2^z) · cos(lat)`. The resolution you actually get is the **coarser** of the source DEM and the tile pixel size. Values below are for Valongo (lat 41.19°). Tile counts are for the proof-of-concept box `−8.60,41.13,−8.42,41.25` (about 15 × 13 km, 200 km²).

| z | Pixel at equator (m) | Pixel at Valongo (m) | Effective with 0.5 m `pt` | Effective with 30 m `glo30` | Tiles in box | Cumulative from z8 |
|---|---|---|---|---|---|---|
| 8 | 305.7 | 230.1 | 230.1 | 230.1 | 2 | 2 |
| 9 | 152.9 | 115.0 | 115.0 | 115.0 | 2 | 4 |
| 10 | 76.4 | 57.5 | 57.5 | 57.5 | 4 | 8 |
| 11 | 38.2 | 28.8 | 28.8 | 30 (source-limited) | 4 | 12 |
| 12 | 19.1 | 14.4 | 14.4 | 30 | 9 | 21 |
| 13 | 9.6 | 7.2 | 7.2 | 30 | 25 | 46 |
| 14 | 4.8 | 3.6 | 3.6 | 30 | 72 | 118 |
| 15 | 2.4 | **1.8** | 1.8 | 30 | 255 | **373** |
| 16 | 1.2 | 0.9 | 0.9 | 30 | 1,020 | 1,393 |
| 17 | 0.6 | 0.45 | **0.5 (source-limited)** | 30 | 3,953 | **5,346** |

What the table shows:

- **Mapterhorn's z0–z12 tiles from `planet.pmtiles` deliver 14 m or coarser** at Valongo, whatever the source. The 0.5 m detail only reaches the phone if z13+ tiles from `6-30-23.pmtiles` are included.
- **Only z17 matches the 0.5 m source.** z16 is about 2× coarser and z15 about 4×. Above the highest zoom in the pack, MapLibre scales up the last zoom it has, which adds no detail.
- **Where the `pt` data has gaps,** Mapterhorn falls back to GLO-30. Tiles there look sharp, but the effective resolution stays **30 m** at every zoom. Mapterhorn doesn't say how it chooses the source per pixel or how it downsamples (**unverified**), so the proof of concept must compare against DGT data for Valongo.
- **Cost:** going from z15 to z17 multiplies the terrain tile count by **14×** (373 → 5,346). That would come close to any tile-count limit around 6,000 (the undocumented default).
- **Proposal:** deliver terrain to **z15 (1.8 m)** and test z16 as a variant. Build contours from the best source available, so the lines keep detail the hillshade tiles lose.

### 2.7 Self-hosting tools

| Tool | Relevant facts | Source |
|---|---|---|
| **Planetiler** | OpenMapTiles is the default profile. `--area=portugal` downloads the Geofabrik extract. Output is MBTiles or PMTiles. Needs RAM of about 0.5× the PBF size, and disk of 1 GB plus 5–10× the PBF. Java 25+, or a bundled launcher (including Linux ARM64). arm64 support for the Docker image isn't stated. | [README](https://github.com/onthegomap/planetiler), [PLANET.md](https://github.com/onthegomap/planetiler/blob/main/PLANET.md) |
| **Geofabrik Portugal** | `portugal-latest.osm.pbf` is 411 MB. Shortbread MBTiles are 581 MB (a different layout, so only a size indication). ODbL. | [geofabrik](https://download.geofabrik.de/europe/portugal.html) |
| **Martin** | Serves PMTiles, MBTiles, sprites (from SVG), fonts (`/font/{name}/{start}-{end}`) and styles (`/style/<id>`). `ghcr.io/maplibre/martin` image for linux/amd64 and **linux/arm64**. Default port 3000. Has a `/health` endpoint and a configurable cache (`size_mb` 512 by default). "Docker Compose does not restart unhealthy containers." | [martin](https://maplibre.org/martin/), [config](https://maplibre.org/martin/config-file/), [docker](https://maplibre.org/martin/run-with-docker/), [compose](https://maplibre.org/martin/run-with-docker-compose/) |
| **Caddy** | `reverse_proxy`, `file_server`, `encode` (zstd and gzip by default). Automatic HTTPS for local names uses a self-signed local CA (`tls internal`). Installing the root "may fail … in a Docker container". Official image supports `arm64v8`. | [reverse_proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy), [automatic-https](https://caddyserver.com/docs/automatic-https), [tls](https://caddyserver.com/docs/caddyfile/directives/tls), [image](https://hub.docker.com/_/caddy) |
| **Docker on Pi** | 64-bit Raspberry Pi OS: "follow the instructions for Debian". arm64 is supported. | [debian](https://docs.docker.com/engine/install/debian/), [raspberry-pi-os](https://docs.docker.com/engine/install/raspberry-pi-os/) |
| **Docker Compose** | `restart: unless-stopped`; `healthcheck`; `depends_on.condition: service_healthy`. | [services](https://docs.docker.com/reference/compose-file/services/#restart) |
| **Raspberry Pi 5** | Cortex-A76 quad-core 2.4 GHz (arm64). 1, 2, 4, 8 or 16 GB RAM. PCIe 2.0 x1, with NVMe via an M.2 HAT. | [product page](https://www.raspberrypi.com/products/raspberry-pi-5/) |
| **Tilemaker** (alternative) | Keeps everything in RAM by default, or uses `--store` on an SSD. MBTiles or PMTiles output. | [repo](https://github.com/systemed/tilemaker) |

### 2.8 Licences

| Data or asset | Licence | Required credit | Source |
|---|---|---|---|
| OpenStreetMap | ODbL. Tiles are a Produced Work. | "© OpenStreetMap contributors", and make clear the data is ODbL | [copyright](https://www.openstreetmap.org/copyright) |
| OpenMapTiles layout | Code BSD-3, design CC BY 4.0 | "© OpenMapTiles" | [openfreemap-styles LICENSE](https://github.com/hyperknot/openfreemap-styles/blob/main/LICENSE.md) |
| OpenFreeMap styles | MIT. Dark is "forked from" `openmaptiles/dark-matter-gl-style`, with fonts set to Noto Sans. Dark's own upstream licence was **not read**. | | [openfreemap-styles](https://github.com/hyperknot/openfreemap-styles) |
| Noto Sans | SIL OFL 1.1 | | same |
| Mapterhorn | Code BSD-3. Data licensed per source. | | [mapterhorn](https://github.com/mapterhorn/mapterhorn) |
| DGT terrain | CC BY 4.0 | "Direção-Geral do Território" | attribution.json, dados.gov.pt |
| Copernicus GLO-30 | Copernicus free licence | as in §2.5 | COP-DEM |
| Protomaps builds | ODbL Produced Work. "hotlinking … discouraged" | OSM | [downloads](https://docs.protomaps.com/basemaps/downloads) |

### 2.9 Storage (estimates)

- Portugal OpenMapTiles vector tiles to z14: **about 0.5–0.8 GB**, based on Geofabrik's 581 MB ready-made tiles.
- Valongo terrain to z15 (373 tiles at an assumed 100–350 KB per lossless WebP): **about 40–130 MB**. To z16: **about 0.15–0.5 GB**.
- Valongo contours: **under 20 MB**.
- Valongo vector tiles z10–14: **under 10 MB**.
- Fonts (one family, all glyph ranges) and sprites: a few MB.
- Satellite at z16+: hundreds of MB per region. **Deferred.**

### 2.10 Battery (judgement; no official source)

- GPS dominates battery use. Offline vector maps help because the phone's radio stays idle.
- Hillshading is computed on the GPU from terrain tiles, which costs more than a flat map.
- Ways to keep it low:
  - cap the terrain maxzoom
  - add no 3D terrain
  - keep pitch and rotation off (already off)
  - keep a dark style, which helps on OLED screens
  - reduce map redraws while the screen is off
- Measure on the Galaxy A56.

## 3. Decision matrix

Scores: 5 is best, 0 is a blocker.

| Option | Offline allowed | Topo | Keeps Dark | Portugal quality | Cost | Effort | Battery | Verdict |
|---|---|---|---|---|---|---|---|---|
| OpenFreeMap public + packs | 3 | 0 | **5** | 4 | 5 | 5 | 4 | Fallback for small areas only |
| OpenTopoMap | 1 | 5 | 0 | 4 | 5 | 4 | 3 | Reject for offline |
| OSM tile servers | **0** | 0 | 0 | 4 | 5 | 5 | 3 | Reject |
| MapTiler Outdoor | 1 | 5 | 3 | 5 | 2 | 4 | 4 | Only if paid and licensed |
| Satellite (EOX / DGT) | 1–2 | 0 | 0 | 3 | 2 | 2 | 2 | Defer |
| **Self-hosted Pi (OpenMapTiles + Mapterhorn/DGT + contours)** | **5** | **5** | **5** | **5** | 5 | 2 | 4 | **Chosen direction** |
| Whole-region file loaded on the phone | 5 | 5 | 5 | 5 | 5 | 2 | 5 | Phase 2 |

Generation and serving are evaluated separately in [ADR-001 §4](../architecture/ADR-001-personal-map-server.md#4-tile-generation-vs-tile-serving).

## 4. Outcome

On 2026-12-21 the user approved the self-hosted Raspberry Pi architecture as the direction for an **experimental prototype**. The design is in [ADR-001](../architecture/ADR-001-personal-map-server.md) (status: Proposed).

## 5. Open questions

1. Does `pmtiles://file://` work on Android 13.6.1 and iOS 6.31.0? Android 13.7.1 or later may need a MapLibre React Native upgrade.
2. Does `createPack` download every `raster-dem` tile and every glyph range? In particular, does it include glyphs for fonts used only by layers the app adds at runtime (`Noto Sans Regular` route markers)?
3. Release builds and cleartext HTTP or a self-signed CA: decide the Pi's HTTPS approach before a release build (ADR-001 §8).
4. Licence text of the Dark style upstream (`dark-matter-gl-style`), and the ESA licence PDF for Copernicus commercial use.
5. Which DGT product feeds Mapterhorn's `pt` source, and where in Valongo it falls back to GLO-30.
