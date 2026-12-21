// Synthetic, deterministic GPS tracks only. Run in a separate process from measurements.
const { Encoder, Profile } = require('@garmin/fitsdk');
const { zipSync } = require('fflate');
const fs = require('node:fs');
const path = require('node:path');
const dir = process.argv[2];
fs.mkdirSync(dir, { recursive: true });

function point(i) {
  return [41 + i * 0.00001, -8 + 0.002 * Math.sin(i / 200)];
}

function fit(count, day) {
  const startTime = new Date(Date.UTC(2025, 0, 1 + day));
  const encoder = new Encoder();
  const msg = Profile.MesgNum;
  encoder.onMesg(msg.FILE_ID, { type: 'activity', manufacturer: 'development', product: 1, timeCreated: startTime });
  for (let i = 0; i < count; i++) {
    const [lat, lon] = point(i);
    encoder.onMesg(msg.RECORD, {
      timestamp: new Date(+startTime + i * 1000),
      positionLat: Math.round(lat * 2 ** 31 / 180), positionLong: Math.round(lon * 2 ** 31 / 180),
      altitude: 100 + i % 30, heartRate: 120 + i % 35, speed: 1.4, distance: i * 1.4, cadence: 80,
    });
  }
  encoder.onMesg(msg.SESSION, {
    sport: 'hiking', startTime, timestamp: new Date(+startTime + count * 1000),
    totalElapsedTime: count, totalDistance: count * 1.4, totalAscent: Math.floor(count / 30),
  });
  return encoder.close();
}

const save = (name, data) => fs.writeFileSync(path.join(dir, name), data, { flag: 'wx' });
const zip = entries => zipSync(entries, { level: 6, mtime: new Date(2025, 0, 1) });
for (const n of [600, 21600]) {
  const bytes = fit(n, 0);
  save(n + '.fit', bytes);
  save(n + '.zip', zip({ 'track.fit': bytes }));
  if (n === 21600) {
    save('multi.zip', zip({ 'a.fit': bytes, 'b.fit': fit(n, 1), 'c.fit': fit(n, 2), 'd.fit': fit(n, 3) }));
  }
}
for (const n of [600, 21600, 150000]) {
  const parts = ['<gpx version="1.1" creator="trailOS bench" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Test</name><trkseg>'];
  for (let i = 0; i < n; i++) {
    if (i === n / 2) parts.push('</trkseg><trkseg>');
    const [lat, lon] = point(i);
    const time = new Date(Date.UTC(2025, 0, 1) + i * 1000).toISOString().replace('.000Z', 'Z');
    parts.push(`<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"><ele>100</ele><time>${time}</time></trkpt>`);
  }
  save(n + '.gpx', parts.join('') + '</trkseg></trk></gpx>');
}
