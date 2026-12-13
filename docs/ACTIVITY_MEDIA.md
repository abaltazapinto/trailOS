# Activity photos and share cards — future feature plan

**Status:** Proposal / backlog only — not implemented.  
**Updated:** 2026-12-13  
**Principle:** Activity data and media remain local until the user expressly shares them.

## Motivation

trailOS already records hiking, running and cycling sessions, saves GPS routes and displays an Activity Detail map with metrics. The next media experience should let users attach their own trail photos and later share a **user-selected** picture with route and activity statistics. This is a separate roadmap from GPS reliability.

## Issue sequence

| Issue | Delivery | Dependencies | Scope |
|---|---|---|---|
| [#13](https://github.com/abaltazapinto/trailOS/issues/13) | Activity Detail | Open PR #18; device map/metrics smoke test reported successful | Existing map, route, stats and History navigation |
| [#12](https://github.com/abaltazapinto/trailOS/issues/12) | Background GPS | After durable recording #11 | Locked-screen reliability; priority before media |
| [#19](https://github.com/abaltazapinto/trailOS/issues/19) | **Attach local photos** | After #13 and #12 | Import from gallery, persist app-owned copies, link to activity, show gallery and remove attachments |
| [#14](https://github.com/abaltazapinto/trailOS/issues/14) | **Share activity image** | After #13; photo is optional | Locally generate card with map/metrics, user-initiated Android share sheet; optionally select a photo once #19 exists |
| [#20](https://github.com/abaltazapinto/trailOS/issues/20) | **Photo pins on route** | After #19 | Optional timestamp/location matching and map markers, with explicit privacy safeguards |

Issues are independent and should be delivered through small branches, tests, reviews, device validation and PRs. No implementation is authorized merely by this proposal.

## Proposed MVP: photo attachment and gallery (#19)

- Let the user **select existing gallery photos after saving an activity**; no camera capture while recording in MVP.
- Copy selected media into persistent, **app-owned storage**; an external photo-picker URI may be temporary and should not be stored as the only durable reference.
- Link every stored attachment to an existing activity ID and show the attachments on its Activity Detail screen.
- Provide removal of the attachment without deleting the user's original gallery image. Gracefully handle missing or inaccessible app-owned files.
- Keep optional photo order, cover selection and captions minimal; implement only if they fit the issue's accepted scope.

### Architecture hypothesis (not a committed schema)

A possible one-to-many `activity_photos` table contains an attachment ID, `activityId` foreign key, app-owned relative file path, added timestamp, display order and optional caption/cover state. Finalize only after checking Expo file-system and Android media access behavior, migration strategy and file/transaction cleanup. Do **not** add image blobs to the GPS-point tables or load photo bytes in the History list.

Inconsistent file/database states must be recoverable: failed copies leave no bogus attachment row; deleting an association must not remove the original user's gallery photo; if the media file has disappeared, Activity Detail stays functional.

## Sharing (#14)

- Render the **activity card locally**: sport, date, distance, duration, pace or speed, optionally elevation/heart rate where actually recorded, and a route preview if present.
- **Once #19 is available**, optionally let the user pick an attached photo/cover to include. Sharing *without* photos must still work.
- Use the Android system share sheet. Never upload, publish or expose GPS locations automatically; offer user control over shared route/metadata.
- Avoid transferring original EXIF location and other metadata by default; share the generated card image rather than the original photo.
- Provide a clear fallback when the map cannot be rendered, including offline conditions.

## Photo geotags (#20; later enhancement)

Optional photo pins may use a user-approved image capture timestamp and nearest suitable GPS point, with transparent accuracy/threshold rules. No automatic claim that a photo was taken at a particular track point. EXIF coordinates are sensitive; do not read/use them without an explicit user-facing decision. Images without location/timestamps remain normal gallery attachments.

## Acceptance and non-goals

Acceptance for each issue requires storage/unit/UI tests, a reviewed diff, and **Samsung Galaxy A56** verification. Old activities and Garmin FIT data must remain intact across migrations.

Not in scope: cloud hosting, automatic photo backup, social feed, account creation, automatic sharing, GPX/TCX exports, live photo capture during recording, new map providers, or changes to background GPS outside #12.

## Current state

- Activity media, local gallery and photo share cards: **not implemented**.
- Activity Detail: implementation is in [PR #18](https://github.com/abaltazapinto/trailOS/pull/18); merge and review findings remain separate.
- Background GPS: future work tracked in #12.
