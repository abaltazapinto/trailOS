import { parseGpx } from '../parseGpx';

const track = '<trk><trkseg><trkpt lat="41.2" lon="-8.5"/><trkpt lat="41.3" lon="-8.4"/></trkseg><trkseg><trkpt lat="42" lon="-8"/></trkseg></trk>';

test('reads track segments and routes in file order with GPX 1.1 source credits', async () => {
  const xml = `<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/1" creator="trail editor">
    <metadata><name><![CDATA[Serra & Vale]]></name><author><name>Guide</name></author>
    <link href="https://example.org/trail"/><copyright author="Club"><year>2025</year><license>CC BY</license></copyright></metadata>
    <rte><name>Bicycle trail</name><rtept lat="0" lon="0"/><rtept lat="-1" lon="1"/></rte>
    ${track}<extensions>${track}</extensions><trk xmlns="urn:other"><trkseg><trkpt lon="4" lat="4"/></trkseg></trk></gpx>`;
  expect(await parseGpx(xml, 'serra.gpx')).toEqual({
    name: 'Serra & Vale', fileName: 'serra.gpx',
    attribution: ['Creator: trail editor', 'Author: Guide', 'Link: https://example.org/trail', 'Copyright: Club', 'Copyright year: 2025', 'License: CC BY'],
    segments: [[[0, 0], [1, -1]], [[-8.5, 41.2], [-8.4, 41.3]], [[-8, 42]]],
  });
});

test('accepts namespaced tracks, multiple tracks, empty segments and an unnamed file', async () => {
  const xml = '<g:gpx xmlns:g="http://www.topografix.com/GPX/1/0"><g:trk><g:name>Walk &amp; ride</g:name><g:trkseg/><g:trkseg><g:trkpt lat="1" lon="2"/></g:trkseg></g:trk><g:trk><g:trkseg><g:trkpt lat="3" lon="4"/></g:trkseg></g:trk></g:gpx>';
  expect(await parseGpx(xml, 'test.gpx')).toMatchObject({ name: 'Walk & ride', segments: [[[2, 1]], [[4, 3]]] });
  expect((await parseGpx(`<gpx>${track}</gpx>`, 'local.gpx')).name).toBe('local.gpx');
});

test.each(['', '<gpx>', '<other/>', '<gpx/>', '<gpx><wpt lat="1" lon="2"/></gpx>',
  ` <?xml version="1.0"?><gpx>${track}</gpx>`, '<gpx><rte><rtept lat="4.12e1" lon="0"/></rte></gpx>',
  '<gpx><rte><rtept lat="" lon="0"/></rte></gpx>', '<gpx><rte><rtept lat="91" lon="0"/></rte></gpx>',
  '<gpx><rte><rtept lat="0" lon="NaN"/></rte></gpx>', '<gpx><rte><rtept lat="5"/></rte></gpx>',
  '<!DOCTYPE gpx><gpx/>', `<gpx>${track}</wrong>`,
])('rejects unusable input instead of saving a partial route: %s', async (xml) => {
  await expect(parseGpx(xml, 'bad.gpx')).rejects.toThrow(/choose|try again/i);
});

test('accepts exactly 200,000 points across tracks and routes', async () => {
  const point = '<trkpt lat="41" lon="-8"/>';
  const xml = `<gpx><rte><rtept lat="42" lon="-9"/></rte>
    <trk><trkseg>${point.repeat(100_000)}</trkseg><trkseg>${point.repeat(99_999)}</trkseg></trk></gpx>`;
  const { segments } = await parseGpx(xml, 'limit.gpx');
  expect(segments.map((segment) => segment.length)).toEqual([1, 100_000, 99_999]);
});

test('keeps long tracks intact across parser chunks and preserves GPX 1.0 sources', async () => {
  const point = '<trkpt lat="41.19" lon="-8.5"><ele>123.4</ele></trkpt>';
  const xml = `<gpx xmlns="http://www.topografix.com/GPX/1/0">
    <author>Clube</author><url>https://example.org</url>
    <trk><src>GPS</src><trkseg>${point.repeat(3000)}<trkpt lat="41" lon="-8"/></trkseg></trk></gpx>`;
  const result = await parseGpx(xml, 'long.gpx');
  expect(result.attribution).toEqual(['Author: Clube', 'Link: https://example.org', 'Source: GPS']);
  expect(result.segments).toHaveLength(1);
  expect(result.segments[0]).toHaveLength(3001);
  expect(result.segments[0].at(-1)).toEqual([-8, 41]);
});

test('rejects a bad point in the middle rather than connecting across it', async () => {
  const xml = `<gpx><rte><rtept lat="1" lon="2"/><rtept lat="2" lon="-181"/><rtept lat="3" lon="4"/></rte></gpx>`;
  await expect(parseGpx(xml, 'invalid.gpx')).rejects.toThrow(/invalid coordinates/i);
});
