import { validateMap, type NavigationMap, type MetricCoordinate } from '../../../shared/src/index.js';
import fixture from '../../../shared/fixtures/v1/demo-map.json';
import { evaluatePoseValidity, type PoseSessionSnapshot } from '../xr/session-state.js';

const fixtureResult = validateMap(fixture);
if (!fixtureResult.valid || !fixtureResult.value) throw new Error('Invalid shared demo map fixture');
const demoMap = fixtureResult.value;

export const SURVEY_TOLERANCE = 0.25;
export const ROLES = ['corridor', 'gate-a1', 'pharmacy', 'restroom', 'help-desk'] as const;
export type SurveyRole = 'a' | 'b' | 'c' | typeof ROLES[number];
export const ROLE_LABELS: Record<SurveyRole, string> = {
  a: 'A · початок координат', b: 'B · напрямок +X (≥1 м)',
  c: 'C · незалежна точка після повороту', corridor: 'Поворот / перехрестя',
  'gate-a1': 'Вигаданий Gate A1', pharmacy: 'Вигадана Pharmacy',
  restroom: 'Вигаданий Restroom', 'help-desk': 'Вигаданий Help Desk',
};
export interface SurveyPoint extends MetricCoordinate {
  id: string;
  role: SurveyRole;
  capturedAt: string;
}
export interface SurveyLink { from: string; to: string }
export interface SurveyDraft {
  version: 1;
  id: string;
  createdAt: string;
  sessionId: string | null;
  points: SurveyPoint[];
  links: SurveyLink[];
  currentId: string | null;
  sealed: boolean;
  invalidated: boolean;
}
export interface SurveyReview {
  aLandmark: string;
  bLandmark: string;
  cLandmark: string;
  baselineMeters: number;
  checkpointX: number;
  checkpointZ: number;
  reviewer: string;
  notes: string;
  walkedAndClear: boolean;
}

export function newDraft(): SurveyDraft {
  const now = new Date();
  const suffix=[...crypto.getRandomValues(new Uint32Array(2))].map(value=>value.toString(16).padStart(8,'0')).join('');
  return { version: 1, id: `survey-${now.getTime()}-${suffix}`, createdAt: now.toISOString(),
    sessionId: null, points: [], links: [], currentId: null, sealed: false, invalidated: false };
}
const distance = (a: MetricCoordinate, b: MetricCoordinate) => Math.hypot(a.x - b.x, a.z - b.z);

/** A is the origin, A→B defines +X; C never participates in this transform. */
export function toMap(point: MetricCoordinate, points: SurveyPoint[]): MetricCoordinate {
  const a = points.find(p => p.role === 'a');
  const b = points.find(p => p.role === 'b');
  if (!a || !b || distance(a, b) < 1) throw new Error('Потрібні A та B, розділені ≥1 м.');
  const length = distance(a, b);
  const ux = (b.x - a.x) / length, uz = (b.z - a.z) / length;
  const dx = point.x - a.x, dz = point.z - a.z;
  return { x: dx * ux + dz * uz, z: -dx * uz + dz * ux };
}

function segmentDistance(p: MetricCoordinate, a: MetricCoordinate, b: MetricCoordinate): number {
  const squared = distance(a, b) ** 2;
  if (squared === 0) return distance(p, a);
  const t = Math.max(0, Math.min(1, ((p.x-a.x)*(b.x-a.x)+(p.z-a.z)*(b.z-a.z))/squared));
  return distance(p, { x: a.x+t*(b.x-a.x), z: a.z+t*(b.z-a.z) });
}

export class FloorSurvey {
  draft: SurveyDraft;
  roleIndex = 0;
  message = 'Станьте над фізичною міткою A. Правий trigger — запис.';
  revision = 0;
  private trace: MetricCoordinate[] = [];
  private interrupted = false;
  private lastFrameAt: number | null = null;
  private history: SurveyDraft[] = [];

  constructor(draft = newDraft()) { this.draft = draft; }
  get role(): SurveyRole {
    for (const role of ['a', 'b', 'c'] as const) {
      if (!this.draft.points.some(p => p.role === role)) return role;
    }
    return ROLES[this.roleIndex];
  }
  cycleRole(): void {
    if (this.draft.points.length < 3) return;
    this.roleIndex = (this.roleIndex + 1) % ROLES.length;
    this.message = ROLE_LABELS[this.role];
  }
  observe(snapshot: PoseSessionSnapshot, nowMs: number): void {
    if (this.draft.points.length && !this.draft.sealed) {
      if (snapshot.referenceResetAtMs != null) {
        this.seal(true);
        this.message = 'Reference reset: почніть нову зйомку. Кадри більше не сумісні.';
      } else if (snapshot.phase === 'ended' || (snapshot.sessionId && snapshot.sessionId !== this.draft.sessionId)) {
        this.seal();
      }
    }
    if (!this.draft.points.length || this.draft.sealed) return;
    if (!this.usable(snapshot, nowMs)) {
      this.interrupted = true;
      return;
    }
    if (this.lastFrameAt != null && nowMs - this.lastFrameAt > 500) this.interrupted = true;
    this.lastFrameAt = nowMs;
    const p = snapshot.headPose!.position;
    const previous = this.trace.at(-1);
    if (this.trace.length <= 4000 && (!previous || distance(p, previous) > 0.05)) this.trace.push({ x: p.x, z: p.z });
    if (this.trace.length > 4000) this.interrupted = true;
  }
  private usable(snapshot: PoseSessionSnapshot, nowMs: number): boolean {
    const p = snapshot.headPose;
    return evaluatePoseValidity(snapshot).canCalibrateRoute && p != null &&
      !p.emulatedPosition && [p.position.x, p.position.y, p.position.z].every(Number.isFinite) &&
      snapshot.lastPoseAtMs != null && nowMs - snapshot.lastPoseAtMs <= 250 &&
      nowMs >= snapshot.lastPoseAtMs;
  }
  private requirePose(snapshot: PoseSessionSnapshot, nowMs: number): MetricCoordinate {
    if (this.draft.sealed) throw new Error('Зйомку завершено. Для нового AR-сеансу почніть нову зйомку.');
    if (!this.usable(snapshot, nowMs) || !snapshot.sessionId) throw new Error('Потрібен свіжий local-floor tracking без емуляції.');
    if (this.draft.sessionId && this.draft.sessionId !== snapshot.sessionId) throw new Error('Інший XR-сеанс: почніть нову зйомку.');
    return { x: snapshot.headPose!.position.x, z: snapshot.headPose!.position.z };
  }
  private remember(): void { this.history.push(structuredClone(this.draft)); }
  private changed(): void { this.revision++; }
  private restartTrace(p: MetricCoordinate, nowMs: number): void {
    this.trace = [{ ...p }]; this.interrupted = false; this.lastFrameAt = nowMs;
  }
  capture(snapshot: PoseSessionSnapshot, nowMs: number): void {
    const p = this.requirePose(snapshot, nowMs);
    const role = this.role;
    if (role === 'b' && distance(p, this.draft.points[0]) < 1) throw new Error('Відійдіть від A щонайменше на 1 м для B.');
    if (role === 'c' && Math.abs(toMap(p, this.draft.points).z) < SURVEY_TOLERANCE) throw new Error('C має бути осторонь осі A–B: позначте поворот і відійдіть убік.');
    if (this.draft.points.some(n => distance(p, n) < 0.3)) throw new Error('Точка вже поруч. Лівий trigger — повернутися до наявного вузла.');
    if (this.draft.points.some(n => n.role === role) && role !== 'corridor') throw new Error('Цей POI вже позначено. Правий grip — інший тип.');
    const current = this.draft.points.find(n => n.id === this.draft.currentId);
    if (current) {
      if (this.interrupted) throw new Error('Трекінг переривався. Поверніться до вузла; лівий trigger, потім пройдіть сегмент знову.');
      const path = [current, ...this.trace, p];
      const walked = path.slice(1).reduce((sum, q, i) => sum + distance(q, path[i]), 0);
      if (path.some(q => segmentDistance(q, current, p) > 0.3) || walked > distance(current, p)*1.2 + 0.3) {
        throw new Error('Шлях непрямий: поверніться до вузла (лівий trigger) і позначайте кожен поворот окремо.');
      }
    }
    this.remember();
    const point: SurveyPoint = { ...p, id: `node-${this.draft.points.length+1}`, role, capturedAt: new Date().toISOString() };
    this.draft.points.push(point);
    if (current) this.draft.links.push({ from: current.id, to: point.id });
    this.draft.currentId = point.id;
    this.draft.sessionId = snapshot.sessionId;
    this.restartTrace(p, nowMs);
    this.message = `Записано ${ROLE_LABELS[role]}. Далі: ${ROLE_LABELS[this.role]}`;
    this.changed();
  }
  /** Moving the graph cursor never invents an edge across the room. */
  returnToNode(snapshot: PoseSessionSnapshot, nowMs: number): void {
    const p = this.requirePose(snapshot, nowMs);
    const nearest = [...this.draft.points].sort((a,b) => distance(a,p)-distance(b,p))[0];
    if (!nearest || distance(nearest,p) > 0.3) throw new Error('Станьте в межах 0,30 м від записаного вузла.');
    this.remember();
    this.draft.currentId = nearest.id;
    this.restartTrace(nearest, nowMs);
    this.message = `Продовжуємо від ${nearest.id} · ${ROLE_LABELS[nearest.role]}`;
    this.changed();
  }
  undo(): void {
    if (this.draft.sealed) throw new Error('Зйомку вже завершено.');
    const previous = this.history.pop();
    if (!previous) return;
    this.draft = previous;
    this.interrupted = this.draft.points.length > 0;
    this.message = 'Скасовано. Поверніться до останнього вузла та натисніть лівий trigger.';
    this.changed();
  }
  seal(invalidated = false): void {
    if (this.draft.sealed && !invalidated) return;
    this.draft.sealed = true; this.draft.invalidated ||= invalidated; this.changed();
    this.message = invalidated ? 'Система координат змінилася: почніть нову зйомку.' : 'Зйомку завершено. Перевірте план і експортуйте JSON на сторінці браузера.';
  }
}

export function buildMap(draft: SurveyDraft): NavigationMap {
  const transformed = draft.points.map(p => ({ ...p, ...toMap(p, draft.points) }));
  const byId = new Map(transformed.map(p => [p.id,p]));
  return {
    schemaVersion: '1.0.0', floorId: draft.id, name: 'Measured floor · fictional airport POIs', units: 'meters',
    coordinateSystem: { handedness: 'right', upAxis: 'y', xAxis: 'east/right', zAxis: 'south/back' },
    geometryStatus: 'measured',
    nodes: transformed.map(p => ({ id: p.id, x: p.x, z: p.z,
      kind: p.role === 'a' ? 'entrance' : p.role === 'corridor' ? 'junction' : ['b','c'].includes(p.role) ? 'corridor' : 'service',
      name: ROLE_LABELS[p.role] })),
    edges: draft.links.map((link,i) => {
      const a = byId.get(link.from), b = byId.get(link.to);
      return { id: `edge-${i+1}`, ...link, bidirectional: true, lengthMeters: a && b ? distance(a,b) : 0 };
    }),
    destinations: demoMap.destinations.filter(d => transformed.some(p => p.role === d.id)).map(d => ({
      ...d, name: `Fictional ${d.name}`, nodeId: transformed.find(p => p.role === d.id)!.id,
    })),
    sources: [
      { id: 'src-quest-survey', type: 'computed', synthetic: false, label: 'Quest local-floor head projection; physical review required',
        retrievedAt: draft.createdAt, updatedAt: draft.points.at(-1)?.capturedAt ?? draft.createdAt,
        notes: 'Metres derived from WebXR, not a building scan. A→B is local +X, not compass east. Review evidence is in the companion survey report.' },
      { ...demoMap.sources[0], id: 'src-fictional-labels', label: 'Fictional airport names and aliases only', notes: 'Only POI names/aliases are synthetic. Geometry comes from the physical Quest survey.' },
    ],
  };
}

export function surveyIssues(draft: SurveyDraft, review?: SurveyReview): string[] {
  const issues: string[] = [];
  if (draft.invalidated) issues.push('Reference reset: ця зйомка недійсна.');
  if (!draft.sealed) issues.push('Завершіть AR-сеанс перед перевіркою.');
  let map: NavigationMap;
  try { map = buildMap(draft); } catch (error) { return [...issues, String(error)]; }
  issues.push(...validateMap(map).issues.map(i => `${i.code}: ${i.message}`));
  const c = draft.points.find(p => p.role === 'c');
  if (!c || Math.abs(toMap(c,draft.points).z) < SURVEY_TOLERANCE) issues.push('Потрібен незалежний C осторонь осі A–B.');
  // A directed reachability check is stricter than v1 weak connectivity.
  const reached = new Set([map.nodes[0]?.id]);
  for (let i=0; i<map.nodes.length; i++) {
    for (const e of map.edges.filter(e => !e.closed)) {
      if (reached.has(e.from)) reached.add(e.to);
      if (e.bidirectional && reached.has(e.to)) reached.add(e.from);
    }
  }
  if (map.destinations.some(d => !reached.has(d.nodeId))) issues.push('Не всі POI досяжні від A.');
  const turn = map.edges.some(first => map.edges.some(second => {
    if (first === second) return false;
    const common = [first.from,first.to].find(id => id === second.from || id === second.to);
    if (!common) return false;
    const center = map.nodes.find(n => n.id === common);
    const a = map.nodes.find(n => n.id === (first.from === common ? first.to : first.from));
    const b = map.nodes.find(n => n.id === (second.from === common ? second.to : second.from));
    if (!center || !a || !b) return false;
    return Math.abs((a.x-center.x)*(b.z-center.z)-(a.z-center.z)*(b.x-center.x)) > 0.1;
  }));
  if (!turn) issues.push('Потрібен маршрут з поворотом.');
  if (review) {
    if (![review.aLandmark, review.bLandmark, review.cLandmark, review.reviewer, review.notes].every(s => s.trim().length >= 2)) issues.push('Опишіть фізичні A/B/C, перевіряльника та межі/заборонені ділянки.');
    if (!review.walkedAndClear) issues.push('Потрібен огляд кожного ребра: прямий, пройдений, без стін/перешкод.');
    const b = map.nodes.find(n => draft.points.find(p => p.id === n.id)?.role === 'b');
    if (!Number.isFinite(review.baselineMeters) || review.baselineMeters < 1 || !b || Math.abs(b.x-review.baselineMeters)>SURVEY_TOLERANCE) issues.push('Незалежний вимір A–B має збігатися в межах 0,25 м.');
    if (!Number.isFinite(review.checkpointX) || !Number.isFinite(review.checkpointZ) || !c || distance(toMap(c,draft.points), {x:review.checkpointX,z:review.checkpointZ})>SURVEY_TOLERANCE) issues.push('Незалежні координати C мають збігатися в межах 0,25 м.');
  }
  return issues;
}

export function surveyReport(draft: SurveyDraft, review: SurveyReview) {
  const issues = surveyIssues(draft, review);
  return { reportVersion: '1.0.0', status: issues.length ? 'draft' : 'reviewed',
    draft, review, issues, map: issues.length ? null : buildMap(draft),
    convention: 'A=(0,0); +X=A→B; +Z perpendicular to the right-handed X/Y plane; Y up. Metres. Head projected to local-floor, not controller tip. C is independent of the A/B transform.',
    limitation: 'No wall or obstacle detection. Each straight edge requires physical review. Quest scale/drift is checked by independent A–B and C measurements; tolerance 0.25 m is a demo criterion, not a safety guarantee.' };
}
