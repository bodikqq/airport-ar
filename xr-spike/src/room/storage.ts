import { rigidMatrix, type AnchorBinding } from '../xr/anchor-localizer.js';
import { validGeometry, type RoomGeometry } from './geometry.js';
import type { RoomStorage } from '../survey/room-storage.js';
import { locationName } from '../survey/location-library.js';

export const SCANS_KEY = 'aerolens-room-scans-v1';
export interface SavedScan {
  id: string;
  name: string;
  binding: AnchorBinding;
  geometry: RoomGeometry;
}

export function readScans(storage: RoomStorage, origin: string): SavedScan[] {
  const raw = storage.getItem(SCANS_KEY);
  if (raw === null) return [];
  const records: unknown = JSON.parse(raw);
  if (!Array.isArray(records)) throw new Error('Список сканів не читається.');
  const ids = new Set<string>();
  for (const record of records) {
    validateScan(record, origin);
    if (ids.has(record.id)) throw new Error('Список сканів містить повтори.');
    ids.add(record.id);
  }
  return records;
}

export function storeScan(storage: RoomStorage, scan: SavedScan, origin: string, replacingHandle?: string): SavedScan[] {
  validateScan(scan, origin);
  const records = readScans(storage, origin);
  const existing = records.find(room => room.id === scan.id);
  if (replacingHandle !== undefined && existing?.binding.handle !== replacingHandle) {
    throw new Error('Локація змінилася в іншій вкладці. Відкрийте сторінку знову.');
  }
  if ((existing && replacingHandle === undefined) || records.some(room =>
    room.id !== scan.id && room.name.toLowerCase() === scan.name.toLowerCase())) {
    throw new Error('Локація з такою назвою вже існує.');
  }
  const updated = existing ? records.map(room => room.id === scan.id ? scan : room) : [...records, scan];
  // The geometry and its anchor are committed together. An unsuccessful write
  // leaves existing scans intact and lets the anchor owner discard the new handle.
  storage.setItem(SCANS_KEY, JSON.stringify(updated));
  return updated;
}

function validateScan(scan: SavedScan, origin: string): void {
  if (!scan || typeof scan.id !== 'string' || typeof scan.name !== 'string' ||
    scan.name !== locationName(scan.name) || !scan.binding || scan.binding.version !== 1 ||
    scan.binding.floorId !== scan.id || scan.binding.origin !== origin ||
    typeof scan.binding.handle !== 'string' || !scan.binding.handle || !validGeometry(scan.geometry)) {
    throw new Error('Збережений скан пошкоджений або належить іншій адресі.');
  }
  rigidMatrix(scan.binding.anchorFromMap);
}
