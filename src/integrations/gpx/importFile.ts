import { getDocumentAsync, type DocumentPickerAsset } from 'expo-document-picker';
import { File } from 'expo-file-system';

import { savePlannedRoute } from '../../storage/plannedRoutes';
import { parseGpx } from './parseGpx';

const MAX_FILE_BYTES = 16 * 1024 * 1024;

async function readGpx(asset: DocumentPickerAsset): Promise<string> {
  const file = asset.file ?? new File(asset.uri);
  try {
    if (file.size > MAX_FILE_BYTES || (asset.size ?? 0) > MAX_FILE_BYTES) {
      throw new Error('This GPX exceeds 16 MB. Split the track into smaller GPX files and try again.');
    }
    return await file.text().catch(() => {
      throw new Error('Could not read the file. Download it to your device and try again.');
    });
  } finally {
    // Only the native picker creates a disposable copy. Never delete the original.
    if (!asset.file && 'delete' in file) {
      try { file.delete(); } catch { /* The OS also clears its cache. */ }
    }
  }
}

export async function importGpxFile(): Promise<string | null> {
  // Android document providers also report GPX as generic XML or binary data.
  const picked = await getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, base64: false }).catch(() => {
    throw new Error('Could not open the file. Download it to your device and try again.');
  });
  if (picked.canceled) return null;
  const asset = picked.assets[0];
  const xml = await readGpx(asset);
  const route = await parseGpx(xml, asset.name);
  try {
    return await savePlannedRoute(route);
  } catch {
    throw new Error('Could not save this route. Check available device storage and try again.');
  }
}
