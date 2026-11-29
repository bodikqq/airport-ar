import type { World } from '@iwsdk/core';
import { CanvasTexture, SRGBColorSpace, Sprite, SpriteMaterial, Vector3, Group, Matrix4, Mesh, MeshBasicMaterial, RingGeometry, DoubleSide, BufferGeometry, Line, LineBasicMaterial } from 'three';
import type { PoseSessionAdapter, PoseSessionSnapshot } from '../xr/session-state.js';
import { AnchorLocalizer, LOCALIZATION_LABELS, floorFrame, rigidPose, usableHead, type AnchorBinding } from '../xr/anchor-localizer.js';
import { FloorSurvey, ROLE_LABELS, surveyIssues, surveyReport, newDraft, toMap, type SurveyReview } from './survey.js';
import { type SavedRoom } from './room-storage.js';
import { emptyLibrary, loadLocations, locationName, saveLocation, selectLocation, writeLocations, type LocationLibrary, type SavedLocation } from './location-library.js';
import { surveySketch } from './sketch.js';

const REVIEW_FIELDS = ['landmark-a','landmark-b','landmark-c','baseline','checkpoint-x','checkpoint-z','reviewer','review-notes','walked-clear'];
function download(name: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a'); a.href=url; a.download=name; a.click();
  setTimeout(()=>URL.revokeObjectURL(url),10000);
}

export class SurveyView {
  survey: FloorSurvey;
  readonly localization: AnchorLocalizer;
  private room: SavedRoom | null = null;
  private library: LocationLibrary = emptyLibrary(location.origin);
  private currentName = 'Локація 1';
  private loadError: string | null = null;
  private restoringSaved = false;
  private restoreFailed = false;
  private saveFailed = false;
  private captureFrame: 'anchor' | 'session' = 'session';
  private floorY = 0;
  private creatingAnchor = false;
  private continueWithoutAnchor = false;
  private manualOnNextSession = false;
  private activeSession: XRSession | null = null;
  private world: World | null = null;
  private snapshot: PoseSessionSnapshot;
  private buttons = new Map<string, boolean>();
  private group = new Group();
  private texture: CanvasTexture;
  private panel: Sprite;
  private context: CanvasRenderingContext2D;
  private lastDraw = -Infinity;
  private lastRevision = -1;
  private geometryRevision = -1;
  private info = document.getElementById('survey-info')!;
  private preview = document.getElementById('survey-preview')!;
  private checks = document.getElementById('survey-checks')!;
  private saveStatus = document.getElementById('survey-save-status')!;
  private anchorStatus = document.getElementById('anchor-status')!;
  private anchorMode = document.getElementById('anchor-mode')!;
  private positionReadout = document.getElementById('anchor-position')!;
  private manualButton = document.getElementById('anchor-manual') as HTMLButtonElement;
  private newSurveyButton = document.getElementById('survey-new') as HTMLButtonElement;
  private locationSelect = document.getElementById('location-select') as HTMLSelectElement;
  private nameInput = document.getElementById('location-name') as HTMLInputElement;
  private openLocationButton = document.getElementById('location-open') as HTMLButtonElement;
  private saveLocationButton = document.getElementById('location-save') as HTMLButtonElement;
  private locationMessage = document.getElementById('location-message')!;
  private exit: () => void = () => {};
  private stopFrame: (()=>void) | null = null;

  constructor(adapter: PoseSessionAdapter) {
    this.snapshot=adapter.getSnapshot();
    try {
      this.library=loadLocations(localStorage,location.origin);
      const selected=this.library.locations.find(entry=>entry.id===this.library.selectedId);
      if(selected) {
        this.currentName=selected.name;this.room=structuredClone(selected.room);this.room.draft.sealed=true;
      }
    } catch(error) { this.loadError=String(error); }
    this.survey=new FloorSurvey(this.room?.draft);
    this.localization=new AnchorLocalizer(this.room?.binding ?? null);
    this.restoringSaved=this.room?.binding!=null;
    this.locationSelect.value=this.library.selectedId??'';
    this.captureFrame=this.room?.frame ?? 'session'; this.floorY=this.room?.floorY ?? 0;
    if(this.loadError) { this.survey.draft.sealed=true; this.survey.message=`${this.loadError} Збережені дані залишено без змін.`; }
    else if(this.restoringSaved) {
      this.localization.state='searching';
      this.localization.message='Збережений handle готовий. Увійдіть в AR для автоматичного пошуку прив’язки.';
      this.survey.message='Відкрито збережену карту. Після входу в AR прив’язка відновиться автоматично; повторна зйомка не потрібна.';
    } else if(this.room?.frame==='session') {
      this.survey.message='Збережено чернетку без persistent anchor. Автоматичне застосування старих XR-координат вимкнено; почніть нову зйомку лише явно.';
    } else if(this.survey.draft.sealed) this.survey.message='Збережену карту відкрито. Увійдіть в AR для автоматичної прив’язки.';
    const canvas = document.createElement('canvas'); canvas.width=1536; canvas.height=900;
    this.context=canvas.getContext('2d')!;
    this.texture=new CanvasTexture(canvas); this.texture.colorSpace=SRGBColorSpace;
    this.panel=new Sprite(new SpriteMaterial({map:this.texture,depthTest:false,depthWrite:false,toneMapped:false}));
    this.panel.scale.set(1.15,0.674,1); this.panel.renderOrder=50;
    for(const id of REVIEW_FIELDS) {
      const input=document.getElementById(id) as HTMLInputElement;
      const value=this.room?.reviewFields[id];
      if(id==='walked-clear') input.checked=value===true;
      else if(typeof value==='string') input.value=value;
    }
    document.getElementById('survey-review')!.addEventListener('input',()=>{this.persist();this.renderWeb();});
    document.getElementById('survey-export')!.addEventListener('click',()=>{
      const report={...surveyReport(this.survey.draft,this.review()),
        spatialBinding:this.captureFrame==='anchor'?this.localization.binding:null,
        surveyCoordinateFrame:this.captureFrame, anchorFloorY:this.floorY,
        origin:location.origin, locationName:this.currentName};
      download(`${this.survey.draft.id}-report.json`,JSON.stringify(report,null,2),'application/json');
    });
    document.getElementById('survey-map')!.addEventListener('click',()=>{
      const report=surveyReport(this.survey.draft,this.review());
      if(report.map) download(`${this.survey.draft.id}-map.json`,JSON.stringify(report.map,null,2),'application/json');
    });
    document.getElementById('survey-svg')!.addEventListener('click',()=>download(`${this.survey.draft.id}.svg`,surveySketch(this.survey.draft),'image/svg+xml'));
    document.getElementById('anchor-manual')!.addEventListener('click',()=>{
      if(!this.manualFallbackAvailable()) {this.survey.message='Ручна A/B недоступна: у збереженій зйомці немає коректної базової лінії A–B (≥1 м).';this.renderWeb();return;}
      if(this.snapshot.phase==='active') this.localization.beginManual();
      else {this.manualOnNextSession=true;this.localization.message='Після входу в AR запишіть фізичні A та B правим trigger.';}
      this.renderStatus();
    });
    document.getElementById('survey-new')!.addEventListener('click',()=>{
      if(this.snapshot.phase==='active') {this.survey.message='Спочатку завершіть AR.';this.renderWeb();return;}
      try {
        const name=locationName(this.nameInput.value);
        if(this.loadError) {
          if(!window.confirm('Список локацій не читається. Створити новий список замість пошкодженого?')) return;
          const empty=emptyLibrary(location.origin);writeLocations(localStorage,empty);this.library=empty;
        } else this.library=loadLocations(localStorage,location.origin);
        if(this.library.locations.some(entry=>entry.name.toLocaleLowerCase('uk')===name.toLocaleLowerCase('uk'))) throw new Error('Локація з такою назвою вже існує. Введіть іншу назву.');
        this.localization.end();this.localization.binding=null;this.room=null;this.currentName=name;
        this.loadError=null;this.restoringSaved=false;this.restoreFailed=false;this.saveFailed=false;
        this.survey=new FloorSurvey(newDraft());this.captureFrame='session';this.floorY=0;
        this.creatingAnchor=false;this.continueWithoutAnchor=false;this.manualOnNextSession=false;
        for(const id of REVIEW_FIELDS) {const input=document.getElementById(id) as HTMLInputElement;input.value='';input.checked=false;}
        this.buttons.clear();this.geometryRevision=-1;this.lastRevision=-1;this.group.visible=false;
        this.nameInput.value='';
        this.saveStatus.textContent='Локація збережеться після запису першої точки. Завершіть зйомку кліком правого стіка.';
        this.locationMessage.textContent=`Нова локація «${name}». Натисніть «Увійти в AR» та запишіть точки. Попередні локації збережено.`;
        this.renderWeb();
      } catch(error) {this.locationMessage.textContent=error instanceof Error?error.message:String(error);}
    });
    this.openLocationButton.addEventListener('click',()=>{
      if(this.snapshot.phase==='active') return;
      try {
        const library=selectLocation(localStorage,location.origin,this.locationSelect.value);
        const selected=library.locations.find(entry=>entry.id===library.selectedId)!;
        this.library=library;this.activateLocation(selected);
        this.locationMessage.textContent=`Обрано «${selected.name}». Увійдіть в AR — прив’язка відновиться автоматично.`;
      } catch(error) {this.locationMessage.textContent=error instanceof Error?error.message:String(error);}
    });
    this.saveLocationButton.addEventListener('click',()=>{
      if(!this.survey.draft.points.length || this.creatingAnchor) return;
      this.survey.seal();this.persist();this.renderWeb();
      if(!this.saveFailed) {
        this.locationMessage.textContent=`Локацію «${this.currentName}» збережено. Її можна обрати наступного запуску.`;
        if(this.snapshot.phase==='active') this.exit();
      }
    });
    this.renderWeb();
  }

  private activateLocation(entry: SavedLocation):void {
    this.localization.end();this.room=structuredClone(entry.room);this.room.draft.sealed=true;
    this.currentName=entry.name;this.survey=new FloorSurvey(this.room.draft);
    this.localization.binding=this.room.binding;this.captureFrame=this.room.frame;this.floorY=this.room.floorY;
    this.loadError=null;this.saveFailed=false;this.restoringSaved=this.room.binding!==null;this.restoreFailed=false;
    this.creatingAnchor=false;this.continueWithoutAnchor=false;this.manualOnNextSession=false;this.activeSession=null;
    this.buttons.clear();this.lastRevision=-1;this.geometryRevision=-1;this.lastDraw=-Infinity;
    this.group.visible=false;this.panel.visible=false;
    if(this.restoringSaved) {
      this.localization.state='searching';this.localization.message='Увійдіть в AR для автоматичного відновлення обраної локації.';
    }
    this.survey.message=`Відкрито «${entry.name}».`;
    this.saveStatus.textContent=`«${entry.name}» збережено в цьому браузері.`;
    for(const id of REVIEW_FIELDS) {
      const input=document.getElementById(id) as HTMLInputElement;const value=this.room.reviewFields[id];
      if(id==='walked-clear') input.checked=value===true;
      else input.value=typeof value==='string'?value:'';
    }
    this.renderWeb();
  }

  attach(world: World, exit: ()=>void): void {
    this.world=world;this.exit=exit;this.group.matrixAutoUpdate=false;
    world.createTransformEntity(this.group);world.createTransformEntity(this.panel);
    this.stopFrame=world.onXRFrame(frame=>this.frame(frame));
  }
  update(snapshot: PoseSessionSnapshot): void {
    const phaseChanged=this.snapshot.phase!==snapshot.phase;
    this.snapshot=snapshot;
    if(snapshot.phase!=='active') {
      this.panel.visible=false;this.group.visible=false;this.buttons.clear();
      if(this.activeSession) {
        this.survey.observe(snapshot,performance.now());
        this.localization.end();this.activeSession=null;this.creatingAnchor=false;
        if(this.survey.draft.points.length) this.persist();
        this.renderWeb();
      }
    }
    if(phaseChanged) this.renderLocations();
  }
  private reviewFields():Record<string,string|boolean> {
    return Object.fromEntries(REVIEW_FIELDS.map(id=>{
      const input=document.getElementById(id) as HTMLInputElement;
      return [id,id==='walked-clear'?input.checked:input.value];
    }));
  }
  private relativeFrame():Matrix4 {
    const a=this.survey.draft.points.find(p=>p.role==='a');
    const b=this.survey.draft.points.find(p=>p.role==='b');
    return a?floorFrame(a,b,this.captureFrame==='anchor'?this.floorY:0):new Matrix4();
  }
  private persist():void {
    this.lastRevision=this.survey.revision;
    if(!this.survey.draft.points.length) return;
    const binding=this.captureFrame==='anchor'&&this.localization.binding
      ? {...this.localization.binding,anchorFromMap:rigidPose(this.relativeFrame())} : null;
    const record:SavedRoom={version:2,origin:location.origin,draft:structuredClone(this.survey.draft),
      frame:this.captureFrame,floorY:this.floorY,binding,map:surveyReport(this.survey.draft,this.review()).map,reviewFields:this.reviewFields()};
    try {
      this.library=saveLocation(localStorage,record,this.currentName);this.room=record;this.localization.binding=binding;this.saveFailed=false;
      this.locationSelect.value=record.draft.id;
      this.saveStatus.textContent=binding?`«${this.currentName}» збережено. Після повторного відкриття оберіть цю локацію та увійдіть в AR.`:'Збережено чернетку без persistent anchor. Наступного сеансу потрібна ручна A/B.';
    } catch(error) {this.saveFailed=true;this.saveStatus.textContent=`Збереження не вдалося: ${String(error)}. Стару карту не застосовано для навігації. Експортуйте звіт перед закриттям.`;}
  }
  private action(run:()=>void):void {
    try {run();}catch(error){
      const message=error instanceof Error?error.message:String(error);
      this.survey.message=message;
      if(this.survey.draft.sealed) this.localization.message=message;
    }
    if(this.survey.revision!==this.lastRevision) this.persist();
    this.renderWeb();this.lastDraw=-Infinity;
  }
  private surveySnapshot(now:number):PoseSessionSnapshot {
    if(this.captureFrame!=='anchor') return this.snapshot;
    const transform=this.localization.anchorTransform;
    if(!transform || this.localization.state!=='restored' || !usableHead(this.snapshot,now)) return {...this.snapshot,poseValid:false};
    const head=this.snapshot.headPose!;
    const position=new Vector3().copy(head.position).applyMatrix4(transform.invert());
    return {...this.snapshot,headPose:{...head,position:{x:position.x,y:position.y,z:position.z}}};
  }
  private capture(frame:XRFrame,reference:XRReferenceSpace|null,now:number):void {
    if(this.survey.draft.sealed) {
      if(!this.localization.manualStep) throw new Error('Для ручної A/B натисніть правий grip. Для повторної зйомки — «Нова зйомка» поза AR.');
      const b=this.survey.draft.points.find(p=>p.role==='b');
      const baseline=b?toMap(b,this.survey.draft.points).x:NaN;
      this.localization.captureManual(this.snapshot,baseline,now);return;
    }
    if(this.creatingAnchor) throw new Error('Зачекайте створення/збереження якоря. Якщо не вдалося — правий grip явно продовжить без persistence.');
    if(this.captureFrame==='anchor' && !this.localization.anchorTransform) throw new Error('Якір не відстежується: запис точки заблоковано.');
    if(!reference) throw new Error('Reference space ще недоступний.');
    this.survey.capture(this.surveySnapshot(now),now);
    if(this.survey.draft.points.length===1 && !this.continueWithoutAnchor) {
      this.creatingAnchor=true;
      const a=this.survey.draft.points[0];
      this.localization.createAt(frame,reference,floorFrame(a),(handle,worldFromAnchor)=>{
        const point=new Vector3(a.x,0,a.z).applyMatrix4(worldFromAnchor.clone().invert());
        const draft=structuredClone(this.survey.draft);
        draft.points[0]={...draft.points[0],x:point.x,z:point.z};
        const binding:AnchorBinding={version:1,origin:location.origin,floorId:draft.id,handle,
          anchorFromMap:rigidPose(floorFrame(point,undefined,point.y))};
        const record:SavedRoom={version:2,origin:location.origin,draft,frame:'anchor',floorY:point.y,binding,map:null,reviewFields:this.reviewFields()};
        // If storage fails this throws; the localizer rejects/disposes the new
        // anchor without installing it or changing the session-space draft.
        try { this.library=saveLocation(localStorage,record,this.currentName); }
        catch(error) {
          this.saveFailed=true;
          this.saveStatus.textContent=`Не вдалося атомарно зберегти якір: ${String(error)}. Новий handle буде відкинуто.`;
          throw error;
        }
        this.saveFailed=false;
        this.room=record;this.floorY=point.y;this.captureFrame='anchor';
        this.survey=new FloorSurvey(draft);this.localization.binding=binding;
        this.creatingAnchor=false;this.geometryRevision=-1;this.lastRevision=-1;
        this.survey.message='Persistent handle збережено. Продовжуйте до B.';
      });
    }
  }
  private frame(frame:XRFrame):void {
    if(this.snapshot.phase!=='active' || !this.world) return;
    const now=performance.now();
    if(this.activeSession!==frame.session) {
      this.activeSession=frame.session;
      this.restoreFailed=false;
      const simulate=(document.getElementById('anchor-fail') as HTMLInputElement).checked;
      this.localization.begin(frame.session,simulate);
      if(this.manualOnNextSession) {this.localization.beginManual();this.manualOnNextSession=false;}
    }
    const reference=this.world.xrReferenceSpace ?? this.world.renderer.xr.getReferenceSpace();
    this.localization.update(frame,reference,this.snapshot,now);
    if(this.restoringSaved) {
      if(this.localization.state==='restored') this.restoreFailed=false;
      else if(this.localization.state==='manual-required') this.restoreFailed=true;
    }
    if(!this.creatingAnchor || this.snapshot.referenceResetAtMs!==null) this.survey.observe(this.surveySnapshot(now),now);
    if(this.survey.revision!==this.lastRevision && this.survey.draft.points.length) {this.persist();this.renderWeb();}
    const currentKeys=new Set<string>();
    for(const source of Array.from(frame.session.inputSources)) {
      if(!source.gamepad || source.gamepad.mapping!=='xr-standard' || source.targetRayMode!=='tracked-pointer') continue;
      source.gamepad.buttons.forEach((button,index)=>{
        const key=`${source.handedness}-${index}`;currentKeys.add(key);
        const was=this.buttons.get(key);this.buttons.set(key,button.pressed);
        if(!button.pressed || was!==false) return;
        if(source.handedness==='right'&&index===0) this.action(()=>this.capture(frame,reference,now));
        if(source.handedness==='left'&&index===0&&!this.survey.draft.sealed) this.action(()=>this.survey.returnToNode(this.surveySnapshot(now),now));
        if(source.handedness==='right'&&index===1) this.action(()=>{
          if(this.survey.draft.sealed) {
            if(!this.manualFallbackAvailable()) throw new Error('Ручна A/B недоступна: у збереженій зйомці немає коректної базової лінії A–B (≥1 м).');
            this.localization.beginManual();
          }
          else if(this.creatingAnchor&&this.localization.state==='manual-required') {
            this.localization.continueWithoutPersistence();this.creatingAnchor=false;this.continueWithoutAnchor=true;
            this.survey=new FloorSurvey(this.survey.draft);
            this.survey.message='Явно обрано зйомку без persistence. Наступного запуску потрібна A/B.';
          }else this.survey.cycleRole();
        });
        if(source.handedness==='left'&&index===1&&!this.survey.draft.sealed) this.action(()=>{
          if(this.creatingAnchor || (this.captureFrame==='anchor'&&this.survey.draft.points.length===1)) throw new Error('Для скасування A з якорем завершіть AR і почніть нову зйомку.');
          this.survey.undo();
        });
        if(source.handedness==='right'&&index===3) {this.action(()=>this.survey.seal());this.exit();}
      });
    }
    for(const key of this.buttons.keys()) if(!currentKeys.has(key)) this.buttons.delete(key);
    this.panel.visible=true;
    let placement:Matrix4|null=null;
    if(this.survey.draft.sealed || this.captureFrame==='anchor') placement=this.localization.mapTransform;
    else if(!this.creatingAnchor) placement=this.relativeFrame();
    this.group.visible=placement!==null&&!this.survey.draft.invalidated&&usableHead(this.snapshot,now);
    if(placement) {this.group.matrix.copy(placement);this.group.matrixWorldNeedsUpdate=true;}
    const head=this.snapshot.headPose;
    if(head) {
      const forward=new Vector3(0,0,-1).applyQuaternion(head.orientation);forward.y=0;forward.normalize();
      this.panel.position.set(head.position.x+forward.x*1.5,head.position.y-0.50,head.position.z+forward.z*1.5);
    }
    if(this.geometryRevision!==this.survey.revision) this.rebuildGeometry();
    if(now-this.lastDraw>150) {this.draw(now);this.renderStatus(now);this.lastDraw=now;}
  }
  private rebuildGeometry():void {
    this.geometryRevision=this.survey.revision;
    for(const child of [...this.group.children]) {
      this.group.remove(child);
      if(child instanceof Mesh || child instanceof Line) {child.geometry.dispose();if(!Array.isArray(child.material)) child.material.dispose();}
    }
    const points=this.survey.draft.points;
    const a=points.find(p=>p.role==='a');
    const nodes=points.map(p=>{
      try{return {...p,...toMap(p,points)};}catch{return {...p,x:p.x-(a?.x??0),z:p.z-(a?.z??0)};}
    });
    for(const p of nodes) {
      const mesh=new Mesh(new RingGeometry(p.role==='a'?0.17:0.09,p.role==='a'?0.22:0.13,32),new MeshBasicMaterial({color:p.role==='c'?0xffc857:0x71ffcb,side:DoubleSide}));
      mesh.rotation.x=-Math.PI/2;mesh.position.set(p.x,0.015,p.z);this.group.add(mesh);
    }
    for(const link of this.survey.draft.links) {
      const start=nodes.find(p=>p.id===link.from),end=nodes.find(p=>p.id===link.to);
      if(start&&end) this.group.add(new Line(new BufferGeometry().setFromPoints([new Vector3(start.x,0.02,start.z),new Vector3(end.x,0.02,end.z)]),new LineBasicMaterial({color:0x71ffcb})));
    }
    if(nodes.length) this.group.add(new Line(new BufferGeometry().setFromPoints([new Vector3(0,0.02,0.4),new Vector3(0,0.02,0),new Vector3(0.6,0.02,0)]),new LineBasicMaterial({color:0xffc857})));
  }
  /** Consumers must call this with a fresh frame; never use a cached position. */
  navigationPosition(now=performance.now()):{x:number;z:number}|null {
    if(!this.room?.map || this.survey.draft.invalidated || this.creatingAnchor || this.saveFailed) return null;
    return this.localization.position(this.snapshot,now);
  }
  /** Diagnostic coordinates may be shown after restore, before the graph is reviewed. */
  diagnosticPosition(now=performance.now()):{x:number;z:number}|null {
    return this.localization.position(this.snapshot,now);
  }
  private draw(now:number):void {
    const c=this.context;c.clearRect(0,0,1536,900);c.fillStyle='rgba(3,18,29,0.92)';c.fillRect(0,0,1536,900);
    c.fillStyle='#71ffcb';c.font='bold 46px sans-serif';c.fillText(`AEROLENS · ${this.currentName}`,40,62,1440);
    c.font='24px sans-serif';c.fillStyle='#8faebe';c.fillText(this.modeText(),40,104);
    const badge=this.statusBadge();
    c.font='bold 42px sans-serif';c.fillStyle=this.localization.state==='restored'?'#71ffcb':'#ffd37b';
    c.fillText(badge.label,40,154);
    const readonly=this.survey.draft.sealed;
    const lines=readonly?[
      this.localization.manualStep?`Правий trigger: записати ${this.localization.manualStep.toUpperCase()}`:'Якір: автоматичне відновлення за збереженим handle',
      'Правий grip: явна ручна прив’язка A/B',
      'Клік правого стіка: завершити AR',
      'Зелене коло — A · карта видима лише за валідної прив’язки',
    ]:[
      `Далі: ${ROLE_LABELS[this.survey.role]}`,
      'Правий trigger: точка · правий grip: тип POI',
      'Лівий trigger: до вузла · лівий grip: скасувати',
      this.creatingAnchor?'Якщо створення не вдалося: правий grip — без persistence':'Клік правого стіка: завершити зйомку',
    ];
    c.font='33px sans-serif';c.fillStyle='#b8daee';lines.forEach((line,i)=>c.fillText(line,40,193+i*55));
    c.fillText(this.positionStatus(now).text,40,430,1440);
    c.fillText(`Точок: ${this.survey.draft.points.length} · ${this.snapshot.tracking} / ${this.snapshot.referenceSpace}`,40,483);
    c.fillStyle='#ffd37b';c.font='30px sans-serif';
    const message=`${badge.message} ${readonly?'':this.survey.message}`;
    let line='',y=550;
    for(const word of message.split(' ')) {
      if(c.measureText(`${line} ${word}`).width>1440) {c.fillText(line,40,y);y+=40;line='';}
      if(y>790) break;
      line+=`${word} `;
    }
    c.fillText(line,40,y);
    c.fillStyle='#8faebe';c.font='27px sans-serif';c.fillText('Той самий HTTPS origin · звичайний режим · POI вигадані',40,865);
    this.texture.needsUpdate=true;
  }
  private renderStatus(now=performance.now()):void {
    const badge=this.statusBadge();
    this.anchorStatus.textContent=`${badge.label} · ${badge.message}`;
    this.anchorMode.textContent=this.modeText();
    this.positionReadout.textContent=this.positionStatus(now).text;
  }
  private statusBadge():{label:string;message:string} {
    if(this.loadError) return {label:LOCALIZATION_LABELS['manual-required'],message:`Збережені дані не завантажено: ${this.loadError} Старий якір не використовується.`};
    if(['unsupported','insecure-context','failed'].includes(this.snapshot.phase)) {
      const reason=this.snapshot.failure?.title??'AR недоступний';
      return {label:LOCALIZATION_LABELS.searching,message:`${reason}. Збережений handle не змінено; відновлення почнеться лише в AR.`};
    }
    if(this.restoringSaved&&this.snapshot.phase!=='active'&&!this.restoreFailed&&!this.localization.manualStep) {
      return {label:LOCALIZATION_LABELS.searching,message:'Збережений handle готовий. Увійдіть в AR для автоматичного відновлення.'};
    }
    return {label:LOCALIZATION_LABELS[this.localization.state],message:this.localization.message};
  }
  private modeText():string {
    if(this.loadError) return 'Дані збереженої карти недоступні · автоматичне застосування вимкнено';
    if(this.localization.mode==='manual') return 'Ручний fallback A/B лише для цього сеансу · persistent handle не створено';
    if(this.restoringSaved) return 'Відкриття збереженої карти · автоматичне відновлення persistent handle';
    if(this.creatingAnchor) return 'Перша зйомка · створюю новий persistent anchor';
    if(this.captureFrame==='anchor') return 'Перша зйомка · persistent anchor створено цього сеансу';
    if(this.room?.frame==='session'||this.survey.draft.sealed) return 'Збережена чернетка без persistent anchor · старі XR-координати автоматично не застосовуються';
    return 'Перша зйомка · запис A створить новий persistent anchor';
  }
  private positionBlockedMessage():string {
    if(this.saveFailed) return 'Позиція недійсна · останнє збереження не вдалося, стару карту не застосовано';
    return 'Позиція недійсна. Використання для навігації заблоковано.';
  }
  private positionStatus(now:number):{text:string;navigable:boolean} {
    const navigation=this.navigationPosition(now);
    if(navigation) return {text:`Позиція для навігації: X ${navigation.x.toFixed(2)}, Z ${navigation.z.toFixed(2)} м (${this.localization.mode})`,navigable:true};
    const diagnostic=this.diagnosticPosition(now);
    if(diagnostic) {
      const reason=this.saveFailed?'останнє збереження не вдалося':
        !this.room?.map?'геометрію не перевірено':
        this.survey.draft.invalidated?'зйомка недійсна':'немає дозволеної навігаційної карти';
      return {text:`Діагностична позиція: X ${diagnostic.x.toFixed(2)}, Z ${diagnostic.z.toFixed(2)} м · навігацію заблоковано: ${reason}`,navigable:false};
    }
    return {text:this.positionBlockedMessage(),navigable:false};
  }
  private manualFallbackAvailable():boolean {
    if(!this.room||this.loadError) return false;
    const a=this.survey.draft.points.find(p=>p.role==='a');
    const b=this.survey.draft.points.find(p=>p.role==='b');
    return a!=null&&b!=null&&Number.isFinite(a.x)&&Number.isFinite(a.z)&&Number.isFinite(b.x)&&Number.isFinite(b.z)&&
      Math.hypot(b.x-a.x,b.z-a.z)>=1;
  }
  private review():SurveyReview {
    const text=(id:string)=>(document.getElementById(id) as HTMLInputElement).value;
    const number=(id:string)=>text(id).trim()===''?NaN:Number(text(id));
    return {aLandmark:text('landmark-a'),bLandmark:text('landmark-b'),cLandmark:text('landmark-c'),baselineMeters:number('baseline'),checkpointX:number('checkpoint-x'),checkpointZ:number('checkpoint-z'),reviewer:text('reviewer'),notes:text('review-notes'),walkedAndClear:(document.getElementById('walked-clear') as HTMLInputElement).checked};
  }
  private renderWeb():void {
    const d=this.survey.draft;this.info.textContent=`${d.sealed?'Збережена зйомка':'Зйомка'} · ${d.points.length} точок · ${d.links.length} ребер. ${this.survey.message}`;
    try{this.preview.innerHTML=surveySketch(d);}catch{this.preview.textContent='План з’явиться після A та B.';}
    const issues=surveyIssues(d,this.review());this.checks.replaceChildren();
    for(const issue of issues) {const li=document.createElement('li');li.textContent=issue;this.checks.append(li);}
    if(!issues.length) this.checks.textContent='Перевірки пройдено. Можна експортувати виміряну карту.';
    (document.getElementById('survey-map') as HTMLButtonElement).disabled=issues.length>0;
    (document.getElementById('survey-svg') as HTMLButtonElement).disabled=d.points.length<2;
    this.manualButton.disabled=!this.manualFallbackAvailable();
    this.renderLocations();
    this.renderStatus();
  }
  private renderLocations():void {
    const active=this.snapshot.phase==='active'||this.snapshot.phase==='requesting';
    const previous=this.locationSelect.value;
    this.locationSelect.replaceChildren();
    if(!this.library.locations.length) {
      const option=document.createElement('option');option.value='';option.textContent='Збережених локацій ще немає';this.locationSelect.append(option);
    }
    for(const entry of this.library.locations) {
      const option=document.createElement('option');option.value=entry.id;option.textContent=entry.name;this.locationSelect.append(option);
    }
    this.locationSelect.value=this.library.locations.some(entry=>entry.id===previous)?previous:this.library.selectedId??'';
    this.locationSelect.disabled=active||!this.library.locations.length;
    this.openLocationButton.disabled=active||!this.library.locations.length;
    this.newSurveyButton.disabled=active;this.nameInput.disabled=active;
    this.saveLocationButton.disabled=!this.survey.draft.points.length||this.creatingAnchor||this.loadError!==null;
    document.getElementById('location-current')!.textContent=`Поточна локація: ${this.currentName}`;
  }
  dispose():void {this.stopFrame?.();this.localization.end();this.panel.material.dispose();this.texture.dispose();}
}
