import { describe, expect, it, vi } from 'vitest';
import { floorFrame, rigidPose } from '../src/xr/anchor-localizer.js';
import { newDraft } from '../src/survey/survey.js';
import { ROOM_KEY, type SavedRoom } from '../src/survey/room-storage.js';
import { LOCATIONS_KEY, loadLocations, saveLocation, selectLocation } from '../src/survey/location-library.js';

const origin='https://room.test';
function storage() {
  const data=new Map<string,string>();
  return {data,getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>{data.set(key,value);}};
}
function room():SavedRoom {
  const draft=newDraft();draft.points=[{id:'node-1',role:'a',x:0,z:0,capturedAt:draft.createdAt}];
  return {version:2,origin,draft,frame:'anchor',floorY:0,
    binding:{version:1,origin,floorId:draft.id,handle:`handle-${draft.id}`,anchorFromMap:rigidPose(floorFrame({x:0,z:0}))},
    map:null,reviewFields:{}};
}
describe('named saved locations',()=>{
  it('preserves separate maps and handles when adding and updating locations',()=>{
    const s=storage(),a=room(),b=room();
    saveLocation(s,a,'Кухня');saveLocation(s,b,'Офіс');
    a.draft.sealed=true;saveLocation(s,a,'Кухня');
    const loaded=loadLocations(s,origin);
    expect(loaded.locations).toHaveLength(2);expect(loaded.selectedId).toBe(a.draft.id);
    expect(loaded.locations.map(entry=>entry.room.binding?.handle)).toEqual([a.binding!.handle,b.binding!.handle]);
    expect(loaded.locations[1].room).toEqual(b);
  });
  it('remembers the selected location on reload and rejects unknown selection without writing',()=>{
    const s=storage(),a=room(),b=room();saveLocation(s,a,'Дім');saveLocation(s,b,'Офіс');
    selectLocation(s,origin,a.draft.id);
    expect(loadLocations(s,origin).selectedId).toBe(a.draft.id);
    const previous=s.getItem(LOCATIONS_KEY);
    expect(()=>selectLocation(s,origin,'missing')).toThrow('Оберіть');
    expect(s.getItem(LOCATIONS_KEY)).toBe(previous);
  });
  it('migrates the previous single room without losing its anchor or deleting the backup',()=>{
    const s=storage(),legacy=room();s.setItem(ROOM_KEY,JSON.stringify(legacy));
    const loaded=loadLocations(s,origin);
    expect(loaded.locations[0].name).toBe('Локація 1');expect(loaded.locations[0].room.binding).toEqual(legacy.binding);
    saveLocation(s,room(),'Нова кімната');
    expect(loadLocations(s,origin).locations).toHaveLength(2);
    expect(s.getItem(ROOM_KEY)).toBe(JSON.stringify(legacy));
  });
  it.each(['','   ','a'.repeat(81)])('rejects an invalid name without saving %j',name=>{
    const s=storage();expect(()=>saveLocation(s,room(),name)).toThrow('назву');expect(s.data.size).toBe(0);
  });
  it('normalizes names and prevents a duplicate name from overwriting an existing scan',()=>{
    const s=storage(),a=room();saveLocation(s,a,'  Моя   кімната  ');
    expect(loadLocations(s,origin).locations[0].name).toBe('Моя кімната');
    const previous=s.getItem(LOCATIONS_KEY);
    expect(()=>saveLocation(s,room(),'моя кімната')).toThrow('вже існує');
    expect(s.getItem(LOCATIONS_KEY)).toBe(previous);
  });
  it('keeps all existing data and selection if a write fails',()=>{
    const s=storage(),a=room();saveLocation(s,a,'Перша');const previous=s.getItem(LOCATIONS_KEY);
    const failing={getItem:s.getItem,setItem:vi.fn(()=>{throw new Error('quota');})};
    expect(()=>saveLocation(failing,room(),'Друга')).toThrow('quota');
    expect(s.getItem(LOCATIONS_KEY)).toBe(previous);
    expect(()=>selectLocation(failing,origin,a.draft.id)).toThrow('quota');
    expect(s.getItem(LOCATIONS_KEY)).toBe(previous);
  });
  it('rejects records copied from another origin and mismatched room identities',()=>{
    const s=storage();saveLocation(s,room(),'Дім');
    expect(()=>loadLocations(s,'https://different.test')).toThrow('адресі');
    const broken=JSON.parse(s.getItem(LOCATIONS_KEY)!);broken.locations[0].id='different-room';
    s.setItem(LOCATIONS_KEY,JSON.stringify(broken));expect(()=>loadLocations(s,origin)).toThrow('невідповідну');
  });
  it('does not create an empty saved entry before scanning starts',()=>{
    const s=storage(),a=room();a.frame='session';a.binding=null;a.draft.points=[];
    expect(()=>saveLocation(s,a,'Порожня')).toThrow('точку');expect(s.data.size).toBe(0);
  });
});
