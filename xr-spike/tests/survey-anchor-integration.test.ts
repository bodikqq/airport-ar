import { afterEach, expect, it, vi } from 'vitest';
import type { World } from '@iwsdk/core';
import { Matrix4, Object3D } from 'three';
import { SurveyView } from '../src/survey/survey-view.js';
import { ROOM_KEY, type SavedRoom } from '../src/survey/room-storage.js';
import { LOCATIONS_KEY, type LocationLibrary } from '../src/survey/location-library.js';
import { newDraft } from '../src/survey/survey.js';
import { PoseSessionAdapter } from '../src/xr/session-state.js';
import { floorFrame, rigidMatrix, rigidPose } from '../src/xr/anchor-localizer.js';

class Element extends EventTarget {
  value='';checked=false;disabled=false;textContent='';innerHTML='';width=0;height=0;
  children:Element[]=[];
  append(...children:Element[]){this.children.push(...children);}
  replaceChildren(...children:Element[]){this.children=[...children];}
  click(){this.dispatchEvent(new Event('click'));}
  getContext(){return {clearRect(){},fillRect(){},fillText(){},measureText(){return {width:0};}};}
}
function environment() {
  const elements=new Map<string,Element>(),data=new Map<string,string>();
  const get=(id:string)=>{if(!elements.has(id)) elements.set(id,new Element());return elements.get(id)!;};
  vi.stubGlobal('document',{getElementById:get,createElement:()=>new Element()});
  vi.stubGlobal('location',{origin:'https://room.test'});
  vi.stubGlobal('localStorage',{getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>data.set(key,value)});
  vi.stubGlobal('XRRigidTransform',class {constructor(readonly position:unknown,readonly orientation:unknown){}});
  return {get,data,reloadDOM:()=>elements.clear()};
}
function runtime(view:SurveyView,adapter:PoseSessionAdapter,session:XRSession,anchor:XRAnchor,placement:Matrix4) {
  let callback!:(frame:XRFrame)=>void;
  const objects:Object3D[]=[],reference={} as XRReferenceSpace;
  const world={xrReferenceSpace:reference,renderer:{xr:{getReferenceSpace:()=>reference}},
    createTransformEntity:(object:Object3D)=>objects.push(object),onXRFrame:(fn:(frame:XRFrame)=>void)=>{callback=fn;return ()=>{};}};
  view.attach(world as unknown as World,()=>{});
  const buttons=Array.from({length:4},()=>({pressed:false}));
  const pose=rigidPose(placement);
  const frame={session,trackedAnchors:new Set([anchor]),getPose:()=>({transform:pose,emulatedPosition:false}),
    createAnchor:vi.fn(async()=>anchor)} as unknown as XRFrame;
  Object.assign(session,{inputSources:[{handedness:'right',targetRayMode:'tracked-pointer',gamepad:{mapping:'xr-standard',buttons}}]});
  adapter.setSupport({secureContext:true,webXrAvailable:true,arSupported:true});adapter.beginRequest(0);
  adapter.onSessionStart({sessionId:'test-session',blendMode:'alpha-blend',nowMs:0});adapter.onReferenceSpaceResolved('local-floor');
  return {objects,frame,
    tick(x:number,z:number,index=-1){
      buttons.forEach((b,i)=>b.pressed=i===index);
      adapter.onTrackedFrame({viewerPose:{position:{x,y:1.6,z},orientation:{x:0,y:0,z:0,w:1},emulatedPosition:false},controllers:[]},performance.now());
      view.update(adapter.getSnapshot());callback(frame);
    }};
}
async function settle(){for(let i=0;i<8;i++) await Promise.resolve();}
function savedRoom(data:Map<string,string>):SavedRoom {
  const raw=data.get(LOCATIONS_KEY);
  if(raw) {
    const library=JSON.parse(raw) as LocationLibrary;
    return library.locations.find(entry=>entry.id===library.selectedId)!.room;
  }
  return JSON.parse(data.get(ROOM_KEY)!);
}
afterEach(()=>vi.unstubAllGlobals());

it('captures in anchor coordinates, survives a complete app/session restart, and never renders old session coordinates on restore failure',async()=>{
  const env=environment();
  const native={anchorSpace:{} as XRSpace,delete:vi.fn(),requestPersistentHandle:vi.fn(async()=>'room-handle')};
  const firstSession={visibilityState:'visible',restorePersistentAnchor:vi.fn(async()=>native)} as unknown as XRSession;
  const adapter=new PoseSessionAdapter(),view=new SurveyView(adapter);
  const first=runtime(view,adapter,firstSession,native,floorFrame({x:4,z:5}));
  first.tick(4,5);first.tick(4,5,0);await settle();first.tick(4,5);
  first.tick(4,3,0);first.tick(4,3);
  let saved=savedRoom(env.data);
  if(!saved.binding) throw new Error('First scan must persist its anchor binding');
  expect(saved.frame).toBe('anchor');expect(saved.binding.handle).toBe('room-handle');
  expect(saved.draft.points.map((p:{x:number;z:number})=>[p.x,p.z])).toEqual([[0,0],[0,-2]]);
  expect(saved.binding.anchorFromMap.orientation.y).toBeCloseTo(Math.SQRT1_2);
  adapter.onSessionEnd('user');view.update(adapter.getSnapshot());view.dispose();

  const secondAnchor={...native,delete:vi.fn()},secondSession={visibilityState:'visible',restorePersistentAnchor:vi.fn(async()=>secondAnchor)} as unknown as XRSession;
  const secondAdapter=new PoseSessionAdapter(),restored=new SurveyView(secondAdapter);
  expect(env.get('anchor-status').textContent).toContain('Шукаю прив’язку');
  expect(env.get('anchor-mode').textContent).toContain('Відкриття збереженої карти');
  const worldAnchor=new Matrix4().makeRotationY(-0.8).setPosition(-8,0.1,12);
  const second=runtime(restored,secondAdapter,secondSession,secondAnchor,worldAnchor);
  second.tick(9,-4);expect(second.objects[0].visible).toBe(false);await settle();second.tick(9,-4);
  expect(secondSession.restorePersistentAnchor).toHaveBeenCalledExactlyOnceWith('room-handle');
  expect(second.frame.createAnchor).not.toHaveBeenCalled();expect(restored.localization.state).toBe('restored');
  expect(second.objects[0].visible).toBe(true);
  const expected=worldAnchor.clone().multiply(rigidMatrix(saved.binding.anchorFromMap));
  second.objects[0].matrix.elements.forEach((v,i)=>expect(v).toBeCloseTo(expected.elements[i],10));
  expect(restored.navigationPosition()).toBeNull(); // Unreviewed graph cannot feed navigation.
  expect(restored.diagnosticPosition()).not.toBeNull();
  await new Promise(resolve=>setTimeout(resolve,160));
  second.tick(9,-4);
  expect(env.get('anchor-status').textContent).toContain('Прив’язку відновлено');
  expect(env.get('anchor-position').textContent).toContain('Діагностична позиція: X');
  expect(env.get('anchor-position').textContent).toContain('геометрію не перевірено');
  expect(env.get('anchor-position').textContent).not.toContain('Позиція для навігації: X');
  secondAdapter.onSessionEnd('user');restored.update(secondAdapter.getSnapshot());restored.dispose();

  env.get('anchor-fail').checked=true;
  const thirdSession={visibilityState:'visible',restorePersistentAnchor:vi.fn(async()=>native)} as unknown as XRSession;
  const thirdAdapter=new PoseSessionAdapter(),fallback=new SurveyView(thirdAdapter);
  const third=runtime(fallback,thirdAdapter,thirdSession,native,new Matrix4());
  third.tick(20,30);
  expect(fallback.localization.state).toBe('manual-required');expect(third.objects[0].visible).toBe(false);
  expect(thirdSession.restorePersistentAnchor).not.toHaveBeenCalled();expect(third.frame.createAnchor).not.toHaveBeenCalled();
  const savedBinding=structuredClone(saved.binding);
  third.tick(20,30,1);third.tick(20,30); // Explicit manual fallback.
  third.tick(20,30,0);third.tick(20,30); // A.
  third.tick(22,30,0);third.tick(22,30); // B.
  expect(fallback.localization.mode).toBe('manual');expect(third.objects[0].visible).toBe(true);
  expect(fallback.localization.position(thirdAdapter.getSnapshot(),performance.now())?.x).toBeCloseTo(2);
  expect(third.frame.createAnchor).not.toHaveBeenCalled();
  saved=savedRoom(env.data);expect(saved.binding).toEqual(savedBinding);
  thirdAdapter.onSessionEnd('user');fallback.update(thirdAdapter.getSnapshot());
  saved=savedRoom(env.data);expect(saved.binding).toEqual(savedBinding);
  fallback.dispose();
});

it('does not auto-create or apply old XR coordinates after a reload during handle creation',async()=>{
  const env=environment();
  const native={anchorSpace:{} as XRSpace,delete:vi.fn(),requestPersistentHandle:vi.fn(async()=>'pending-handle')};
  const firstSession={visibilityState:'visible',restorePersistentAnchor:vi.fn(async()=>native)} as unknown as XRSession;
  const firstAdapter=new PoseSessionAdapter(),firstView=new SurveyView(firstAdapter);
  const first=runtime(firstView,firstAdapter,firstSession,native,floorFrame({x:3,z:4}));
  const pending=new Promise<XRAnchor>(()=>{});
  (first.frame as unknown as {createAnchor:(pose:XRRigidTransform,space:XRReferenceSpace)=>Promise<XRAnchor>}).createAnchor=vi.fn(()=>pending);
  first.tick(3,4);first.tick(3,4,0);await settle();
  const interrupted=savedRoom(env.data);
  expect(interrupted.frame).toBe('session');expect(interrupted.binding).toBeNull();
  firstAdapter.onSessionEnd('user');firstView.update(firstAdapter.getSnapshot());firstView.dispose();

  const secondAdapter=new PoseSessionAdapter(),reloaded=new SurveyView(secondAdapter);
  const secondAnchor={...native,delete:vi.fn()};
  const secondSession={visibilityState:'visible',restorePersistentAnchor:vi.fn(async()=>secondAnchor)} as unknown as XRSession;
  const second=runtime(reloaded,secondAdapter,secondSession,secondAnchor,new Matrix4());
  const createAnchor=(second.frame as unknown as {createAnchor:ReturnType<typeof vi.fn>}).createAnchor;
  second.tick(10,10);
  expect(secondSession.restorePersistentAnchor).not.toHaveBeenCalled();
  expect(createAnchor).not.toHaveBeenCalled();
  expect(second.objects[0].visible).toBe(false);
  expect(reloaded.localization.state).toBe('manual-required');
  expect(env.get('anchor-mode').textContent).toContain('чернетка без persistent anchor');
  expect(reloaded.navigationPosition()).toBeNull();
  expect(env.get('anchor-manual').disabled).toBe(true);
  reloaded.dispose();
});

it('uses manual A/B for a saved session-space draft without creating or restoring an anchor',async()=>{
  const env=environment(),draft=newDraft(),capturedAt=draft.createdAt;
  draft.points=[
    {id:'node-1',role:'a',x:0,z:0,capturedAt},
    {id:'node-2',role:'b',x:2,z:0,capturedAt},
  ];
  draft.links=[{from:'node-1',to:'node-2'}];draft.currentId='node-2';draft.sessionId='saved-session';draft.sealed=true;
  const record:SavedRoom={version:2,origin:'https://room.test',draft,frame:'session',floorY:0,
    binding:null,map:null,reviewFields:{}};
  env.data.set(ROOM_KEY,JSON.stringify(record));

  const adapter=new PoseSessionAdapter(),view=new SurveyView(adapter);
  expect(env.get('anchor-manual').disabled).toBe(false);
  env.get('anchor-manual').click();
  const anchor={anchorSpace:{} as XRSpace,delete:vi.fn()};
  const session={visibilityState:'visible',restorePersistentAnchor:vi.fn(async()=>anchor)} as unknown as XRSession;
  const started=runtime(view,adapter,session,anchor,new Matrix4());
  const createAnchor=started.frame.createAnchor as ReturnType<typeof vi.fn>;
  started.tick(10,20);started.tick(10,20,0);started.tick(10,20);started.tick(10,18,0);started.tick(10,18);

  expect(session.restorePersistentAnchor).not.toHaveBeenCalled();
  expect(createAnchor).not.toHaveBeenCalled();
  expect(view.localization.mode).toBe('manual');
  expect(started.objects[0].visible).toBe(true);
  const expected=floorFrame({x:10,z:20},{x:10,z:18});
  started.objects[0].matrix.elements.forEach((value,index)=>expect(value).toBeCloseTo(expected.elements[index],10));
  expect(view.navigationPosition()).toBeNull();
  const saved=savedRoom(env.data);
  expect(saved.frame).toBe('session');expect(saved.binding).toBeNull();
  view.dispose();
});

it('discards a new persistent handle when the single atomic room write fails',async()=>{
  const env=environment();
  const deletePersistentAnchor=vi.fn(async()=>{});
  const native={anchorSpace:{} as XRSpace,delete:vi.fn(),requestPersistentHandle:vi.fn(async()=>'new-handle')};
  const session={visibilityState:'visible',restorePersistentAnchor:vi.fn(async()=>native),deletePersistentAnchor} as unknown as XRSession;
  (localStorage as unknown as {setItem:unknown}).setItem=vi.fn(()=>{throw new Error('quota')});
  const adapter=new PoseSessionAdapter(),view=new SurveyView(adapter);
  const started=runtime(view,adapter,session,native,floorFrame({x:6,z:5}));
  const createAnchor=started.frame.createAnchor as ReturnType<typeof vi.fn>;
  started.tick(6,5);started.tick(6,5,0);await settle();started.tick(6,5);await settle();
  expect(createAnchor).toHaveBeenCalledTimes(1);
  expect(deletePersistentAnchor).toHaveBeenCalledWith('new-handle');
  expect(view.localization.binding).toBeNull();
  expect(view.localization.state).toBe('manual-required');
  expect(env.data.size).toBe(0);
  expect(view.navigationPosition()).toBeNull();
  started.tick(7,5,0);await settle();
  expect(createAnchor).toHaveBeenCalledTimes(1);
  expect(env.get('survey-save-status').textContent).toContain('Новий handle буде відкинуто');
  view.dispose();
});

it('requires an explicit confirmation before replacing unreadable saved data',()=>{
  const env=environment();env.data.set(ROOM_KEY,'{broken');
  const confirm=vi.fn(()=>false);vi.stubGlobal('window',{confirm});
  const view=new SurveyView(new PoseSessionAdapter());
  env.get('location-name').value='Нова локація';
  env.get('survey-new').click();
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(env.data.get(ROOM_KEY)).toBe('{broken');
  expect(view.survey.draft.sealed).toBe(true);
  expect(env.get('anchor-mode').textContent).toContain('недоступні');
  expect(env.get('anchor-manual').disabled).toBe(true);
  view.dispose();
});

it('keeps two named scans and restores only the location chosen on a later browser launch',async()=>{
  const env=environment();
  async function scan(name:string,handle:string,x:number,z:number) {
    const adapter=new PoseSessionAdapter(),view=new SurveyView(adapter);
    env.get('location-name').value=name;env.get('survey-new').click();
    expect(env.get('location-current').textContent).toContain(name);
    const anchor={anchorSpace:{} as XRSpace,delete:vi.fn(),requestPersistentHandle:vi.fn(async()=>handle)};
    const session={visibilityState:'visible',restorePersistentAnchor:vi.fn(async()=>anchor)} as unknown as XRSession;
    const live=runtime(view,adapter,session,anchor,floorFrame({x,z}));
    live.tick(x,z);live.tick(x,z,0);await settle();live.tick(x,z);
    live.tick(x+2,z,0);live.tick(x+2,z);
    adapter.onSessionEnd('user');view.update(adapter.getSnapshot());
    env.get('location-save').click();
    expect(env.get('location-message').textContent).toContain(`«${name}» збережено`);
    view.dispose();env.reloadDOM();
  }
  await scan('Кухня','kitchen-handle',4,5);
  await scan('Офіс','office-handle',10,20);
  const library=JSON.parse(env.data.get(LOCATIONS_KEY)!) as LocationLibrary;
  expect(library.locations.map(entry=>entry.name)).toEqual(['Кухня','Офіс']);
  expect(library.locations.map(entry=>entry.room.binding?.handle)).toEqual(['kitchen-handle','office-handle']);
  expect(library.selectedId).toBe(library.locations[1].id);

  const adapter=new PoseSessionAdapter(),view=new SurveyView(adapter);
  expect(env.get('location-current').textContent).toContain('Офіс');
  expect(env.get('location-select').value).toBe(library.locations[1].id);
  expect(env.get('location-select').children.map(option=>option.textContent)).toEqual(['Кухня','Офіс']);
  env.get('location-select').value=library.locations[0].id;env.get('location-open').click();
  expect(env.get('location-current').textContent).toContain('Кухня');
  const anchor={anchorSpace:{} as XRSpace,delete:vi.fn()};
  const session={visibilityState:'visible',restorePersistentAnchor:vi.fn(async()=>anchor)} as unknown as XRSession;
  const worldAnchor=new Matrix4().makeRotationY(0.6).setPosition(-10,0,12);
  const live=runtime(view,adapter,session,anchor,worldAnchor);
  live.tick(30,40);await settle();live.tick(30,40);
  expect(session.restorePersistentAnchor).toHaveBeenCalledExactlyOnceWith('kitchen-handle');
  expect(live.frame.createAnchor).not.toHaveBeenCalled();expect(view.localization.state).toBe('restored');
  expect(view.diagnosticPosition()).not.toBeNull();
  const expected=worldAnchor.clone().multiply(rigidMatrix(library.locations[0].room.binding!.anchorFromMap));
  live.objects[0].matrix.elements.forEach((value,index)=>expect(value).toBeCloseTo(expected.elements[index],10));
  // Choosing another room during an active XR frame cannot mix coordinate spaces.
  env.get('location-select').value=library.locations[1].id;env.get('location-open').click();
  expect(view.localization.binding?.handle).toBe('kitchen-handle');
  expect(savedRoom(env.data).binding?.handle).toBe('kitchen-handle');
  view.dispose();
});
