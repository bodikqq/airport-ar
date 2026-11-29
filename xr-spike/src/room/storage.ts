import { rigidMatrix, type AnchorBinding } from '../xr/anchor-localizer.js';
import type { Vec3 } from '../xr/session-state.js';
import { validGeometry, type RoomGeometry } from './geometry.js';
import type { RoomStorage } from '../survey/room-storage.js';
import { locationName } from '../survey/location-library.js';

export const SCANS_KEY = 'aerolens-room-scans-v1';
export interface RoomPlace extends Vec3 {
  id: string;
  name: string;
}

export interface SavedScan {
  id: string;
  name: string;
  binding: AnchorBinding;
  geometry: RoomGeometry;
  places?: RoomPlace[];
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

export function storeScan(
  storage: RoomStorage,
  scan: SavedScan,
  origin: string,
  replacement?: { handle: string; placeCount: number },
): SavedScan[] {
  validateScan(scan, origin);
  const records = readScans(storage, origin);
  const existing = records.find(room => room.id === scan.id);
  if (replacement && (existing?.binding.handle !== replacement.handle ||
    (existing.places?.length ?? 0) !== replacement.placeCount)) {
    throw new Error('Локація змінилася в іншій вкладці. Відкрийте сторінку знову.');
  }
  if ((existing && !replacement) || records.some(room =>
    room.id !== scan.id && room.name.toLowerCase() === scan.name.toLowerCase())) {
    throw new Error('Локація з такою назвою вже існує.');
  }
  const updated = existing ? records.map(room => room.id === scan.id ? scan : room) : [...records, scan];
  // The geometry and its anchor are committed together. An unsuccessful write
  // leaves existing scans intact and lets the anchor owner discard the new handle.
  storage.setItem(SCANS_KEY, JSON.stringify(updated));
  return updated;
}

export function storePlace(
  storage: RoomStorage,
  origin: string,
  selected: SavedScan,
  place: RoomPlace,
): { scans: SavedScan[]; scan: SavedScan } {
  const records = readScans(storage, origin);
  const existing = records.find(room => room.id === selected.id);
  if (!existing || selected.binding.handle !== existing.binding.handle) {
    throw new Error('Локація змінилася. Відкрийте сторінку знову й повторіть додавання.');
  }
  const scan = { ...existing, places: [...(existing.places ?? []), place] };
  validateScan(scan, origin);
  const scans = records.map(room => room.id === scan.id ? scan : room);
  storage.setItem(SCANS_KEY, JSON.stringify(scans));
  return { scans, scan };
}

function validateScan(scan: SavedScan, origin: string): void {
  if (!scan || typeof scan.id !== 'string' || typeof scan.name !== 'string' ||
    scan.name !== locationName(scan.name) || !scan.binding || scan.binding.version !== 1 ||
    scan.binding.floorId !== scan.id || scan.binding.origin !== origin ||
    typeof scan.binding.handle !== 'string' || !scan.binding.handle || !validGeometry(scan.geometry)) {
    throw new Error('Збережений скан пошкоджений або належить іншій адресі.');
  }
  rigidMatrix(scan.binding.anchorFromMap);
  if (scan.places !== undefined && (!Array.isArray(scan.places) ||
    scan.places.some(place => !place || typeof place.id !== 'string' || !place.id ||
      typeof place.name !== 'string' || place.name !== locationName(place.name) ||
      ![place.x, place.y, place.z].every(Number.isFinite)) ||
    new Set(scan.places.map(place => place.id)).size !== scan.places.length)) {
    throw new Error('Збережені місця в кімнаті пошкоджені.');
  }
}
