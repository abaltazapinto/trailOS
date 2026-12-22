# trailOS

Local-first activity tracker for hiking, running and cycling.

## Goals

- Record GPS activities
- Keep ownership of activity data
- Export and import GPX
- Sync with Nextcloud
- Import Garmin FIT activities
- Build statistics and activity history
- Avoid mandatory paid subscriptions
- Record hiking, running and cycling activities
- Track GPS position, distance, duration and speed
- Store activities locally
- Export and import GPX files
- Sync activities with Nextcloud
- Import Garmin FIT activities
- Provide personal statistics and activity history
- Support offline use whenever possible

## Principles

- Local-first
- User owns the data
- Open formats where possible
- External services are optional integrations
- No mandatory subscription


## Status

Early development.

## Preview a GPX route

From the idle recorder, open **Routes → Import GPX** and select a local GPX file you have permission to use. The preview fits all segments on OpenFreeMap Dark. **S** marks the start, **F** marks the finish and **S/F** marks a shared endpoint.

Choose **Outdoor** for an online topographic preview. On first use, paste your trusted server’s HTTPS region catalog URL. **Server** lets you replace or forget it. Each preview opens on Dark and can request public tiles before you switch. Both providers can infer the area viewed. The GPX stays on the phone. See [Outdoor setup and Android checks](docs/OUTDOOR_PREVIEW.md).

Each file can contain up to **200,000 track and route points combined** across all segments and must fit within **16 MB**. If either limit is exceeded, the library stays unchanged. Split the GPX into smaller files and try again.

Each track segment and each GPX route is drawn separately in file order. Route points are joined directly within their route, without calculating directions. Isolated points appear as dots. Waypoint-only files have no route to preview.

Reopen a saved route from **Routes** after restarting the app. SQLite stores its geometry, filename and available source credits locally. Importing leaves **History** unchanged. The basemap needs network access. Live GPS guidance is outside this preview.

If the file includes an XML declaration, remove any whitespace before `<?xml`. Use decimal coordinates such as `41.2` because the parser rejects exponential notation such as `4.12e1`. Routes crossing the antimeridian (±180° longitude) may display a line across the map or zoom out too far.

## Planned features

- [Activity photos, galleries and share cards](docs/ACTIVITY_MEDIA.md) — future roadmap; no media implementation yet.
