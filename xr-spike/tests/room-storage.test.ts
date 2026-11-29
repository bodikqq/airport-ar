import { describe, expect, it, vi } from 'vitest';
import { floorFrame, rigidPose } from '../src/xr/anchor-localizer.js';
import { buildMap, newDraft, type SurveyDraft } from '../src/survey/survey.js';
import { ROOM_KEY, loadRoom, saveRoom, type SavedRoom } from '../src/survey/room-storage.js';
import fixture from './fixtures/synthetic-survey.json';

function room():SavedRoom {
  const d=newDraft();d.points=[{id:'node-1',role:'a',x:0.12,z:-0.23,capturedAt:d.createdAt}];
  return {version:2,origin:'https://room.test',draft:d,frame:'anchor',floorY:0.04,
    binding:{version:1,origin:'https://room.test',floorId:d.id,handle:'exact-handle',anchorFromMap:rigidPose(floorFrame(d.points[0],undefined,0.04))},
    map:null,reviewFields:{'landmark-a':'Physical tape A'}};
}
function mappedRoom():SavedRoom {
  const input=room();
  const d:SurveyDraft={...input.draft,...structuredClone(fixture),version:1,
    points:fixture.points.map((p,i)=>({...p,role:(['a','b','c','gate-a1','pharmacy','restroom'] as const)[i]}))};
  input.draft=d;input.binding!.floorId=d.id;
  input.map=buildMap(d);
  input.reviewFields={
    'landmark-a':'Tape A','landmark-b':'Tape B','landmark-c':'Tape C',
    baseline:'2','checkpoint-x':'2','checkpoint-z':'2',reviewer:'Reviewer',
    'review-notes':'Straight edges checked in the test fixture','walked-clear':true,
  };
  return input;
}
describe('atomic origin-scoped room persistence',()=>{
  it('saves the handle, anchor-space geometry and relative map transform in one write and seals reload',()=>{
    const input=room(),setItem=vi.fn(),getItem=vi.fn(()=>JSON.stringify(input));
    saveRoom({getItem,setItem},input);expect(setItem).toHaveBeenCalledTimes(1);
    expect(setItem.mock.calls[0][0]).toBe(ROOM_KEY);
    const restored=loadRoom({getItem,setItem},input.origin)!;
    expect(restored.draft.sealed).toBe(true);expect(restored.draft.points).toEqual(input.draft.points);
    expect(restored.binding).toEqual(input.binding);expect(restored.floorY).toBe(input.floorY);
  });
  it.each(['origin','handle','floorId','session frame','quaternion','coordinates','map'] as const)('rejects a mismatched or damaged %s record',kind=>{
    const input=room();
    if(kind==='origin') input.origin='https://different.test';
    if(kind==='handle') input.binding!.handle='';
    if(kind==='floorId') input.binding!.floorId='other-floor';
    if(kind==='session frame') input.frame='session';
    if(kind==='quaternion') input.binding!.anchorFromMap.orientation.w=2;
    if(kind==='coordinates') input.draft.points[0].x=NaN;
    if(kind==='map') input.map={} as SavedRoom['map'];
    expect(()=>loadRoom({getItem:()=>JSON.stringify(input),setItem:()=>{}},'https://room.test')).toThrow();
  });
  it('does not partially replace the old record when storage rejects a write',()=>{
    const input=room(),previous=JSON.stringify(input);let stored=previous;
    const storage={getItem:()=>stored,setItem:vi.fn(()=>{throw new Error('quota');})};
    const next=structuredClone(input);next.binding!.handle='different-handle';next.draft.points[0].x=9;
    expect(()=>saveRoom(storage,next)).toThrow('quota');expect(stored).toBe(previous);
  });
  it('returns no room after site data has been cleared',()=>{
    expect(loadRoom({getItem:()=>null,setItem:()=>{}},'https://room.test')).toBeNull();
  });
  it('accepts current reviewed geometry but rejects stale, unsealed or unreviewed navigation maps',()=>{
    const storageFor=(value:SavedRoom)=>({getItem:()=>JSON.stringify(value),setItem:()=>{}});
    const valid=mappedRoom();
    expect(()=>loadRoom(storageFor(valid),valid.origin)).not.toThrow();

    const stale=structuredClone(valid);stale.map!.nodes[0].name='Stale geometry label';
    expect(()=>loadRoom(storageFor(stale),valid.origin)).toThrow('не відповідає геометрії');

    const unsealed=structuredClone(valid);unsealed.draft.sealed=false;
    expect(()=>loadRoom(storageFor(unsealed),valid.origin)).toThrow('незавершеній');

    const unreviewed=structuredClone(valid);unreviewed.reviewFields={};
    expect(()=>loadRoom(storageFor(unreviewed),valid.origin)).toThrow('фізичної перевірки');
  });
  it('does not accept a persistent handle without the A point that defines its map origin',()=>{
    const input=room();input.draft.points=[];
    expect(()=>loadRoom({getItem:()=>JSON.stringify(input),setItem:()=>{}},input.origin)).toThrow('persistent handle');
  });
});
