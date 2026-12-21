# trailOS #33 · Android import performance

[Issue #33](https://github.com/abaltazapinto/trailOS/issues/33) · [PR #30](https://github.com/abaltazapinto/trailOS/pull/30) · Baseline `35fb58cfd9e1e8e930e5557a188647cf40b43cac` · 21 December 2026

**Implemented for Garmin imports.** [saveCompletedActivity](../../src/storage/activities.ts#L108) now inserts up to 100 GPS points at a time inside the existing exclusive transaction. The first experiment below modeled batching. The follow-up measured the actual writer. FIT decoding can still delay input. GPX parsing and its single-row save are unchanged.

**Device diagnosis remains open.** The report gives no input type, size, build or elapsed time. ADB listed no connected device. These are local measurements with synthetic data. No Samsung, Hermes, native UI, Android storage, picker, network or GPU timings were obtained.

## Follow-up with the implemented writer

Five timed trials per writer after one warm-up, alternating order. Times in milliseconds are medians from the [follow-up samples](batched.json). Each run includes a fresh import. Compare within this run because host conditions and decoder timings vary.

| Input | Point executions, original → batched | Save, original → batched | Import, original → batched |
|---|---:|---:|---:|
| FIT 600 | 600 → 6 | 5.5 → 1.9 | 15.4 → 11.6 |
| ZIP 600 | 600 → 6 | 4.8 → 1.4 | 14.2 → 12.0 |
| FIT 21,600 | 21,600 → 216 | 131.6 → 35.7 | 254.1 → 150.9 |
| ZIP 21,600 | 21,600 → 216 | 151.7 → 48.6 | 314.0 → 216.9 |
| ZIP 4 × 21,600 | 86,400 → 864 | 615.8 → 202.4 | 1,088.1 → 703.5 |

The large raw FIT save took 73% less time and the cached-file import took 41% less time. The driver loads the original storage module from PR #30 via Git and runs the working tree's writer for the 100-point arm. Both use the same host adapter, SQLite file and generated data. The follow-up ran before commit, so `revision` records the base checkout and `writerBlob` identifies the tested file. Compare it with `git hash-object src/storage/activities.ts`.

A full statement binds 7 × 100 = 700 values. [SQLite's default parameter limit](https://www.sqlite.org/limits.html#max_variable_number) was 999 in older versions. The Expo 57 vendored SQLite 3.50.3 source compiled on this host reported 32,766. With its connection limit lowered to 999 using sqlite3_limit, the actual generated statement bound all 700 values and inserted 100 rows. The [regression tests](../../src/storage/__tests__/saveCompletedActivity.test.js) enforce the 700 bound and cover zero points, incomplete tails, repeated full batches, all optional fields, rollback, retry and both Garmin entry points.

## Original investigation and modeled results

Linux x86-64, Intel i7-11850H, Node 22.23.1 / V8, SQLite 3.51.3 on tmpfs, Expo 57.0.33, expo-sqlite 57.0.5, Garmin FIT SDK 21.221.0, fflate 0.8.3, saxes 6.0.0. Each file ran in a separate process. One warm-up per variant, then five measured runs per variant, alternating which write strategy ran first. Database opened before timing, rows cleared and WAL checkpointed between samples. Times below are independent medians in milliseconds. Ranges are min–max. See [raw trials and query plans](results.json) and [separate timer trials](responsiveness.json).

### From cached file read to importer return

| Input | Bytes | Read | Inflate | Parse | Save | Total | Total range |
|---|---:|---:|---:|---:|---:|---:|---:|
| FIT 600 | 13,918 | 0.4 | — | 7.4 | 4.3 | 12.4 | 11.7–13.0 |
| ZIP 600 | 7,573 | 0.3 | 0.6 | 7.1 | 4.4 | 12.1 | 10.6–13.5 |
| GPX 600 | 56,553 | 0.4 | — | 5.3 | 0.4 | 6.2 | 4.3–7.0 |
| FIT 21,600 | 496,918 | 0.5 | — | 105.7 | 124.2 | 230.1 | 209.3–235.5 |
| ZIP 21,600 | 256,096 | 0.4 | 15.7 | 97.8 | 127.9 | 241.3 | 236.8–247.1 |
| GPX 21,600 | 2,030,553 | 1.7 | — | 106.4 | 3.4 | 111.5 | 108.9–113.5 |
| ZIP 4 × 21,600 | 1,024,301 | 0.7 | 25.1 | 295.9 | 506.2 | 820.5 | 819.2–930.5 |
| GPX 150,000 | 14,100,153 | 9.4 | — | 709.5 | 22.7 | 740.1 | 733.9–767.1 |

The ZIPs contain the corresponding FIT bytes. The four-entry file uses distinct dates. Parse and save sum over entries within a run. Total includes duplicate lookup for Garmin and excludes the later UI. Medians need not add up. GPX save includes serialization and a single SQLite insert with an implicit transaction. The explicit transaction counter in the raw data only counts BEGIN calls.

### Original SQLite experiment

| Input | Transactions | Point executions, current → grouped | Save, current → grouped | Import, current → grouped |
|---|---:|---:|---:|---:|
| FIT 600 | 1 | 600 → 6 | 4.3 → 1.5 | 12.4 → 7.4 |
| ZIP 600 | 1 | 600 → 6 | 4.4 → 1.7 | 12.1 → 10.2 |
| FIT 21,600 | 1 | 21,600 → 216 | 124.2 → 39.7 | 230.1 → 136.6 |
| ZIP 21,600 | 1 | 21,600 → 216 | 127.9 → 37.6 | 241.3 → 160.6 |
| ZIP 4 × 21,600 | 4 | 86,400 → 864 | 506.2 → 165.8 | 820.5 → 505.7 |

The large raw FIT save fell 68% and total fell 41%. Small-file totals are sensitive to runtime warm-up. Attribute the experiment to the save stage, since even unchanged decoder timings varied between arms. No per-call latency was added. The host adapters execute SQL synchronously, so these numbers cannot predict the cost of each Android call.

- [host.cjs](host.cjs) loads the PR's TypeScript in memory with TypeScript 6.0.3. It runs Expo's JS database and statement wrappers, including parameter normalization and result construction, with Node SQLite in place of native methods. A separate connection runs each [exclusive transaction](https://docs.expo.dev/versions/v57.0.0/sdk/sqlite/#withexclusivetransactionasynctask). The picker supplies a local file, file deletion is stubbed, fetch is unused and React hooks/JSX are stubbed.
- The original experiment buffered point parameters just above the Expo statement wrapper. It left the original JS loop and its per-point awaits in place, reused a 100-row parameterized statement and flushed the remainder on finalization. The implemented writer explicitly executes the tail before cleanup and uses finally only to finalize. The current benchmark calls both real writers directly.
- The harness checked round trips for 0, 1, 99, 100, 101, 237 and 600 points, including missing fields and zeroes, order, metrics and timestamps, sequential duplicate skips, and full rollback on forced failure at index 105. It checked damaged FIT/ZIP, malformed GPX and GPX geometry/attribution round-trip with empty History. These checks cover the model on Node. They do not prove Android behavior or concurrent deduplication.

### JavaScript and memory

- [Garmin](../../src/integrations/garmin/fitActivity.ts#L58) inflates all matching entries synchronously, then decodes and converts one file before the first database await. Decoder.read alone consumed 91.4 ms of the raw 105.7 ms parse. A repeated manual import still pays for decoding before [duplicate detection](../../src/integrations/garmin/importer.ts#L39). API sync can skip a download by timestamp and otherwise serially searches and downloads. Network latency remains unknown.
- [GPX](../../src/integrations/gpx/parseGpx.ts) holds the XML string and yields between 65,536-character chunks. For 21,600 points, saxes writes consumed 70.8 of 106.4 ms. For 150,000, they consumed 450.4 of 709.5 ms. Remaining time includes scheduling, slicing and surrounding logic. Removing yields risks longer stalls.
- A separate 1 ms interval measured the longest gap from parse start through completion, including both boundary intervals. At 21,600 points, median maximum gaps were **84.3 ms FIT**, **105.5 ms zipped FIT** and **7.3 ms GPX**. No interval callback ran during either FIT parse. GPX allowed 30 callbacks, or 215 at 150,000 points with a 9.9 ms median maximum gap. File, database and UI work are excluded. Timer gaps measure JS availability, not dropped frames.
- Successful [Garmin results](../../src/integrations/garmin/GarminCard.tsx) keep every track point to display a count. After forced GC, heap above pre-import was 4.82 MiB for one large FIT and 19.18 MiB for four. After retaining just metrics and counts and releasing results for one event loop turn, deltas fell to about 0.03 MiB each. This measures reclaimable memory, without establishing a time saving. The four-entry archive also expands to 1,987,672 bytes before decoding. The SDK's Stream.fromBuffer copies each selected payload.
- GPX 150,000 retained about 10.3 MiB with the preview loaded. The process started around 140 MiB after loading the harness and peaked at 204 MiB over all runs of that case. These RSS figures include TypeScript, V8, SQLite, caches and GC behavior. Heap snapshots can miss transient allocations. No Android memory or leak conclusion follows.

### History and maps

[History](../../src/features/history/ActivityHistoryScreen.tsx#L65) fetches all summaries on focus and foreground while focused. It omits track points. Garmin returns results to its modal. There is no automatic History reload or map on that import path. GPX refreshes [Routes](../../src/features/routes/PlannedRoutesScreen.tsx) and normally navigates to [preview](../../src/features/routes/PlannedRouteScreen.tsx). Its geometry is re-read and JSON-parsed after the save. The library request can overlap preview loading.

| Stored activities | History query + conversion | 100 missing duplicate lookups | Same with test index on (source, startTime) |
|---:|---:|---:|---:|
| 100 | 0.24 | 2.70 | 1.91 |
| 1,000 | 1.73 | 6.65 | 1.83 |
| 10,000 | 17.39 | 45.82 | 2.07 |

The lookup plan changed from scan to index search. History still scanned and sorted with a temporary B-tree. A single miss was small even at 10,000 rows. The index may matter during large syncs. No list layout, card rendering or navigation cost was measured.

| Geometry | Detail or preview read | [RouteMap](../../src/components/RouteMap.tsx) JS | GeoJSON stringify | GeoJSON bytes |
|---|---:|---:|---:|---:|
| FIT 21,600, later detail | 21.5 | 1.2 | 4.6 | 845,357 |
| GPX 21,600 | 3.0 | 0.6 | 2.9 | 448,343 |
| GPX 150,000 | 22.8 | 8.6 | 21.1 | 3,111,527 |

RouteMap computes paths, bounds and markers over full geometry. The harness serializes the resulting sources as MapLibre RN 11.5.1 does in GeoJSONSource.tsx. GPX median read-through-GeoJSON time was 119.4 ms at 21,600 and 799.8 ms at 150,000. The library and preview timing windows overlap in this model. Native transfer, source processing, camera, tiles, draw and first usable frame remain unmeasured.

## Original priorities and device verification

1. **Identify the affected flow on the A56.** Separate manual FIT, ZIP, cloud sync, Routes and later History/detail. Picker copy or network delays could dominate even though local read time was small. Both pickers request a [cache copy](https://docs.expo.dev/versions/v57.0.0/sdk/document-picker/). The Android picker copies before resolving its promise. Time from selection as well as picker return.
2. **Implemented for Garmin, pending device validation.** The writer uses one reusable full statement and at most one smaller tail. It keeps global pointIndex, nullable fields, the parent insert, rollback and one transaction per activity. It skips point preparation for empty tracks. Compare the same files on the same handset before deciding whether to ship. This leaves decoding stalls and GPX unchanged.
3. **Reduce Garmin memory and improve feedback.** Return a result summary plus point count after save. Preserve existing busy labels and per-screen ref guards. Show file or activity progress between saves if long waits persist. Yield between entries for input, recognizing a single synchronous Decoder.read still blocks. Only investigate moving decode off the JS thread if handset traces justify the added complexity.
4. **For GPX complaints, start with the XML trace.** Test time-budgeted yields against current chunks while measuring both wall time and maximum JS gaps. If preview dominates on device, test avoiding the immediate geometry reread, then display-only simplification preserving endpoints, segment breaks and isolated points. Keep stored geometry intact and retain the current size and point limits. For unusually large archives measure uncompressed size and peak memory before considering sequential extraction or limits.
5. **Defer History and index work** until high-volume sync or History itself is implicated. Consider the lookup index for repeated misses. Pagination or a different sort index requires separate evidence.

### A56 protocol for the next preview

- Use an isolated test installation of `com.trailos.app.preview`, same Android version and power settings, baseline PR SHA and candidate SHA, release-like builds, no debugger. Record device model, build, storage provider, connectivity, cache state, file bytes and point count. Use only generated fixtures or explicitly authorized inputs. Never log locations, personal filenames, account data or tokens.
- Copy generated fixtures to local Downloads. Start each comparison from the same empty test dataset, or use distinct fixture dates for repeated Garmin trials. Raw FIT and its ZIP have identical start times. Without isolation, the second is a duplicate skip. Record cold start separately, then warm up and run five fresh imports per variant in alternating order. Repeat deliberate duplicates separately. Separate tile-cache cold and warm runs.
- Record selection tap to interactive Garmin result or first visible, pannable GPX geometry. Use screen recording on synthetic data and a system trace. In a future instrumented build capture monotonic markers for picker resolution, file read, inflate, SDK decode/conversion, lookup, save and commit, list update, geometry read, source submission, first drawn route and usable gestures. For sync measure auth/search/download separately. Record median, range, slowest JS gap, frame stalls and peak memory. Sample `adb shell dumpsys meminfo com.trailos.app.preview` before, during and after in separate memory trials. Compare like-for-like runs.
- Check stored activity counts, ordered track points and metrics after restart. Check repeated taps, failure and retry, corrupt files, empty tracks and a mixed ZIP. Keep GPX imports under Routes only and verify segment gaps, credits, endpoints and isolated dots. Verify rollback and no partial or duplicate writes. No change should be credited for a skipped import.

## Reproduce from the repository root

Use Node 22.23.1 and the lockfile dependencies. Run `npm ci` in a fresh checkout. The comparison needs the PR #30 baseline commit above in local Git history. In a shallow checkout fetch that commit with `git fetch origin 35fb58cfd9e1e8e930e5557a188647cf40b43cac`. The harness creates temporary synthetic inputs, prints their directory to stderr, removes only its disposable databases and leaves the inputs for device trials.

```sh
node docs/issue-33/bench.cjs > /tmp/issue33-rerun.json
node docs/issue-33/summary.cjs /tmp/issue33-rerun.json
node docs/issue-33/summary.cjs "$PWD/docs/issue-33/batched.json"
node docs/issue-33/summary.cjs
inputs=$(mktemp -d)
node docs/issue-33/fixtures.cjs "$inputs"
node --expose-gc docs/issue-33/responsiveness.cjs "$inputs" > /tmp/issue33-gaps.json
```

[Fixtures](fixtures.cjs) model 1 Hz hiking with position, timestamp, altitude, heart rate, speed, distance, cadence and a session. GPX has two track segments, elevation and time. Results do not cover every Garmin field profile, XML extension or compression ratio. [Benchmark driver](bench.cjs) defaults to five trials, adjustable with REPS. [Timer probe](responsiveness.cjs) runs independently to avoid counting the synchronous Node SQLite adapter as an Android JS stall.
