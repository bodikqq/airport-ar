import { validateMap, type NavigationMap } from '../../../shared/src/index.js';
import { rigidMatrix, type AnchorBinding } from '../xr/anchor-localizer.js';
import { buildMap, ROLE_LABELS, surveyIssues, type SurveyDraft, type SurveyReview } from './survey.js';

export const ROOM_KEY='aerolens-room-v2';
export interface SavedRoom {
  version: 2;
  origin: string;
  draft: SurveyDraft;
  /** Anchor records never contain untransformed session-space survey points. */
  frame: 'anchor' | 'session';
  floorY: number;
  binding: AnchorBinding | null;
  map: NavigationMap | null;
  reviewFields: Record<string,string|boolean>;
}
export interface RoomStorage { getItem(key:string):string|null; setItem(key:string,value:string):void }

function reviewFromFields(fields:Record<string,string|boolean>):SurveyReview {
  const text=(id:string)=>typeof fields[id]==='string'?fields[id] as string:'';
  const number=(id:string)=>{const value=text(id).trim();return value===''?NaN:Number(value);};
  return {
    aLandmark:text('landmark-a'),bLandmark:text('landmark-b'),cLandmark:text('landmark-c'),
    baselineMeters:number('baseline'),checkpointX:number('checkpoint-x'),checkpointZ:number('checkpoint-z'),
    reviewer:text('reviewer'),notes:text('review-notes'),walkedAndClear:fields['walked-clear']===true,
  };
}

function validateNavigationRecord(room:SavedRoom):void {
  if(!room.map) return;
  if(!room.draft.sealed||room.draft.invalidated) {
    throw new Error('Навігаційна карта не може належати незавершеній або недійсній зйомці.');
  }
  if(surveyIssues(room.draft,reviewFromFields(room.reviewFields)).length) {
    throw new Error('Навігаційна карта не має завершеної фізичної перевірки.');
  }
  const expected=buildMap(room.draft);
  if(room.map.geometryStatus!=='measured' ||
    JSON.stringify(room.map.nodes)!==JSON.stringify(expected.nodes) ||
    JSON.stringify(room.map.edges)!==JSON.stringify(expected.edges)) {
    throw new Error('Збережена навігаційна карта не відповідає геометрії зйомки.');
  }
}

export function validateRoom(value: unknown, origin:string): SavedRoom {
  if (!value || typeof value!=='object') throw new Error('Некоректний запис кімнати.');
  const r=value as SavedRoom;
  const d=r.draft;
  if(r.version!==2 || r.origin!==origin || !d || d.version!==1 ||
    typeof d.id!=='string' || !/^survey-[a-z0-9-]+$/.test(d.id) || typeof d.createdAt!=='string' ||
    typeof d.sealed!=='boolean' || typeof d.invalidated!=='boolean' ||
    !Array.isArray(d.points) || !Array.isArray(d.links) ||
    !d.points.every(p=>p && typeof p.id==='string' && typeof p.capturedAt==='string' && Object.hasOwn(ROLE_LABELS,p.role) && Number.isFinite(p.x) && Number.isFinite(p.z)) ||
    !d.links.every(e=>e && typeof e.from==='string' && typeof e.to==='string') ||
    !['anchor','session'].includes(r.frame) || !Number.isFinite(r.floorY) ||
    !r.reviewFields || typeof r.reviewFields!=='object' ||
    !Object.values(r.reviewFields).every(v=>typeof v==='string'||typeof v==='boolean')) {
    throw new Error('Збережені дані пошкоджені або належать іншому origin. Потрібне явне створення нової зйомки.');
  }
  if (r.frame==='anchor') {
    const b=r.binding;
    if(!d.points.some(p=>p.role==='a') || !b || b.version!==1 || b.origin!==origin || b.floorId!==d.id || typeof b.handle!=='string' || !b.handle.trim()) {
      throw new Error('Карта не має відповідного persistent handle.');
    }
    rigidMatrix(b.anchorFromMap);
  } else if(r.binding!==null) throw new Error('Session-space чернетка не може бути прив’язана до handle.');
  if(r.map!==null && (!validateMap(r.map).valid || r.map.floorId!==d.id)) throw new Error('Збережена карта не пройшла валідацію.');
  validateNavigationRecord(r);
  return r;
}
export function loadRoom(storage:RoomStorage,origin:string):SavedRoom|null {
  const raw=storage.getItem(ROOM_KEY);
  if(raw===null) return null;
  const room=validateRoom(JSON.parse(raw),origin);
  room.draft.sealed=true;
  return room;
}
export function saveRoom(storage:RoomStorage,room:SavedRoom):void {
  // One setItem commits geometry, handle and relative pose atomically. A write
  // failure cannot install a new handle alongside an unrelated old map.
  validateRoom(room,room.origin);
  storage.setItem(ROOM_KEY,JSON.stringify(room));
}
