// Probe only parsing. Including synchronous Node SQLite in this probe would
// misrepresent the Android async write path. Use generated fixtures only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const host = require('./host.cjs');
const { fit, gpx } = host(null, {}, (_, fn) => fn());

async function sample(parse) {
  global.gc();
  await new Promise(resolve => setImmediate(resolve));
  let last = performance.now();
  const start = last;
  let gap = 0;
  let ticks = 0;
  const timer = setInterval(() => {
    const current = performance.now();
    gap = Math.max(gap, current - last);
    last = current;
    ticks++;
  }, 1);
  try {
    const n = await parse();
    const end = performance.now();
    return { n, ticks, ms: end - start, maxGap: Math.max(gap, end - last) };
  } finally {
    clearInterval(timer);
  }
}

async function run(dir) {
  const output = {};
  for (const name of ['600.fit', '600.zip', '600.gpx', '21600.fit', '21600.zip', '21600.gpx', '150000.gpx']) {
    const isGpx = name.endsWith('.gpx');
    const data = fs.readFileSync(path.join(dir, name), isGpx ? 'utf8' : undefined);
    const parse = isGpx
      ? async () => (await gpx.parseGpx(data, name)).segments.reduce((n, segment) => n + segment.length, 0)
      : () => fit.parseFitActivity(fit.extractFitPayloads(data)[0]).activity.trackPoints.length;
    const rows = [];
    for (let i = 0; i <= 5; i++) {
      const row = await sample(parse);
      assert.equal(row.n, parseInt(name, 10));
      if (i) rows.push(row);
    }
    output[name] = rows;
  }
  console.log(JSON.stringify(output, (key, v) => typeof v === 'number' ? +v.toFixed(3) : v, 2));
}
run(process.argv[2]);
