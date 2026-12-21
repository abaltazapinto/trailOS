const data = require(process.argv[2] || './results.json');
function summarize(name, rows) {
  function median(key) {
    const values = rows.map(r => r[key]).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return (values[mid] + values[values.length - mid - 1]) / 2;
  }
  const metrics = Object.keys(rows[0]).map(k => k + '=' + +median(k).toFixed(3));
  if (rows[0].importMs) {
    const times = rows.map(r => r.importMs);
    metrics.push('range=' + Math.min(...times) + '..' + Math.max(...times));
  }
  console.log(name, metrics.join(' '));
}
for (const [file, sample] of Object.entries(data)) {
  if (!sample.rows) continue;
  for (const batch of new Set(sample.rows.map(r => r.batch))) {
    summarize(file, sample.rows.filter(r => r.batch === batch));
  }
  console.log('RSS start / process peak MiB', sample.startRssMiB, sample.processMaxRssMiB);
}
for (const [name, sample] of Object.entries(data.history)) summarize(name, sample.rows);
