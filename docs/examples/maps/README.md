# Phase 1 JSON contract for Homelab/maps

The files in this directory are the producer examples for the new service on port **8789**. Keep the existing browser service on 8788 unchanged. The phone uses the external HTTPS origin supplied by Tailscale Serve. Replace **every** `https://maps.example.org` in the styles with that origin at deployment, including the credits link. Keep real hostnames out of the committed files. Publish only verified regions.

| Repository file | HTTPS request path |
| --- | --- |
| [regions.json](regions.json) | `/regions.json` |
| [styles/valongo.json](styles/valongo.json) | `/styles/valongo.json` |
| [styles/arouca-freita.json](styles/arouca-freita.json) | `/styles/arouca-freita.json` |

Serve JSON as UTF-8 `application/json` with HTTP 200. No redirects, cookies, credentials, query tokens or browser login. The external origin includes the port if nonstandard. The internal HTTP port does not belong in generated URLs. Include the catalog and styles in release verification and publish the catalog after the resources are in place.

## Catalog

A top-level JSON array in priority order. An empty array indicates no regions. Each object requires the following fields. The app validates every entry before selecting a style. Extra fields are ignored.

| Field | Type and rules |
| --- | --- |
| `id` | Unique string matching `^[a-z0-9]+(-[a-z0-9]+)*$`. Approved IDs are `valongo` and `arouca-freita`. |
| `name` | Nonempty string after trimming. Use a short display name without network details. |
| `bounds` | Exactly four finite numbers in WGS84 decimal degrees, ordered `[west, south, east, north]`. Require −180 ≤ west < east ≤ 180 and −90 ≤ south < north ≤ 90. |
| `style` | Origin-relative path beginning with one slash. Each path segment matches `[a-zA-Z0-9_-][a-zA-Z0-9._-]*`. No empty segments, traversal, query or fragment. |

The phone picks the first region containing the **entire** GPX, boundaries included. Keep the advertised rectangle within usable coverage. A partial or missing match sends no style request. See the [architecture and coverage report](../../OUTDOOR_PREVIEW.md).

## Native style

Supply a complete [MapLibre version 8 style](https://maplibre.org/maplibre-style-spec/root/) with a `sources` object, nonempty `layers` array and `glyphs` template. The phone fetches the JSON and hands an object to native MapLibre. Use absolute, canonical HTTPS URLs with the **same origin** as the catalog. No JavaScript, relative asset URLs, query strings, fragments, credentials, sprites, style imports, font faces or TileJSON indirection. Reserve source and layer IDs starting with `route` or `isolated-` for the GPX overlay.

In the table, `<id>` is the regional slug. Keep the literal MapLibre substitution tokens in the JSON. These are the example routes for Caddy and Martin. Alternative paths work when the style points to them on the same origin.

| Resource | Path and encoding |
| --- | --- |
| Base | `/<id>/{z}/{x}/{y}` · XYZ vector PBF, z10–15. MVT layers `forest`, `water`, `streams`, `roads`. Preserve the road `highway` string for trail filters. |
| Relief | `/<id>-dem/{z}/{x}/{y}` · 512 px lossless Terrarium tiles, `type: raster-dem`, `encoding: terrarium`, `tileSize: 512`. Start at z8. Valongo targets z14. Arouca–Freita uses z12 until higher zoom gaps are resolved. Use a `hillshade` layer. |
| Contours | `/<id>-contours/{z}/{x}/{y}` · XYZ vector PBF, z11–14, MVT layer `contour`, line features with numeric `ele` in metres. Major and labelled contours use multiples of 50. |
| Names | `/regions/<id>/names.geojson` · GeoJSON FeatureCollection with point and line features, string `name` and `kind`. Adjust the style if names are tiled instead. |
| Glyphs | `/fonts/{fontstack}/{range}.pbf` · Noto Sans Regular for labels and S/F. Serve `/fonts/Noto%20Sans%20Regular/0-255.pbf` and other ranges required by actual place names. |
| Credits | `/credits.html` · retain source notices, links and derivation details for both regions, including OpenStreetMap contributors, DGT, Mapterhorn, applicable fallback data and font licences. |

Use [direct tile templates](https://maplibre.org/maplibre-style-spec/sources/) and matching `bounds`, `minzoom` and `maxzoom` per source. Set content type and compression headers correctly. Serve the original lossless elevation bytes without image optimization. For pre-rendered shaded relief, use `raster` tiles with a `raster` layer instead of a DEM source. The client also accepts a same-origin image source with coordinates. Contour styling needs the actual MVT source-layer and attribute types. The app does not infer a schema from filenames.

Run `npm test -- --runInBand outdoorContract` from the trailOS root after editing the examples. The test validates both styles and exercises the same coverage and resource checks used on the phone. Also test the deployed endpoints and complete the [native acceptance checklist](../../OUTDOOR_PREVIEW.md#galaxy-a56-acceptance-checklist) before starting offline work.
