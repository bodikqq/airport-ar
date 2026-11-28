import { ROLE_LABELS, toMap, type SurveyDraft } from './survey.js';

function escape(value: string): string {
  return value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
}

/** A survey sketch shows measured centerlines, never inferred walls. */
export function surveySketch(draft: SurveyDraft): string {
  if (draft.points.length < 2) return '';
  const nodes = draft.points.map(p => ({ ...p, ...toMap(p,draft.points) }));
  const minX = Math.min(0,...nodes.map(p=>p.x)), minZ = Math.min(0,...nodes.map(p=>p.z));
  const span = Math.max(3, ...nodes.map(p=>p.x-minX), ...nodes.map(p=>p.z-minZ));
  const scale = 540/span;
  const sx = (x:number) => 65+(x-minX)*scale;
  const sy = (z:number) => 115+(z-minZ)*scale;
  const lines = draft.links.map(e => {
    const a=nodes.find(n=>n.id===e.from), b=nodes.find(n=>n.id===e.to);
    if (!a || !b) return '';
    return `<line x1="${sx(a.x)}" y1="${sy(a.z)}" x2="${sx(b.x)}" y2="${sy(b.z)}" stroke="#2ab89c" stroke-width="4"/><text x="${(sx(a.x)+sx(b.x))/2+8}" y="${(sy(a.z)+sy(b.z))/2-8}" font-size="13">${Math.hypot(a.x-b.x,a.z-b.z).toFixed(2)} m</text>`;
  }).join('');
  const labels = nodes.map(p => `<circle cx="${sx(p.x)}" cy="${sy(p.z)}" r="7" fill="${p.role==='c'?'#df8500':'#057c93'}"/><text x="${sx(p.x)+10}" y="${sy(p.z)+20}" font-size="12">${escape(p.id+' · '+ROLE_LABELS[p.role])}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 820" role="img" aria-label="План зйомки в метрах"><rect width="800" height="820" fill="#f2f8fb"/><g font-family="sans-serif" fill="#143440"><text x="30" y="32" font-size="20">AeroLens · ${escape(draft.id)}</text><text x="30" y="56" font-size="13">Лише записані проходи · стіни не скануються · POI вигадані</text><text x="30" y="78" font-size="13">A=(0,0) · +X уздовж A→B · +Z вниз · Y вгору · метри</text>${lines}${labels}<path d="M40 740h75m-8-5 8 5-8 5M40 740v45m-5-8 5 8 5-8" stroke="#143440" fill="none"/><text x="120" y="746" font-size="14">+X</text><text x="28" y="807" font-size="14">+Z</text><path d="M350 760h${scale}" stroke="#143440" stroke-width="3"/><text x="350" y="785" font-size="14">1 m</text></g></svg>`;
}
