import { SaxesParser } from 'saxes';

import type { PlannedRoute, RouteCoordinate } from '../../domain/plannedRoute';

const namespaces = new Set(['', 'http://www.topografix.com/GPX/1/0', 'http://www.topografix.com/GPX/1/1']);
const creditFields: Record<string, string> = {
  'gpx/author': 'Author', 'gpx/metadata/author/name': 'Author',
  'gpx/metadata/copyright/year': 'Copyright year', 'gpx/metadata/copyright/license': 'License',
  'gpx/trk/src': 'Source', 'gpx/rte/src': 'Source',
  'gpx/url': 'Link', 'gpx/trk/url': 'Link', 'gpx/rte/url': 'Link',
};
const linkPaths = new Set(['gpx/metadata/link', 'gpx/metadata/author/link', 'gpx/trk/link', 'gpx/rte/link']);
const namePaths = new Set(['gpx/metadata/name', 'gpx/name', 'gpx/trk/name', 'gpx/rte/name']);
const CHUNK_SIZE = 64 * 1024;
const MAX_POINTS = 200_000;

function coordinate(value: string | undefined, limit: number): number {
  const text = value?.trim() ?? '';
  const number = Number(text);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) || !Number.isFinite(number) || Math.abs(number) > limit) {
    throw new Error('A route point has invalid coordinates. Check its latitude and longitude and try again.');
  }
  return number;
}

export async function parseGpx(xml: string, fileName: string): Promise<Omit<PlannedRoute, 'id'>> {
  const parser = new SaxesParser({ xmlns: true });
  const path: string[] = [];
  const segments: RouteCoordinate[][] = [];
  let pointCount = 0;
  const credits = new Set<string>();
  let namespace = '';
  let segment: RouteCoordinate[] | undefined;
  let metadataName = '';
  let trackName = '';
  let value = '';
  let collectText = false;

  function addCredit(label: string, text?: string) {
    if (text?.trim()) credits.add(`${label}: ${text.trim()}`);
  }
  parser.on('error', () => { throw new Error('Malformed GPX XML. Download the file again or choose another GPX file.'); });
  parser.on('doctype', () => { throw new Error('Choose a GPX file without a document type declaration.'); });
  parser.on('opentag', (tag) => {
    if (!path.length) {
      if (tag.local !== 'gpx' || !namespaces.has(tag.uri)) throw new Error('Choose a GPX track or route file.');
      namespace = tag.uri;
      addCredit('Creator', tag.attributes.creator?.value);
    }
    // Extensions may reuse GPX element names in another namespace.
    const parent = path.at(-1);
    const key = tag.uri === namespace ? (parent ? `${parent}/${tag.local}` : tag.local) : '#extension';
    path.push(key);
    if (path.length > 64) throw new Error('This GPX is too deeply nested. Choose another file.');
    value = '';
    collectText = namePaths.has(key) || key in creditFields;
    if (key === 'gpx/trk/trkseg' || key === 'gpx/rte') segment = [];
    if (key === 'gpx/trk/trkseg/trkpt' || key === 'gpx/rte/rtept') {
      if (++pointCount > MAX_POINTS) {
        throw new Error('This GPX exceeds the limit of 200,000 points. Split it into smaller files and try again.');
      }
      segment!.push([coordinate(tag.attributes.lon?.value, 180), coordinate(tag.attributes.lat?.value, 90)]);
    }
    if (linkPaths.has(key)) addCredit('Link', tag.attributes.href?.value);
    if (key === 'gpx/metadata/copyright') addCredit('Copyright', tag.attributes.author?.value);
  });
  const appendText = (text: string) => { if (collectText) value += text; };
  parser.on('text', appendText);
  parser.on('cdata', appendText);
  parser.on('closetag', () => {
    const key = path.pop()!;
    if (key === 'gpx/metadata/name' || key === 'gpx/name') metadataName ||= value.trim();
    if (key === 'gpx/trk/name' || key === 'gpx/rte/name') trackName ||= value.trim();
    if (creditFields[key]) addCredit(creditFields[key], value);
    if (key === 'gpx/trk/trkseg' || key === 'gpx/rte') {
      if (segment?.length) segments.push(segment);
      segment = undefined;
    }
    value = '';
    collectText = false;
  });
  // Give the UI time to process input between chunks of long GPS tracks.
  for (let offset = 0; offset < xml.length; offset += CHUNK_SIZE) {
    if (offset > 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    parser.write(xml.slice(offset, offset + CHUNK_SIZE));
  }
  parser.close();
  if (!segments.length) throw new Error('No track or route points found. Choose a GPX with a track or route.');
  return { name: metadataName || trackName || fileName, fileName, attribution: [...credits], segments };
}
