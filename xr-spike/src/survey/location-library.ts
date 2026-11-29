import { loadRoom, validateRoom, type RoomStorage, type SavedRoom } from './room-storage.js';

export const LOCATIONS_KEY = 'aerolens-locations-v1';
export interface SavedLocation {
  id: string;
  name: string;
  updatedAt: string;
  room: SavedRoom;
}
export interface LocationLibrary {
  version: 1;
  origin: string;
  selectedId: string | null;
  locations: SavedLocation[];
}

export function locationName(input: string): string {
  const name = input.trim().replace(/\s+/g, ' ');
  if (!name || name.length > 80) throw new Error('Введіть назву локації від 1 до 80 символів.');
  return name;
}
const normalized = (name: string) => name.toLocaleLowerCase('uk');
export function emptyLibrary(origin: string): LocationLibrary {
  return { version: 1, origin, selectedId: null, locations: [] };
}
function validateLibrary(value: unknown, origin: string): LocationLibrary {
  if (!value || typeof value !== 'object') throw new Error('Не вдалося прочитати список локацій.');
  const library = value as LocationLibrary;
  if (library.version !== 1 || library.origin !== origin || !Array.isArray(library.locations) ||
      !(library.selectedId === null || typeof library.selectedId === 'string')) {
    throw new Error('Збережений список локацій пошкоджено або він належить іншій адресі.');
  }
  const ids = new Set<string>(), names = new Set<string>();
  for (const entry of library.locations) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.name !== 'string' ||
        typeof entry.updatedAt !== 'string' || !Number.isFinite(Date.parse(entry.updatedAt))) {
      throw new Error('Некоректна збережена локація.');
    }
    const name = locationName(entry.name);
    validateRoom(entry.room, origin);
    if (entry.id !== entry.room.draft.id || ids.has(entry.id) || names.has(normalized(name))) {
      throw new Error('Список локацій містить повтори або невідповідну карту.');
    }
    ids.add(entry.id); names.add(normalized(name));
  }
  if (library.selectedId !== null && !ids.has(library.selectedId)) throw new Error('Обрана локація відсутня у списку.');
  return library;
}
export function loadLocations(storage: RoomStorage, origin: string): LocationLibrary {
  const raw = storage.getItem(LOCATIONS_KEY);
  if (raw !== null) return validateLibrary(JSON.parse(raw), origin);
  // Keep the old single-room record as a backup. It becomes the first named
  // entry when the catalog is next written; its handle and geometry are retained.
  const legacy = loadRoom(storage, origin);
  if (!legacy) return emptyLibrary(origin);
  return { version: 1, origin, selectedId: legacy.draft.id, locations: [{
    id: legacy.draft.id, name: 'Локація 1', updatedAt: legacy.draft.createdAt, room: legacy,
  }] };
}
export function writeLocations(storage: RoomStorage, library: LocationLibrary): void {
  validateLibrary(library, library.origin);
  storage.setItem(LOCATIONS_KEY, JSON.stringify(library));
}
export function saveLocation(storage: RoomStorage, room: SavedRoom, inputName: string): LocationLibrary {
  const name = locationName(inputName);
  if (!room.draft.points.length) throw new Error('Спочатку запишіть хоча б одну точку локації в AR.');
  // Read before every write so a second tab's locations are preserved too.
  const library = loadLocations(storage, room.origin);
  if (library.locations.some(entry => entry.id !== room.draft.id && normalized(entry.name) === normalized(name))) {
    throw new Error('Локація з такою назвою вже існує. Введіть іншу назву.');
  }
  const entry: SavedLocation = { id: room.draft.id, name, updatedAt: new Date().toISOString(), room };
  const existing = library.locations.findIndex(item => item.id === entry.id);
  if (existing < 0) library.locations.push(entry);
  else library.locations[existing] = entry;
  library.selectedId = entry.id;
  writeLocations(storage, library);
  return library;
}
export function selectLocation(storage: RoomStorage, origin: string, id: string): LocationLibrary {
  const library = loadLocations(storage, origin);
  if (!library.locations.some(entry => entry.id === id)) throw new Error('Оберіть збережену локацію.');
  library.selectedId = id;
  writeLocations(storage, library);
  return library;
}
