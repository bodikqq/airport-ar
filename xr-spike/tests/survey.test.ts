import { describe, expect, it } from 'vitest';
import { validateMap } from '../../shared/src/index.js';
import fixture from './fixtures/synthetic-survey.json';
import { FloorSurvey, newDraft, surveyIssues, surveyReport, toMap, type SurveyDraft, type SurveyReview } from '../src/survey/survey.js';
import { surveySketch } from '../src/survey/sketch.js';
import { PoseSessionAdapter } from '../src/xr/session-state.js';

function draft(): SurveyDraft {
  // Deliberately synthetic test input. Never used as a physical map by the app.
  const result = newDraft();
  return { ...result, ...structuredClone(fixture), version: 1,
    points: fixture.points.map((p,i)=>({ ...p, role: (['a','b','c','gate-a1','pharmacy','restroom'] as const)[i] })) };
}
const review: SurveyReview = {
  aLandmark: 'TEST A tape', bLandmark: 'TEST B tape', cLandmark: 'TEST C tape',
  baselineMeters: 2, checkpointX: 2, checkpointZ: 2, reviewer: 'Test reviewer',
  notes: 'SYNTHETIC fixture only; no real floor survey or physical review.', walkedAndClear: true,
};
function adapter() {
  const a=new PoseSessionAdapter();
  a.setSupport({secureContext:true,webXrAvailable:true,arSupported:true}); a.beginRequest(0);
  a.onSessionStart({sessionId:'test-session',blendMode:'alpha-blend',nowMs:0}); a.onReferenceSpaceResolved('local-floor');
  return a;
}
function pose(a: PoseSessionAdapter, x:number,z:number,t:number,emulated=false) {
  a.onTrackedFrame({viewerPose:{position:{x,y:1.7,z},orientation:{x:0,y:0,z:0,w:1},emulatedPosition:emulated},controllers:[]},t);
  return a.getSnapshot();
}

describe('survey capture and reference frame integrity',()=>{
  it('captures head projection in metres and derives A/B axes independent of C',()=>{
    const a=adapter(), s=new FloorSurvey();
    s.capture(pose(a,10,20,10),10);
    s.observe(pose(a,10,19,20),20); s.capture(pose(a,10,18,30),30);
    s.observe(pose(a,11,18,40),40); s.capture(pose(a,12,18,50),50);
    expect(toMap(s.draft.points[1],s.draft.points)).toEqual({x:2,z:0});
    expect(toMap(s.draft.points[2],s.draft.points)).toEqual({x:2,z:2});
    expect(s.draft.links).toHaveLength(2);
    s.draft.points[2].x=50;
    expect(toMap(s.draft.points[1],s.draft.points)).toEqual({x:2,z:0});
  });
  it.each(['local','viewer'] as const)('rejects %s reference spaces',ref=>{
    const a=adapter(); a.onReferenceSpaceResolved(ref);
    expect(()=>new FloorSurvey().capture(pose(a,0,0,10),10)).toThrow('local-floor');
  });
  it('rejects emulated, stale, non-finite and missing poses',()=>{
    const a=adapter(),s=new FloorSurvey();
    expect(()=>s.capture(pose(a,0,0,10,true),10)).toThrow();
    expect(()=>s.capture(pose(a,0,0,10),300)).toThrow();
    expect(()=>s.capture(pose(a,Infinity,0,10),10)).toThrow();
    a.onTrackedFrame({viewerPose:null,controllers:[]},10);
    expect(()=>s.capture(a.getSnapshot(),10)).toThrow();
  });
  it('rejects short A/B and duplicate points',()=>{
    const a=adapter(),s=new FloorSurvey(); s.capture(pose(a,0,0,10),10);
    expect(()=>s.capture(pose(a,0.5,0,20),20)).toThrow('щонайменше');
    s.capture(pose(a,2,0,30),30);
    expect(()=>s.capture(pose(a,2,0.1,40),40)).toThrow();
  });
  it('does not shortcut a walked corner',()=>{
    const a=adapter(),s=new FloorSurvey(); s.capture(pose(a,0,0,10),10);
    s.observe(pose(a,0,2,20),20);
    expect(()=>s.capture(pose(a,2,2,30),30)).toThrow('Шлях непрямий');
    expect(s.draft.links).toHaveLength(0);
  });
  it('requires returning to a recorded node after tracking gaps',()=>{
    const a=adapter(),s=new FloorSurvey(); s.capture(pose(a,0,0,10),10);
    s.observe(pose(a,1,0,1000),1000);
    expect(()=>s.capture(pose(a,2,0,1010),1010)).toThrow('переривався');
    s.returnToNode(pose(a,0,0,1020),1020);
    s.capture(pose(a,2,0,1030),1030);
    expect(s.draft.links).toHaveLength(1);
  });
  it('branches from a nearby recorded node without inventing a return edge',()=>{
    const a=adapter(),s=new FloorSurvey(); s.capture(pose(a,0,0,10),10); s.capture(pose(a,2,0,20),20);
    expect(()=>s.returnToNode(pose(a,1,1,30),30)).toThrow('0,30');
    s.returnToNode(pose(a,0,0,40),40); s.capture(pose(a,0,2,50),50);
    expect(s.draft.links).toEqual([{from:'node-1',to:'node-2'},{from:'node-1',to:'node-3'}]);
  });
  it('undoes a capture and requires returning to the retained node',()=>{
    const a=adapter(),s=new FloorSurvey(); s.capture(pose(a,0,0,10),10); s.capture(pose(a,2,0,20),20);
    s.undo(); expect(s.draft.points).toHaveLength(1); expect(s.draft.links).toHaveLength(0);
    expect(()=>s.capture(pose(a,2,0,30),30)).toThrow('переривався');
  });
  it('invalidates a reset and seals normal exit without mixing re-entry frames',()=>{
    const a=adapter(),s=new FloorSurvey(); s.capture(pose(a,0,0,10),10);
    a.onReferenceReset(20); s.observe(a.getSnapshot(),20);
    expect(s.draft.invalidated).toBe(true); expect(s.draft.sealed).toBe(true);
    const b=adapter(),t=new FloorSurvey(); t.capture(pose(b,0,0,10),10);
    b.onSessionEnd('user'); t.observe(b.getSnapshot(),20);
    expect(t.draft.sealed).toBe(true); expect(t.draft.invalidated).toBe(false);
    b.onSessionStart({sessionId:'new-session',blendMode:'alpha-blend',nowMs:30}); b.onReferenceSpaceResolved('local-floor');
    expect(()=>t.capture(pose(b,0,0,40),40)).toThrow('завершено');
  });
});

describe('review and canonical map export',()=>{
  it('exports a valid graph and shared stable POI aliases only after review',()=>{
    const report=surveyReport(draft(),review);
    expect(report.issues).toEqual([]); expect(report.status).toBe('reviewed');
    expect(validateMap(report.map).valid).toBe(true);
    expect(report.map?.destinations.map(d=>d.id)).toEqual(['gate-a1','pharmacy','restroom']);
    expect(report.map?.destinations[0].aliases).toContain('my gate');
    expect(report.map?.sources.map(s=>s.synthetic)).toEqual([false,true]);
    expect(report.map?.edges[0].lengthMeters).toBe(2);
  });
  it.each([
    {baselineMeters:3}, {checkpointX:3}, {checkpointZ:NaN}, {baselineMeters:Infinity},
    {aLandmark:''}, {reviewer:''}, {notes:''}, {walkedAndClear:false},
  ])('keeps incomplete or failed review as raw draft %j',change=>{
    const report=surveyReport(draft(),{...review,...change});
    expect(report.status).toBe('draft'); expect(report.map).toBeNull();
  });
  it('does not publish active or reset surveys',()=>{
    const active=draft(); active.sealed=false; expect(surveyReport(active,review).map).toBeNull();
    const reset=draft(); reset.invalidated=true; expect(surveyReport(reset,review).map).toBeNull();
  });
  it('rejects missing C or a collinear checkpoint',()=>{
    const d=draft(); d.points[2].role='corridor'; expect(surveyIssues(d).join()).toContain('незалежний C');
    d.points[2].role='c'; d.points[2].z=0; expect(surveyIssues(d).join()).toContain('незалежний C');
  });
  it.each(['duplicate','dangling edge','dangling POI','non-finite','zero-length','disconnected'] as const)('rejects invalid geometry: %s',kind=>{
    const d=draft();
    if(kind==='duplicate') d.points[1].id=d.points[0].id;
    if(kind==='dangling edge') d.links[0].from='missing';
    if(kind==='dangling POI') d.links=d.links.filter(e=>e.to!=='node-6');
    if(kind==='non-finite') d.points[4].x=Infinity;
    if(kind==='zero-length') {d.points[4].x=d.points[3].x; d.points[4].z=d.points[3].z;}
    if(kind==='disconnected') d.links.splice(2,1);
    expect(surveyReport(d,review).map).toBeNull();
  });
  it('escapes sketch labels and includes metric distances and local axes',()=>{
    const d=draft(); d.id='<script>bad</script>';
    const svg=surveySketch(d);
    expect(svg).not.toContain('<script>'); expect(svg).toContain('&lt;script&gt;');
    expect(svg).toContain('2.00 m'); expect(svg).toContain('+X'); expect(svg).toContain('+Z');
  });
});
