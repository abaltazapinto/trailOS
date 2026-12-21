/* global __dirname, __filename */
const { Buffer } = require('node:buffer');
// From repository root, Node 22.23.1. Outputs JSON, with times in ms and memory in MiB.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Decoder } = require('@garmin/fitsdk');
const { SaxesParser } = require('saxes');
const host = require('./host.cjs');

const baselineRevision = '35fb58cfd9e1e8e930e5557a188647cf40b43cac';
const cases = ['600.fit', '600.zip', '600.gpx', '21600.fit', '21600.zip', '21600.gpx',
  'multi.zip', '150000.gpx', 'history'];
const now = () => performance.now();
const mib = 1024 ** 2;
const stats = {};
function time(key, fn) {
  const start = now();
  function end(value) {
    const ms = now() - start;
    stats[key] = (stats[key] ?? 0) + ms;
    if (['fitParse', 'chunk', 'extract'].includes(key)) {
      stats[key + 'Max'] = Math.max(stats[key + 'Max'] || 0, ms);
    }
    return value;
  }
  const value = fn();
  return value instanceof Promise ? value.then(end) : end(value);
}
function instrument(obj, name, key) {
  const original = obj[name];
  obj[name] = function (...args) { return time(key, () => original.apply(this, args)); };
}

function mapCost(app, geometry) {
  const tree = time('mapJS', () => app.routeMap({ ...geometry, fitRoute: true, showRouteMarkers: true }));
  const sources = tree.children.filter(child => child?.data);
  assert.equal(sources[0].id, 'route');
  const json = time('geoJSON', () => sources.map(child => JSON.stringify(child.data)));
  stats.geoBytes = json.reduce((sum, s) => sum + Buffer.byteLength(s), 0);
}

function reset(batch) {
  for (const k of Object.keys(stats)) delete stats[k];
  Object.assign(stats, { batch, transactions: 0, executions: 0 });
}
const heap = () => { global.gc(); return process.memoryUsage().heapUsed; };

async function sample(app, db, file, batch) {
  const name = path.basename(file);
  const isGpx = name.endsWith('.gpx');
  const count = name === 'multi.zip' ? 4 : 1;
  const n = count > 1 ? 21600 : parseInt(name, 10);
  db.exec('DELETE FROM activities; DELETE FROM planned_routes; PRAGMA wal_checkpoint(TRUNCATE)');
  reset(batch);
  const before = heap();
  const rss = process.memoryUsage().rss;
  const start = now();
  if (isGpx) {
    Object.assign(app.picker, { uri: file, name });
    const id = await app.importGpxFile();
    stats.importMs = now() - start;
    stats.heapAtImportDelta = (process.memoryUsage().heapUsed - before) / mib;
    const library = time('library', () => app.routes.listPlannedRoutes());
    const route = await time('previewRead', () => app.routes.getPlannedRoute(id));
    mapCost(app, { segments: route.segments });
    stats.toGeoJSON = now() - start;
    assert.equal((await library).length, 1);
    assert.deepEqual(route.segments.map(s => s.length), [n / 2, n / 2]);
    assert.equal(db.prepare('SELECT count(*) AS n FROM activities').get().n, 0);
    stats.resultHeapDelta = (heap() - before) / mib;
  } else {
    let results = await app.importFitFile(file, name);
    stats.importMs = now() - start;
    stats.heapAtImportDelta = (process.memoryUsage().heapUsed - before) / mib;
    assert.deepEqual(results.map(r => r.status), Array(count).fill('imported'));
    assert.equal(stats.executions, count * Math.ceil(n / batch));
    assert.equal(stats.transactions, count);
    stats.resultHeapDelta = (heap() - before) / mib;
    const summaries = results.map(({ activity: { trackPoints, ...rest } }) => ({ ...rest, points: trackPoints.length }));
    results = null;
    await new Promise(resolve => setImmediate(resolve));
    stats.summaryHeapDelta = (heap() - before) / mib;
    assert(summaries.every(s => s.points === n && s.duration === n && s.distance === n * 14 / 10));
    const list = await time('history', () => app.activities.listActivitySummaries());
    assert.equal(list.length, count);
    const detail = await time('detailRead', () => app.activities.getActivity(list[0].id));
    assert.equal(detail.trackPoints.length, n);
    mapCost(app, { track: detail.trackPoints });
  }
  stats.rssEndDelta = (process.memoryUsage().rss - rss) / mib;
  return { ...stats };
}

async function history(app, db, reps) {
  const output = {};
  const plan = sql => db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(row => row.detail);
  for (const n of [100, 1000, 10000]) {
    db.exec('DELETE FROM activities');
    const insert = db.prepare("INSERT INTO activities VALUES (?, 'garmin-fit', 'hiking', ?, ?, 60, 120, 2, NULL)");
    db.exec('BEGIN');
    for (let i = 0; i < n; i++) {
      const t = Date.UTC(2020, 0, 1) + i * 86400000;
      insert.run(i.toString(16).padStart(32, '0'), new Date(t).toISOString(), new Date(t + 60000).toISOString());
    }
    db.exec('COMMIT');
    for (const indexed of [false, true]) {
      if (indexed) db.exec('CREATE INDEX bench_lookup ON activities(source, startTime)');
      const rows = [];
      for (let j = 0; j <= reps; j++) {
        reset(1);
        for (let k = 0; k < 100; k++) {
          const id = await time('miss100', () => app.activities.findActivityId('garmin-fit', new Date(0)));
          assert.equal(id, null);
        }
        assert.equal((await time('history', () => app.activities.listActivitySummaries())).length, n);
        if (j) rows.push({ ...stats });
      }
      output[n + (indexed ? '-index' : '')] = {
        lookup: plan('SELECT id FROM activities WHERE source = ? AND startTime = ?'),
        history: plan('SELECT * FROM activities ORDER BY startTime DESC, id ASC'), rows,
      };
      if (indexed) db.exec('DROP INDEX bench_lookup');
    }
  }
  return output;
}

async function verify(app, db, dir) {
  const file = path.join(dir, '600.fit');
  const parsed = app.fit.parseFitActivity(fs.readFileSync(file)).activity;
  assert.throws(() => app.fit.parseFitActivity(fs.readFileSync(file).subarray(0, -3)));
  assert.throws(() => app.fit.extractFitPayloads(Uint8Array.of(80, 75, 3, 4)));
  await assert.rejects(app.gpx.parseGpx('<gpx><trk>', 'bad.gpx'));
  const checkEmpty = () => {
    for (const table of ['track_points', 'activities']) {
      assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
    }
  };
  for (const batch of [1, 100]) {
    for (const n of [0, 1, 99, 100, 101, 237, 600]) {
      reset(batch);
      const activity = { ...parsed, trackPoints: parsed.trackPoints.slice(0, n) };
      if (n) activity.trackPoints[n - 1] = { latitude: 0, longitude: 0, heartRate: 0 };
      const id = await app.activities.saveCompletedActivity(activity);
      const stored = await app.activities.getActivity(id);
      assert.deepEqual(JSON.parse(JSON.stringify(stored)), JSON.parse(JSON.stringify({ ...activity, id })));
      assert.equal(stats.executions, Math.ceil(n / batch));
      assert.equal((await app.importFitFile(file, '600.fit'))[0].status, 'skipped');
      assert.equal(stats.transactions, 1);
      db.exec('DELETE FROM activities');
      checkEmpty();
    }
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON track_points WHEN NEW.pointIndex = 105 BEGIN SELECT RAISE(ABORT, 'forced'); END");
    await assert.rejects(app.activities.saveCompletedActivity(parsed), /forced/);
    checkEmpty();
    db.exec('DROP TRIGGER fail');
  }
  const xml = fs.readFileSync(path.join(dir, '600.gpx'), 'utf8');
  const route = await app.gpx.parseGpx(xml, '600.gpx');
  const id = await app.routes.savePlannedRoute(route);
  assert.deepEqual(await app.routes.getPlannedRoute(id), { ...route, id });
  checkEmpty();
  return 'passed';
}

async function child(name, dir, reps) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'trailos-db-'));
  const app = host(work, stats, time);
  instrument(Decoder.prototype, 'read', 'decode');
  instrument(SaxesParser.prototype, 'write', 'chunk');
  instrument(app.fit, 'extractFitPayloads', 'extract');
  instrument(app.fit, 'parseFitActivity', 'fitParse');
  instrument(app.activities, 'findActivityId', 'lookup');
  // Compare the actual writers with identical JS/SQLite adapters and the same database file.
  const compare = name === 'verify' || name.endsWith('.fit') || name.endsWith('.zip');
  const baseline = compare && app.loadBaseline(execFileSync('git', [
    'show', baselineRevision + ':src/storage/activities.ts',
  ], { encoding: 'utf8' }));
  const currentSave = app.activities.saveCompletedActivity;
  if (baseline) {
    app.activities.saveCompletedActivity = activity => time('save', () =>
      stats.batch === 1 ? baseline.saveCompletedActivity(activity) : currentSave(activity));
  }
  instrument(app.routes, 'savePlannedRoute', 'save');
  instrument(app.gpx, 'parseGpx', 'gpxParse');
  const connection = await app.activities.getDatabase();
  const baselineConnection = baseline && await baseline.getDatabase();
  const db = connection.nativeDatabase.db;
  try {
    if (name === 'history') return await history(app, db, reps);
    if (name === 'verify') return { checks: await verify(app, db, dir), sqlite: db.prepare('select sqlite_version() as v').get().v };
    const file = path.join(dir, name);
    const out = { bytes: fs.statSync(file).size, rows: [] };
    heap();
    out.startRssMiB = process.memoryUsage().rss / mib;
    const batches = name.endsWith('.gpx') ? [1] : [1, 100];
    for (let j = 0; j <= reps; j++) {
      for (const batch of batches) {
        const row = await sample(app, db, file, batch);
        if (j) out.rows.push(row);
      }
      batches.reverse();
    }
    out.processMaxRssMiB = process.resourceUsage().maxRSS / 1024;
    return out;
  } finally {
    if (baselineConnection) await baselineConnection.closeAsync();
    await connection.closeAsync();
    fs.rmSync(work, { recursive: true });
  }
}

function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trailos-inputs-'));
  const reps = Number(process.env.REPS || 5);
  assert(Number.isInteger(reps) && reps > 0);
  const output = { node: process.version, cpu: os.cpus()[0].model, reps, baselineRevision,
    writerBlob: execFileSync('git', ['hash-object', 'src/storage/activities.ts'], { encoding: 'utf8' }).trim(),
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() };
  console.error('Fixtures:', dir);
  execFileSync(process.execPath, [path.join(__dirname, 'fixtures.cjs'), dir]);
  for (const name of ['verify', ...cases]) {
    console.error(name);
    const data = execFileSync(process.execPath, ['--expose-gc', '--no-warnings', __filename, name, dir, String(reps)]);
    output[name] = JSON.parse(data);
  }
  console.log(JSON.stringify(output, (key, v) => typeof v === 'number' ? +v.toFixed(3) : v, 2));
}
if (!process.argv[2]) run();
else child(process.argv[2], process.argv[3], Number(process.argv[4])).then(out => console.log(JSON.stringify(out)));
