# ADR-001: Personal map server for offline topographic maps

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-21 |
| **Issue** | [#24](https://github.com/abaltazapinto/trailOS/issues/24) (prerequisite for [#23](https://github.com/abaltazapinto/trailOS/issues/23)) |
| **Builds on** | [MAP_SERVER.md](../MAP_SERVER.md) (PR #34) |
| **Research** | [OFFLINE_TOPOGRAPHIC_MAPS.md](../research/OFFLINE_TOPOGRAPHIC_MAPS.md) |
| **Scope** | Experimental prototype. Nothing is deployed and no app code changes with this ADR. |

Claims marked **(estimate)** must be measured in the proof of concept (§9). **(unverified)** means no official page confirming it has been read.

## 1. Context

trailOS must show a topographic map, the planned GPX and the GPS position with mobile data and Wi-Fi off ([#24](https://github.com/abaltazapinto/trailOS/issues/24)). The current map is OpenFreeMap Dark (`MAP_STYLE_URL`, `src/components/RouteMap.tsx`). It must stay the default urban map.

The research ruled out the hosted alternatives:

- **OpenFreeMap:** has no contours or hillshade, and offline downloads are capped at 3,000 tiles / 50 MB each.
- **OpenTopoMap** discourages mass downloads, and **OSM tile servers** forbid offline use.
- **MapTiler** forbids bulk download without a written agreement.

No hosted provider found gives topo data plus offline rights for free. The data itself is open: OSM (ODbL), DGT 0.5 m LiDAR terrain (CC BY 4.0) and Copernicus GLO-30. So trailOS can build its own tiles.

## 2. Decision

Run a **personal map server**:

1. **Build** tiles on a Debian workstation, never on the Pi:
   - **Planetiler** for OpenMapTiles vector tiles
   - **Mapterhorn** extracts for terrain
   - **GDAL + tippecanoe** for contours
2. **Ship** each build to the Pi as an immutable, checksummed, versioned **release**.
3. **Serve** releases from a **Raspberry Pi 5 (arm64)** with **Martin** behind **Caddy**, under **Docker Compose**, on the home network only.
4. **Download** to the phone with **MapLibre offline packs** (`OfflineManager.createPack`) over Wi-Fi, before the trip. On the trail the phone needs nothing from the Pi.
5. **Keep the Dark map.** `MAP_STYLE_URL` is not touched. The server publishes:
   - `dark`: a self-hosted copy of OpenFreeMap Dark, same look, so it can be packed for offline use
   - `outdoor`: a separate light topo style built for daylight legibility
   - Selecting a style in the app is a later, separate issue.

## 3. Architecture

### 3.1 Components

```mermaid
flowchart LR
  subgraph WS["Debian workstation (build only)"]
    PBF["Geofabrik<br/>portugal-latest.osm.pbf"] --> PT["Planetiler<br/>OpenMapTiles profile"]
    MH["Mapterhorn<br/>planet.pmtiles (z0–12)<br/>6-30-23.pmtiles (z13–17)"] --> EX["pmtiles extract<br/>--bbox Valongo"]
    DGT["DGT MDT 2 m / 0.5 m<br/>(or decoded terrain)"] --> GC["gdal_contour"] --> TC["tippecanoe"]
    PT --> REL["Release YYYYMMDD<br/>*.mbtiles · *.pmtiles<br/>styles · fonts · sprites<br/>martin.yaml · manifest.sha256"]
    EX --> REL
    TC --> REL
  end
  REL -- "rsync over LAN<br/>verify checksums" --> PI
  subgraph PI["Raspberry Pi 5 · arm64 · NVMe"]
    direction TB
    C["Caddy :443<br/>TLS · reverse proxy"] --> M["Martin :3000<br/>tiles · TileJSON · styles<br/>fonts · sprites · /health"]
    M --> D[("/srv/trailos-maps/<br/>releases/ (read-only)")]
  end
  PHONE["trailOS on Galaxy A56<br/>MapLibre RN 11.5.1"] -- "Wi-Fi at home:<br/>createPack(style, bounds, zooms)" --> C
  PHONE -. "on the trail:<br/>no network, offline pack only" .-> PHONE
  OFM["tiles.openfreemap.org<br/>Dark (online, unchanged)"] --- PHONE
```

### 3.2 Download and integrity sequence

```mermaid
sequenceDiagram
  participant U as Rider
  participant A as trailOS
  participant ML as MapLibre OfflineManager
  participant S as Caddy → Martin (Pi)
  U->>A: Choose route + Outdoor, "Download for offline"
  A->>A: Bounds = GPX corridor + margin; zooms; estimate tiles/size
  A->>U: Show region, zooms, style, release, size
  U->>A: Confirm (on Wi-Fi)
  A->>ML: createPack({mapStyle: /style/outdoor_R, bounds, minZoom, maxZoom, metadata})
  ML->>S: style JSON, TileJSON, tiles, glyphs, sprites
  S-->>ML: resources
  ML-->>A: progress (completed / required) · errors
  alt state complete AND completed == required AND no errors
    A->>A: Store metadata (style, release, bounds, zooms, bytes)
    A->>U: "Ready offline"
  else interrupted / limit / error
    A->>U: "Incomplete", resume or retry. Never "Ready"
  end
```

### 3.3 Offline pack states (app)

```mermaid
stateDiagram-v2
  [*] --> NotDownloaded
  NotDownloaded --> Downloading: user confirms
  Downloading --> Incomplete: network lost / Pi off / error / tile limit
  Incomplete --> Downloading: resume / retry
  Downloading --> Verifying: state = complete
  Verifying --> Ready: counts match, metadata matches route + style
  Verifying --> Incomplete: mismatch
  Ready --> Outdated: newer release on server
  Outdated --> Downloading: user updates (new pack, old kept)
  Ready --> NotDownloaded: user deletes (GPX + activities untouched)
```

### 3.4 Release layout on the Pi

```
/srv/trailos-maps/
├── releases/
│   ├── 20261221/                  # immutable once verified
│   │   ├── openmaptiles-portugal.mbtiles
│   │   ├── terrain-valongo-lo.pmtiles    # z0–12  (Mapterhorn planet)
│   │   ├── terrain-valongo-hi.pmtiles    # z13–15 (Mapterhorn 6-30-23)
│   │   ├── contours-valongo.mbtiles
│   │   ├── styles/{dark,outdoor}.json
│   │   ├── fonts/  sprites/
│   │   ├── martin.yaml
│   │   ├── sources.json           # source URLs, upstream checksums, dates, licences
│   │   └── manifest.sha256
│   └── 20261107/                  # previous verified release, kept
└── current -> releases/20261221   # switched atomically after verification
```

Source and style IDs include the release (`outdoor_20261221`), so a pack's URLs never change meaning. The previous release stays served until no pack needs it online.

## 4. Tile generation vs tile serving

| Option | For | Against |
|---|---|---|
| A. Build and serve on the Pi | One machine | Build load competes with serving. arm64 builds of GDAL and tippecanoe, and arm64 support of the Planetiler Docker image, are **unverified**. Slower disk. More wear on storage. |
| **B. Build on the Debian workstation, serve from the Pi** | Fast builds. Debian packages (`gdal-bin`), or tippecanoe built from source. Outputs are architecture-independent files. The Pi runs only two small, read-only arm64 containers, both with official images. The Pi can be rebuilt from workstation artefacts. | A transfer step (rsync). Two machines. |
| C. Build and serve on the workstation | No Pi | The workstation must be on for every download. Not the approved direction. |

**Decision: B.** Planetiler on Portugal needs about 0.2 GB heap (0.5 × 411 MB) and 3–5 GB scratch disk, per its stated rules. The Pi could probably run it **(estimate)**. Keeping builds off the Pi still makes serving predictable and builds reproducible.

## 5. Terrain resolution

The full table is in [research §2.6](../research/OFFLINE_TOPOGRAPHIC_MAPS.md#26-terrain-resolution-by-zoom-source-dem-vs-delivered-tile). Summary for Valongo (lat 41.19°), with Mapterhorn 512 px Terrarium tiles:

| Zoom | Delivered pixel | Effective, `pt` 0.5 m source | Effective, GLO-30 fallback | Tiles in the proof-of-concept box (cumulative from z8) |
|---|---|---|---|---|
| 12 (end of `planet.pmtiles`) | 14.4 m | 14.4 m | 30 m | 21 |
| 13 | 7.2 m | 7.2 m | 30 m | 46 |
| 14 | 3.6 m | 3.6 m | 30 m | 118 |
| **15 (proposed max)** | **1.8 m** | **1.8 m** | 30 m | **373** |
| 16 (variant) | 0.9 m | 0.9 m | 30 m | 1,393 |
| 17 (Mapterhorn max) | 0.45 m | **0.5 m** | 30 m | 5,346 |

- The **source** resolution is the DEM's (0.5 m DGT, 30 m Copernicus).
- The **delivered** resolution is the tile's pixel size at that zoom.
- What the rider sees is the **coarser of the two**. Above the pack's maximum zoom, MapLibre scales up the last zoom it has and adds no detail.
- Terrain in the proof of concept stops at **z15**, with **z16 measured as a variant**.
- Contours come from the best available source, ideally the 2 m DGT MDT, not from the 14 m z12 tiles.

## 6. Storage and memory

| Item | Workstation | Pi 5 | Phone (Valongo pack) |
|---|---|---|---|
| OSM PBF + Planetiler scratch | 0.4 GB + 1 GB + 5–10× PBF ≈ 3–5 GB disk. Heap about 0.2 GB; give `-Xmx2g`. | — | — |
| Vector tiles, Portugal z0–14 | 0.5–0.8 GB **(estimate)** | same | z10–14 in box: < 10 MB **(estimate)** |
| Terrain, Valongo z0–15 | 40–130 MB, fetched by range request; the 75 GB archive is **not** downloaded | same | 40–130 MB **(estimate)** |
| Terrain variant z16 | 0.15–0.5 GB | same | 0.15–0.5 GB **(estimate)** |
| Contours, Valongo | GDAL on a 2 m grid of 200 km²: about 50 Mpx, a few hundred MB RAM | < 20 MB | < 20 MB **(estimate)** |
| Fonts + sprites | a few MB | same | a few MB |
| Runtime RAM | — | Martin cache set to 256 MB (default 512) + Caddy. **4 GB is enough, 8 GB comfortable (estimate).** | MapLibre default |
| Storage medium | SSD | **NVMe via M.2 HAT** (PCIe 2.0 x1). Mainland Portugal terrain to z15 would be about 15–50 GB, to z16 about 60–200 GB **(estimate)**, so plan for 256 GB+ before going beyond Valongo. | Pack bytes shown before and after download |

## 7. Licensing and attribution

Personal, non-commercial prototype. Tiles are built from open data and are not redistributed to third parties. Re-check every row before offering the server or app publicly.

| Source | Licence | Credit shown in the map |
|---|---|---|
| OpenStreetMap via Planetiler | ODbL (tiles are a Produced Work) | "© OpenStreetMap contributors" + ODbL notice |
| OpenMapTiles layout | BSD-3 code, CC BY 4.0 design | "© OpenMapTiles" |
| OpenFreeMap Dark / Liberty styles | MIT. Dark is a fork of `dark-matter-gl-style`, whose own licence is **unverified**. | Keep the upstream notices in `styles/` |
| Noto Sans fonts | SIL OFL 1.1 | — |
| Mapterhorn (`pt` source) | CC BY 4.0 | "Direção-Geral do Território" |
| Mapterhorn (`glo30` fallback) | Copernicus free licence | "produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved" (check exact wording against the licence PDF) |
| Contours derived from DGT | CC BY 4.0 (indicate changes) | "Contours derived from DGT data" |

**Implementation:**

- Put attribution strings in each source's TileJSON or in the style's `attribution` fields. `RouteMap` already enables MapLibre's attribution control.
- The proof of concept must confirm all credits show **offline**.
- `sources.json` records the licence and source of each file.

## 8. Failure modes and offline integrity

| # | Failure | Detection | Handling |
|---|---|---|---|
| 1 | Download interrupted (Wi-Fi drops, Pi off) | pack state not `complete`, `completedResourceCount < requiredResourceCount`, error listener | Show **Incomplete**. `resume()` or retry. Never **Ready**. |
| 2 | Tile-count limit hit | error listener | Own server, so raise `setTileCountLimit` explicitly, or lower the max zoom. Show which. |
| 3 | Style dependency missing offline (glyph range, sprite, or font used only by runtime layers, e.g. `Noto Sans Regular` for route markers) | cold-start test in airplane mode | Packed styles must use that exact font family. The proof of concept must check labels and markers offline. |
| 4 | Pack/style mismatch: user picks another style offline | metadata (style ID + release) vs selected style | "Not available offline for this style". **No silent network fallback** (#24). |
| 5 | Pan past the coverage boundary | camera outside pack bounds | Show pack bounds and a missing-coverage state. The track stays visible (GeoJSON is local). |
| 6 | Tiles seen online look available offline | n/a | Only packs count toward "Ready". Ambient cache is never proof. |
| 7 | Corrupt or partial release on the Pi | `sha256sum -c`, `pmtiles verify`, `sqlite3 … 'PRAGMA integrity_check'` | Verify in `releases/<id>/` before switching `current`. Keep the previous release. |
| 8 | Data update | new release ID → new style URL | Create a new pack. Delete the old one only after the new one is **Ready** (MAP_SERVER.md). |
| 9 | Pi hostname or IP changes | online calls fail; offline unaffected | Stable hostname. Release-versioned paths. |
| 10 | TLS or cleartext rejected by Android | download fails at start | **Open:** Android release builds normally block cleartext HTTP and distrust user-installed CAs, which affects Caddy `tls internal` (Android network security config, **unverified here**). Options: a publicly trusted certificate for a home hostname, or a reviewed config-plugin exception (Expo SDK 57 docs must be read first). Decide before any release build. |
| 11 | Terrain silently 30 m in parts of Valongo | compare with DGT MDT | Document the areas. Contours from DGT directly. |
| 12 | Upstream data moves or changes (Mapterhorn, Geofabrik) | `sources.json` records URLs, upstream checksums and dates | Releases are self-contained copies. Rebuilds are reproducible. |
| 13 | Phone storage full | error listener | Show size before download. Delete per region. |
| 14 | Pi storage fails | health check, SMART | NVMe instead of microSD. Rebuild from workstation artefacts. |
| 15 | Martin unhealthy | `/health`. Compose does not restart unhealthy containers. | Manual restart in the proof of concept. Add a watchdog later if needed. |

## 9. Minimal proof of concept: Valongo only

**Goal:** answer the two questions in MAP_SERVER.md for one area. Can a pack keep every style dependency across a cold start? Is terrain detail useful at z15/z16?

**Area:** the Valongo GPX bounds plus a 2 km margin. Server-side extracts use the fixed box `−8.60,41.13,−8.42,41.25` (about 200 km²), which must contain that corridor.

**Workstation (illustrative commands, not run):**

```bash
# Vector basemap (OpenMapTiles profile is Planetiler's default)
java -Xmx2g -jar planetiler.jar --area=portugal --download --output=openmaptiles-portugal.mbtiles

# Terrain: range-request extracts; the 75 GB z13–17 archive is NOT downloaded
pmtiles extract https://download.mapterhorn.com/planet.pmtiles terrain-valongo-lo.pmtiles \
  --bbox=-8.60,41.13,-8.42,41.25 --maxzoom=12
pmtiles extract https://download.mapterhorn.com/6-30-23.pmtiles terrain-valongo-hi.pmtiles \
  --bbox=-8.60,41.13,-8.42,41.25 --maxzoom=15        # variant: --maxzoom=16
pmtiles verify terrain-valongo-lo.pmtiles && pmtiles verify terrain-valongo-hi.pmtiles

# Contours from DGT MDT (preferred) or from decoded z15 Terrarium tiles
gdal_contour -i 10 -a ele valongo-mdt.tif contours-valongo.geojson
tippecanoe -o contours-valongo.mbtiles -Z11 -z14 -l contour contours-valongo.geojson

```

**Release integrity (Debian, Bash and GNU tools).** Once all files including `sources.json` are final, run this from the staged release root with a writable parent on the same filesystem. Keep the release unchanged during hashing. The pipeline sorts NUL-delimited paths, includes nested regular files and excludes only the root manifest. A failed or empty build leaves the previous manifest intact. Stop on failure.

```bash
(
  set -euo pipefail
  tmp=$(mktemp ../.manifest.XXXXXXXX)
  trap 'rm -f -- "$tmp"' EXIT
  find . -type f ! -path './manifest.sha256' -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum -- > "$tmp"
  test -s "$tmp"
  mv -fT -- "$tmp" ./manifest.sha256
)
```

On the Pi, run the following from the copied release root before switching `current`. A nonzero exit means the release must stay inactive. This checks listed files against the trusted manifest. It does not detect extra files.

```bash
sha256sum --check --strict manifest.sha256
```

**Styles:**

- `dark`: OpenFreeMap Dark with `sources`, `glyphs` and `sprite` pointing at the Pi. Same look.
- `outdoor`: based on OpenFreeMap Liberty (MIT), plus:
  - two `raster-dem` sources, `encoding: "terrarium"`, `tileSize: 512`: `lo` with maxzoom 12 and `hi` with minzoom 13
  - `hillshade` layers split by zoom
  - contour `line` layers every 10 m, with labelled index lines every 50 m
- Whether a pack downloads both terrain sources correctly is a test question **(unverified)**.

**Pi (illustrative, not deployed):**

```yaml
# compose.yaml
services:
  martin:
    image: ghcr.io/maplibre/martin:<pinned>   # linux/arm64 published
    command: ["--config", "/srv/maps/current/martin.yaml"]
    volumes: ["/srv/trailos-maps:/srv/maps:ro"]
    expose: ["3000"]
    restart: unless-stopped                  # image ships a HEALTHCHECK on /health
  caddy:
    image: caddy:2-alpine                    # arm64v8 published
    ports: ["443:443"]
    volumes: ["./Caddyfile:/etc/caddy/Caddyfile:ro", "caddy_data:/data"]
    depends_on: { martin: { condition: service_healthy } }
    restart: unless-stopped
volumes: { caddy_data: {} }
```

```yaml
# martin.yaml (per release)
listen_addresses: "0.0.0.0:3000"
cache: { size_mb: 256 }
mbtiles:
  sources:
    omt_20261221: /srv/maps/releases/20261221/openmaptiles-portugal.mbtiles
    contours_20261221: /srv/maps/releases/20261221/contours-valongo.mbtiles
pmtiles:
  sources:
    terrain_lo_20261221: /srv/maps/releases/20261221/terrain-valongo-lo.pmtiles
    terrain_hi_20261221: /srv/maps/releases/20261221/terrain-valongo-hi.pmtiles
fonts: { paths: [/srv/maps/releases/20261221/fonts] }
sprites: { paths: [/srv/maps/releases/20261221/sprites] }
styles: { paths: [/srv/maps/releases/20261221/styles] }
```

```
# Caddyfile. TLS approach is open (§8 #10)
maps.<home-hostname> {
	reverse_proxy martin:3000
}
```

Deployment configuration belongs in the Home Lab, not in this repository (MAP_SERVER.md). The snippets above only pin down the design.

**Measure:**

- Build time and peak RAM per step (workstation)
- File sizes
- rsync time
- Pi idle and serving RAM
- Pack tile count and `completedTileSize` for z15 vs z16
- Download time over Wi-Fi
- Cold-start offline rendering
- Hillshade and contours vs DGT
- Frame rate and battery over 30 min of offline viewing with GPS on, on the Galaxy A56

**Exit criteria:** the Galaxy A56 acceptance test in [MAP_SERVER.md](../MAP_SERVER.md) passes for Valongo. That includes:

- the interrupted download is flagged
- an airplane-mode cold start with the Pi off shows basemap, terrain, contours, labels, route markers and position
- the coverage boundary is explicit
- deleting the pack keeps the GPX and History

**Out of scope:**

- Maia and Samorinha (next, per MAP_SERVER.md)
- mainland Portugal
- satellite and orthophotos
- access from outside the home network (Tailscale later)
- loading a whole-region file on the phone (`mbtiles://` / `pmtiles://file://`, phase 2)
- any app code in this ADR

## 10. Consequences

- **Positive:**
  - no third-party download limits
  - 0.5 m-source terrain where DGT covers it
  - the Dark map is unchanged
  - only the MapLibre APIs already installed are used: no new native module, no edits to `ios/` or `android/`
- **Negative:**
  - Home Lab upkeep
  - manual releases
  - personal-scale only
  - a TLS decision is needed before release builds
  - attribution must be handled by us
- **Reversible:** the app depends only on a style URL, so swapping in a licensed hosted provider later means changing that URL.

## 11. Alternatives considered

OpenFreeMap packs only (no topo, capped), OpenTopoMap (raster, mass downloads discouraged), OSM tile servers (offline forbidden), MapTiler Outdoor (needs an agreement), and satellite (licence and size). See the [research matrix](../research/OFFLINE_TOPOGRAPHIC_MAPS.md#3-decision-matrix). TileServer GL, named in MAP_SERVER.md, wasn't evaluated in depth. Martin was chosen because it serves PMTiles, MBTiles, fonts, sprites and styles from one arm64 image.

## 12. References

- MapLibre RN: [OfflineManager](https://maplibre.org/maplibre-react-native/docs/modules/offline-manager/) · [NetworkManager](https://maplibre.org/maplibre-react-native/docs/modules/network-manager/)
- MapLibre Native changelogs: [Android](https://raw.githubusercontent.com/maplibre/maplibre-native/refs/heads/main/platform/android/CHANGELOG.md) · [iOS](https://raw.githubusercontent.com/maplibre/maplibre-native/refs/heads/main/platform/ios/CHANGELOG.md)
- Style spec: [sources](https://maplibre.org/maplibre-style-spec/sources/) · [layers](https://maplibre.org/maplibre-style-spec/layers/)
- Planetiler: [README](https://github.com/onthegomap/planetiler) · [PLANET.md](https://github.com/onthegomap/planetiler/blob/main/PLANET.md) · [Geofabrik Portugal](https://download.geofabrik.de/europe/portugal.html)
- Martin: [docs](https://maplibre.org/martin/) · [config](https://maplibre.org/martin/config-file/) · [PMTiles](https://maplibre.org/martin/sources-pmtiles/) · [MBTiles](https://maplibre.org/martin/sources-mbtiles/) · [fonts](https://maplibre.org/martin/sources-fonts/) · [sprites](https://maplibre.org/martin/sources-sprites/) · [styles](https://maplibre.org/martin/sources-styles/) · [Docker](https://maplibre.org/martin/run-with-docker/) · [Compose](https://maplibre.org/martin/run-with-docker-compose/)
- Caddy: [reverse_proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) · [automatic HTTPS](https://caddyserver.com/docs/automatic-https) · [tls](https://caddyserver.com/docs/caddyfile/directives/tls) · [image](https://hub.docker.com/_/caddy)
- Docker: [Engine on Debian](https://docs.docker.com/engine/install/debian/) · [Raspberry Pi OS](https://docs.docker.com/engine/install/raspberry-pi-os/) · [Compose services](https://docs.docker.com/reference/compose-file/services/#restart)
- Raspberry Pi 5: [product page](https://www.raspberrypi.com/products/raspberry-pi-5/)
- PMTiles: [format](https://docs.protomaps.com/pmtiles/) · [CLI](https://docs.protomaps.com/pmtiles/cli) · MBTiles [spec 1.3](https://github.com/mapbox/mbtiles-spec/blob/master/1.3/spec.md)
- Terrain: [Mapterhorn data access](https://mapterhorn.com/data-access) · [attribution.json](https://download.mapterhorn.com/attribution.json) · [download_urls.json](https://download.mapterhorn.com/download_urls.json) · [Terrarium format](https://github.com/tilezen/joerd/blob/master/docs/formats.md) · [Copernicus DEM](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM) · [DGT LiDAR](https://dados.gov.pt/pt/datasets/dados-lidar-de-portugal-continental)
- Contours: [gdal_contour](https://gdal.org/en/stable/programs/gdal_contour.html) · [tippecanoe](https://github.com/felt/tippecanoe) · [maplibre-contour (web only)](https://github.com/onthegomap/maplibre-contour)
- Licences: [OSM copyright](https://www.openstreetmap.org/copyright) · [openfreemap-styles](https://github.com/hyperknot/openfreemap-styles) · [OpenFreeMap ToS](https://openfreemap.org/tos/) · [OSM tile policy](https://operations.osmfoundation.org/policies/tiles/) · [MapTiler Cloud terms](https://www.maptiler.com/terms/cloud/)
