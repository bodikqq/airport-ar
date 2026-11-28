import { afterEach, describe, expect, it, vi } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { AnchorLocalizer, floorFrame, rigidPose, type AnchorBinding } from '../src/xr/anchor-localizer.js';
import { PoseSessionAdapter } from '../src/xr/session-state.js';
import config from '../iwsdk.config.json';

const binding:AnchorBinding={version:1,origin:'https://room.test',floorId:'survey-test',handle:'saved-handle',
  anchorFromMap:rigidPose(floorFrame({x:0.4,z:-0.6},{x:0.4,z:-2.6},0.05))};
function head(x=0,z=0,now=performance.now()) {
  const a=new PoseSessionAdapter();a.setSupport({secureContext:true,webXrAvailable:true,arSupported:true});a.beginRequest(0);
  a.onSessionStart({sessionId:'test',blendMode:'alpha-blend',nowMs:0});a.onReferenceSpaceResolved('local-floor');
  a.onTrackedFrame({viewerPose:{position:{x,y:1.6,z},orientation:{x:0,y:0,z:0,w:1},emulatedPosition:false},controllers:[]},now);
  return a.getSnapshot();
}
function anchor(persistent=true) {
  return {anchorSpace:{} as XRSpace,delete:vi.fn(),requestPersistentHandle:persistent?vi.fn(async()=>'new-handle'):undefined};
}
function session(restore:()=>Promise<XRAnchor>=async()=>anchor()) {
  return {restorePersistentAnchor:vi.fn(restore),deletePersistentAnchor:vi.fn(async()=>{}),visibilityState:'visible'} as unknown as XRSession;
}
function frame(s:XRSession,a:XRAnchor|null,transform=new Matrix4()) {
  const pose=rigidPose(transform);
  return {session:s,trackedAnchors:new Set(a?[a]:[]),
    getPose:vi.fn(()=>a?{transform:pose,emulatedPosition:false}:null),
    createAnchor:vi.fn(async()=>anchor()),
  } as unknown as XRFrame;
}
const reference={} as XRReferenceSpace;
async function settle() { for(let i=0;i<8;i++) await Promise.resolve(); }
function rigidGlobal() { vi.stubGlobal('XRRigidTransform',class {constructor(readonly position:unknown,readonly orientation:unknown){}}); }
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});

describe('native persistent restore without SDK replacement',()=>{
  it('requests anchors but keeps SDK automatic SceneUnderstandingSystem disabled',()=>{
    expect(config.world.xr.features.anchors).toBe(true);
    expect(config.world.features.sceneUnderstanding).toBe(false);
  });
  it('restores exactly one saved handle and composes the full anchor-relative map pose',async()=>{
    const a=anchor(),s=session(async()=>a),l=new AnchorLocalizer(structuredClone(binding));
    l.begin(s);expect(l.state).toBe('searching');expect(l.position(head(),performance.now())).toBeNull();
    await settle();
    const worldAnchor=new Matrix4().makeRotationY(1.1).setPosition(10,0.2,-3);
    const f=frame(s,a,worldAnchor),now=performance.now();
    const worldMap=worldAnchor.clone().multiply(new Matrix4().compose(
      new Vector3(0.4,0.05,-0.6),
      // Use serialized pose through the production compose path below.
      new Quaternion(binding.anchorFromMap.orientation.x,binding.anchorFromMap.orientation.y,binding.anchorFromMap.orientation.z,binding.anchorFromMap.orientation.w),new Vector3(1,1,1)));
    const worldHead=new Vector3(2,1.6,3).applyMatrix4(worldMap);
    const snapshot=head(worldHead.x,worldHead.z,now);snapshot.headPose!.position.y=worldHead.y;
    l.update(f,reference,snapshot,now);
    expect(s.restorePersistentAnchor).toHaveBeenCalledExactlyOnceWith('saved-handle');
    expect(f.createAnchor).not.toHaveBeenCalled();expect(l.state).toBe('restored');
    expect(l.position(snapshot,now)?.x).toBeCloseTo(2);expect(l.position(snapshot,now)?.z).toBeCloseTo(3);
    l.mapTransform!.elements.forEach((value,i)=>expect(value).toBeCloseTo(worldMap.elements[i],10));
    l.end();expect(l.position(snapshot,now)).toBeNull();expect(a.delete).toHaveBeenCalledTimes(1);
    expect(s.deletePersistentAnchor).not.toHaveBeenCalled();
  });
  it('keeps saved binding and blocks position after restore rejection or unsupported API',async()=>{
    for(const unsupported of [false,true]) {
      const s=session(async()=>{throw new Error('not found');});
      if(unsupported) s.restorePersistentAnchor=undefined;
      const l=new AnchorLocalizer(structuredClone(binding));l.begin(s);await settle();
      const now=performance.now(),f=frame(s,null);l.update(f,reference,head(0,0,now),now);
      expect(l.state).toBe('manual-required');expect(l.binding).toEqual(binding);
      expect(l.mapTransform).toBeNull();expect(l.position(head(),now)).toBeNull();
      expect(f.createAnchor).not.toHaveBeenCalled();expect(s.deletePersistentAnchor).not.toHaveBeenCalled();l.end();
    }
  });
  it('simulates restore failure without changing/removing the real saved handle',()=>{
    const s=session(),l=new AnchorLocalizer(structuredClone(binding));l.begin(s,true);
    expect(l.state).toBe('manual-required');expect(s.restorePersistentAnchor).not.toHaveBeenCalled();
    expect(l.binding).toEqual(binding);l.end();
  });
  it('rejects creation when a saved binding exists',()=>{
    const s=session(),l=new AnchorLocalizer(binding),f=frame(s,null);
    expect(()=>l.createAt(f,reference,new Matrix4(),()=>{})).toThrow('заборонене');
    expect(f.createAnchor).not.toHaveBeenCalled();
  });
  it('invalidates a lost anchor immediately and recovers only with a fresh native pose',async()=>{
    const a=anchor(),s=session(async()=>a),l=new AnchorLocalizer(binding);l.begin(s);await settle();
    let now=performance.now();const snapshot=head(0,0,now);l.update(frame(s,a),reference,snapshot,now);
    expect(l.position(snapshot,now)).not.toBeNull();
    l.update(frame(s,null),reference,snapshot,now);expect(l.position(snapshot,now)).toBeNull();expect(l.mapTransform).toBeNull();
    const f=frame(s,a);vi.mocked(f.getPose).mockReturnValue(undefined);
    l.update(f,reference,snapshot,now);expect(l.position(snapshot,now)).toBeNull();
    now=performance.now();const fresh=head(0,0,now);l.update(frame(s,a),reference,fresh,now);
    expect(l.state).toBe('restored');expect(l.position(fresh,now)).not.toBeNull();
    expect(l.position(fresh,now+251)).toBeNull();l.end();
  });
  it.each(['lost head','emulated','reset','local','hidden','invalid anchor pose'] as const)('blocks navigation for %s',async reason=>{
    const a=anchor(),s=session(async()=>a),l=new AnchorLocalizer(binding);l.begin(s);await settle();
    const now=performance.now(),snapshot=head(0,0,now),f=frame(s,a);
    if(reason==='lost head') snapshot.poseValid=false;
    if(reason==='emulated') snapshot.headPose!.emulatedPosition=true;
    if(reason==='reset') snapshot.referenceResetAtMs=now;
    if(reason==='local') snapshot.referenceSpace='local';
    if(reason==='hidden') Object.assign(s,{visibilityState:'hidden'});
    if(reason==='invalid anchor pose') vi.mocked(f.getPose).mockReturnValue({transform:{position:{x:NaN,y:0,z:0},orientation:{x:0,y:0,z:0,w:1}}} as unknown as XRPose);
    l.update(f,reference,snapshot,now);expect(l.position(snapshot,now)).toBeNull();expect(l.mapTransform).toBeNull();l.end();
  });
  it('times out restore and discards a late result without deleting the persistent handle',async()=>{
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
    let resolve!:(a:XRAnchor)=>void;
    const a=anchor(),s=session(()=>new Promise(r=>{resolve=r;})),l=new AnchorLocalizer(binding);
    l.begin(s);vi.advanceTimersByTime(12001);expect(l.state).toBe('manual-required');
    resolve(a);await settle();expect(a.delete).toHaveBeenCalledTimes(1);expect(s.deletePersistentAnchor).not.toHaveBeenCalled();
    expect(l.binding).toEqual(binding);l.end();
  });
  it('ignores stale restore from an ended session while a new session is active',async()=>{
    let resolve!:(a:XRAnchor)=>void;
    const old=anchor(),current=anchor(),s1=session(()=>new Promise(r=>{resolve=r;})),s2=session(async()=>current);
    const l=new AnchorLocalizer(binding);l.begin(s1);l.begin(s2);await settle();resolve(old);await settle();
    const now=performance.now();l.update(frame(s2,current),reference,head(0,0,now),now);
    expect(l.state).toBe('restored');expect(old.delete).toHaveBeenCalledTimes(1);expect(current.delete).not.toHaveBeenCalled();l.end();
  });
});

describe('explicit new anchor creation and atomic commit',()=>{
  it('creates inside the frame, checks persistence, and waits for a native pose before committing',async()=>{
    rigidGlobal();const s=session(),a=anchor(),f=frame(s,a),l=new AnchorLocalizer();l.begin(s);
    vi.mocked(f.createAnchor!).mockResolvedValue(a);
    const commit=vi.fn((handle:string,worldAnchor:Matrix4)=>{l.binding={...binding,handle,anchorFromMap:rigidPose(worldAnchor.clone().invert())};});
    l.createAt(f,reference,floorFrame({x:4,z:5}),commit);
    expect(f.createAnchor).toHaveBeenCalledTimes(1);expect(commit).not.toHaveBeenCalled();await settle();
    expect(a.requestPersistentHandle).toHaveBeenCalledTimes(1);expect(commit).not.toHaveBeenCalled();
    const now=performance.now();l.update(f,reference,head(4,5,now),now);
    expect(commit).toHaveBeenCalledExactlyOnceWith('new-handle',expect.any(Matrix4));
    expect(l.state).toBe('restored');l.end();
  });
  it('cleans up only an uncommitted new handle on storage failure',async()=>{
    rigidGlobal();const s=session(),a=anchor(),f=frame(s,a),l=new AnchorLocalizer();l.begin(s);vi.mocked(f.createAnchor!).mockResolvedValue(a);
    l.createAt(f,reference,new Matrix4(),()=>{throw new Error('quota');});await settle();
    const now=performance.now();l.update(f,reference,head(0,0,now),now);
    expect(l.state).toBe('manual-required');expect(l.binding).toBeNull();expect(l.mapTransform).toBeNull();
    expect(s.deletePersistentAnchor).toHaveBeenCalledExactlyOnceWith('new-handle');expect(a.delete).toHaveBeenCalledTimes(1);l.end();
  });
  it('releases the uncommitted local anchor on handle-request timeout and deletes only a late new handle',async()=>{
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
    rigidGlobal();let resolveHandle!:(handle:string)=>void;
    const s=session(),a=anchor(),f=frame(s,a),l=new AnchorLocalizer();
    a.requestPersistentHandle=vi.fn(()=>new Promise<string>(resolve=>{resolveHandle=resolve;}));
    l.begin(s);vi.mocked(f.createAnchor!).mockResolvedValue(a);
    const commit=vi.fn();l.createAt(f,reference,new Matrix4(),commit);await settle();
    expect(a.requestPersistentHandle).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(12001);
    expect(l.state).toBe('manual-required');expect(l.binding).toBeNull();expect(commit).not.toHaveBeenCalled();
    expect(a.delete).toHaveBeenCalledTimes(1);expect(s.deletePersistentAnchor).not.toHaveBeenCalled();
    resolveHandle('late-new-handle');await settle();
    expect(s.deletePersistentAnchor).toHaveBeenCalledExactlyOnceWith('late-new-handle');
    expect(a.delete).toHaveBeenCalledTimes(1);l.end();
  });
  it('releases an uncommitted local anchor when the session ends while its handle request is pending',async()=>{
    rigidGlobal();let resolveHandle!:(handle:string)=>void;
    const s=session(),a=anchor(),f=frame(s,a),l=new AnchorLocalizer();
    a.requestPersistentHandle=vi.fn(()=>new Promise<string>(resolve=>{resolveHandle=resolve;}));
    l.begin(s);vi.mocked(f.createAnchor!).mockResolvedValue(a);
    const commit=vi.fn();l.createAt(f,reference,new Matrix4(),commit);await settle();
    l.end();
    expect(commit).not.toHaveBeenCalled();expect(a.delete).toHaveBeenCalledTimes(1);
    resolveHandle('late-new-handle');await settle();
    expect(s.deletePersistentAnchor).toHaveBeenCalledExactlyOnceWith('late-new-handle');
    expect(a.delete).toHaveBeenCalledTimes(1);expect(l.binding).toBeNull();
  });
  it('cleans up an uncommitted new handle when tracking remains invalid past the pose deadline',async()=>{
    rigidGlobal();const s=session(),a=anchor(),f=frame(s,a),l=new AnchorLocalizer();
    l.begin(s);vi.mocked(f.createAnchor!).mockResolvedValue(a);
    const commit=vi.fn();l.createAt(f,reference,new Matrix4(),commit);await settle();
    const start=performance.now(),stale=head(0,0,start);stale.poseValid=false;
    l.update(f,reference,stale,start);
    expect(commit).not.toHaveBeenCalled();expect(s.deletePersistentAnchor).not.toHaveBeenCalled();
    l.update(f,reference,stale,start+12001);
    expect(l.state).toBe('manual-required');expect(l.binding).toBeNull();expect(commit).not.toHaveBeenCalled();
    expect(s.deletePersistentAnchor).toHaveBeenCalledExactlyOnceWith('new-handle');
    expect(a.delete).toHaveBeenCalledTimes(1);l.end();
  });
  it('detects unsupported handle creation and does not claim persistence',async()=>{
    rigidGlobal();const s=session(),a=anchor(false),f=frame(s,a),l=new AnchorLocalizer();l.begin(s);vi.mocked(f.createAnchor!).mockResolvedValue(a);
    const commit=vi.fn();l.createAt(f,reference,new Matrix4(),commit);await settle();
    expect(l.state).toBe('manual-required');expect(commit).not.toHaveBeenCalled();expect(a.delete).toHaveBeenCalledTimes(1);l.end();
  });
  it('discards a creation that finishes after session exit',async()=>{
    rigidGlobal();let resolve!:(a:XRAnchor)=>void;
    const s=session(),a=anchor(),f=frame(s,a),l=new AnchorLocalizer();l.begin(s);
    vi.mocked(f.createAnchor!).mockReturnValue(new Promise(r=>{resolve=r;}));
    const commit=vi.fn();l.createAt(f,reference,new Matrix4(),commit);l.end();resolve(a);await settle();
    expect(commit).not.toHaveBeenCalled();expect(a.requestPersistentHandle).not.toHaveBeenCalled();expect(a.delete).toHaveBeenCalledTimes(1);
  });
});

describe('manual A/B fallback',()=>{
  it('uses A/B in a different origin and heading without creating or replacing the saved anchor',async()=>{
    const s=session(async()=>{throw new Error('not found');}),l=new AnchorLocalizer(structuredClone(binding));l.begin(s);await settle();
    l.beginManual();let now=performance.now();l.captureManual(head(10,20,now),2,now);
    expect(l.manualStep).toBe('b');expect(()=>l.captureManual(head(10,23,now),2,now)).toThrow('не збігається');
    l.captureManual(head(10,18,now),2,now);expect(l.mode).toBe('manual');
    now=performance.now();const snapshot=head(13,18,now),f=frame(s,null);l.update(f,reference,snapshot,now);
    expect(l.position(snapshot,now)?.x).toBeCloseTo(2);expect(l.position(snapshot,now)?.z).toBeCloseTo(3);
    expect(l.binding).toEqual(binding);expect(f.createAnchor).not.toHaveBeenCalled();expect(s.deletePersistentAnchor).not.toHaveBeenCalled();
    snapshot.poseValid=false;l.update(f,reference,snapshot,now);expect(l.position(snapshot,now)).toBeNull();l.end();
  });
  it('cancels pending restore when the user explicitly chooses manual alignment',async()=>{
    let resolve!:(a:XRAnchor)=>void;
    const a=anchor(),s=session(()=>new Promise(r=>{resolve=r;})),l=new AnchorLocalizer(binding);l.begin(s);l.beginManual();resolve(a);await settle();
    expect(l.manualStep).toBe('a');expect(l.state).toBe('manual-required');expect(a.delete).toHaveBeenCalledTimes(1);l.end();
  });
});
