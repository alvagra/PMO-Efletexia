// ═══════════════════════════════════════════════════════════
//  PMO Dashboard — Efletexia  |  app.js  v2
// ═══════════════════════════════════════════════════════════
const JIRA_BASE = "https://efletexia.atlassian.net/browse/";
const TODAY = new Date(); TODAY.setHours(0,0,0,0);

// Épicas especiales excluidas de la bitácora principal
const SPECIAL_EPICS = {
  'PTS-327': { label: 'Soporte Requerimientos', icon: '🛠️' },
  'PTS-326': { label: 'Gestión PMO-TI',         icon: '📋' }
};
const SPECIAL_EPIC_KEYS = Object.keys(SPECIAL_EPICS);

// Data stores
let epics    = [];
let recursos = [];
let activeRecIdx = -1;


// ── SEMÁFORO PORTAFOLIO (columna Semaforización) ────────────
const WARN_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#F5B800" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';

const SEMAFORO_COLORS = { produccion:'#3B82F6', vencido:'#ef4444', replanificado:'#F5B800', enplazo:'#4ade80', sinfecha:'#6b7280' };

function getSemaforoCategoria(e) {
  if ((e.status||'').toLowerCase() === 'stand by') return 'standby';
  const statusLow = (e.status||'').toLowerCase();
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const fin = e.duedate ? new Date(e.duedate+'T12:00:00') : null;
  if (!fin) return 'sinfecha';
  if (statusLow === 'producción' || statusLow === 'produccion') return 'produccion';
  if (fin < hoy) return 'vencido';
  if (!!e.replanificacion) return 'replanificado';
  return 'enplazo';
}

function getSemaforoPortafolio(e) {
  const cat = getSemaforoCategoria(e);
  if (cat === 'standby') return WARN_ICON;
  return `<svg width="18" height="18" viewBox="0 0 18 18" style="vertical-align:middle"><circle cx="9" cy="9" r="8" fill="${SEMAFORO_COLORS[cat]}"/></svg>`;
}

// ── UTILS ──────────────────────────────────────────────────
function sbClass(s){
  if(!s) return 'backlog';
  const map={
    "backlog":"backlog","análisis":"analisis","analisis":"analisis",
    "desarrollo":"desarrollo","pruebas":"pruebas",
    "producción":"produccion","produccion":"produccion",
    "planificado":"planificado","stand by":"standby","desestimado":"desestimado",
    "tareas por hacer":"backlog",
    "en curso":"en-curso","review":"en-curso",
    "blocked":"bloqueado","bloqueado":"bloqueado","bloqued":"bloqueado",
    "finalizada":"produccion"
  };
  return map[s.toLowerCase()]||'backlog';
}
// Clasificación de 4 estados usada en las barras del Gantt (detalle de épica), para respetar la leyenda: Completado/En curso/Pendiente/Bloqueado
// Color de barra según el estado de Jira. Historias y subtareas tienen
// flujos distintos, por eso el mapeo se resuelve por separado.
function ganttNorm(s){
  return (s||'').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g,'').replace(/[.\u00B7]/g,'')
    .replace(/\s+/g,' ').trim();
}
function ganttLegendCls(s, nivel){
  const v = ganttNorm(s);
  // Bloqueado: rojo en ambos niveles
  if(v==='blocked'||v==='bloqueado'||v==='bloqued') return 'gb-bloq';

  if(nivel==='subtarea'){
    if(v==='finalizada'||v==='cerrado'||v==='closed'||v==='done') return 'gb-done';   // verde
    if(v==='en curso'||v==='in progress'||v==='review'||v==='in review'
       ||v==='en revision') return 'gb-open';                                          // amarillo
    return 'gb-pend';                                                                  // gris
  }

  // Historias (flujo EDP2): Backlog gris · Análisis/QA/UAT amarillo · Producción verde
  if(v==='produccion'||v==='production'||v==='finalizada'||v==='cerrado') return 'gb-done';
  if(v==='analisis'||v==='pruebas qa'||v==='pruebas uat'||v==='qa'||v==='uat'
     ||v==='en curso'||v==='review'||v==='en revision') return 'gb-open';
  return 'gb-pend'; // Backlog, Tareas por hacer y cualquier otro estado
}
function fmtD(iso){
  if(!iso) return null;
  const d = new Date(iso+'T12:00:00');
  if(isNaN(d.getTime())) return null;
  return d.toLocaleDateString('es-PE',{day:'2-digit',month:'short',year:'numeric'});
}
function diffD(a,b){ return Math.round((b-a)/864e5); }
function workDays(a,b){
  if(b<=a) return 0;
  let count=0;
  const d=new Date(a); d.setHours(0,0,0,0);
  const end=new Date(b); end.setHours(0,0,0,0);
  while(d<end){ const dow=d.getDay(); if(dow!==0&&dow!==6) count++; d.setDate(d.getDate()+1); }
  return count;
}
function progCell(pct){
  if(pct===null||pct===undefined) return '<span style="color:var(--text-muted)">—</span>';
  const w=Math.min(100,Math.round(pct*100)), cls=w>=100?" full":"";
  return `<div class="prog-cell"><div class="prog-bar"><div class="prog-fill${cls}" style="width:${w}%"></div></div><span class="prog-pct">${w}%</span></div>`;
}
function pill(v){ return v?`<span class="pill">${v}</span>`:'<span style="color:var(--text-muted)">—</span>'; }
function esc(s){ if(!s) return ''; return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

function extractReplanFromAdf(adf){
  // Extrae párrafos que empiezan con "Replanificación" del campo ADF
  if(!adf || typeof adf !== 'object') return null;
  const parrafos = (adf.content || []).filter(n => n.type === 'paragraph');
  for(const p of parrafos){
    const txt = p.content ? p.content.map(c => c.text||'').join('') : '';
    if(txt.toLowerCase().startsWith('replanificaci')) return txt.trim();
  }
  return null;
}

function adfToText(node){
  if(!node) return '';
  if(typeof node==='string') return node;
  const t=node.type||'', c=node.content||[];
  if(t==='text') return node.text||'';
  if(t==='hardBreak') return '\n';
  if(t==='paragraph') return c.map(adfToText).join('')+'\n';
  if(t==='bulletList'||t==='orderedList')
    return c.map((item,i)=>(t==='orderedList'?(i+1)+'. ':'• ')+adfToText(item).trim()).join('\n')+'\n';
  if(t==='listItem') return c.map(adfToText).join('');
  return c.map(adfToText).join('');
}

// ── CSV EXPORT ─────────────────────────────────────────────
function downloadCSV(rows, filename){
  const escape = v => {
    if(v===null||v===undefined) return '';
    const s = String(v);
    return s.includes(',') || s.includes('"') || s.includes('\n')
      ? '"'+s.replace(/"/g,'""')+'"'
      : s;
  };
  return;
}

function exportPortafolioCSV(){
  const data = sortedData(getFiltered());
  const hdr  = ['Clave','Código','Proyecto','Categoría','Área','Sponsor','Estado',
                 'Plan%','Real%','Desvío%','Des%','Pru%','FechaInicio','FechaFin',
                 'COND.','Conformidad','DocFuncional','Bloqueante'];
  const rows = data.map(e => [
    e.key, e.codigo, e.summary, e.categoria, e.area, e.sponsor, e.status,
    e.planPct!==null?Math.round(e.planPct*100):'',
    e.realPct!==null?Math.round(e.realPct*100):'',
    e.desvioPct!==null?Math.round(e.desvioPct*100):'',
    e.pctDesarrollo!==null?Math.round(e.pctDesarrollo*100):'',
    e.pctPruebas!==null?Math.round(e.pctPruebas*100):'',
    e.fechaInicio||'', e.duedate||'',
    e.condicion||'', e.conformidad||'', e.docFuncional||'', e.bloqueante||''
  ]);
  downloadCSV([hdr,...rows], `portafolio_${new Date().toISOString().slice(0,10)}.csv`);
}

document.getElementById('btn-export-port').addEventListener('click', exportPortafolioCSV);


// ── TABS ───────────────────────────────────────────────────
let recursosLoaded = false;

// Pestaña "Seguimiento" retirada del dashboard (se quita aquí para no depender de index.html)
(function quitarPestanaSeguimiento(){
  document.querySelector('.tabs .tab[data-tab="seguimiento"]')?.remove();
  document.getElementById('panel-seguimiento')?.remove();
  // Pestaña "Métricas" retirada: sus indicadores están en Resumen
  document.querySelector('.tabs .tab[data-tab="metricas"]')?.remove();
  document.getElementById('panel-metricas')?.remove();
})();

// Pestaña "Resumen" (se crea aquí para no depender de una versión nueva de index.html)
(function crearPestanaResumen(){
  const nav=document.querySelector('.tabs');
  if(!nav || nav.querySelector('[data-tab="resumen"]')) return;
  const tab=document.createElement('div');
  tab.className='tab'; tab.dataset.tab='resumen'; tab.dataset.permiso='tab.resumen';
  tab.style.display='none';   // se muestra solo si el usuario tiene el permiso tab.resumen
  tab.innerHTML='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 14h12"/><path d="M3 11l3-4 3 2 4-6"/></svg>Resumen';
  nav.insertBefore(tab, nav.firstChild);
  const ref=document.getElementById('panel-portafolio');
  if(ref && !document.getElementById('panel-resumen')){
    const panel=document.createElement('div');
    panel.className='tab-panel'; panel.id='panel-resumen'; panel.dataset.permiso='tab.resumen';
    panel.innerHTML='<div class="mt-wrap" id="rs-contenido"></div>';
    ref.parentNode.insertBefore(panel, ref);
  }
  // Visibilidad según el permiso "Resumen" de la configuración de usuarios
  fetch('/api/auth/me',{credentials:'same-origin'}).then(r=>r.ok?r.json():null).then(j=>{
    if(j && Array.isArray(j.permisos) && j.permisos.includes('tab.resumen')) tab.style.display='';
    else { tab.remove(); document.getElementById('panel-resumen')?.remove(); }
  }).catch(()=>{});
})();

// Pestaña "Detalle": tabla de todos los proyectos con % Plan, % Real, Responsable,
// Pendientes (Estatus de proyecto) y Próximos pasos. Se crea aquí, junto a Portafolio.
(function crearPestanaDetalle(){
  const nav=document.querySelector('.tabs');
  const tPort=nav?.querySelector('[data-tab="portafolio"]');
  if(!nav || !tPort || nav.querySelector('[data-tab="detalle"]')) return;
  const tab=document.createElement('div');
  tab.className='tab'; tab.dataset.tab='detalle';
  if(tPort.dataset.permiso) tab.dataset.permiso=tPort.dataset.permiso;   // mismo permiso que Portafolio
  tab.innerHTML='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 6h12M6 6v7.5"/></svg>Detalle';
  tPort.after(tab);
  const ref=document.getElementById('panel-portafolio');
  if(ref && !document.getElementById('panel-detalle')){
    const panel=document.createElement('div');
    panel.className='tab-panel'; panel.id='panel-detalle';
    if(ref.dataset.permiso) panel.dataset.permiso=ref.dataset.permiso;
    panel.innerHTML='<div class="mt-wrap" id="dp-contenido"></div>';
    ref.after(panel);
  }
})();

document.querySelectorAll('.tabs .tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tabs .tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    const panel = document.getElementById('panel-'+tab.dataset.tab);
    if(panel) panel.classList.add('active');
    if(tab.dataset.tab==='recursos' && !recursosLoaded) loadRecursos();
    if(tab.dataset.tab==='capacity' && !capacityLoaded) loadCapacity();
    if(tab.dataset.tab==='entregables') renderEntregables();
    if(tab.dataset.tab==='informe') renderInforme();
    if(tab.dataset.tab==='resumen') renderResumen();
    if(tab.dataset.tab==='detalle'){ renderDetalleProyectos(); dpRefrescarDesdeJira(); }
  });
});


// ── PORTAFOLIO: parse & render ─────────────────────────────
const JIRA_FIELDS = [
  "summary","status","assignee","reporter","labels","duedate","description",
  "customfield_10015","customfield_10592","customfield_10659",
  "customfield_10725","customfield_10726","customfield_10759",
  "customfield_10895","customfield_10928","customfield_10929",
  "customfield_10930","customfield_10931","customfield_10934",
  "customfield_10829","customfield_10862","customfield_10969","customfield_11336",
  "customfield_10970","customfield_11003","customfield_11004",
  "customfield_11037","customfield_11070","customfield_11170","customfield_11269",
  "customfield_11203","customfield_11335"
];

function parseIssue(i){
  const f=i.fields, rep=f.reporter;
  let bit=f.customfield_10829, prox=f.customfield_10862;
  let estadoProy=f.customfield_11336;
  const replanRaw = f.customfield_11269;
  const replanificacion = replanRaw ? (typeof replanRaw==='object' ? adfToText(replanRaw).trim() : replanRaw) : null;
  if(bit&&typeof bit==='object') bit=adfToText(bit).trim();
  if(prox&&typeof prox==='object') prox=adfToText(prox).trim();
  if(estadoProy&&typeof estadoProy==='object') estadoProy=adfToText(estadoProy).trim();
  else if(typeof estadoProy!=='string') estadoProy=null;
  let desc=f.description;
  if(desc&&typeof desc==='object') desc=adfToText(desc).trim();
  else if(typeof desc!=='string') desc=null;
  let ctxDes=f.customfield_11335;
  if(ctxDes&&typeof ctxDes==='object') ctxDes=adfToText(ctxDes).trim();
  else if(typeof ctxDes!=='string') ctxDes=null;
  return{
    key:i.key,
    codigo:f.customfield_10934||null,
    summary:f.summary,
    status:f.status.name,
    assignee:f.assignee?f.assignee.displayName:null,
    asignado:f.customfield_10970||null,
    responsableDF:f.customfield_10969||null,
    reporter:rep?rep.displayName:null,
    labels:f.labels||[],
    duedate:f.duedate||null,
    fechaInicio:f.customfield_10015||null,
    pais:f.customfield_10592?f.customfield_10592.value:null,
    area:f.customfield_10930?f.customfield_10930.value:null,
    categoria:f.customfield_10659?f.customfield_10659.value:null,
    aplicacion:f.customfield_11203?f.customfield_11203.value:null,
    planPct:f.customfield_10725!==undefined?f.customfield_10725:null,
    realPct:f.customfield_10726!==undefined?f.customfield_10726:null,
    desvioPct:f.customfield_10759!==undefined?f.customfield_10759:null,
    pctAnalisis:f.customfield_10895!==undefined?f.customfield_10895:null,
    pctDesarrollo:f.customfield_10928!==undefined?f.customfield_10928:null,
    pctPruebas:f.customfield_10929!==undefined?f.customfield_10929:null,
    docFuncional:f.customfield_10931?f.customfield_10931.value:null,
    bloqueante:f.customfield_11003?f.customfield_11003.value:null,
    conformidad:f.customfield_11004?f.customfield_11004.value:null,
    prioridad:f.customfield_11037?f.customfield_11037.value:null,
    sponsor:f.customfield_11070?f.customfield_11070.value:null,
    condicion:f.customfield_11170||null,
    bitacora:bit||null,
    estadoProyecto:estadoProy||null,
    proximosPasos:prox||null,
    replanificacion:replanificacion||null,
    descripcion:desc||null,
    contextoDesarrollo:ctxDes||null,
  };
}

function updateKpis(data){
  const t=data.length;
  // Rangos del Informe: crítico < −10% · alerta −5% a −10% · en control ≥ −5%
  const crit=data.filter(e=>e.desvioPct!==null&&e.desvioPct<-0.10).length;
  const tol =data.filter(e=>e.desvioPct!==null&&e.desvioPct>=-0.10&&e.desvioPct<-0.05).length;
  const onT =data.filter(e=>e.desvioPct!==null&&e.desvioPct>=-0.05).length;
  const avgs=data.map(e=>e.realPct!==null?e.realPct:null).filter(v=>v!==null);
  const avg =avgs.length?Math.round(avgs.reduce((a,b)=>a+b,0)/avgs.length*100):0;
  const cj  =data.filter(e=>e.duedate&&e.duedate.startsWith('2026-06')).length;
  const mainEpicsTotal=epics.filter(e=>!SPECIAL_EPIC_KEYS.includes(e.key)).length;
  const isFiltered=data.length<mainEpicsTotal;
  function setKpi(id,val){
    const el=document.getElementById(id); if(!el) return;
    const prev=el.dataset.val;
    if(prev!==String(val)){
      el.style.transition='opacity .15s'; el.style.opacity='0.3';
      setTimeout(()=>{ el.textContent=val; el.dataset.val=String(val); el.style.opacity='1'; },150);
    }
  }
  setKpi('kpi-total',isFiltered?`${t}`:t);
  setKpi('kpi-crit', crit);
  setKpi('kpi-tol',  tol);
  setKpi('kpi-ont',  onT);
  setKpi('kpi-avg',  avg+'%');
  setKpi('kpi-cj',   cj);
  document.getElementById('hdr-meta').textContent=isFiltered
    ?`PMO TI · ${t} de ${mainEpicsTotal} épicas`
    :`PMO TI · ${mainEpicsTotal} épicas`;
}

// Nombres de grupo conocidos por prefijo de código. 'MTS' -> 'Master' (requerido).
// Los prefijos sin nombre asignado aquí se muestran con el prefijo tal cual.
const GRUPO_NOMBRES = { 'MTS': 'Master', 'CEFU': 'Cedis del Futuro', 'MUE': 'Asignación Automática de Muelles', 'QUBO': 'Qubo', 'OPIA': 'Optimizando procesos con IA', 'EFLEBI': 'Efletexia BI' };
// Épicas asignadas a un grupo por su clave de Jira, aunque su código no tenga el prefijo del grupo
const GRUPO_POR_KEY = { 'PTS-83': 'MTS' };   // Torre de Control - KPIs en tiempo real con agente → Master
let gruposColapsados = new Set(); // prefijos actualmente colapsados

function getGrupoPrefix(codigo){
  if(!codigo) return null;
  const m = codigo.trim().match(/^[A-Za-z]+/);
  return m ? m[0].toUpperCase() : null;
}

function toggleGrupo(prefix){
  if(gruposColapsados.has(prefix)) gruposColapsados.delete(prefix);
  else gruposColapsados.add(prefix);
  renderTable(sortedData(getFiltered()));
}

// Contraer o desplegar todos los proyectos de una vez (botón junto a "Mostrando N de M épicas").
// gruposVisibles guarda las claves de los grupos que se pintaron en la última vista.
let gruposVisibles = [];
function toggleTodosGrupos(){
  const todosColapsados = gruposVisibles.length && gruposVisibles.every(g=>gruposColapsados.has(g));
  if(todosColapsados) gruposVisibles.forEach(g=>gruposColapsados.delete(g));
  else gruposVisibles.forEach(g=>gruposColapsados.add(g));
  renderTable(sortedData(getFiltered()));
}

function renderTable(data){
  const mainData = data.filter(e=>!SPECIAL_EPIC_KEYS.includes(e.key));
  updateKpis(mainData);
  const info=document.getElementById('table-info-text');
  if(info) info.innerHTML=`Mostrando <strong>${mainData.length}</strong> de ${epics.filter(e=>!SPECIAL_EPIC_KEYS.includes(e.key)).length} épicas`;
  const data_=mainData;
  const tb=document.getElementById('table-body');
  if(!data_.length){ tb.innerHTML='<tr><td colspan="16" style="text-align:center;padding:40px;color:var(--text-muted)">Sin resultados</td></tr>'; return; }

  function filaEpica(e){
    const semaforo = getSemaforoPortafolio(e);
    return `
    <tr data-key="${e.key}">
      <td style="text-align:center;font-size:16px">${semaforo}</td>
      <td style="text-align:center;font-weight:600;color:var(--text-primary)">${e.prioridad||'—'}</td>
      <td class="code"><a class="jlink" href="${JIRA_BASE}${e.key}" target="_blank" onclick="event.stopPropagation()">${esc(e.codigo||e.key)}</a></td>
      <td class="proj" title="${esc(e.summary)}">${esc(e.summary)}</td>
      <td class="cat">${esc(e.categoria)||'<span style="color:var(--text-muted)">—</span>'}</td>
      <td class="muted">${e.area?`<span class="pill">${esc(e.area)}</span>`:'—'}</td>
      <td class="muted">${esc(e.sponsor)||'—'}</td>
      <td><span class="badge badge-${sbClass(e.status)}">${e.status}</span></td>
      <td class="muted">${e.planPct!==null?Math.round(e.planPct*100)+'% / '+(e.realPct!==null?Math.round(e.realPct*100)+'%':'—'):'—'}</td>
      <td class="muted" style="color:${e.desvioPct!==null?(e.desvioPct<-0.10?'var(--red)':e.desvioPct<-0.05?'var(--yellow)':'var(--green)'):'var(--text-muted)'}">
        ${e.desvioPct!==null?Math.round(e.desvioPct*100)+'%':'—'}</td>
      <td class="muted">${e.pctDesarrollo!==null?Math.round(e.pctDesarrollo*100)+'% / '+(e.pctPruebas!==null?Math.round(e.pctPruebas*100)+'%':'—'):'—'}</td>
      <td class="muted">${fmtD(e.fechaInicio)||'—'}</td>
      <td class="muted">${fmtD(e.duedate)||'—'}</td>
      <td style="max-width:140px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text-muted)" title="${esc(e.condicion||'')}">${esc(e.condicion||'—')}</td>
      <td class="muted">${e.conformidad==='Si'?'<span style="color:var(--green);font-size:15px">✓</span>':'—'}</td>
      <td class="muted">${e.docFuncional==='Si'?'<span style="color:var(--green);font-size:15px">✓</span>':e.docFuncional==='No'?'<span style="color:var(--red);font-size:15px">✕</span>':'—'}</td>
      <td><button class="btn-action" type="button" title="Cronograma y detalles" onclick="openModal('${e.key}');event.stopPropagation()">···</button></td>
    </tr>`;
  }

  // Agrupar SOLO por prefijos de grupo conocidos (GRUPO_NOMBRES), preservando el orden.
  // Cualquier otra épica se registra como proyecto independiente (nunca se inserta en otro).
  const gruposOrden = [];
  const gruposMap = {};
  data_.forEach(e=>{
    const prefix = GRUPO_POR_KEY[e.key] || getGrupoPrefix(e.codigo);
    const gkey = (prefix && GRUPO_NOMBRES[prefix]) ? prefix : `solo:${e.key}`;
    if(!gruposMap[gkey]){ gruposMap[gkey] = []; gruposOrden.push(gkey); }
    gruposMap[gkey].push(e);
  });

  gruposVisibles = gruposOrden.slice();
  const todosColapsados = gruposOrden.every(g=>gruposColapsados.has(g));
  if(info) info.innerHTML += ` <button type="button" onclick="toggleTodosGrupos()" title="${todosColapsados?'Desplegar todos los proyectos':'Contraer todos los proyectos'}"
      style="margin-left:12px;font-size:11px;padding:3px 10px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);cursor:pointer">${todosColapsados?'⊞ Desplegar todo':'⊟ Contraer todo'}</button>`;

  tb.innerHTML = gruposOrden.map(gkey=>{
    const items = gruposMap[gkey];
    const nombreGrupo = GRUPO_NOMBRES[gkey] || items[0].summary || gkey;
    const realPcts = items.map(e=>e.realPct).filter(v=>v!==null&&v!==undefined);
    const avance = realPcts.length ? Math.round(realPcts.reduce((a,b)=>a+b,0)/realPcts.length*100) : null;
    const colapsado = gruposColapsados.has(gkey);
    const filasHtml = colapsado ? '' : items.map(filaEpica).join('');
    return `<tr class="grupo-header-row" onclick="toggleGrupo('${esc(gkey)}')" style="cursor:pointer;background:var(--bg-elevated)">
      <td colspan="16" style="padding:8px 12px;font-weight:600;color:var(--text-primary)">
        <span style="display:inline-block;transition:transform .15s;transform:rotate(${colapsado?'-90deg':'0deg'})">▾</span>
        ${esc(nombreGrupo)}
        <span style="float:right;color:var(--text-muted);font-weight:400;font-size:12px">${avance!==null?`Avance promedio ${avance}%`:''}</span>
      </td>
    </tr>${filasHtml}`;
  }).join('');
}


// ── PORTAFOLIO FILTERS ────────────────────────────────────
let sortCol=null, sortDir=1;

function getFiltered(){
  const s  = document.getElementById('s-search').value.toLowerCase();
  const sp = document.getElementById('s-sponsor').value;
  const p  = document.getElementById('s-pais').value;
  const c  = document.getElementById('s-cat').value;
  const ap = document.getElementById('s-app').value;
  const sem = document.getElementById('s-sem').value;
  const df = document.getElementById('s-df').value;
  const a  = document.getElementById('s-area').value;
  const ck = [...document.querySelectorAll('.estados-grid input:checked')].map(x=>x.value);
  return epics.filter(e=>{
    if(SPECIAL_EPIC_KEYS.includes(e.key)) return false;
    if(s && !(e.codigo||'').toLowerCase().includes(s) && !e.summary.toLowerCase().includes(s) && !e.key.toLowerCase().includes(s)) return false;
    if(sp && e.sponsor!==sp) return false;
    if(p  && e.pais!==p)    return false;
    if(c  && e.categoria!==c) return false;
    if(ap && e.aplicacion!==ap) return false;
    if(sem && getSemaforoCategoria(e)!==sem) return false;
    if(df && e.docFuncional!==df) return false;
    if(a  && e.area!==a)    return false;
    if(ck.length && !ck.includes(e.status)) return false;
    return true;
  });
}

function sortedData(data){
  if(!sortCol) return data;
  return [...data].sort((a,b)=>{
    let av=a[sortCol], bv=b[sortCol];
    if(av===null||av===undefined) return 1;
    if(bv===null||bv===undefined) return -1;
    if(typeof av==='number'&&typeof bv==='number') return (av-bv)*sortDir;
    return String(av).localeCompare(String(bv),'es',{sensitivity:'base'})*sortDir;
  });
}

['s-search','s-sponsor','s-pais','s-cat','s-app','s-sem','s-df','s-area'].forEach(id=>{
  const el=document.getElementById(id);
  if(el) el.addEventListener('input',()=>renderTable(sortedData(getFiltered())));
});
document.querySelectorAll('.estados-grid input').forEach(cb=>{
  cb.addEventListener('change',()=>renderTable(sortedData(getFiltered())));
});
document.getElementById('btn-limpiar').addEventListener('click',()=>{
  document.getElementById('s-search').value='';
  ['s-sponsor','s-pais','s-cat','s-app','s-sem','s-df','s-area'].forEach(id=>{ const el=document.getElementById(id); if(el) el.value=''; });
  document.querySelectorAll('.estados-grid input').forEach(cb=>cb.checked=false);
  sortCol=null; sortDir=1;
  document.querySelectorAll('#panel-portafolio thead th').forEach(t=>{
    t.classList.remove('sort-asc','sort-desc');
    const si=t.querySelector('.sort-icon'); if(si) si.textContent='';
  });
  renderTable(epics);
});

// ═══════════════════════════════════════════════════════════
//  MÓDULO DE GESTIÓN DE BUGS  (botón "Bugs" en Portafolio)
// ═══════════════════════════════════════════════════════════
let bugsData = null;      // crudo de la API
let bugsRows = [];         // normalizado
let bugsAbierto = false;
let bugEstadosSel = new Set();   // estados seleccionados en el filtro (multi)
let bugPrioSel = new Set();      // prioridades seleccionadas en el filtro (multi)
let bugDetalleAbierto = new Set(); // proyectos con el panel de detalle desplegado
const bugDetalleScope = {};        // alcance propio de cada panel: todos | abiertos | cerrados | vencidos
const bugDetalleOff = {};          // categorías desactivadas por panel: {proy:{prio:Set,est:Set}}

function bugOffSet(k,tipo){
  if(!bugDetalleOff[k]) bugDetalleOff[k]={prio:new Set(),est:new Set()};
  return bugDetalleOff[k][tipo];
}
function toggleBugCat(k,tipo,val){
  const st=bugOffSet(k,tipo);
  if(st.has(val)) st.delete(val); else st.add(val);
  renderBugsTabla();
}

function setBugDetalleScope(k,v){ bugDetalleScope[k]=v; renderBugsTabla(); }

function toggleBugDetalle(k){
  if(bugDetalleAbierto.has(k)) bugDetalleAbierto.delete(k); else bugDetalleAbierto.add(k);
  renderBugsTabla();
}

// Paleta propia para el donut: cada estado con color distinto
const BG_EST_COLOR = {
  'tareas por hacer':'#8b949e', 'pendiente':'#8b949e', 'to do':'#8b949e', 'backlog':'#6e7681',
  'en curso':'#F5B800', 'in progress':'#F5B800',
  'en revision':'#58a6ff', 'in review':'#58a6ff',
  'observado':'#bc8cff',
  'blocked':'#ef4444', 'bloqueado':'#ef4444',
  'cerrado':'#3fb950', 'closed':'#3fb950', 'finalizada':'#3fb950'
};
const BG_FALLBACK = ['#39c5f0','#f0883e','#ff7b72','#56d364','#d29922','#ffa657'];
function bgColorEstado(nombre, i){
  const k=(nombre||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim();
  return BG_EST_COLOR[k] || BG_FALLBACK[i % BG_FALLBACK.length];
}

// Donut con etiquetas repartidas alrededor y ramita conectora a su porción
function bgDonut(items, total, k, tipo){
  if(!total) return '<div style="font-size:12px;color:var(--text-muted);padding:20px;text-align:center">Sin datos</div>';
  // Lienzo simétrico: mismo margen a izquierda y derecha para que nada se corte
  const W=880, H=400, cx=440, cy=196, R=124, r=76, COD=62;
  let ang=-Math.PI/2, segs=[], paths='';
  items.forEach(it=>{
    const frac=it.n/total, a2=ang+frac*Math.PI*2, large=(a2-ang)>Math.PI?1:0;
    const x1=cx+R*Math.cos(ang), y1=cy+R*Math.sin(ang);
    const x2=cx+R*Math.cos(a2),  y2=cy+R*Math.sin(a2);
    const x3=cx+r*Math.cos(a2),  y3=cy+r*Math.sin(a2);
    const x4=cx+r*Math.cos(ang), y4=cy+r*Math.sin(ang);
    paths+=`<path d="M${x1.toFixed(1)} ${y1.toFixed(1)} A${R} ${R} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} L${x3.toFixed(1)} ${y3.toFixed(1)} A${r} ${r} 0 ${large} 0 ${x4.toFixed(1)} ${y4.toFixed(1)} Z" fill="${it.c}" stroke="var(--bg-surface)" stroke-width="2.5"/>`;
    segs.push({...it, am:(ang+a2)/2});
    ang=a2;
  });

  // Reparto vertical por lado, con separación mínima para que no se pisen
  const GAP=52, TOP=34, BOT=H-30;
  ['der','izq'].forEach(lado=>{
    const arr=segs.filter(x=>(Math.cos(x.am)>=0)===(lado==='der'))
                  .map(x=>{ x.y=cy+(R+16)*Math.sin(x.am); x.lado=lado; return x; })
                  .sort((a,b)=>a.y-b.y);
    for(let i=1;i<arr.length;i++) if(arr[i].y-arr[i-1].y<GAP) arr[i].y=arr[i-1].y+GAP;
    if(arr.length){
      const ex=arr[arr.length-1].y-BOT;
      if(ex>0) arr.forEach(a=>a.y-=ex);
      if(arr[0].y<TOP){ const d=TOP-arr[0].y; arr.forEach(a=>a.y+=d); }
    }
  });

  const etiquetas=segs.map(x=>{
    const der=x.lado==='der', sg=der?1:-1;
    const xa=cx+(R+3)*Math.cos(x.am), ya=cy+(R+3)*Math.sin(x.am);
    // El primer tramo sale radial: así la ramita apunta a su porción
    const xb=cx+(R+24)*Math.cos(x.am), yb=cy+(R+24)*Math.sin(x.am);
    const xc=cx+sg*(R+COD);
    const xt=xc+sg*9;
    return `<g style="cursor:pointer" onclick="toggleBugCat('${esc(k)}','${tipo}','${esc(x.lbl)}')">
      <path d="M${xa.toFixed(1)} ${ya.toFixed(1)} L${xb.toFixed(1)} ${yb.toFixed(1)} L${xc.toFixed(1)} ${x.y.toFixed(1)}"
        fill="none" stroke="${x.c}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" opacity=".75"/>
      <circle cx="${xc.toFixed(1)}" cy="${x.y.toFixed(1)}" r="3.2" fill="${x.c}"/>
      <text x="${xt.toFixed(1)}" y="${(x.y-3).toFixed(1)}" text-anchor="${der?'start':'end'}" font-size="15" font-weight="700" fill="${x.c}">${x.n}<tspan font-size="13" font-weight="500" fill="var(--text-primary)"> ${esc(x.lbl)}</tspan></text>
      <text x="${xt.toFixed(1)}" y="${(x.y+14).toFixed(1)}" text-anchor="${der?'start':'end'}" font-size="11" fill="var(--text-muted)">${fmtHM(x.est*60)} est · ${fmtHM(x.regMin??x.reg*60)} reg</text>
    </g>`;
  }).join('');

  return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block">
    <circle cx="${cx}" cy="${cy}" r="${R+5}" fill="none" stroke="var(--border)" stroke-width="1" opacity=".5"/>
    ${paths}${etiquetas}
    <text x="${cx}" y="${cy+2}" text-anchor="middle" font-size="34" font-weight="700" fill="var(--text-primary)">${total}</text>
    <text x="${cx}" y="${cy+22}" text-anchor="middle" font-size="10" fill="var(--text-muted)" letter-spacing="1.5">BUGS</text>
  </svg>`;
}

function bgBloqueDetalle(titulo, items, k, tipo){
  const off=bugOffSet(k,tipo);
  const activos=items.filter(i=>i.n && !off.has(i.lbl));
  const total=activos.reduce((s,i)=>s+i.n,0);
  const ocultos=items.filter(i=>i.n && off.has(i.lbl));
  const chipsOff=ocultos.length?`<div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center;margin-top:10px">
      ${ocultos.map(i=>`<button type="button" class="bg-chip bg-chip-sm" style="color:var(--text-dim);border-style:dashed"
        onclick="toggleBugCat('${esc(k)}','${tipo}','${esc(i.lbl)}')">${esc(i.lbl)} ${i.n}</button>`).join('')}
      <button type="button" class="bg-chip bg-chip-sm" onclick="bugOffSet('${esc(k)}','${tipo}').clear();renderBugsTabla()">Ver todo</button>
    </div>`:'';
  return `<div style="flex:1;min-width:420px;background:var(--bg-surface);border:1px solid var(--border);border-radius:9px;padding:14px">
    <div style="font-size:11px;color:var(--text-muted);letter-spacing:.06em;margin-bottom:6px;text-align:center">${titulo}</div>
    ${bgDonut(activos,total,k,tipo)}
    ${chipsOff}
  </div>`;
}

// Prioridad de Jira → etiqueta del dashboard (4 niveles)
// Highest → Crítico · High → Alto · Medium → Medio · Low y Lowest → Bajo · vacía → Sin prioridad
const BG_PRIO = {
  'highest': {lbl:'Crítico', c:'#ef4444', bg:'rgba(239,68,68,.15)', ord:1},
  'high':    {lbl:'Alto',    c:'#f0883e', bg:'rgba(240,136,62,.15)', ord:2},
  'medium':  {lbl:'Medio',   c:'#F5B800', bg:'rgba(245,184,0,.15)',  ord:3},
  'low':     {lbl:'Bajo',    c:'#3fb950', bg:'rgba(63,185,80,.15)',  ord:4},
  'lowest':  {lbl:'Bajo',    c:'#3fb950', bg:'rgba(63,185,80,.15)',  ord:4}
};
function bgPrio(nombre){
  const k=(nombre||'').toLowerCase().trim();
  return BG_PRIO[k] || {lbl:nombre||'Sin prioridad', c:'var(--text-muted)', bg:'rgba(139,148,158,.15)', ord:5};
}

function bgEstadoCls(status){
  const s=(status||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  if(s.includes('bloque')||s.includes('blocked')) return {bg:'rgba(239,68,68,.15)',c:'#ef4444',g:'Bloqueado'};
  if(s.includes('cerrado')||s.includes('closed')) return {bg:'rgba(63,185,80,.15)',c:'#3fb950',g:'Cerrado'};
  if(s.includes('en curso')||s.includes('progress')) return {bg:'rgba(245,184,0,.15)',c:'#F5B800',g:'En curso'};
  return {bg:'rgba(139,148,158,.15)',c:'#8b949e',g:'Pendiente'};
}

async function cargarBugs(){
  const panel=document.getElementById('bugs-panel');
  panel.innerHTML='<div class="bg-empty">Cargando bugs…</div>';
  try{
    const r=await Sesion.pedir('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'bugs'})});
    const j=await r.json();
    if(!r.ok) throw new Error(j.error||'Error de API');
    // Si el campo "Entregable" no se resolvió, el filtro de historias queda inactivo
    if(!j.campoEntregable) console.warn('[Métricas] No se encontró el campo "Entregable" en Jira: '+
      'se listan todas las historias sin filtrar.');
    else console.info('[Métricas] Campo Entregable = '+j.campoEntregable);
    bugsData=j.bugs||[];
    // Solo bugs con Persona asignada en Jira
    bugsRows=bugsData.filter(b=>b.fields?.assignee?.displayName).map(b=>{
      const f=b.fields||{};
      const ep=f._epica||null;
      return {
        key:b.key,
        resumen:f.summary||b.key,
        prioridad:bgPrio(f.priority?.name).lbl,
        // En la bitácora, "Tareas por hacer" se muestra como "Pendiente"
        estado:(f.status?.name==='Tareas por hacer'?'Pendiente':f.status?.name)||'—',
        grupo:bgEstadoCls(f.status?.name).g,
        responsable:f.assignee?.displayName ? (resolveNombreDesdeJira(f.assignee.displayName)?.nombre||f.assignee.displayName) : '—',
        proyKey:ep?.key||'SIN-EPICA',
        proyecto:ep?.summary||'Sin épica',
        codigo:ep?.codigo||'',
        inicio:f.customfield_10015||null,
        fin:f.duedate||null,
        // Fecha de entrega bug: es fecha y hora en Jira ("2026-10-02T03:00:00.000-0500"); se toma solo la fecha
        entrega:(f._entregaBug||'').slice(0,10)||null,
        creado:(f.created||'').slice(0,10)||null,
        est:f._estTotal||0,
        reg:+(((f._segTotal||0)/3600).toFixed(1)),
        regMin:Math.round((f._segTotal||0)/60),   // horas registradas en minutos, para mostrar "Xh Ym"
        nSub:f._nSubtareas||0
      };
    });
    renderBugsUI();
  }catch(e){
    panel.innerHTML=`<div class="bg-empty">No se pudieron cargar los bugs.<br><span style="font-size:11px">${esc(e.message)}</span></div>`;
  }
}

// Minutos → "55h 12m" · "3h" · "45m"
function fmtHM(min){
  min=Math.round(min||0);
  const h=Math.floor(min/60), m=min%60;
  return h&&m ? `${h}h ${m}m` : h ? `${h}h` : m ? `${m}m` : '0h';
}

function bugsFiltrados(){
  const q=(document.getElementById('bg-q')?.value||'').toLowerCase();
  const proy=document.getElementById('bg-proy')?.value||'';
  const est=bugEstadosSel;
  const pri=bugPrioSel;
  const resp=document.getElementById('bg-resp')?.value||'';
  const desde=document.getElementById('bg-desde')?.value||'';
  const hasta=document.getElementById('bg-hasta')?.value||'';
  const sf=document.getElementById('bg-sinfecha')?.checked;
  return bugsRows.filter(b=>{
    if(q && !(b.resumen.toLowerCase().includes(q)||b.key.toLowerCase().includes(q))) return false;
    if(proy && b.proyKey!==proy) return false;
    if(est.size && !est.has(b.estado)) return false;
    if(pri.size && !pri.has(b.prioridad)) return false;
    if(resp && b.responsable!==resp) return false;
    if(sf && b.fin) return false;
    // El rango se aplica sobre la fecha de vencimiento
    if(desde && (!b.fin || b.fin<desde)) return false;
    if(hasta && (!b.fin || b.fin>hasta)) return false;
    return true;
  });
}

function renderBugsUI(){
  const panel=document.getElementById('bugs-panel');
  const proys=[...new Map(bugsRows.map(b=>[b.proyKey,b])).values()]
    .sort((a,b)=>a.proyecto.localeCompare(b.proyecto));
  const estados=[...new Set(bugsRows.map(b=>b.estado))].sort();
  const prios=[...new Set(bugsRows.map(b=>b.prioridad))]
    .sort((a,b)=>(Object.values(BG_PRIO).find(x=>x.lbl===a)?.ord||5)-(Object.values(BG_PRIO).find(x=>x.lbl===b)?.ord||5));
  const resps=[...new Set(bugsRows.map(b=>b.responsable))].sort();
  panel.innerHTML=`<div class="bg-wrap">
    <div class="bg-kpis" id="bg-kpis"></div>
    <div class="bg-filtros">
      <input id="bg-q" type="text" placeholder="Buscar bug o clave…" style="min-width:190px"/>
      <select id="bg-proy"><option value="">Todos los proyectos</option>${
        proys.map(p=>`<option value="${esc(p.proyKey)}">${esc(p.codigo?p.codigo+' · ':'')}${esc(p.proyecto)}</option>`).join('')}</select>
      <span id="bg-est-chips" class="bg-chips">${
        estados.map(e=>`<button type="button" class="bg-chip" data-est="${esc(e)}">${esc(e)}</button>`).join('')}</span>
      <span id="bg-prio-chips" class="bg-chips">${
        prios.map(pr=>{const c=bgPrio(Object.keys(BG_PRIO).find(k=>BG_PRIO[k].lbl===pr)||pr);
          return `<button type="button" class="bg-chip" data-prio="${esc(pr)}" style="color:${c.c}">${esc(pr)}</button>`;}).join('')}</span>
      <select id="bg-resp"><option value="">Todos los responsables</option>${
        resps.map(r=>`<option>${esc(r)}</option>`).join('')}</select>
      <span style="font-size:11px;color:var(--text-muted)">Vence</span>
      <input id="bg-desde" type="date"/><input id="bg-hasta" type="date"/>
      <label style="font-size:11px;color:var(--text-muted);display:flex;align-items:center;gap:5px;cursor:pointer">
        <input id="bg-sinfecha" type="checkbox"/> Sin fecha</label>
      <button class="btn-limpiar" id="bg-limpiar" type="button" style="margin-left:0">Limpiar</button>
    </div>
    <div id="bg-tabla-wrap"></div>
  </div>`;
  ['bg-q','bg-proy','bg-resp','bg-desde','bg-hasta','bg-sinfecha'].forEach(id=>{
    const el=document.getElementById(id);
    if(el) el.addEventListener(el.tagName==='INPUT'&&el.type!=='date'&&el.type!=='checkbox'?'input':'change',renderBugsTabla);
  });
  document.getElementById('bg-prio-chips').addEventListener('click',ev=>{
    const b=ev.target.closest('.bg-chip'); if(!b) return;
    const p=b.dataset.prio;
    if(bugPrioSel.has(p)) bugPrioSel.delete(p); else bugPrioSel.add(p);
    b.classList.toggle('on',bugPrioSel.has(p));
    renderBugsTabla();
  });
  document.getElementById('bg-est-chips').addEventListener('click',ev=>{
    const b=ev.target.closest('.bg-chip'); if(!b) return;
    const e=b.dataset.est;
    if(bugEstadosSel.has(e)) bugEstadosSel.delete(e); else bugEstadosSel.add(e);
    b.classList.toggle('on',bugEstadosSel.has(e));
    renderBugsTabla();
  });
  document.getElementById('bg-limpiar').addEventListener('click',()=>{
    ['bg-q','bg-proy','bg-resp','bg-desde','bg-hasta'].forEach(id=>{const el=document.getElementById(id); if(el) el.value='';});
    const cb=document.getElementById('bg-sinfecha'); if(cb) cb.checked=false;
    bugEstadosSel.clear(); bugPrioSel.clear();
    document.querySelectorAll('#bg-est-chips .bg-chip, #bg-prio-chips .bg-chip').forEach(c=>c.classList.remove('on'));
    renderBugsTabla();
  });
  renderBugsTabla();
}

function renderBugsTabla(){
  const rows=bugsFiltrados();
  const hoy=new Date().toISOString().slice(0,10);
  const cont={Pendiente:0,'En curso':0,Bloqueado:0,Cerrado:0};
  let est=0,reg=0,regMin=0,venc=0,sinF=0;
  rows.forEach(b=>{
    cont[b.grupo]=(cont[b.grupo]||0)+1;
    est+=b.est; reg+=b.reg; regMin+=b.regMin;
    if(!b.fin) sinF++;
    else if(b.fin<hoy && b.grupo!=='Cerrado') venc++;
  });
  const abiertos=cont.Pendiente+cont['En curso']+cont.Bloqueado;
  const kpi=(l,v,c)=>`<div class="bg-kpi"><div class="bg-kpi-lbl">${l}</div><div class="bg-kpi-val" style="color:${c||'var(--text-primary)'}">${v}</div></div>`;
  document.getElementById('bg-kpis').innerHTML=
    kpi('TOTAL',rows.length)+
    kpi('ABIERTOS',abiertos,abiertos?'#ef4444':'var(--text-dim)')+
    kpi('PENDIENTE',cont.Pendiente,'var(--text-muted)')+
    kpi('EN CURSO',cont['En curso'],'#F5B800')+
    kpi('BLOQUEADO',cont.Bloqueado,cont.Bloqueado?'#ef4444':'var(--text-dim)')+
    kpi('CERRADO',cont.Cerrado,'#3fb950')+
    kpi('VENCIDOS',venc,venc?'#ef4444':'var(--text-dim)')+
    kpi('SIN FECHA',sinF,sinF?'#F5B800':'var(--text-dim)')+
    kpi('HRS EST.',fmtHM(est*60))+
    kpi('HRS REG.',fmtHM(regMin),reg>est&&est>0?'#ef4444':'var(--text-primary)');

  const wrap=document.getElementById('bg-tabla-wrap');
  if(!rows.length){ wrap.innerHTML='<div class="bg-empty">No hay bugs que coincidan con los filtros.</div>'; return; }

  // Agrupado por proyecto
  const grupos={}, orden=[];
  rows.forEach(b=>{ if(!grupos[b.proyKey]){grupos[b.proyKey]=[];orden.push(b.proyKey);} grupos[b.proyKey].push(b); });
  orden.sort((a,b)=>grupos[b].length-grupos[a].length);

  const cuerpo=orden.map(k=>{
    const g=grupos[k], p=g[0];
    const gEst=g.reduce((s,x)=>s+x.est,0), gReg=g.reduce((s,x)=>s+x.regMin,0);
    const gAb=g.filter(x=>x.grupo!=='Cerrado').length;
    const filas=g.map(b=>{
      const c=bgEstadoCls(b.estado);
      const pr=bgPrio(Object.keys(BG_PRIO).find(k=>BG_PRIO[k].lbl===b.prioridad)||b.prioridad);
      const vencido=b.fin && b.fin<hoy && b.grupo!=='Cerrado';
      return `<tr>
        <td><a class="jlink" href="${JIRA_BASE}${b.key}" target="_blank">${b.key}</a></td>
        <td><div style="max-width:340px;white-space:normal;overflow-wrap:anywhere">${esc(b.resumen)}${b.nSub?`<span style="color:var(--text-dim);font-size:10px"> · ${b.nSub} subt.</span>`:''}</div></td>
        <td><span class="bg-est" style="background:${pr.bg};color:${pr.c}">${esc(b.prioridad)}</span></td>
        <td><span class="bg-est" style="background:${c.bg};color:${c.c}">${esc(b.estado)}</span></td>
        <td style="color:var(--text-muted);white-space:nowrap">${esc(b.responsable)}</td>
        <td style="color:var(--text-muted);white-space:nowrap">${b.inicio?fmtD(b.inicio):'—'}</td>
        <td style="white-space:nowrap;color:${vencido?'#ef4444':(b.fin?'var(--text-muted)':'#F5B800')}">${b.fin?fmtD(b.fin):'sin fecha'}</td>
        <td style="color:var(--text-muted);white-space:nowrap">${(b.entrega&&fmtD(b.entrega))||'—'}</td>
        <td style="text-align:right;color:${b.est?'var(--text-primary)':'var(--text-dim)'}">${b.est?fmtHM(b.est*60):'—'}</td>
        <td style="text-align:right;color:${b.reg>b.est&&b.est>0?'#ef4444':'var(--text-primary)'}">${b.regMin?fmtHM(b.regMin):'—'}</td>
      </tr>`;
    }).join('');
    // Panel de detalle: distribución por prioridad y por estado, con horas
    const abierto=bugDetalleAbierto.has(k);
    let detalle='';
    if(abierto){
      const sc=bugDetalleScope[k]||'todos';
      const gd=g.filter(b=>{
        if(sc==='abiertos') return b.grupo!=='Cerrado';
        if(sc==='cerrados') return b.grupo==='Cerrado';
        if(sc==='vencidos') return b.fin && b.fin<hoy && b.grupo!=='Cerrado';
        if(sc==='sinfecha') return !b.fin;
        return true;
      });
      const agrupar=(campo,colorFn)=>{
        const m={}; let i=0;
        gd.forEach(b=>{
          const key=b[campo]||'—';
          if(!m[key]) m[key]={lbl:key,n:0,est:0,reg:0,regMin:0,c:colorFn(key,i++)};
          m[key].n++; m[key].est+=b.est; m[key].reg+=b.reg; m[key].regMin+=(b.regMin||0);
        });
        return Object.values(m).sort((a,b)=>b.n-a.n);
      };
      const porPrio=agrupar('prioridad',v=>bgPrio(Object.keys(BG_PRIO).find(x=>BG_PRIO[x].lbl===v)||v).c);
      const porEst =agrupar('estado',   (v,i)=>bgColorEstado(v,i));
      const opts=[['todos','Todos'],['abiertos','Abiertos'],['cerrados','Cerrados'],['vencidos','Vencidos'],['sinfecha','Sin fecha']];
      const chipsScope=opts.map(([v,l])=>
        `<button type="button" class="bg-chip bg-chip-sm${sc===v?' on':''}" onclick="setBugDetalleScope('${esc(k)}','${v}')">${l}</button>`).join('');
      detalle=`<tr><td colspan="10" style="background:var(--bg-elevated);padding:16px 18px">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:13px">
          <span style="font-size:11px;color:var(--text-muted);letter-spacing:.04em">FILTRAR ESTE PANEL</span>
          <span class="bg-chips">${chipsScope}</span>
          <span style="margin-left:auto;font-size:11px;color:var(--text-muted)">${gd.length} de ${g.length} bugs</span>
        </div>
        <div style="display:flex;gap:16px;flex-wrap:wrap">
          ${bgBloqueDetalle('POR PRIORIDAD',porPrio,k,'prio')}
          ${bgBloqueDetalle('POR ESTADO',porEst,k,'est')}
        </div>
      </td></tr>`;
    }
    return `<tr class="bg-grupo"><td colspan="10">
      ${esc(p.codigo?p.codigo+' · ':'')}${esc(p.proyecto)}
      <span style="font-weight:400;color:var(--text-muted);margin-left:8px">${g.length} bug${g.length===1?'':'s'} · ${gAb} abierto${gAb===1?'':'s'} · ${fmtHM(gEst*60)} est. / ${fmtHM(gReg)} reg.</span>
      <button class="bg-detalle-btn" type="button" onclick="toggleBugDetalle('${esc(k)}')">${abierto?'Ocultar':'Detalle'}</button>
    </td></tr>${detalle}${filas}`;
  }).join('');

  wrap.innerHTML=`<table class="bg-tabla">
    <thead><tr><th>CLAVE</th><th>BUG</th><th>PRIORIDAD</th><th>ESTADO</th><th>RESPONSABLE</th><th>INICIO</th><th>VENCE</th><th>ENTREGA</th>
    <th style="text-align:right">HRS EST.</th><th style="text-align:right">HRS REG.</th></tr></thead>
    <tbody>${cuerpo}</tbody></table>`;
}

// ── Ciclo de vida del bug ─────────────────────────────────
const cicloCache = {};

function fmtDT(iso){
  if(!iso) return '—';
  const d=new Date(iso);
  return d.toLocaleDateString('es-PE',{day:'2-digit',month:'short',year:'2-digit'})+
         ' '+d.toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit'});
}
function diasEntre(a,b){
  const ms=(b?new Date(b):new Date())-new Date(a);
  return Math.max(0,Math.round(ms/86400000*10)/10);
}

async function verCicloBug(key){
  let ov=document.getElementById('bg-ciclo-ov');
  if(!ov){
    ov=document.createElement('div');
    ov.id='bg-ciclo-ov';
    ov.className='bg-ciclo-ov';
    ov.addEventListener('click',e=>{ if(e.target===ov) ov.style.display='none'; });
    document.body.appendChild(ov);
  }
  ov.style.display='flex';
  ov.innerHTML='<div class="bg-ciclo-box"><div class="bg-empty">Cargando ciclo de vida…</div></div>';
  try{
    if(!cicloCache[key]){
      const r=await Sesion.pedir('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'bugHistory',key})});
      const j=await r.json();
      if(!r.ok) throw new Error(j.error||'Error');
      cicloCache[key]=j;
    }
    ov.innerHTML=renderCiclo(cicloCache[key]);
  }catch(e){
    ov.innerHTML=`<div class="bg-ciclo-box"><div class="bg-empty">No se pudo cargar el historial.<br><span style="font-size:11px">${esc(e.message)}</span></div></div>`;
  }
}

function renderCiclo(d){
  const ev=d.eventos||[];
  // Reconstrucción de tramos: se recorre en orden y se arrastran los valores vigentes.
  const primerEstado=ev.find(e=>e.tipo==='estado');
  let estado=primerEstado?primerEstado.de:(d.estadoActual||'—');
  let ini=null, ven=null, resp=null;
  let tIni=d.creado;
  const tramos=[];
  ev.forEach(e=>{
    if(e.tipo==='inicio') ini=e.a;
    else if(e.tipo==='vence') ven=e.a;
    else if(e.tipo==='responsable') resp=e.a;
    else if(e.tipo==='estado'){
      tramos.push({estado,desde:tIni,hasta:e.t,ini,ven,resp});
      estado=e.a; tIni=e.t;
    }
  });
  tramos.push({estado,desde:tIni,hasta:null,ini,ven,resp,actual:true});

  const filas=tramos.map(t=>{
    const c=bgEstadoCls(t.estado);
    return `<tr>
      <td><span class="bg-est" style="background:${c.bg};color:${c.c}">${esc(t.estado||'—')}</span>${t.actual?' <span style="font-size:10px;color:var(--text-dim)">actual</span>':''}</td>
      <td style="color:var(--text-muted);white-space:nowrap">${fmtDT(t.desde)}</td>
      <td style="color:var(--text-muted);white-space:nowrap">${t.hasta?fmtDT(t.hasta):'—'}</td>
      <td style="text-align:right;white-space:nowrap">${diasEntre(t.desde,t.hasta)} d</td>
      <td style="color:var(--text-muted);white-space:nowrap">${t.ini?fmtD(t.ini):'—'}</td>
      <td style="white-space:nowrap;color:${t.ven?'var(--text-primary)':'#F5B800'}">${t.ven?fmtD(t.ven):'sin fecha'}</td>
      <td style="color:var(--text-muted);white-space:nowrap">${esc(t.resp||'—')}</td>
    </tr>`;
  }).join('');

  const cambios=ev.filter(e=>e.tipo==='vence'||e.tipo==='inicio').map(e=>
    `<div class="bg-ciclo-ev">
      <span style="color:var(--text-muted);white-space:nowrap">${fmtDT(e.t)}</span>
      <span>${e.tipo==='vence'?'Vencimiento':'Fecha inicio'}
        <b style="color:var(--text-dim)">${e.de?fmtD(e.de):'—'}</b> →
        <b>${e.a?fmtD(e.a):'—'}</b></span>
      <span style="color:var(--text-muted)">${esc(e.autor)}</span>
    </div>`).join('') || '<div style="font-size:12px;color:var(--text-muted);padding:6px 0">Sin cambios de fecha registrados.</div>';

  const total=diasEntre(d.creado,null);
  return `<div class="bg-ciclo-box">
    <div class="bg-ciclo-head">
      <div>
        <div style="font-size:11px;color:var(--text-muted)">${esc(d.key)} · ${total} días desde su creación</div>
        <div style="font-size:14px;font-weight:600;margin-top:3px">${esc(d.summary)}</div>
      </div>
      <button class="bg-ciclo-x" type="button" onclick="document.getElementById('bg-ciclo-ov').style.display='none'">✕</button>
    </div>
    <div style="padding:14px 18px">
      <div style="font-size:11px;color:var(--text-muted);letter-spacing:.04em;margin-bottom:8px">TIEMPO EN CADA ESTADO</div>
      <table class="bg-tabla">
        <thead><tr><th>ESTADO</th><th>ENTRÓ</th><th>SALIÓ</th><th style="text-align:right">DURACIÓN</th>
        <th>INICIO VIG.</th><th>VENCE VIG.</th><th>RESPONSABLE</th></tr></thead>
        <tbody>${filas}</tbody>
      </table>
      <div style="font-size:11px;color:var(--text-muted);letter-spacing:.04em;margin:18px 0 8px">CAMBIOS DE FECHA</div>
      ${cambios}
    </div>
  </div>`;
}

function exportBugsCSV(){
  const rows=bugsFiltrados();
  const q=v=>`"${String(v??'').replace(/"/g,'""')}"`;
  const csv=[['Clave','Bug','Proyecto','Codigo','Prioridad','Estado','Responsable','Inicio','Vence','Horas estimadas','Horas registradas'].join(',')]
    .concat(rows.map(b=>[b.key,b.resumen,b.proyecto,b.codigo,b.prioridad,b.estado,b.responsable,b.inicio||'',b.fin||'',b.est,b.reg].map(q).join(',')))
    .join('\n');
  return;
}

document.getElementById('btn-bugs').addEventListener('click',()=>{
  bugsAbierto=!bugsAbierto;
  const panel=document.getElementById('bugs-panel');
  const tabla=document.querySelector('#panel-portafolio .table-wrap');
  const info=document.getElementById('table-info');
  document.getElementById('btn-bugs').classList.toggle('activo',bugsAbierto);
  panel.style.display=bugsAbierto?'block':'none';
  if(tabla) tabla.style.display=bugsAbierto?'none':'';
  if(info) info.style.display=bugsAbierto?'none':'';
  if(bugsAbierto && !bugsData) cargarBugs();
});

document.querySelectorAll('#panel-portafolio thead th[data-col]').forEach(th=>{
  th.addEventListener('click',()=>{
    const col=th.dataset.col;
    if(sortCol===col){ sortDir*=-1; } else { sortCol=col; sortDir=1; }
    document.querySelectorAll('#panel-portafolio thead th').forEach(t=>{
      t.classList.remove('sort-asc','sort-desc');
      const si=t.querySelector('.sort-icon'); if(si) si.textContent='';
    });
    th.classList.add(sortDir===1?'sort-asc':'sort-desc');
    renderTable(sortedData(getFiltered()));
  });
});


// ── LOAD PORTAFOLIO ────────────────────────────────────────
async function fetchAllEpics(){
  const resp = await Sesion.pedir('/api/jira',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ jql:'project = PTS AND issuetype = Epic ORDER BY created ASC', fields:JIRA_FIELDS })
  });
  if(!resp.ok){ const err=await resp.text(); throw new Error(`Jira ${resp.status}: ${err}`); }
  return resp.json();
}

// ── ACTUALIZAR ─────────────────────────────────────────────
// El botón "Actualizar" recarga el dashboard completo: trae la última versión
// publicada (diseño y lógica) y vuelve a leer los datos de Jira, conservando la
// pestaña activa.
const PMO_ASSETS = ()=>[location.pathname||'/', '/app.js', '/costos.js', '/sesion.js'];
const PMO_TAB_KEY = 'pmo.tabTrasRecarga';
async function pmoRecargar(){
  const tab = document.querySelector('.tabs .tab.active')?.dataset.tab;
  try{ if(tab) sessionStorage.setItem(PMO_TAB_KEY, tab); }catch(e){}
  // Renueva la caché del navegador para que la recarga tome los archivos nuevos
  await Promise.all(PMO_ASSETS().map(u=>fetch(u,{cache:'reload'}).catch(()=>{})));
  location.reload();
}
function pmoRestaurarTab(){
  let tab=null;
  try{ tab = sessionStorage.getItem(PMO_TAB_KEY); sessionStorage.removeItem(PMO_TAB_KEY); }catch(e){}
  if(!tab) return;
  const el = document.querySelector(`.tabs .tab[data-tab="${tab}"]`);
  if(el && !el.classList.contains('active') && el.offsetParent!==null) el.click();
}

async function loadData(manual=false){
  const loading    = document.getElementById('loading-screen');
  const errorScr   = document.getElementById('error-screen');
  const refreshBtn = document.getElementById('btn-refresh');
  if(manual){
    refreshBtn.classList.add('spinning');
    await pmoRecargar(); return;
  }
  else { loading.classList.remove('hidden'); errorScr.classList.add('hidden'); }
  document.getElementById('loading-text').textContent='Cargando épicas desde Jira...';
  try{
    const data   = await fetchAllEpics();
    const issues = data.issues||[];
    document.getElementById('loading-text').textContent=`Procesando ${issues.length} épicas...`;
    epics = issues.map(parseIssue);

    function populateSelect(id,values,allLabel){
      const sel=document.getElementById(id); if(!sel) return;
      const cur=sel.value;
      sel.innerHTML=`<option value="">${allLabel}</option>`+
        [...new Set(values)].sort().map(v=>`<option${v===cur?' selected':''}>${v}</option>`).join('');
    }
    populateSelect('s-sponsor', epics.map(e=>e.sponsor).filter(Boolean),'Todos');
    populateSelect('s-pais',    epics.map(e=>e.pais).filter(Boolean),'Todos');
    populateSelect('s-cat',     epics.map(e=>e.categoria).filter(Boolean),'Todas');
    populateSelect('s-app',     APLICACIONES_JIRA,'Todas');
    populateSelect('s-area',    epics.map(e=>e.area).filter(Boolean),'Todas');

    document.getElementById('last-update').textContent='Actualizado '+new Date().toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit'});
    loading.classList.add('hidden');
    errorScr.classList.add('hidden');
    refreshBtn.classList.remove('spinning');

    document.getElementById('kpis-section').innerHTML=`
      <div class="kpi"><div class="kpi-label">Total</div><div class="kpi-value c-white" id="kpi-total"></div></div>
      <div class="kpi"><div class="kpi-label">Críticos</div><div class="kpi-value c-red" id="kpi-crit"></div><div class="kpi-sub">Desv &lt; −10%</div></div>
      <div class="kpi"><div class="kpi-label">Tolerancia</div><div class="kpi-value c-yellow" id="kpi-tol"></div><div class="kpi-sub">Desv −5% a −10%</div></div>
      <div class="kpi"><div class="kpi-label">On Track</div><div class="kpi-value c-blue" id="kpi-ont"></div><div class="kpi-sub">Desv ≥ −5%</div></div>
      <div class="kpi"><div class="kpi-label">Avance prom.</div><div class="kpi-value c-cyan" id="kpi-avg"></div></div>
      <div class="kpi"><div class="kpi-label">Cierre junio</div><div class="kpi-value c-green" id="kpi-cj"></div></div>
    `;
    sortCol=null; sortDir=1;
    const mainEpics=epics.filter(e=>!SPECIAL_EPIC_KEYS.includes(e.key));
    renderTable(mainEpics);
    updateKpis(mainEpics);
    renderSpecialSections();
    if(manual) infInvalidar();
    else {
      pmoRestaurarTab();
    }
    portAvanceCalcular();   // % Plan / Real / Desvío iguales a los del Informe
  }catch(err){
    console.error(err);
    loading.classList.add('hidden');
    refreshBtn.classList.remove('spinning');
    if(!manual){
      errorScr.classList.remove('hidden');
      document.getElementById('error-msg').textContent=err.message;
    } else {
      document.getElementById('last-update').textContent='⚠ Error al actualizar';
    }
  }
}


document.getElementById('btn-export-rec')?.addEventListener('click', () => {
  const _s=(document.getElementById('rec-search')?.value||'').toLowerCase();
  const _ab=document.querySelector('.rec-area-btn.active');
  const _ar=_ab?_ab.dataset.area:'';
  const _pa=document.getElementById('rec-pais-sel')?.value||'';
  const filtered=recursos.filter(r=>{
    if(_s&&!r.nombre.toLowerCase().includes(_s)&&!r.proyectosDetalle.some(p=>p.nombre.toLowerCase().includes(_s))) return false;
    if(_ar&&r.area!==_ar) return false;
    if(_pa&&r.pais!==_pa) return false;
    return true;
  });
  const hdr=['Recurso','Área','País','Proyectos','Horas Pend.','Horas Total','Horas Cerradas','Horas Libres','Entregas Pend.','Bloqueantes'];
  const rows=filtered.map(r=>[r.nombre,r.area||'',r.pais||'',r.proyectos,r.horasPend,r.horasTotal,r.horasCerr,r.horasLibre,r.entregasPend,r.bloqueantes]);
  downloadCSV([hdr,...rows],`recursos_${new Date().toISOString().slice(0,10)}.csv`);
});

// ── VENTAS: parse & render ─────────────────────────────────

// ── GANTT & DETAIL (Portafolio) ────────────────────────────
function buildGantt(e, stories){
  // Los Errores no se dibujan en el cronograma, pero sí se cuentan en la tarjeta de bugs.
  const bugs = (stories||[]).filter(s => (s.fields?.issuetype?.name || '').toLowerCase() === 'error');
  stories = (stories||[]).filter(s => (s.fields?.issuetype?.name || '').toLowerCase() !== 'error');
  if(!e.fechaInicio&&!e.duedate){
    return `<div class="gno-dates"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2" style="margin-bottom:10px;opacity:.4;display:block;margin-left:auto;margin-right:auto"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>Sin fechas definidas en Jira.</div>`;
  }
  const sRaw=e.fechaInicio||e.duedate, eRaw=e.duedate||e.fechaInicio;
  const pS=new Date(sRaw+'T12:00:00'), pE=new Date(eRaw+'T12:00:00');
  let aS=new Date(pS.getFullYear(),pS.getMonth(),1);
  let aE=new Date(pE.getFullYear(),pE.getMonth()+1,0);
  if(TODAY>aE) aE=new Date(TODAY.getFullYear(),TODAY.getMonth()+1,0);
  if(TODAY<aS) aS=new Date(aS.getFullYear(),aS.getMonth()-1,1);
  const total=diffD(aS,aE)+1;
  const months=[];
  let cur=new Date(aS);
  while(cur<=aE){
    const mS=new Date(cur.getFullYear(),cur.getMonth(),1);
    const mE=new Date(cur.getFullYear(),cur.getMonth()+1,0);
    const vS=mS<aS?aS:mS, vE=mE>aE?aE:mE;
    months.push({ label:cur.toLocaleDateString('es-PE',{month:'short',year:'2-digit'}).toUpperCase(), lp:(diffD(aS,vS)/total)*100, wp:((diffD(vS,vE)+1)/total)*100 });
    cur=new Date(cur.getFullYear(),cur.getMonth()+1,1);
  }
  const grid=months.map(m=>`<div class="g-grid" style="left:${m.lp}%"></div>`).join('');
  const tp=(diffD(aS,TODAY)/total)*100;
  const tl=tp>=0&&tp<=100?`<div class="g-today" style="left:${tp.toFixed(2)}%"><div class="g-today-lbl">hoy</div></div>`:'';
  function barPos(s,en){
    if(!s||!en) return null;
    const ds=new Date(s+'T12:00:00'), de=new Date(en+'T12:00:00');
    if(isNaN(ds.getTime())||isNaN(de.getTime())) return null;
    const l=Math.max(0,(diffD(aS,ds)/total)*100);
    const r=Math.min(100,(diffD(aS,de)/total)*100);
    return {l, w:Math.max(0.5,r-l)};
  }
  function pctHtml(plan,real){
    if(plan===null&&real===null) return `<span style="color:var(--text-dim)">—</span>`;
    const p=plan!==null?Math.round(plan*100):null;
    const r=real!==null?Math.round(real*100):null;
    const rColor=r===null?'var(--text-dim)':r>=100?'var(--green)':r>=50?'var(--yellow)':'var(--red)';
    const pStr=p!==null?`<span style="color:var(--text-muted)">${p}%</span>`:'—';
    const rStr=r!==null?`<span style="color:${rColor};font-weight:700">${r}%</span>`:'<span style="color:var(--text-dim)">0%</span>';
    return `${pStr} / ${rStr}`;
  }
  const bL=Math.max(0,(diffD(aS,pS)/total)*100);
  const bR=Math.min(100,(diffD(aS,pE)/total)*100);
  const bW=Math.max(.5,bR-bL);
  const bc=ganttLegendCls(e.status);
  const dur=diffD(pS,pE);
  const durWork=workDays(pS,pE);
  const elapsed=workDays(pS,TODAY);
  const remaining=workDays(TODAY,pE);
  const pctT=durWork>0?Math.min(100,Math.round((elapsed/durWork)*100)):0;
  const pctDev=e.pctDesarrollo!==null?Math.round(e.pctDesarrollo*100):null;
  const advColor=pctDev===null?'var(--text-muted)':pctDev>=pctT?'var(--green)':pctDev>=pctT-15?'var(--yellow)':'var(--red)';
  const epicRow=`<div class="grow g-epic-row">
    <div class="grow-lbl" title="${esc(e.summary)}">${esc(e.summary)}</div>
    <div class="grow-track">${grid}${tl}<div class="g-bar ${bc}" style="left:${bL.toFixed(2)}%;width:${bW.toFixed(2)}%"></div></div>
    <div class="g-row-pct">${pctHtml(e.planPct,e.realPct)}</div>
  </div>`;
  let storyRows='';
  if(stories===undefined||stories===null){
    storyRows=`<div class="grow"><div class="grow-lbl" style="color:var(--text-dim);font-size:11px;font-style:italic">Cargando historias…</div><div class="grow-track">${grid}${tl}</div><div class="g-row-pct"></div></div>`;
  } else if(!stories.length){
    storyRows=`<div class="grow"><div class="grow-lbl" style="color:var(--text-dim);font-size:11px;font-style:italic">Sin historias con fechas</div><div class="grow-track">${grid}${tl}</div><div class="g-row-pct"></div></div>`;
  } else {
    // Helper: "Roxana Peralta" → "RP"
    function initials(name){
      if(!name) return '';
      return name.trim().split(/\s+/).map(w=>w[0]||'').join('').toUpperCase();
    }
    // Helper: "2026-06-04" → "04/06"
    function fmtShort(iso){
      if(!iso) return null;
      const d=new Date(iso+'T12:00:00');
      if(isNaN(d.getTime())) return null;
      return String(d.getDate()).padStart(2,'0')+'/'+(d.getMonth()+1).toString().padStart(2,'0');
    }
    // Build right-column: "IN · dd/mm → dd/mm" — single line
    function metaCol(assigneeName, startIso, endIso){
      const ini   = initials(assigneeName);
      const start = fmtShort(startIso);
      const end   = fmtShort(endIso);
      const dateRange = [start, end].filter(Boolean).join(' → ');
      const parts = [];
      if(ini)       parts.push(`<span style="color:var(--blue);font-weight:700;letter-spacing:.3px">${esc(ini)}</span>`);
      if(dateRange) parts.push(`<span style="color:var(--text-muted)">${dateRange}</span>`);
      return parts.join(' ');
    }

    stories.forEach(story=>{
      const sf=story.fields;
      const sNom=sf.summary||story.key;
      const sStatus=sf.status?sf.status.name:'', sCls=ganttLegendCls(sStatus,'historia');
      const sStart=sf.customfield_10015||null, sEnd=sf.duedate||null;
      const sPos=barPos(sStart, sEnd);
      const sBarHtml=sPos?`<div class="g-bar ${sCls}" style="left:${sPos.l.toFixed(2)}%;width:${sPos.w.toFixed(2)}%"></div>`:'';

      // Historia: iniciales = union de asignados de subtareas (únicos, en orden de aparición)
      // Fechas = fechas propias de la historia (Jira). Solo si la historia no las tiene,
      // se deriva del rango de subtareas como respaldo.
      const subItems = sf._subtasks||[];
      let sRightCol;
      if(subItems.length){
        // Iniciales únicas preservando orden
        const seenIni = new Set();
        const subInits = [];
        subItems.forEach(sub=>{
          const name = sub.fields?.assignee?.displayName||'';
          const ini  = initials(name);
          if(ini && !seenIni.has(ini)){ seenIni.add(ini); subInits.push(ini); }
        });
        // Respaldo: rango de fechas de subtareas si la historia no tiene fechas
        const subStarts = subItems.map(s=>s.fields?.customfield_10015).filter(Boolean);
        const subEnds   = subItems.map(s=>s.fields?.duedate).filter(Boolean);
        const minStart  = sStart || (subStarts.length ? subStarts.reduce((a,b)=>a<b?a:b) : null);
        const maxEnd    = sEnd   || (subEnds.length   ? subEnds.reduce((a,b)=>a>b?a:b)   : null);
        const inisHtml  = subInits.length
          ? `<span style="color:var(--blue);font-weight:700;letter-spacing:.3px">${subInits.join(', ')}</span>`
          : '';
        const dateRange = [fmtShort(minStart), fmtShort(maxEnd)].filter(Boolean).join(' → ');
        const dateHtml  = dateRange ? `<span style="color:var(--text-muted)">${dateRange}</span>` : '';
        sRightCol = [inisHtml, dateHtml].filter(Boolean).join(' ');
      } else {
        // Sin subtareas: usar asignado e fechas de la historia
        sRightCol = metaCol(sf.assignee?sf.assignee.displayName:'', sStart, sEnd);
      }
      storyRows+=`<div class="grow g-story-row">
        <div class="grow-lbl g-lbl-story" title="${esc(sNom)}">${esc(sNom)}</div>
        <div class="grow-track">${grid}${tl}${sBarHtml}</div>
        <div class="g-row-pct g-row-meta">${sRightCol}</div>
      </div>`;
      (sf._subtasks||[]).forEach(sub=>{
        const tf=sub.fields, tNom=tf.summary||sub.key, tAsig=tf.assignee?tf.assignee.displayName:'';
        const tStatus=tf.status?tf.status.name:'', tCls=ganttLegendCls(tStatus,'subtarea');
        const tStart=tf.customfield_10015||null, tEnd=tf.duedate||null;
        const tPos=barPos(tStart, tEnd);
        const tBarHtml=tPos?`<div class="g-bar ${tCls}" style="left:${tPos.l.toFixed(2)}%;width:${tPos.w.toFixed(2)}%"></div>`:'';
        const tRightCol=metaCol(tAsig, tStart, tEnd);
        storyRows+=`<div class="grow g-subtask-row">
          <div class="grow-lbl g-lbl-subtask" title="${esc(tNom)}">${esc(tNom)}</div>
          <div class="grow-track">${grid}${tl}${tBarHtml}</div>
          <div class="g-row-pct g-row-meta">${tRightCol}</div>
        </div>`;
      });
    });
  }
  // ── Tarjeta de bugs por estado ───────────────────────────
  // Pendiente = "Tareas por hacer" · En curso = "En curso" · Bloqueado = "Bloqueado" · Cerrado = "Cerrado"
  // Si no hay bugs, o si todos están cerrados, la tarjeta no se muestra.
  const bugCard = (()=>{
    if(!bugs.length) return '';
    const norm = s => (s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim();
    const cont = { pendiente:0, encurso:0, bloqueado:0, cerrado:0 };
    bugs.forEach(b=>{
      const st = norm(b.fields?.status?.name);
      if(st.includes('bloque') || st.includes('blocked'))            cont.bloqueado++;
      else if(st.includes('cerrado') || st.includes('closed'))       cont.cerrado++;
      else if(st.includes('en curso') || st.includes('progress'))    cont.encurso++;
      else if(st.includes('por hacer') || st.includes('to do'))      cont.pendiente++;
      else                                                           cont.pendiente++;
    });
    const abiertos = cont.pendiente + cont.encurso + cont.bloqueado;
    if(abiertos === 0) return '';
    const chip = (lbl, val, color) => `<div class="g-stat">
      <div class="g-stat-lbl">${lbl}</div>
      <div class="g-stat-val" style="color:${val>0?color:'var(--text-dim)'}">${val}</div>
    </div>`;
    return `
    <div style="margin-top:14px;padding:12px 14px;border:1px solid rgba(239,68,68,.28);border-radius:8px;background:rgba(239,68,68,.06)">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
        <span style="display:inline-block;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;letter-spacing:.03em;background:rgba(239,68,68,.15);color:#ef4444;border:1px solid rgba(239,68,68,.35)">BUGS</span>
        <span style="font-size:12px;color:var(--text-muted)">${bugs.length} registrado${bugs.length===1?'':'s'} · ${abiertos} abierto${abiertos===1?'':'s'}</span>
      </div>
      <div class="g-stats" style="margin:0">
        ${chip('Pendiente',  cont.pendiente, 'var(--text-muted)')}
        ${chip('En curso',   cont.encurso,   'var(--yellow)')}
        ${chip('Bloqueado',  cont.bloqueado, 'var(--red)')}
        ${chip('Cerrado',    cont.cerrado,   'var(--green)')}
      </div>
    </div>`;
  })();

  return `
    <div class="gantt-meta">
      <div class="gm-item"><span class="gm-lbl">Fecha inicio</span><span class="gm-val">${fmtD(e.fechaInicio)||'—'}</span></div>
      <div class="gm-item"><span class="gm-lbl">Fecha vencimiento</span><span class="gm-val">${fmtD(e.duedate)||'—'}</span></div>
      <div class="gm-item"><span class="gm-lbl">Duración</span><span class="gm-val">${dur>=0?dur+' días':'—'}</span></div>
      <div class="gm-item"><span class="gm-lbl">Estado</span><span class="gm-val"><span class="badge badge-${sbClass(e.status)}">${e.status}</span></span></div>
    </div>
    <div style="overflow-x:auto"><div class="gc">
      <div class="g-hdr">
        <div class="g-lc"></div>
        <div class="g-months">${months.map(m=>`<div class="g-month" style="left:${m.lp.toFixed(2)}%;width:${m.wp.toFixed(2)}%">${m.label}</div>`).join('')}</div>
        <div class="g-rc" style="text-align:right;font-size:10px;color:var(--text-dim);padding-left:8px">Recursos · Fechas</div>
      </div>
      ${epicRow}
      ${storyRows}
    </div></div>
    ${dur>0?`<div class="g-prog-row"><div class="g-prog-lbl"><span>Tiempo transcurrido</span><span>${pctT}%</span></div><div class="g-prog-track"><div class="g-prog-fill" style="width:${pctT}%;background:var(--text-dim)"></div></div></div>`:''}
    <div class="g-stats">
      <div class="g-stat"><div class="g-stat-lbl">Días transcurridos</div><div class="g-stat-val" style="color:var(--text-muted)">${elapsed}</div></div>
      <div class="g-stat"><div class="g-stat-lbl">Días restantes</div><div class="g-stat-val" style="color:${remaining===0?'var(--red)':'var(--blue)'}">${remaining}</div></div>
      <div class="g-stat"><div class="g-stat-lbl">% Desarrollo</div><div class="g-stat-val" style="color:${advColor}">${pctDev!==null?pctDev+'%':'—'}</div></div>
    </div>
    <div class="g-legend">
      <div class="g-legend-item"><div class="g-legend-dot" style="background:var(--green)"></div>Completado</div>
      <div class="g-legend-item"><div class="g-legend-dot" style="background:#b8860b"></div>En curso</div>
      <div class="g-legend-item"><div class="g-legend-dot" style="background:var(--text-dim)"></div>Pendiente</div>
      <div class="g-legend-item"><div class="g-legend-dot" style="background:#8b1a1a"></div>Bloqueado</div>
      <div class="g-legend-item"><div class="g-legend-dot" style="background:var(--red);width:2px;border-radius:0"></div>Hoy</div>
    </div>
    ${bugCard}
    ${(()=>{
      // Collect hours per assignee from all subtasks across all stories
      if(!stories||!stories.length) return '';
      const byPerson={};
      let regSeg=0; // horas registradas (Registro de actividad) en segundos
      const acum=(name,plan,seg)=>{
        if(!name) return;
        if(!byPerson[name]) byPerson[name]={name,hrs:0,seg:0};
        byPerson[name].hrs+=plan;
        byPerson[name].seg+=seg;
      };
      stories.forEach(story=>{
        const subs=story.fields._subtasks||[];
        subs.forEach(sub=>{
          const seg=sub.fields?.timespent||0;
          regSeg += seg;
          acum(sub.fields?.assignee?.displayName||'', sub.fields?.customfield_11136||0, seg);
        });
        // Also count story-level hours if no subtasks
        if(!subs.length){
          const seg=story.fields?.timespent||0;
          regSeg += seg;
          acum(story.fields?.assignee?.displayName||'', story.fields?.customfield_11136||0, seg);
        }
      });
      // Se incluye a quien tenga horas planificadas O registradas (antes se perdían
      // los recursos con subtareas sin "Horas estimadas" cargadas en Jira).
      const entries=Object.values(byPerson)
        .map(p=>({...p, real:+(p.seg/3600).toFixed(1)}))
        .filter(p=>p.hrs>0 || p.real>0)
        .sort((a,b)=>(b.hrs-a.hrs)||(b.real-a.real));
      if(!entries.length) return '';
      const totalHrs=entries.reduce((s,p)=>s+p.hrs,0);
      const rows=entries.map(p=>{
        const ini=p.name.trim().split(/\s+/).map(w=>w[0]||'').join('').toUpperCase();
        const sinPlan = p.hrs<=0;
        const pct  = sinPlan ? null : Math.round((p.real/p.hrs)*100);
        const barW = sinPlan ? 100 : Math.min(100, pct);
        const col  = sinPlan ? '#ef4444' : pct>100 ? '#ef4444' : pct>=85 ? '#F5B800' : '#3fb950';
        const lbl  = sinPlan ? 'Sin plan' : pct+'%';
        return `<div class="gpart-row">
          <div class="gpart-ini" style="background:${col}22;color:${col}">${esc(ini)}</div>
          <div class="gpart-name">${esc(p.name)}</div>
          <div class="gpart-bar-wrap" style="position:relative;border:1px solid var(--border);border-radius:5px;overflow:hidden">
            <div class="gpart-bar" style="width:${barW}%;background:${col};border-radius:0"></div>
            <span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;color:var(--text-primary);text-shadow:0 1px 2px rgba(0,0,0,.55)">${lbl}</span>
          </div>
          <div class="gpart-hrs" style="white-space:nowrap;min-width:130px;text-align:right">
            Plan ${sinPlan?'—':p.hrs+'h'} / <span style="color:${col};font-weight:700">Real ${p.real}h</span>
          </div>
        </div>`;
      }).join('');
      // ── Consumo: horas planificadas vs horas registradas (Registro de actividad) ──
      const regTotal  = +(regSeg/3600).toFixed(1);
      const pctCons   = totalHrs>0 ? Math.round((regTotal/totalHrs)*100) : 0;
      const excede    = regTotal > totalHrs;
      const dif       = +Math.abs(totalHrs - regTotal).toFixed(1);
      const colCons   = excede ? '#ef4444' : pctCons>=85 ? '#F5B800' : '#3fb950';
      const consumoHtml = `
        <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border)">
          <div style="display:flex;justify-content:space-between;align-items:baseline;font-size:11px;color:var(--text-muted);margin-bottom:6px">
            <span style="letter-spacing:.04em">CONSUMO DE HORAS</span>
            <span style="color:${colCons};font-weight:700;font-size:12px">${pctCons}%</span>
          </div>
          <div style="height:9px;border-radius:5px;background:var(--bg-hover);overflow:hidden">
            <div style="height:100%;width:${Math.min(100,pctCons)}%;background:${colCons};border-radius:5px"></div>
          </div>
          <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:8px;font-size:11px;color:var(--text-muted)">
            <span>Planificado <b style="color:var(--text-primary)">${totalHrs}h</b></span>
            <span>Registrado <b style="color:${colCons}">${regTotal}h</b></span>
            <span>${excede
              ? `Excedido en <b style="color:#ef4444">${dif}h</b>`
              : `Restan <b style="color:var(--text-primary)">${dif}h</b>`}</span>
          </div>
        </div>`;
      return `<div class="gpart-section">
        <div class="gpart-title">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/><path d="M21 21v-2a4 4 0 0 0-3-3.87"/></svg>
          PARTICIPACIÓN DE RECURSOS
        </div>
        ${rows}
        ${consumoHtml}
      </div>`;
    })()}
  `;
}

function buildDetail(e){
  const estatusHtml=e.estadoProyecto?`<div class="log-box">${esc(e.estadoProyecto)}</div>`:`<div class="log-box empty">Sin registros de estatus</div>`;
  const ctxHtml=e.contextoDesarrollo?`<div class="log-box" style="border-left-color:var(--blue)">${esc(e.contextoDesarrollo)}</div>`:`<div class="log-box empty">Sin contexto del desarrollo definido</div>`;
  const proxHtml=e.proximosPasos?`<div class="log-box">${esc(e.proximosPasos)}</div>`:`<div class="log-box empty">Sin próximos pasos definidos</div>`;
  return `
    <div class="log-section">
      <div class="log-title"><div class="log-title-bar" style="background:var(--blue)"></div>Estatus de Proyecto</div>
      ${estatusHtml}
      <div class="log-spacer"></div>
      <div class="log-title"><div class="log-title-bar" style="background:var(--blue)"></div>Contexto del desarrollo</div>
      ${ctxHtml}
      <div class="log-spacer"></div>
      <div class="log-title"><div class="log-title-bar"></div>Próximos pasos</div>
      ${proxHtml}
    </div>`;
}


// ── MODAL (Portafolio) ─────────────────────────────────────
let activeEpic=null, activeTab='gantt';
const epicStoriesCache={};

async function loadEpicStories(epicKey){
  if(epicStoriesCache[epicKey]!==undefined) return epicStoriesCache[epicKey];
  try{
    const resp=await Sesion.pedir('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'stories',epicKey})});
    if(!resp.ok) return null;
    const data=await resp.json();
    epicStoriesCache[epicKey]=data.stories||[];
    return epicStoriesCache[epicKey];
  }catch(err){ console.error('Error historias:',err); return null; }
}

function renderModalBody(){
  document.getElementById('modal-body').innerHTML =
    activeTab==='gantt' ? buildGantt(activeEpic) : buildDetail(activeEpic);
}

function openModal(key){
  activeEpic=epics.find(e=>e.key===key);
  if(!activeEpic) return;
  activeTab='gantt';
  document.getElementById('modal-key').textContent  = activeEpic.codigo||activeEpic.key;
  document.getElementById('modal-title').textContent = activeEpic.summary;
  document.getElementById('modal-desc').textContent = activeEpic.descripcion||'';
  const planV = activeEpic.planPct!==null ? Math.round(activeEpic.planPct*100)+'%' : '—';
  const realV = activeEpic.realPct!==null ? Math.round(activeEpic.realPct*100)+'%' : '—';
  document.getElementById('modal-hdr-pctwrap').innerHTML = `
    <div class="modal-hdr-pct"><div class="modal-hdr-pct-lbl">PLAN</div><div class="modal-hdr-pct-val">${planV}</div></div>
    <div class="modal-hdr-pct"><div class="modal-hdr-pct-lbl">REAL</div><div class="modal-hdr-pct-val" style="color:var(--blue)">${realV}</div></div>`;
  document.getElementById('modal-panel').className  = 'modal-panel w-gantt';
  document.querySelectorAll('.modal-tab').forEach(t=>t.classList.toggle('active',t.dataset.mtab==='gantt'));
  renderModalBody();
  document.getElementById('modal-overlay').classList.add('open');
  loadEpicStories(key).then(stories=>{
    if(activeEpic&&activeEpic.key===key&&activeTab==='gantt')
      document.getElementById('modal-body').innerHTML=buildGantt(activeEpic,stories);
  });
}

// Pestaña "Detalle" de la ventana de cada proyecto (Estatus de proyecto, Contexto del desarrollo y
// Próximos pasos). Se asegura aquí para no depender de la versión de index.html.
(function asegurarPestanaDetalle(){
  const body=document.getElementById('modal-body');
  if(!body || document.querySelector('.modal-tab[data-mtab="detail"]')) return;
  const estilo='cursor:pointer;padding:8px 14px;font-size:12px;font-weight:600;color:var(--text-muted);border-bottom:2px solid transparent;user-select:none';
  const crear=(mtab,txt)=>{ const t=document.createElement('div'); t.className='modal-tab'; t.dataset.mtab=mtab; t.textContent=txt; t.style.cssText=estilo; return t; };
  let barra=document.querySelector('.modal-tab')?.parentElement;
  if(!barra){
    barra=document.createElement('div');
    barra.className='modal-tabs';
    barra.style.cssText='display:flex;gap:4px;border-bottom:1px solid var(--border);padding:0 16px';
    barra.appendChild(crear('gantt','Cronograma'));
    body.parentNode.insertBefore(barra, body);
  }
  barra.appendChild(crear('detail','Detalle'));
  // Pestaña activa resaltada (para las pestañas creadas aquí)
  const css=document.createElement('style');
  css.textContent='.modal-tab.active{color:var(--blue)!important;border-bottom-color:var(--blue)!important}';
  document.head.appendChild(css);
})();

document.querySelectorAll('.modal-tab').forEach(t=>{
  t.addEventListener('click',()=>{
    activeTab=t.dataset.mtab;
    document.querySelectorAll('.modal-tab').forEach(x=>x.classList.toggle('active',x===t));
    document.getElementById('modal-panel').className='modal-panel '+(activeTab==='gantt'?'w-gantt':'w-detail');
    if(activeTab==='gantt'&&activeEpic){
      renderModalBody();
      const key=activeEpic.key;
      loadEpicStories(key).then(stories=>{
        if(activeEpic&&activeEpic.key===key&&activeTab==='gantt')
          document.getElementById('modal-body').innerHTML=buildGantt(activeEpic,stories);
      });
    } else { renderModalBody(); }
  });
});
document.getElementById('modal-close').addEventListener('click',()=>document.getElementById('modal-overlay').classList.remove('open'));
document.getElementById('modal-overlay').addEventListener('click',function(ev){ if(ev.target===this) this.classList.remove('open'); });


// ── RECURSOS ──────────────────────────────────────────────
(function initRecursos(){
  document.getElementById('rec-search').addEventListener('input', renderRecursos);
  const rDesde=document.getElementById('rec-rango-desde');
  const rHasta=document.getElementById('rec-rango-hasta');
  if(rDesde){ rDesde.addEventListener('change', renderRecursos); rDesde.addEventListener('input', renderRecursos); }
  if(rHasta){ rHasta.addEventListener('change', renderRecursos); rHasta.addEventListener('input', renderRecursos); }
  const rLimpiar=document.getElementById('rec-rango-limpiar');
  if(rLimpiar) rLimpiar.addEventListener('click', ()=>{
    if(rDesde) rDesde.value='';
    if(rHasta) rHasta.value='';
    renderRecursos();
  });
})();

let recHistoriasCache = [];

async function loadRecursos(){
  recursosLoaded=true;
  const info=document.getElementById('rec-table-info');
  if(info) info.textContent='Cargando recursos desde Jira...';
  try{
    const respRec=await Sesion.pedir('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'recursos'})});
    if(!respRec.ok) throw new Error('Error recursos '+respRec.status);
    const dataRec=await respRec.json();
    recHistoriasCache=dataRec.issues||[];

    // Asegurar que capRows (horas registradas, misma fuente que Capacity) esté cargado — sin duplicar el fetch si ya se cargó
    if(!capacityLoaded) await loadCapacity();

    recomputeRecursos();

    // Populate área pills
    const areas=[...new Set(recursos.map(r=>r.area).filter(Boolean))].sort();
    const areaWrap=document.getElementById('rec-area-btns');
    if(areaWrap){
      areaWrap.innerHTML=areas.map(a=>`<button class="rec-area-btn" data-area="${esc(a)}">${esc(a)}</button>`).join('');
      areaWrap.querySelectorAll('.rec-area-btn').forEach(btn=>{
        btn.addEventListener('click',()=>{
          const active=btn.classList.contains('active');
          areaWrap.querySelectorAll('.rec-area-btn').forEach(b=>b.classList.remove('active'));
          if(!active) btn.classList.add('active');
          renderRecursos();
        });
      });
    }
    // Populate país select
    const paises=[...new Set(recursos.map(r=>r.pais).filter(Boolean))].sort();
    const paisSel=document.getElementById('rec-pais-sel');
    if(paisSel) paisSel.innerHTML=`<option value="">Todos los países</option>`+paises.map(p=>`<option>${p}</option>`).join('');

    // Populate dropdown de usuarios (checkbox múltiple)
    const usuarios=[...new Set(recursos.map(r=>r.nombre).filter(Boolean))].sort();
    const userPanel=document.getElementById('rec-user-dd-panel');
    const userBtn=document.getElementById('rec-user-dd-btn');
    const userCount=document.getElementById('rec-user-dd-count');
    if(userPanel){
      userPanel.innerHTML=usuarios.map(u=>`<label class="rec-user-dd-item"><input type="checkbox" class="rec-user-cb" value="${esc(u)}">${esc(u)}</label>`).join('');
      userPanel.querySelectorAll('.rec-user-cb').forEach(cb=>{
        cb.addEventListener('change',()=>{
          const n=userPanel.querySelectorAll('.rec-user-cb:checked').length;
          if(userCount) userCount.textContent = n>0 ? `(${n})` : '';
          renderRecursos();
        });
      });
    }
    if(userBtn && userPanel){
      userBtn.addEventListener('click',(ev)=>{ ev.stopPropagation(); userPanel.classList.toggle('open'); });
      document.addEventListener('click',(ev)=>{ if(!document.getElementById('rec-user-dd')?.contains(ev.target)) userPanel.classList.remove('open'); });
    }

    // Populate dropdown de Estado (checkbox múltiple), con los estados reales de las subtareas
    const estadosSet = new Set();
    recursos.forEach(r=> (r.proyectosMes||[]).forEach(p=> (p.tareas||[]).forEach(t=> { if(t.status) estadosSet.add(t.status); })));
    // Estados actuales del flujo de subtareas, en orden; los históricos que
    // aún aparezcan en los datos se listan al final para no perderlos de vista.
    const SUB_BASE = ['Pendiente','En curso','Cerrado','Blocked'];
    const estados = [...SUB_BASE, ...[...estadosSet].filter(x=>!SUB_BASE.includes(x)).sort()];
    const statusPanel=document.getElementById('rec-status-dd-panel');
    const statusBtn=document.getElementById('rec-status-dd-btn');
    const statusCount=document.getElementById('rec-status-dd-count');
    if(statusPanel){
      statusPanel.innerHTML=estados.map(s=>`<label class="rec-user-dd-item"><input type="checkbox" class="rec-status-cb" value="${esc(s)}">${esc(s)}</label>`).join('');
      statusPanel.querySelectorAll('.rec-status-cb').forEach(cb=>{
        cb.addEventListener('change',()=>{
          const n=statusPanel.querySelectorAll('.rec-status-cb:checked').length;
          if(statusCount) statusCount.textContent = n>0 ? `(${n})` : '';
          renderRecursos();
        });
      });
    }
    if(statusBtn && statusPanel){
      statusBtn.addEventListener('click',(ev)=>{ ev.stopPropagation(); statusPanel.classList.toggle('open'); });
      document.addEventListener('click',(ev)=>{ if(!document.getElementById('rec-status-dd')?.contains(ev.target)) statusPanel.classList.remove('open'); });
    }

    document.getElementById('rec-limpiar-btn').addEventListener('click',()=>{
      document.getElementById('rec-search').value='';
      document.querySelectorAll('.rec-area-btn').forEach(b=>b.classList.remove('active'));
      if(paisSel) paisSel.value='';
      if(userPanel){ userPanel.querySelectorAll('.rec-user-cb').forEach(cb=>cb.checked=false); if(userCount) userCount.textContent=''; }
      if(statusPanel){ statusPanel.querySelectorAll('.rec-status-cb').forEach(cb=>cb.checked=false); if(statusCount) statusCount.textContent=''; }
      renderRecursos();
    });
    document.getElementById('rec-pais-sel').addEventListener('change', renderRecursos);
  }catch(err){
    console.error('Error recursos:', err);
    if(info) info.textContent='Error al cargar recursos: '+err.message;
  }
}

// Días del mes seleccionado (para las columnas de la matriz Bloque 1 y para recalcular al cambiar la fecha de corte)
let recAnioActual = TODAY.getFullYear();
let recMesActual  = TODAY.getMonth();

function recomputeRecursos(){
  const historias = recHistoriasCache;
  const CAPACITY=168;
  const today=new Date(); today.setHours(0,0,0,0);
  const fechaCorteEl=document.getElementById('rec-fecha-corte');
  const fechaCorte=fechaCorteEl&&fechaCorteEl.value?new Date(fechaCorteEl.value+'T12:00:00'):today;
  const mesActual=fechaCorte.getMonth();
  const anioActual=fechaCorte.getFullYear();
  recMesActual=mesActual; recAnioActual=anioActual;
  const diasMes=new Date(anioActual,mesActual+1,0).getDate();
  const diaCorte=fechaCorte.getDate();
  const horasTranscurridas=Math.round((diaCorte/diasMes)*CAPACITY);
  const horasFuturas=CAPACITY-horasTranscurridas;
  const mesNombre=fechaCorte.toLocaleDateString('es-PE',{month:'long',year:'numeric'});
  const avanceMes=Math.round((diaCorte/diasMes)*100);
  const infoBar=document.getElementById('rec-corte-info');
  if(infoBar) infoBar.innerHTML=`<span style="color:var(--text-muted);font-size:12px">
    ${mesNombre} &nbsp;|&nbsp; Capacidad: <span style="color:var(--blue)">${CAPACITY}h</span>
    &nbsp;|&nbsp; Transcurridas: <span style="color:var(--text-muted)">${horasTranscurridas}h</span>
    &nbsp;|&nbsp; Futuras: <span style="color:var(--yellow)">${horasFuturas}h</span>
    &nbsp;|&nbsp; Avance mes: <span style="color:var(--green)">${avanceMes}%</span></span>`;

  const byPerson={};
  historias.forEach(h=>{
    const f=h.fields;
    const nombre=f.assignee?f.assignee.displayName:'Sin asignar';
    const horasEst=f.customfield_11136||0;
    const horasPend=f.customfield_11137||0;
    const horasCerr=Math.max(0,horasEst-horasPend);
    const epica=f._epicaParent||null;
    const tareaPadre=f._tareaParent||null;
    // Si la subtarea no llega a una épica (tarea padre sin épica), NO se descarta:
    // se agrupa bajo su tarea padre para que siga siendo visible en Recursos.
    const epicaKey=epica?epica.key:(tareaPadre?tareaPadre.key:'SIN-EPICA');
    const epicaNom=epica?(epica.summary||epica.key):(tareaPadre?`Sin épica · ${tareaPadre.summary||tareaPadre.key}`:'Sin épica');
    const epicaCodigo=epica?.codigo||epicaKey;
    let epicaContexto=epica?.contexto||null;
    if(epicaContexto && typeof epicaContexto==='object') epicaContexto = adfToText(epicaContexto).trim();
    const area=f.customfield_10930?f.customfield_10930.value:null;
    const pais=f.customfield_10592?f.customfield_10592.value:null;
    const bloq=f.customfield_11003?f.customfield_11003.value:null;
    const status=f.status?f.status.name:'';
    const isDone=esEstadoCerrado(status);
    if(!byPerson[nombre]) byPerson[nombre]={nombre,area,pais,horasEst:0,horasPend:0,horasCerr:0,totalHistorias:0,entregasPend:0,bloqueantes:0,epicasMap:{}};
    const p=byPerson[nombre];
    p.horasEst+=horasEst; p.horasPend+=horasPend; p.horasCerr+=horasCerr;
    p.totalHistorias++;
    if(!isDone) p.entregasPend++;
    if(bloq==='Si') p.bloqueantes++;
    if(area&&!p.area) p.area=area;
    if(pais&&!p.pais) p.pais=pais;
    if(epicaKey){
      if(!p.epicasMap[epicaKey]) p.epicasMap[epicaKey]={key:epicaKey,nombre:epicaNom,codigo:epicaCodigo,contexto:epicaContexto,epicaFechaInicio:epica?.fechaInicio||null,epicaFechaFin:epica?.fechaFin||null,horasEst:0,horasPend:0,actividades:0,pendientes:0,tareas:[]};
      p.epicasMap[epicaKey].horasEst+=horasEst; p.epicasMap[epicaKey].horasPend+=horasPend;
      p.epicasMap[epicaKey].actividades++;
      if(!isDone) p.epicasMap[epicaKey].pendientes++;
      const tareaParentKey = f._tareaParent?.key || null;
      const responsable = f.assignee ? (findNomenclaturaByNombre(f.assignee.displayName)?.nombre || f.assignee.displayName) : null;
      p.epicasMap[epicaKey].tareas.push({key:h.key,nombre:f.summary||h.key,status,isDone,horasEst,horasPend,fechaInicio:f.customfield_10015||null,fechaFin:f.duedate||null,fecha:f.customfield_10015||f.duedate||null,updated:f.updated||null,tareaParentKey,responsable,esBug:!!f._esBug,
        regMin:Math.round((f.timespent||0)/60)});   // horas del Registro de actividad de Jira, en minutos
    }
  });

  recursos = Object.values(byPerson).map(p => {
    const nom = findNomenclaturaByNombre(p.nombre);
    const nombreCompleto = nom?.nombre || p.nombre;
    const pais = nom?.pais || p.pais;
    const area = nom?.area || p.area;

    // Horas Planificadas del mes = días laborables (sin fines de semana, feriados del país ni vacaciones) × 8h
    const diasLab = diasLaborablesDelMes(anioActual, mesActual, pais, nombreCompleto);
    const horasPlanificadas = diasLab.length * 8;

    // Horas Registradas del mes = misma fuente que Capacity (capRows), sin recalcular
    const ymPrefix = `${anioActual}-${String(mesActual+1).padStart(2,'0')}`;
    const horasRegistradas = capRows
      .filter(r => (findNomenclaturaByNombre(r.persona)?.nombre || r.persona) === nombreCompleto && r.fecha && r.fecha.startsWith(ymPrefix))
      .reduce((s,r) => s + r.horas, 0);
    const horasDisponibles = Math.max(0, horasPlanificadas - horasRegistradas);

    // Proyectos del mes: distribuir horas estimadas de cada subtarea entre su fecha inicio y fin, contando solo el mes filtrado.
    // También se guarda el set de días asignados a cada proyecto, para la matriz día a día del Bloque 1.
    // Y el detalle de tareas del mes (con su porción de horas), para que el popup "Ver" coincida con la matriz.
    const proyectosMes = Object.values(p.epicasMap).map(e => {
      // Se incluyen TODAS las subtareas del proyecto, sin filtrar por mes ni por si tienen fechas cargadas —
      // así ninguna subtarea se pierde por falta de fecha o por inconsistencias de datos en Jira.
      const tareasMes = (e.tareas||[]).map(t => ({...t, horasMes:t.horasEst}));
      const horasMes = tareasMes.reduce((s,t)=>s+t.horasEst,0);
      const horasPendMes = tareasMes.reduce((s,t)=>s+t.horasPend,0);
      const pendientesMes = tareasMes.filter(t=>!t.isDone).length;
      return {
        key:e.key, nombre:e.nombre, codigo:e.codigo||e.key, contexto:e.contexto||null,
        epicaFechaInicio:e.epicaFechaInicio||null, epicaFechaFin:e.epicaFechaFin||null,
        horas:+horasMes.toFixed(1),
        actividades:tareasMes.length, pendientes:pendientesMes, horasPend:+horasPendMes.toFixed(1),
        tareas:tareasMes,
      };
    }).filter(pr => pr.actividades > 0 && !SPECIAL_EPIC_KEYS.includes(pr.key)).sort((a,b)=>b.horas-a.horas);

    const proyectosMesCount = proyectosMes.length;
    const horasPendMesTotal = +proyectosMes.reduce((s,pr)=>s+pr.horasPend,0).toFixed(1);
    const entregasPendMesTotal = proyectosMes.reduce((s,pr)=>s+pr.pendientes,0);

    return {
      nombre:nombreCompleto, area, pais,
      proyectos:proyectosMesCount,
      horasPend:horasPendMesTotal, horasTotal:p.horasEst, horasCerr:p.horasCerr,
      horasLibre:Math.max(0,CAPACITY-p.horasEst),
      entregasPend:entregasPendMesTotal, bloqueantes:p.bloqueantes,
      proyectosDetalle:Object.values(p.epicasMap).map(e=>({key:e.key,codigo:e.codigo||e.key,nombre:e.nombre,horasTotal:e.horasEst,horasPend:e.horasPend,actividades:e.actividades,pendientes:e.pendientes,tareas:e.tareas||[]})).sort((a,b)=>b.horasTotal-a.horasTotal),
      horasPlanificadas, horasRegistradas:+horasRegistradas.toFixed(1), horasDisponibles:+horasDisponibles.toFixed(1), proyectosMes,
    };
  }).filter(r=>r.nombre!=='Sin asignar').sort((a,b)=>b.horasPend-a.horasPend);

  renderRecursos();
}

function renderRecursos(){
  const search=(document.getElementById('rec-search')?.value||'').toLowerCase();
  const activeAreaBtn=document.querySelector('.rec-area-btn.active');
  const area=activeAreaBtn?activeAreaBtn.dataset.area:'';
  const pais=document.getElementById('rec-pais-sel')?.value||'';
  const usuariosSel=[...document.querySelectorAll('.rec-user-cb:checked')].map(cb=>cb.value);

  let filtered=recursos.filter(r=>{
    if(area&&r.area!==area) return false;
    if(pais&&r.pais!==pais) return false;
    if(usuariosSel.length && !usuariosSel.includes(r.nombre)) return false;
    return true;
  });

  const sk=(id,v)=>{const el=document.getElementById(id);if(el)el.textContent=v;};
  sk('rec-kpi-total',filtered.length||'—');

  const info=document.getElementById('rec-table-info');
  if(info) info.textContent=`Mostrando ${filtered.length} de ${recursos.length} recursos`;

  const rangoDesde = document.getElementById('rec-rango-desde')?.value || '';
  const rangoHasta = document.getElementById('rec-rango-hasta')?.value || '';
  const hayRango = !!(rangoDesde || rangoHasta);

  // ── Calcular horas por recurso (para ordenar y para el gráfico), respetando el rango Desde/Hasta si está activo ──
  const estadosSel=[...document.querySelectorAll('.rec-status-cb:checked')].map(cb=>cb.value);
  function tareasDeRecursoFiltradas(r){
    let todas = [];
    (r.proyectosMes||[]).forEach(p=>{
      (p.tareas||[]).forEach(t=> todas.push({...t, _proyecto:p}));
    });
    if(search){
      const rCoincide = r.nombre.toLowerCase().includes(search);
      if(!rCoincide){
        todas = todas.filter(t => t._proyecto.nombre.toLowerCase().includes(search) || (t._proyecto.codigo||'').toLowerCase().includes(search));
      }
    }
    if(hayRango){
      todas = todas.filter(t=>{
        // Se muestran TODAS las subtareas y bugs registrados en Jira, tengan o no
        // horas estimadas/registradas. Una tarea sin fechas cargadas no se descarta:
        // no hay dato para excluirla, y ocultarla la haría invisible en Recursos.
        if(!t.fechaInicio && !t.fechaFin) return true;
        // Criterio de solapamiento (no de contención): basta con que la tarea
        // toque el rango. Antes se exigía que empezara y terminara dentro de él,
        // lo que dejaba fuera cualquier tarea que cruzara los límites.
        const ini = t.fechaInicio || t.fechaFin;
        const fin = t.fechaFin    || t.fechaInicio;
        if(rangoHasta && ini > rangoHasta) return false;
        if(rangoDesde && fin < rangoDesde) return false;
        return true;
      });
    }
    if(estadosSel.length){
      todas = todas.filter(t => estadosSel.includes(t.status));
    }
    return todas;
  }

  const recursosConHoras = filtered.map(r=>{
    const tareas = tareasDeRecursoFiltradas(r);
    // Horas del Registro de actividad de Jira (misma fuente que la columna Horas de las tareas)
    const regMin = tareas.reduce((s,t)=>s+(t.regMin||0),0);
    const horas = +(regMin/60).toFixed(1);
    return { r, tareas, horas, regMin };
  }).sort((a,b)=>b.horas-a.horas);

  // ── Bloque 1: gráfico "Ocupabilidad de recurso (horas)" ──
  const chartWrap=document.getElementById('rec-chart-wrap');
  if(chartWrap){
    if(!filtered.length){
      chartWrap.innerHTML = '';
    } else {
      // Tope = días hábiles del rango × 8h (sin fines de semana, feriados del país ni vacaciones).
      // Sin rango, se usa el mes de la fecha de corte.
      const mesIni = `${recAnioActual}-${String(recMesActual+1).padStart(2,'0')}-01`;
      const mesFin = `${recAnioActual}-${String(recMesActual+1).padStart(2,'0')}-${String(new Date(recAnioActual,recMesActual+1,0).getDate()).padStart(2,'0')}`;
      let capDesde = rangoDesde || (rangoHasta ? rangoHasta.slice(0,8)+'01' : mesIni);
      let capHasta = rangoHasta;
      if(!capHasta){
        const [yy,mm] = (rangoDesde || mesIni).split('-').map(Number);
        capHasta = rangoDesde ? `${yy}-${String(mm).padStart(2,'0')}-${String(new Date(yy,mm,0).getDate()).padStart(2,'0')}` : mesFin;
      }
      const capacidadDe = r => {
        if(capHasta < capDesde) return 0;
        let dias = 0;
        let [y,m] = capDesde.split('-').map(Number); m--;
        const [yF,mF] = capHasta.split('-').map(Number);
        while(y < yF || (y === yF && m <= mF-1)){
          dias += diasLaborablesDelMes(y, m, r.pais, r.nombre).filter(iso => iso >= capDesde && iso <= capHasta).length;
          m++; if(m > 11){ m = 0; y++; }
        }
        return dias * 8;
      };
      const fmtHoras = h => (Math.round(h*10)/10).toLocaleString('es-PE',{maximumFractionDigits:1});
      const CHART_PERSONAS = ['Steven Díaz','Javier Carrillo','Daniel Valencia','Alexander Romero','Henry Salazar','Andrés Medina','Eric Cacho'];
      const conHoras = recursosConHoras.filter(x=>CHART_PERSONAS.includes(x.r.nombre));

      function colorPorHoras(h, cap){
        return h >= cap ? '#2ecc71' : '#f1c40f';
      }

      chartWrap.innerHTML = `<div class="rec-chart-title">Ocupabilidad de recurso (horas)</div>` +
        conHoras.map(x=>{
          const cap = capacidadDe(x.r);
          const pct = cap ? Math.min(100, Math.round(x.horas / cap * 100)) : 0;
          const color = colorPorHoras(x.horas, cap);
          return `<div class="rec-chart-row">
            <span class="rec-chart-label" title="${esc(x.r.nombre)}">${esc(x.r.nombre)}</span>
            <div class="rec-chart-track"><div class="rec-chart-fill" style="width:${pct}%;background:${color}"></div></div>
            <span class="rec-chart-val" style="white-space:nowrap;flex-shrink:0;min-width:max-content">${fmtHoras(x.horas)}h / ${fmtHoras(cap)}h</span>
          </div>`;
        }).join('');
    }
  }

  // ── Bloque 2: tarjetas por RECURSO, ordenadas de mayor a menor ocupabilidad ──
  const cardsWrap=document.getElementById('rec-cards-wrap');
  if(cardsWrap){
    if(!filtered.length){
      cardsWrap.innerHTML = `<div class="rec-empty">${recursos.length===0?'Los datos de recursos se cargarán al abrir esta pestaña':'Sin resultados para los filtros aplicados'}</div>`;
    } else {
      const bloques = recursosConHoras.map(({r, tareas})=>{
        if((hayRango || search || estadosSel.length) && !tareas.length) return null; // sin coincidencias: no mostrar este recurso

        // Agrupar las tareas de este recurso por proyecto, preservando el orden de aparición
        const porProyecto = [];
        const idxPorKey = {};
        tareas.forEach(t=>{
          const p = t._proyecto;
          if(!(p.key in idxPorKey)){ idxPorKey[p.key] = porProyecto.length; porProyecto.push({ proyecto:p, tareas:[] }); }
          porProyecto[idxPorKey[p.key]].tareas.push(t);
        });

        const subBloques = porProyecto.map(({proyecto:p, tareas:tareasProy})=>{
          const tareasOrdenadas = tareasProy.slice().sort((a,b)=>{
            if(!a.fechaInicio && !b.fechaInicio) return 0;
            if(!a.fechaInicio) return 1;
            if(!b.fechaInicio) return -1;
            return a.fechaInicio.localeCompare(b.fechaInicio);
          });
          const tareasRows = tareasOrdenadas.map(t=>{
            const st = clsActStatus(t.status);
            const bugBadge = t.esBug
              ? `<span title="Levantamiento de bug" style="display:inline-block;padding:1px 6px;margin-right:6px;border-radius:4px;font-size:10px;font-weight:700;letter-spacing:.03em;background:rgba(239,68,68,.15);color:#ef4444;border:1px solid rgba(239,68,68,.35);vertical-align:middle">BUG</span>`
              : '';
            return `<tr>
              <td><span class="rec-tarea-nombre" onclick="this.classList.toggle('expandida')">${bugBadge}${esc(t.nombre)}</span></td>
              <td>${t.responsable?`<a href="#" onclick="verRecurso('${esc(t.responsable)}');return false" style="color:var(--blue);text-decoration:none">${esc(t.responsable)}</a>`:'—'}</td>
              <td>${fmtD(t.fechaInicio)||'—'}</td>
              <td>${fmtD(t.fechaFin)||'—'}</td>
              <td>${t.regMin?fmtHM(t.regMin):'—'}</td>
              <td><span class="det-badge det-badge-${st.cls}">${esc(t.status||st.label)}</span></td>
            </tr>`;
          }).join('');

          return `<div class="rec-proj-block">
            <div class="rec-proj-left">
              <div class="rec-proj-block-header">
                <a href="${JIRA_BASE}${esc(p.key)}" target="_blank" style="color:var(--blue);text-decoration:none">${esc(p.codigo)}</a> · ${esc(p.nombre)}
              </div>
              <div class="rec-proj-fechas">${fmtD(p.epicaFechaInicio)||'—'} → ${fmtD(p.epicaFechaFin)||'—'}</div>
              <div class="rec-proj-contexto"><strong>Contexto del desarrollo:</strong><br>${esc(p.contexto||'—')}</div>
            </div>
            <div class="rec-proj-right">
              <table class="rec-tarea-tbl">
                <colgroup>
                  <col style="width:30%"><col style="width:16%"><col style="width:13%"><col style="width:13%"><col style="width:10%"><col style="width:18%">
                </colgroup>
                <thead><tr>
                  <th>Tarea</th><th>Responsable</th><th>Inicio</th><th>Fin</th><th>Horas</th><th>Estado</th>
                </tr></thead>
                <tbody>${tareasRows}</tbody>
              </table>
            </div>
          </div>`;
        }).join('');

        return `<div class="rec-card">
          ${subBloques}
        </div>`;
      }).filter(Boolean);

      cardsWrap.innerHTML = bloques.length ? bloques.join('') : '<div class="rec-card-proj-empty">Sin resultados para los filtros aplicados</div>';
    }
  }
}

// ── RECURSO DETAIL MODAL ───────────────────────────────────
function verRecurso(nombre){
  const r=recursos.find(x=>x.nombre===nombre);
  if(!r) return;
  activeRecIdx=recursos.indexOf(r);
  document.getElementById('rec-modal-name').textContent=r.nombre;
  document.getElementById('rec-modal-area').textContent=r.area||'—';
  const proyectos=r.proyectosMes||[];
  const totalHrs=proyectos.reduce((a,p)=>a+(p.horas||0),0);
  const statsHtml=`<div class="rec-modal-stats">
    <div class="rec-modal-stat"><div class="rec-modal-stat-val c-blue">${r.proyectos}</div><div class="rec-modal-stat-lbl">Proyectos</div></div>
    <div class="rec-modal-stat"><div class="rec-modal-stat-val" style="color:${r.horasPend>=40?'var(--red)':r.horasPend>=20?'var(--yellow)':'var(--green)'}">${r.horasPend}h</div><div class="rec-modal-stat-lbl">Horas Pend.</div></div>
    <div class="rec-modal-stat"><div class="rec-modal-stat-val" style="color:${r.entregasPend>10?'var(--red)':'var(--green)'}">${r.entregasPend}</div><div class="rec-modal-stat-lbl">Entregas Pend.</div></div>
  </div>`;
  let partRows=proyectos.length&&totalHrs>0
    ? proyectos.map(p=>{const pct=Math.round((p.horas/totalHrs)*100);return`<div class="rec-part-row"><span class="rec-part-name" title="${esc(p.nombre)}">${esc(p.nombre)}</span><div class="rec-part-bar-wrap"><div class="rec-part-bar-fill" style="width:${pct}%"></div></div><span class="rec-part-pct">${pct}%</span><span class="rec-part-hrs">${p.horas}h</span></div>`;}).join('')+`<div class="rec-part-total">Total: ${totalHrs}h</div>`
    : '<div style="color:var(--text-dim);font-size:12px">Sin datos este mes</div>';
  let projCards=proyectos.length
    ? proyectos.map((p,i)=>`<div class="rec-proj-card">
        <div class="rec-proj-card-left">
          <div class="rec-proj-card-name">${esc(p.nombre)}</div>
          <div class="rec-proj-card-meta">${p.actividades} act · ${p.horas}h · ${p.horasPend}h pend.</div>
        </div>
        <span class="rec-proj-pend-badge ${p.pendientes>0?'has-pend':'no-pend'}">${p.pendientes} pend.</span>
        <button class="rec-proj-link" title="Ver detalle" onclick="verProyecto(${i});event.stopPropagation()">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
        </button>
      </div>`).join('')
    : '<div style="color:var(--text-dim);font-size:12px">Sin proyectos registrados</div>';
  document.getElementById('rec-modal-body').innerHTML=`${statsHtml}
    <div style="margin-bottom:20px">
      <div class="rec-section-title"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>Participación por proyecto</div>
      ${partRows}
    </div>
    <div>
      <div class="rec-section-title"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>Proyectos · Actividades</div>
      ${projCards}
    </div>`;
  document.getElementById('rec-modal-overlay').classList.add('open');
}

// Estados de cierre, en cualquier variante de escritura
function esEstadoCerrado(status){
  return ['finalizada','finalizado','cerrado','cerrada','produccion',
          'en produccion','done','closed'].includes(ganttNorm(status));
}

// Clasificación de estado de actividades en detalle de proyecto
function clsActStatus(status) {
  const s = ganttNorm(status);
  if(esEstadoCerrado(s))                                      return { label:'Cerrado',    cls:'done' };
  if(['blocked','bloqueado'].includes(s))                     return { label:'Bloqueado',  cls:'bloq' };
  if(['en curso','review','in review','en revision','en proceso','in progress'].includes(s))
                                                              return { label:'En proceso', cls:'open' };
  return { label:'Pendiente', cls:'pend' }; // Pendiente, Tareas por hacer, Backlog
}

function verProyecto(epicIdx){
  const r=recursos[activeRecIdx]; if(!r) return;
  const p=(r.proyectosMes||[])[epicIdx]; if(!p) return;
  const epicaGlobal=epics.find(e=>e.key===p.key);
  const estado=epicaGlobal?epicaGlobal.status:'—';
  const area=epicaGlobal?epicaGlobal.area:(r.area||'—');
  const sponsor=epicaGlobal?epicaGlobal.sponsor:'—';
  const avance=epicaGlobal?(epicaGlobal.planPct!=null&&epicaGlobal.realPct!=null
    ?Math.round(epicaGlobal.realPct*100)+'% / Plan '+Math.round(epicaGlobal.planPct*100)+'%'
    :epicaGlobal.pctDesarrollo!=null?Math.round(epicaGlobal.pctDesarrollo*100)+'%':'—'):'—';
  const fin=epicaGlobal?fmtD(epicaGlobal.duedate):'—';
  const desvioPct=epicaGlobal&&epicaGlobal.desvioPct!=null?Math.round(epicaGlobal.desvioPct*100):null;
  const desvColor=desvioPct===null?'var(--text-muted)':desvioPct<-10?'var(--red)':desvioPct<-5?'var(--yellow)':'var(--green)';
  const sbCls={'Backlog':'backlog','Análisis':'analisis','Desarrollo':'desarrollo','Pruebas':'pruebas','Producción':'produccion','Planificado':'planificado','Stand by':'standby','Desestimado':'desestimado'}[estado]||'backlog';
  const tareas=(p.tareas||[]).slice().sort((a,b)=>(b.updated||b.fecha||'').localeCompare(a.updated||a.fecha||''));
  const tareasHtml=tareas.length
    ?tareas.map(t=>{ const st=clsActStatus(t.status); return `<div class="det-task-row"><span class="det-task-date">${fmtD(t.fecha)||'—'}</span><span class="det-task-name" title="${esc(t.nombre)}">${esc(t.nombre)}</span><span class="det-task-hrs">${t.horasEst}h</span><span class="det-task-status"><span class="det-badge det-badge-${st.cls}">${esc(t.status||st.label)}</span></span></div>`; }).join('')
    :'<div style="color:var(--text-muted);font-size:12px;padding:8px 0">Sin actividades registradas</div>';
  document.getElementById('det-title').textContent=p.nombre;
  document.getElementById('det-body').innerHTML=`
    <div class="det-stats">
      <div class="det-stat"><div class="det-stat-val" style="color:var(--blue)">${p.actividades}</div><div class="det-stat-lbl">Actividades</div></div>
      <div class="det-stat"><div class="det-stat-val" style="color:${p.horasPend>=40?'var(--red)':p.horasPend>=20?'var(--yellow)':'var(--green)'}">${p.horasPend}h</div><div class="det-stat-lbl">Horas Pend.</div></div>
      <div class="det-stat"><div class="det-stat-val" style="color:var(--blue)">${p.horas}h</div><div class="det-stat-lbl">Horas del mes</div></div>
    </div>
    <div class="det-sec">
      <div class="det-sec-title"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>Proyecto</div>
      <div class="det-field"><span class="det-lbl">Estado</span><span class="det-val"><span class="badge badge-${sbCls}">${esc(estado)}</span></span></div>
      <div class="det-field"><span class="det-lbl">Área</span><span class="det-val">${esc(area)||'—'}</span></div>
      <div class="det-field"><span class="det-lbl">Sponsor</span><span class="det-val">${esc(sponsor)||'—'}</span></div>
      <div class="det-field"><span class="det-lbl">Avance</span><span class="det-val">${avance}</span></div>
      <div class="det-field"><span class="det-lbl">Fin</span><span class="det-val">${fin||'—'}</span></div>
      <div class="det-field"><span class="det-lbl">Desvío</span><span class="det-val" style="color:${desvColor};font-weight:600">${desvioPct!==null?desvioPct+'%':'—'}</span></div>
    </div>
    <div class="det-sec">
      <div class="det-sec-title"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>Actividades de ${esc(r.nombre)}</div>
      ${tareasHtml}
    </div>`;
  document.getElementById('det-panel').classList.add('open');
}

function closeDetModal(){ document.getElementById('det-panel')?.classList.remove('open'); }
function closeRecModal(){ document.getElementById('rec-modal-overlay')?.classList.remove('open'); }

document.getElementById('det-close').addEventListener('click', ev=>{ ev.stopPropagation(); closeDetModal(); });
document.getElementById('rec-modal-close').addEventListener('click', ev=>{ ev.stopPropagation(); closeRecModal(); });
document.getElementById('rec-modal-overlay').addEventListener('click', function(ev){ if(ev.target===this) closeRecModal(); });

document.addEventListener('keydown', ev=>{
  if(ev.key!=='Escape') return;
  const det=document.getElementById('det-panel');
  if(det&&det.classList.contains('open')){ closeDetModal(); return; }
  const rec=document.getElementById('rec-modal-overlay');
  if(rec&&rec.classList.contains('open')){ closeRecModal(); return; }
  const mo=document.getElementById('modal-overlay');
  if(mo&&mo.classList.contains('open')) mo.classList.remove('open');
});

// ── ROW CLICK portafolio ────────────────────────────────────
document.getElementById('table-body').addEventListener('click', ev=>{
  const tr=ev.target.closest('tr[data-key]');
  if(tr&&!ev.target.closest('a,button')) openModal(tr.dataset.key);
});

// ═══════════════════════════════════════════════════════════
//  CAPACITY TAB  — Calendario de capacidad por recurso
// ═══════════════════════════════════════════════════════════

const NOMENCLATURA = {
  'AM':  { nombre: 'Andrés Medina',      pais: 'Mexico',    area: 'Desarrollo' },
  'JC':  { nombre: 'Javier Carrillo',    pais: 'Mexico',    area: 'Desarrollo' },
  'EC':  { nombre: 'Eric Cacho',         pais: 'Mexico',    area: 'Desarrollo' },
  'HS':  { nombre: 'Henry Salazar',      pais: 'Colombia',  area: 'Desarrollo' },
  'DV':  { nombre: 'Daniel Valencia',    pais: 'Colombia',  area: 'Desarrollo' },
  'SD':  { nombre: 'Steven Díaz',        pais: 'Colombia',  area: 'Desarrollo', alias: ['stiven d','stiven diaz','steven d'] },
  'AR':  { nombre: 'Alexander Romero',   pais: 'Peru',      area: 'Desarrollo' },
  'HR':  { nombre: 'Hamhner Remuzgo',    pais: 'Peru',      area: 'Soporte TI', alias: ['soporte efletexia'] },
  'AA':  { nombre: 'Abel Alva',          pais: 'Peru',      area: 'PMO' },
  'RP':  { nombre: 'Roxana Peralta',     pais: 'Peru',      area: 'PM' },
  'ALL': { nombre: 'Alberto Llosa',      pais: 'Peru',      area: 'PM' },
  'FF':  { nombre: 'Farah Fidel',        pais: 'Mexico',    area: 'Comercial' },
  'JM':  { nombre: 'Juan Menco',         pais: 'Colombia',  area: 'Comercial' },
  'CC':  { nombre: 'Cesar Castañeda',    pais: 'Peru',      area: 'TC' },
  'DC':  { nombre: 'Diego Corredor',     pais: 'Colombia',  area: 'TC', alias: ['diego.corredor','diego correa'] },   // nombre como en Jira
  'EN':  { nombre: 'Edgar Noriega',      pais: 'Colombia',  area: 'TC' },
  'JC2': { nombre: 'Jose Carlos Cautle', pais: 'Mexico',    area: 'TC' },
  'MA':  { nombre: 'Maria Aguilar',      pais: 'Guatemala', area: 'TC' },
  'NB':  { nombre: 'Nalia Blanco',       pais: 'Peru',      area: 'Comercial' },
  'DV2': { nombre: 'Daniela Velarde',    pais: 'Peru',      area: 'Data' },
  'LE':  { nombre: 'Lucia Escobar',      pais: 'Colombia',  area: 'Operación' },
  'JC3': { nombre: 'Jesus Castillon',    pais: 'Peru',      area: 'Finanzas' },
};

// Vacaciones por persona: { 'Nombre': [['YYYY-MM-DD','YYYY-MM-DD'], ...] }
const VACACIONES = {
  'Eric Cacho': [
    ['2026-07-11', '2026-07-25'],
    ['2026-12-21', '2026-12-31']
  ],
  'Javier Carrillo': [
    ['2026-07-07', '2026-07-10']
  ]
};

function estaDeVacaciones(nombre, fecha) {
  const rangos = VACACIONES[nombre];
  if (!rangos) return false;
  return rangos.some(([ini, fin]) => fecha >= ini && fecha <= fin);
}

const APLICACIONES_JIRA = ['Qubo','Robots','Simulador','T1','T2','TC','Viax'];

const FERIADOS = {
  'Peru': new Set([
    '2025-01-01','2025-04-17','2025-04-18','2025-05-01','2025-06-07',
    '2025-06-29','2025-07-23','2025-07-28','2025-07-29','2025-08-06',
    '2025-08-30','2025-10-08','2025-11-01','2025-12-08','2025-12-09','2025-12-25',
    '2026-01-01','2026-04-02','2026-04-03','2026-05-01','2026-06-07',
    '2026-06-29','2026-07-23','2026-07-28','2026-07-29','2026-08-06',
    '2026-08-30','2026-10-08','2026-11-01','2026-12-08','2026-12-09','2026-12-25',
  ]),
  'Colombia': new Set([
    '2025-01-01','2025-01-06','2025-03-24','2025-04-17','2025-04-18',
    '2025-05-01','2025-06-02','2025-06-23','2025-06-30','2025-07-07',
    '2025-07-20','2025-08-07','2025-08-18','2025-10-13','2025-11-03',
    '2025-11-17','2025-12-08','2025-12-25',
    '2026-01-01','2026-01-12','2026-03-23','2026-04-02','2026-04-03',
    '2026-05-01','2026-05-18','2026-06-08','2026-06-15','2026-06-29',
    '2026-07-13','2026-07-20','2026-08-07','2026-08-17','2026-10-12','2026-11-02',
    '2026-11-16','2026-12-08','2026-12-25',
  ]),
  'Mexico': new Set([
    '2025-01-01','2025-02-03','2025-03-17','2025-05-01','2025-09-16',
    '2025-11-17','2025-12-25',
    '2026-01-01','2026-02-02','2026-03-16','2026-05-01','2026-09-16',
    '2026-11-16','2026-12-25',
  ]),
  'Guatemala': new Set([
    '2025-01-01','2025-04-17','2025-04-18','2025-04-19','2025-05-01',
    '2025-06-30','2025-09-15','2025-10-20','2025-11-01','2025-12-24','2025-12-25','2025-12-31',
    '2026-01-01','2026-04-02','2026-04-03','2026-04-04','2026-05-01',
    '2026-06-30','2026-09-15','2026-10-20','2026-11-01','2026-12-24','2026-12-25','2026-12-31',
  ]),
};

function resolveNombreDesdeJira(displayName) {
  if(!displayName) return null;
  const norm = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').trim();
  const dn = norm(displayName);
  // 1. Exacto normalizado
  for(const [ini, rec] of Object.entries(NOMENCLATURA)){
    if(norm(rec.nombre) === dn) return { ini, ...rec };
  }
  // 1b. Alias declarados en la nomenclatura (ej. "Stiven Díaz" → "Steven Díaz")
  for(const [ini, rec] of Object.entries(NOMENCLATURA)){
    if((rec.alias||[]).some(a => { const na = norm(a); return dn === na || dn.startsWith(na + ' ') || dn.startsWith(na); })) return { ini, ...rec };
  }
  // 2. displayName contenido en nombre canónico o viceversa
  for(const [ini, rec] of Object.entries(NOMENCLATURA)){
    const cn = norm(rec.nombre);
    if(dn.includes(cn) || cn.includes(dn)) return { ini, ...rec };
  }
  // 3. Primera palabra + inicial de apellido (ej. "Henry S." → "Henry Salazar", "Stiven D" → "Steven Díaz")
  const parts = dn.split(/\s+/);
  if(parts.length >= 2){
    for(const [ini, rec] of Object.entries(NOMENCLATURA)){
      const cp = norm(rec.nombre).split(/\s+/);
      if(cp[0] === parts[0] && cp[1] && cp[1].startsWith(parts[1].replace('.',''))) return { ini, ...rec };
    }
  }
  return null;
}
function resolveNombreDesdeIni(ini) {
  if(!ini) return null;
  const key = ini.trim().toUpperCase();
  return NOMENCLATURA[key] ? { ini: key, ...NOMENCLATURA[key] } : null;
}
function distribuirHoras(horasTotal, fechaInicio, fechaFin, pais) {
  if(!horasTotal || !fechaInicio || !fechaFin) return [];
  const feriados = FERIADOS[pais] || new Set();
  const dias = [];
  let cur = new Date(fechaInicio + 'T12:00:00');
  let end = new Date(fechaFin   + 'T12:00:00');
  if(cur > end){ const tmp=cur; cur=end; end=tmp; } // fechas invertidas en Jira: se corrige el orden para no perder la tarea
  while(cur <= end){
    const dow = cur.getDay();
    const iso = cur.toISOString().slice(0,10);
    if(dow !== 0 && dow !== 6 && !feriados.has(iso)) dias.push(iso);
    cur.setDate(cur.getDate()+1);
  }
  if(!dias.length) return [];
  const hPorDia = +(horasTotal / dias.length).toFixed(2);
  return dias.map(fecha => ({ fecha, horas: hPorDia }));
}

// Días calendario de un mes (usado por el calendario de Capacity y por Recursos)
function getDiasDelMes(year, month){
  const firstDay = new Date(year, month, 1);
  const lastDay  = new Date(year, month+1, 0);
  const dias = [];
  const cur = new Date(firstDay);
  while(cur <= lastDay){
    dias.push(cur.toISOString().slice(0,10));
    cur.setDate(cur.getDate()+1);
  }
  return dias;
}
// Días laborables de un mes para una persona: excluye fines de semana, feriados de su país y vacaciones (misma lógica que Capacity)
function diasLaborablesDelMes(year, month, pais, nombrePersona){
  const feriados = FERIADOS[pais] || new Set();
  return getDiasDelMes(year, month).filter(iso => {
    const dow = new Date(iso+'T12:00:00').getDay();
    if(dow===0||dow===6) return false;
    if(feriados.has(iso)) return false;
    if(estaDeVacaciones(nombrePersona, iso)) return false;
    return true;
  });
}

// ── State ──────────────────────────────────────────────────
let capacityLoaded = false;
let capRows = [];  // {fecha, persona, horas, proyecto, subtarea, comentario, esPlaneado}
let capCalYear  = TODAY.getFullYear();
let capCalMonth = TODAY.getMonth(); // 0-based

// ── Tab lazy load ──────────────────────────────────────────
document.querySelectorAll('.tabs .tab').forEach(tab => {
  if(tab.dataset.tab === 'capacity') {
    tab.addEventListener('click', () => {
      if(!capacityLoaded) loadCapacity();
    });
  }
});

// ── Load from API ──────────────────────────────────────────
async function loadCapacity(){
  capacityLoaded = true;
  const wrap = document.getElementById('cap-cal-wrap');
  if(wrap) wrap.innerHTML = '<div class="cap-empty" style="padding:40px;text-align:center;color:var(--text-dim)">Cargando desde Jira…</div>';
  try {
    const resp = await Sesion.pedir('/api/jira', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'capacity' })
    });
    if(!resp.ok) throw new Error('HTTP ' + resp.status);
    const j = await resp.json();

    capRows = [];
    (j.issues || []).forEach(sub => {
      const f = sub.fields || {};
      const subtareaNom = f.summary || sub.key;
      const proyectoNom  = f._epicName   || '';
      const codigoProy   = f._epicCodigo || '';
      const logs = f._worklogs || [];

      // Marca de "levantamiento de bug": el issue es un Error,
      // o es una subtarea que cuelga de un Error.
      const esBug = (f.issuetype?.name === 'Error') ||
                    (f.parent?.fields?.issuetype?.name === 'Error');

      // Solo mostrar subtareas con horas registradas en "Registro de actividad" de Jira
      // Si logs está vacío = el recurso no registró actividad → no aparece en el calendario
      if(logs.length > 0){
        logs.forEach(wl => {
          const horas    = wl.timeSpentSeconds ? +(wl.timeSpentSeconds / 3600).toFixed(2) : 0;
          const fechaIso = wl.started ? wl.started.slice(0,10) : null;
          const persona  = wl.author?.displayName || wl.updateAuthor?.displayName || '—';
          let comentario = '';
          if(wl.comment){
            if(typeof wl.comment === 'string') comentario = wl.comment;
            else if(wl.comment.content) comentario = adfToText(wl.comment).trim();
          }
          const recReal = resolveNombreDesdeJira(persona);
          const personaNom = recReal?.nombre || persona; // usar nombre canónico de NOMENCLATURA
          capRows.push({
            fecha: fechaIso, persona: personaNom, horas,
            proyecto: proyectoNom, codigoProy, subKey: sub.key, subtarea: subtareaNom,
            comentario, esPlaneado: false, esBug,
            area: recReal?.area || '', pais: recReal?.pais || ''
          });
        });
      }
    });

    // Populate selectors from actual data
    const selA = document.getElementById('cap-area');

    // Áreas desde NOMENCLATURA + las que haya en capRows
    const areasNom = [...new Set(Object.values(NOMENCLATURA).map(n=>n.area).filter(Boolean))].sort();
    const areasRows = [...new Set(capRows.map(r => r.area).filter(Boolean))];
    const areas = [...new Set([...areasNom, ...areasRows])].sort();
    if(selA) selA.innerHTML = '<option value="">Todas</option>' + areas.map(a => `<option>${esc(a)}</option>`).join('');

    // Países desde NOMENCLATURA (fuente de verdad) + los que haya en capRows
    const paisesNom = [...new Set(Object.values(NOMENCLATURA).map(n=>n.pais).filter(Boolean))].sort();
    const paisesRows = [...new Set(capRows.map(r => r.pais).filter(Boolean))];
    const paises = [...new Set([...paisesNom, ...paisesRows])].sort();
    const selP = document.getElementById('cap-pais');
    if(selP) selP.innerHTML = '<option value="">Todos</option>' + paises.map(p => `<option>${esc(p)}</option>`).join('');

    // Personas desde NOMENCLATURA + las que haya en capRows.
    // El analista solo se ve a sí mismo: el desplegable se arma únicamente
    // con lo que traen los datos, que el servidor ya limitó a su persona.
    const esAnalista = window.Sesion?.usuario?.perfil === 'analista';
    const personasNom = Object.values(NOMENCLATURA).map(n=>n.nombre).filter(Boolean);
    const personasRows = [...new Set(capRows.map(r => r.persona).filter(Boolean))];
    const personas = esAnalista
      ? personasRows.sort()
      : [...new Set([...personasNom, ...personasRows])].sort();
    const sel = document.getElementById('cap-persona');
    if(sel){
      sel.innerHTML = (esAnalista ? '' : '<option value="">Todas</option>')
        + personas.map(p => `<option>${esc(p)}</option>`).join('');
      if(esAnalista){ sel.value = personas[0] || ''; sel.disabled = true; }
    }

    // Set calendar to month with most data
    if(capRows.length){
      const fechas = capRows.map(r => r.fecha).filter(Boolean).sort();
      const mid = fechas[Math.floor(fechas.length/2)];
      const d = new Date(mid + 'T12:00:00');
      capCalYear  = d.getFullYear();
      capCalMonth = d.getMonth();
    }

    initCalNav();
    renderCapacity();
  } catch(err) {
    console.error('Error capacity:', err);
    const wrap = document.getElementById('cap-cal-wrap');
    if(wrap) wrap.innerHTML = `<div class="cap-empty" style="padding:40px;text-align:center;color:var(--red)">Error: ${esc(err.message)}</div>`;
  }
}

// ── Calendar navigation ────────────────────────────────────
function initCalNav(){
  // Populate month/year selectors
  const MONTHS = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
  const mSel = document.getElementById('cap-cal-month');
  const ySel = document.getElementById('cap-cal-year');
  if(mSel) mSel.innerHTML = MONTHS.map((m,i) => `<option value="${i}">${m}</option>`).join('');
  if(ySel){
    const years = [...new Set(capRows.map(r => r.fecha?.slice(0,4)).filter(Boolean))].sort();
    if(!years.length) years.push(String(TODAY.getFullYear()));
    ySel.innerHTML = years.map(y => `<option value="${y}">${y}</option>`).join('');
  }
  syncCalNav();

  document.getElementById('cap-cal-prev')?.addEventListener('click', () => {
    capCalMonth--; if(capCalMonth < 0){ capCalMonth=11; capCalYear--; }
    syncCalNav(); renderCapacity();
  });
  document.getElementById('cap-cal-next')?.addEventListener('click', () => {
    capCalMonth++; if(capCalMonth > 11){ capCalMonth=0; capCalYear++; }
    syncCalNav(); renderCapacity();
  });
  document.getElementById('cap-cal-month')?.addEventListener('change', e => {
    capCalMonth = +e.target.value; renderCapacity();
  });
  document.getElementById('cap-cal-year')?.addEventListener('change', e => {
    capCalYear = +e.target.value; renderCapacity();
  });
}

function syncCalNav(){
  const MONTHS = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
  const title = document.getElementById('cap-cal-title');
  if(title) title.textContent = `${MONTHS[capCalMonth]} ${capCalYear}`;
  const mSel = document.getElementById('cap-cal-month');
  const ySel = document.getElementById('cap-cal-year');
  if(mSel) mSel.value = capCalMonth;
  if(ySel) ySel.value = capCalYear;
}

// ── Filters ────────────────────────────────────────────────
function getCapFiltered(){
  const persona = document.getElementById('cap-persona')?.value || '';
  const area    = document.getElementById('cap-area')?.value    || '';
  const pais    = document.getElementById('cap-pais')?.value    || '';
  const norm = s => (s||'').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').trim();
  return capRows.filter(r => {
    if(persona && r.persona !== persona) return false;
    if(pais    && r.pais    !== pais)    return false;
    if(area) {
      // Resolver área desde NOMENCLATURA por nombre del recurso (fuente de verdad)
      const recNom = findNomenclaturaByNombre(r.persona);
      const areaRec = recNom?.area || r.area || '';
      if(areaRec !== area) return false;
    }
    return true;
  });
}

['cap-area','cap-pais','cap-persona','cap-orden'].forEach(id => {
  const el = document.getElementById(id);
  if(el) el.addEventListener('change', renderCapacity);
});
document.getElementById('cap-limpiar')?.addEventListener('click', () => {
  const a  = document.getElementById('cap-area');    if(a)  a.value='';
  const pa = document.getElementById('cap-pais');    if(pa) pa.value='';
  const p  = document.getElementById('cap-persona'); if(p && !p.disabled) p.value='';
  const o  = document.getElementById('cap-orden');   if(o)  o.value='nombre';
  renderCapacity();
});

// ── Main render: calendar ──────────────────────────────────
function renderCapacity(){
  const filtered = getCapFiltered();
  const orden    = document.getElementById('cap-orden')?.value || 'nombre';

  // Global KPIs — solo horas reales de Jira
  const totalHoras = filtered.reduce((s,r) => s+r.horas, 0);
  // Normalizar nombres: resolver alias/abreviados al nombre canónico de NOMENCLATURA
  let personasSet  = [...new Set(filtered.map(r => findNomenclaturaByNombre(r.persona)?.nombre || r.persona))];

  // Weekly utilization per persona (all time)
  function isoWeek(iso){
    if(!iso) return null;
    const d = new Date(iso+'T12:00:00');
    const jan1 = new Date(d.getFullYear(),0,1);
    const wk = Math.ceil(((d - jan1)/864e5 + jan1.getDay()+1)/7);
    return `${d.getFullYear()}-W${String(wk).padStart(2,'0')}`;
  }

  const weeksByPersona = {};
  filtered.forEach(r => {
    if(!r.fecha) return;
    const wk = isoWeek(r.fecha);
    if(!weeksByPersona[r.persona]) weeksByPersona[r.persona] = {};
    if(!weeksByPersona[r.persona][wk]) weeksByPersona[r.persona][wk] = 0;
    weeksByPersona[r.persona][wk] += r.horas;
  });

  // Total horas por persona para ordenamiento
  const horasPorPersona = {};
  personasSet.forEach(p => {
    horasPorPersona[p] = filtered.filter(r=>r.persona===p).reduce((s,r)=>s+r.horas,0);
  });

  // Avg weekly util
  const avgUtils = {};
  personasSet.forEach(p => {
    const wks = Object.values(weeksByPersona[p] || {});
    avgUtils[p] = wks.length ? +(wks.reduce((a,b)=>a+b,0)/wks.length/40*100).toFixed(1) : 0;
  });
  const avgUtilTotal = personasSet.length
    ? +(personasSet.reduce((s,p) => s + avgUtils[p], 0) / personasSet.length).toFixed(1)
    : 0;

  // Incluir recursos de NOMENCLATURA que coincidan con filtros aunque no tengan worklogs
  const paisFiltro    = document.getElementById('cap-pais')?.value    || '';
  const personaFiltro = document.getElementById('cap-persona')?.value || '';
  const areaFiltro    = document.getElementById('cap-area')?.value    || '';
  if(paisFiltro || personaFiltro || areaFiltro) {
    Object.values(NOMENCLATURA).forEach(n => {
      if(paisFiltro    && n.pais   !== paisFiltro)    return;
      if(personaFiltro && n.nombre !== personaFiltro) return;
      if(areaFiltro    && n.area   !== areaFiltro)    return;
      if(!personasSet.includes(n.nombre)) personasSet.push(n.nombre);
    });
  }

  // Sort personas
  personasSet.sort((a,b) => {
    const recA = Object.values(NOMENCLATURA).find(n=>n.nombre===a) || {};
    const recB = Object.values(NOMENCLATURA).find(n=>n.nombre===b) || {};
    if(orden==='horas_desc') return horasPorPersona[b] - horasPorPersona[a];
    if(orden==='horas_asc')  return horasPorPersona[a] - horasPorPersona[b];
    if(orden==='area')       return (recA.area||'').localeCompare(recB.area||'');
    if(orden==='pais')       return (recA.pais||'').localeCompare(recB.pais||'');
    return a.localeCompare(b); // nombre
  });

  const sk = (id,v) => { const el=document.getElementById(id); if(el) el.textContent=v; };
  sk('cap-kpi-personas', personasSet.length || '—');
  sk('cap-kpi-horas',    totalHoras ? totalHoras.toFixed(1)+'h' : '—');
  sk('cap-kpi-planeadas','—');
  sk('cap-kpi-util',     avgUtilTotal ? avgUtilTotal+'%' : '—');

  // Build calendar for capCalYear / capCalMonth
  renderCalendar(filtered, personasSet, weeksByPersona);
}

function findNomenclaturaByNombre(nombre) {
  if(!nombre) return null;
  const norm = s => (s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim();
  const dn = norm(nombre);
  // 1. Exacto
  for(const [ini, rec] of Object.entries(NOMENCLATURA)){
    if(norm(rec.nombre) === dn) return { ini, ...rec };
  }
  // 2. Contenido
  for(const [ini, rec] of Object.entries(NOMENCLATURA)){
    const cn = norm(rec.nombre);
    if(dn.includes(cn) || cn.includes(dn)) return { ini, ...rec };
  }
  // 3. Primer nombre + inicial apellido (ej. "Henry S." → "Henry Salazar")
  const parts = dn.split(/\s+/);
  if(parts.length >= 2){
    for(const [ini, rec] of Object.entries(NOMENCLATURA)){
      const cp = norm(rec.nombre).split(/\s+/);
      if(cp[0] === parts[0] && cp[1] && cp[1].startsWith(parts[1].replace('.',''))) return { ini, ...rec };
    }
  }
  // 4. Alias explícitos (para nombres con ortografía distinta en Jira)
  for(const [ini, rec] of Object.entries(NOMENCLATURA)){
    if((rec.alias||[]).some(a => norm(a) === dn)) return { ini, ...rec };
  }
  return null;
}

// ── Calendar grid render ───────────────────────────────────
function renderCalendar(filtered, personas, weeksByPersona){
  const wrap = document.getElementById('cap-cal-wrap');
  if(!wrap) return;

  const year = capCalYear, month = capCalMonth;
  const firstDay = new Date(year, month, 1);
  const lastDay  = new Date(year, month+1, 0);
  const DOW_LABELS = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];

  // Build array of all days in month
  const days = getDiasDelMes(year, month);

  // Index filtered rows by persona+date
  const idx = {}; // idx[persona][fecha] = [rows]
  filtered.forEach(r => {
    if(!r.fecha || !r.fecha.startsWith(`${year}-${String(month+1).padStart(2,'0')}`)) return;
    const pNom = findNomenclaturaByNombre(r.persona)?.nombre || r.persona;
    if(!idx[pNom]) idx[pNom] = {};
    if(!idx[pNom][r.fecha]) idx[pNom][r.fecha] = [];
    idx[pNom][r.fecha].push(r);
  });

  // Personas in this month (those with data OR all if no filter)
  const personasInMonth = personas.length
    ? personas
    : [...new Set(filtered.map(r=>r.persona))].sort();

  if(!personasInMonth.length){
    wrap.innerHTML = '<div class="cap-empty" style="padding:40px;text-align:center;color:var(--text-dim)">Sin datos para este período</div>';
    return;
  }

  // Weekly util for month: persona → week → horas
  function isoWeek(iso){
    const d = new Date(iso+'T12:00:00');
    // Simple week key: Monday-based
    const dayOfWeek = (d.getDay() + 6) % 7; // Mon=0
    const mon = new Date(d); mon.setDate(d.getDate() - dayOfWeek);
    return mon.toISOString().slice(0,10);
  }

  // Compute weekly totals per persona for THIS month
  const weekTotals = {}; // persona → weekStartIso → horas
  const weekSet = new Set();
  filtered.forEach(r => {
    if(!r.fecha) return;
    const d = new Date(r.fecha+'T12:00:00');
    if(d.getFullYear() !== year || d.getMonth() !== month) return;
    const wk = isoWeek(r.fecha);
    weekSet.add(wk);
    const pNomWt = findNomenclaturaByNombre(r.persona)?.nombre || r.persona;
    if(!weekTotals[pNomWt]) weekTotals[pNomWt] = {};
    if(!weekTotals[pNomWt][wk]) weekTotals[pNomWt][wk] = 0;
    weekTotals[pNomWt][wk] += r.horas;
  });
  // Also collect weeks that span into this month from days array
  days.forEach(d => weekSet.add(isoWeek(d)));
  const sortedWeeks = [...weekSet].sort();

  // Group days by week
  const daysByWeek = {};
  days.forEach(d => {
    const wk = isoWeek(d);
    if(!daysByWeek[wk]) daysByWeek[wk] = [];
    daysByWeek[wk].push(d);
  });

  // ── Build table HTML ──────────────────────────────────────
  // Header row 1: week labels spanning their days
  let hdr1 = '<tr class="row-month"><th class="col-persona">Recurso</th>';
  sortedWeeks.forEach((wk, wi) => {
    const wdays = daysByWeek[wk] || [];
    const wkDate = new Date(wk+'T12:00:00');
    const wkLabel = `Sem ${wkDate.toLocaleDateString('es-PE',{day:'2-digit',month:'short'})}`;
    hdr1 += `<th colspan="${wdays.length}" class="col-week-sep">${wkLabel}</th>`;
    hdr1 += `<th class="col-total">Total</th><th class="col-util">Util%</th>`;
  });
  hdr1 += '</tr>';

  // Header row 2: day numbers + DOW
  let hdr2 = '<tr class="row-dow"><th class="col-persona"></th>';
  sortedWeeks.forEach(wk => {
    const wdays = daysByWeek[wk] || [];
    wdays.forEach(d => {
      const dt = new Date(d+'T12:00:00');
      const dow = dt.getDay(); // 0=Sun,6=Sat
      const dayNum = dt.getDate();
      const isWE = dow===0||dow===6;
      hdr2 += `<th style="${isWE?'color:var(--text-dim)':''}">${dayNum}<br><span style="font-size:8px">${DOW_LABELS[dow]}</span></th>`;
    });
    hdr2 += '<th class="col-total"></th><th class="col-util"></th>';
  });
  hdr2 += '</tr>';

  // Body rows: one per persona
  let body = '';
  personasInMonth.forEach(persona => {
    // Buscar en NOMENCLATURA: primero exacto, luego normalizado (sin tildes, minúsculas)
    const pRec = findNomenclaturaByNombre(persona);
    const pais = pRec?.pais || 'Peru';
    const ferPais = FERIADOS[pais] || new Set();

    body += `<tr><td class="col-persona">${esc(persona)}</td>`;
    sortedWeeks.forEach(wk => {
      const wdays = daysByWeek[wk] || [];
      let weekTotal = 0;
      wdays.forEach(d => {
        const dt = new Date(d+'T12:00:00');
        const dow = dt.getDay();
        const isWE = dow===0||dow===6;
        const isFer = ferPais.has(d);
        const rows = (idx[persona] && idx[persona][d]) || [];
        const hTotal = rows.reduce((s,r)=>s+r.horas,0);
        weekTotal += hTotal;

        const isVac = !isWE && estaDeVacaciones(persona, d);
        let cellClass, cellLabel;
        if(isWE){
          cellClass = 'c-weekend'; cellLabel = '—';
        } else if(isVac){
          cellClass = 'c-vacation'; cellLabel = 'V';
        } else if(isFer){
          cellClass = 'c-holiday'; cellLabel = 'F';
        } else if(!rows.length){
          cellClass = 'c-empty'; cellLabel = '-';
        } else if(hTotal === 0){
          cellClass = 'c-zero'; cellLabel = '0';
        } else if(hTotal <= 4){
          cellClass = 'c-low'; cellLabel = hTotal % 1 === 0 ? hTotal : hTotal.toFixed(1);
        } else if(hTotal <= 8){
          cellClass = 'c-med'; cellLabel = hTotal % 1 === 0 ? hTotal : hTotal.toFixed(1);
        } else {
          cellClass = 'c-over'; cellLabel = hTotal % 1 === 0 ? hTotal : hTotal.toFixed(1);
        }

        const clickable = !isWE && !isFer && !isVac && rows.length > 0;
        const cellAttr = clickable
          ? `onclick="openCapDetail('${esc(persona)}','${d}')"  title="${hTotal}h — clic para ver detalle"`
          : '';
        const weekSepClass = wdays[0] === d ? 'week-sep' : '';
        body += `<td class="${weekSepClass}"><div class="cap-cal-cell ${cellClass}" ${cellAttr}>${cellLabel}</div></td>`;
      });

      // Week total + util %
      const wt = weekTotals[persona] ? (weekTotals[persona][wk]||0) : 0;
      const util = wt > 0 ? +(wt/40*100).toFixed(1) : 0;
      const utilCls = util === 0 ? '' : util > 100 ? 'cap-util-over' : util >= 70 ? 'cap-util-ok' : 'cap-util-warn';
      body += `<td class="col-total">${wt > 0 ? wt.toFixed(1) : '—'}</td>`;
      body += `<td class="col-util"><span class="${utilCls}">${util > 0 ? util+'%' : '—'}</span></td>`;
    });
    body += '</tr>';
  });

  wrap.innerHTML = `
    <table class="cap-cal-table">
      <thead>${hdr1}${hdr2}</thead>
      <tbody>${body}</tbody>
    </table>`;
}

// ── Detail drawer ──────────────────────────────────────────
function openCapDetail(persona, fecha){
  const rows = capRows.filter(r => r.persona === persona && r.fecha === fecha);
  if(!rows.length) return;

  const dt = new Date(fecha+'T12:00:00');
  const fechaFmt = dt.toLocaleDateString('es-PE',{weekday:'long',day:'2-digit',month:'long',year:'numeric'});
  const totalH = rows.reduce((s,r)=>s+r.horas,0);

  document.getElementById('cap-detail-title').textContent = persona;
  document.getElementById('cap-detail-sub').textContent   = `${fechaFmt} · ${totalH.toFixed(2)}h total`;

  const tb = document.getElementById('cap-detail-body');
  if(!tb) return;
  tb.innerHTML = rows.map(r => {
    const horasCls = r.horas >= 8 ? 'cap-horas-high' : r.horas >= 4 ? 'cap-horas-med' : 'cap-horas-low';
    const comentario = r.comentario || '—';
    const codigoCell = r.codigoProy
      ? `<span style="font-weight:600;color:var(--blue)">${esc(r.codigoProy)}</span>`
      : '—';
    const bugBadge = r.esBug
      ? `<span title="Levantamiento de bug" style="display:inline-block;padding:1px 6px;margin-right:6px;border-radius:4px;font-size:10px;font-weight:700;letter-spacing:.03em;background:rgba(239,68,68,.15);color:#ef4444;border:1px solid rgba(239,68,68,.35);vertical-align:middle">BUG</span>`
      : '';
    return `<tr>
      <td style="color:var(--text-muted);white-space:nowrap">${fmtD(r.fecha)||'—'}</td>
      <td><span class="cap-horas-badge ${horasCls}">${r.horas}h</span></td>
      <td style="white-space:nowrap">${codigoCell}</td>
      <td style="max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-muted)" title="${esc(r.proyecto||'')}">${esc(r.proyecto||'—')}</td>
      <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(r.subtarea)}">${bugBadge}${esc(r.subtarea)}</td>
      <td style="color:var(--text-muted);max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(comentario)}">${esc(comentario)}</td>
    </tr>`;
  }).join('');

  document.getElementById('cap-detail-overlay').style.display = 'flex';
}

function closeCapDetail(event){
  if(event && event.target !== document.getElementById('cap-detail-overlay')) return;
  document.getElementById('cap-detail-overlay').style.display = 'none';
}

// ── CSV export ─────────────────────────────────────────────
document.getElementById('btn-export-cap')?.addEventListener('click', () => {
  const filtered = getCapFiltered();
  const hdr  = ['Fecha','Persona','Horas','Proyecto','Actividad (Subtarea)','Comentario','Tipo'];
  const rows = filtered.map(r => [r.fecha||'', r.persona, r.horas, r.proyecto||'', r.subtarea, r.comentario, r.esPlaneado?'Planificado':'Real']);
  downloadCSV([hdr,...rows], `capacity_${new Date().toISOString().slice(0,10)}.csv`);
});

// ── SECCIONES ESPECIALES (Soporte Requerimientos / Gestión PMO-TI) ──────────

const specialStoriesCache = {};

async function fetchSpecialStories(epicKey) {
  if (specialStoriesCache[epicKey] !== undefined) return specialStoriesCache[epicKey];
  try {
    const resp = await Sesion.pedir('/api/jira', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'stories', epicKey })
    });
    const data = await resp.json();
    specialStoriesCache[epicKey] = data.stories || [];
  } catch(e) {
    specialStoriesCache[epicKey] = [];
  }
  return specialStoriesCache[epicKey];
}

function parseSpecialStory(s) {
  const f = s.fields || {};
  const isDone = esEstadoCerrado(f.status?.name);
  const subtasks = f._subtasks || [];
  // HP = suma de customfield_11136 ("Horas estimadas") de subtareas (valor numérico directo)
  const horasPlan = subtasks.reduce((acc, sub) => {
    const sf = sub.fields || {};
    return acc + (sf.customfield_11136 || 0);
  }, 0);
  // HR = suma de timespent de subtareas (en segundos → horas)
  const horasReal = subtasks.reduce((acc, sub) => {
    const sf = sub.fields || {};
    return acc + ((sf.timespent || 0) / 3600);
  }, 0);
  // Plan/Real % de la HU (misma lógica que épicas en bitácora principal)
  const planPct = f.customfield_10725 !== undefined && f.customfield_10725 !== null ? f.customfield_10725 : null;
  const realPct = f.customfield_10726 !== undefined && f.customfield_10726 !== null ? f.customfield_10726 : null;
  // Subtareas parseadas para el Gantt
  const subtasksParsed = subtasks.map(sub => {
    const sf = sub.fields || {};
    return {
      key: sub.key,
      codigo: sf.customfield_10934 || sub.key,
      summary: sf.summary || '—',
      asignado: sf.assignee?.displayName || null,
      fechaInicio: sf.customfield_10015 || null,
      duedate: sf.duedate || null,
      horasPlan: sf.customfield_11136 || 0,
      horasReal: (sf.timespent || 0) / 3600,
      status: sf.status?.name || '—'
    };
  });
  return {
    key: s.key,
    codigo: f.customfield_10934 || s.key,
    summary: f.summary || '—',
    area: f.customfield_10930?.value || null,
    sponsor: f.customfield_11070?.value || null,
    asignado: f.assignee?.displayName || null,
    horasPlan: horasPlan,
    horasReal: horasReal,
    fechaInicio: f.customfield_10015 || null,
    duedate: f.duedate || null,
    status: f.status?.name || '—',
    conformidad: f.customfield_11004?.value || null,
    planPct: planPct,
    realPct: realPct,
    subtasksParsed: subtasksParsed,
    isDone
  };
}

function buildSpecialKpis(stories) {
  const total = stories.length;
  const cerradas = stories.filter(s => s.isDone).length;
  const pendientes = total - cerradas;
  const horasPlanTot = stories.reduce((a, s) => a + (s.horasPlan || 0), 0);
  const horasRealTot = stories.reduce((a, s) => a + (s.horasReal || 0), 0);
  return `
    <div class="sp-kpis">
      <div class="sp-kpi"><div class="sp-kpi-label">Total historias</div><div class="sp-kpi-val c-white">${total}</div></div>
      <div class="sp-kpi"><div class="sp-kpi-label">HP Totales</div><div class="sp-kpi-val c-cyan">${horasPlanTot > 0 ? horasPlanTot.toFixed(1) : '—'}</div></div>
      <div class="sp-kpi"><div class="sp-kpi-label">HR Totales</div><div class="sp-kpi-val c-blue">${horasRealTot > 0 ? horasRealTot.toFixed(1) : '—'}</div></div>
      <div class="sp-kpi"><div class="sp-kpi-label">Cerradas</div><div class="sp-kpi-val c-green">${cerradas}</div></div>
      <div class="sp-kpi"><div class="sp-kpi-label">Pendientes</div><div class="sp-kpi-val c-yellow">${pendientes}</div></div>
    </div>`;
}

function buildSpecialTable(stories, sectionId) {
  if (!stories.length) return '<div style="padding:16px 20px;color:var(--text-muted);font-size:13px">Sin historias encontradas.</div>';

  const searchId = `sp-search-${sectionId}`;
  const tbodyId  = `sp-tbody-${sectionId}`;
  const infoId   = `sp-info-${sectionId}`;

  // AJUSTE 3: Soporte Requerimientos (PTS_327) → columna Plan/Real
  // AJUSTE 4: Gestión PMO-TI (PTS_326) → sin columna % Avance
  const isSoporte = sectionId === 'PTS_327';
  const extraHeader = isSoporte ? '<th>Plan / Real</th>' : '';

  return `
    <div class="sp-table-controls">
      <input id="${searchId}" class="filter-input" placeholder="Buscar historia..." autocomplete="off" style="max-width:260px"
        oninput="filterSpecialTable('${sectionId}')"/>
      <span id="${infoId}" class="sp-info">${stories.length} historias</span>
    </div>
    <div class="table-wrap" style="margin:0">
      <table>
        <thead>
          <tr>
            <th>Código</th>
            <th>Historia</th>
            <th>Área</th>
            <th>Sponsor</th>
            <th>Asignado</th>
            <th>HP</th>
            <th>HR</th>
            <th>Inicio</th>
            <th>Fin</th>
            <th>Estado</th>
            <th>Conform.</th>
            ${extraHeader}
            <th></th>
          </tr>
        </thead>
        <tbody id="${tbodyId}">
          ${renderSpecialRows(stories, isSoporte)}
        </tbody>
      </table>
    </div>`;
}

function renderSpecialRows(stories, isSoporte) {
  const colCount = isSoporte ? 12 : 11;
  return stories.map((s, idx) => {
    const planRealCell = isSoporte
      ? `<td class="muted">${s.planPct !== null ? Math.round(s.planPct * 100) + '% / ' + (s.realPct !== null ? Math.round(s.realPct * 100) + '%' : '—') : '—'}</td>`
      : '';
    const ganttId = `sp-gantt-${s.key.replace('-','_')}`;
    const hasSubtasks = s.subtasksParsed && s.subtasksParsed.length > 0;
    const ganttToggle = hasSubtasks
      ? `<button class="btn-action" type="button" title="Ver subtareas" onclick="toggleSpGantt('${ganttId}')">···</button>`
      : '';
    const ganttRows = hasSubtasks ? s.subtasksParsed.map(sub => `
      <div class="sp-gantt-row">
        <span class="sp-gantt-code"><a class="jlink" href="${JIRA_BASE}${sub.key}" target="_blank">${esc(sub.codigo)}</a></span>
        <span class="sp-gantt-name" title="${esc(sub.summary)}">${esc(sub.summary)}</span>
        <span class="sp-gantt-cell muted">${esc(sub.asignado) || '—'}</span>
        <span class="sp-gantt-cell muted">${fmtD(sub.fechaInicio) || '—'}</span>
        <span class="sp-gantt-cell muted">${fmtD(sub.duedate) || '—'}</span>
        <span class="sp-gantt-cell muted">HP: ${sub.horasPlan > 0 ? sub.horasPlan.toFixed(1)+'h' : '—'}</span>
        <span class="sp-gantt-cell muted">HR: ${sub.horasReal > 0 ? sub.horasReal.toFixed(1)+'h' : '—'}</span>
        <span class="sp-gantt-cell"><span class="badge badge-${sbClass(sub.status)}">${esc(sub.status)}</span></span>
      </div>`).join('') : '';
    const ganttBlock = hasSubtasks ? `
      <tr id="${ganttId}" style="display:none">
        <td colspan="${colCount}" style="padding:0;background:var(--bg-base)">
          <div class="sp-gantt-wrap">${ganttRows}</div>
        </td>
      </tr>` : '';
    return `
    <tr>
      <td class="code"><a class="jlink" href="${JIRA_BASE}${s.key}" target="_blank">${esc(s.codigo)}</a></td>
      <td class="proj" title="${esc(s.summary)}">${esc(s.summary)}</td>
      <td class="muted">${s.area ? `<span class="pill">${esc(s.area)}</span>` : '—'}</td>
      <td class="muted">${esc(s.sponsor) || '—'}</td>
      <td class="muted">${esc(s.asignado) || '—'}</td>
      <td class="muted">${s.horasPlan > 0 ? s.horasPlan.toFixed(1) : '—'}</td>
      <td class="muted">${s.horasReal > 0 ? s.horasReal.toFixed(1) : '—'}</td>
      <td class="muted">${fmtD(s.fechaInicio) || '—'}</td>
      <td class="muted">${fmtD(s.duedate) || '—'}</td>
      <td><span class="badge badge-${sbClass(s.status)}">${esc(s.status)}</span></td>
      <td class="muted">${s.conformidad === 'Si' ? '<span style="color:var(--green);font-size:15px">✓</span>' : '—'}</td>
      ${planRealCell}
      <td style="text-align:center">${ganttToggle}</td>
    </tr>${ganttBlock}`;
  }).join('');
}

function toggleSpGantt(ganttId) {
  const row = document.getElementById(ganttId);
  if (!row) return;
  row.style.display = row.style.display === 'none' ? 'table-row' : 'none';
}

// Cache de stories parseadas por sección para el filtro
const specialParsedCache = {};

function filterSpecialTable(sectionId) {
  const input = document.getElementById(`sp-search-${sectionId}`);
  const tbody = document.getElementById(`sp-tbody-${sectionId}`);
  const info  = document.getElementById(`sp-info-${sectionId}`);
  if (!input || !tbody) return;
  const q = input.value.toLowerCase();
  const all = specialParsedCache[sectionId] || [];
  const filtered = q ? all.filter(s =>
    s.summary.toLowerCase().includes(q) ||
    s.codigo.toLowerCase().includes(q) ||
    (s.asignado||'').toLowerCase().includes(q) ||
    (s.area||'').toLowerCase().includes(q)
  ) : all;
  tbody.innerHTML = renderSpecialRows(filtered, sectionId === 'PTS_327');
  if (info) info.textContent = `${filtered.length} de ${all.length} historias`;
}

function toggleSpecialSection(sectionId) {
  const body = document.getElementById(`sp-body-${sectionId}`);
  const icon = document.getElementById(`sp-icon-${sectionId}`);
  if (!body) return;
  const isOpen = body.style.display !== 'none';
  body.style.display = isOpen ? 'none' : 'block';
  if (icon) icon.textContent = isOpen ? '▶' : '▼';

  // Lazy load: cargar datos al expandir por primera vez
  if (!isOpen && !specialParsedCache[sectionId]) {
    const epicKey = body.dataset.epickey;
    const loadingEl = document.getElementById(`sp-loading-${sectionId}`);
    fetchSpecialStories(epicKey).then(rawStories => {
      const stories = rawStories.map(parseSpecialStory);
      specialParsedCache[sectionId] = stories;
      const container = document.getElementById(`sp-content-${sectionId}`);
      if (container) {
        container.innerHTML = buildSpecialKpis(stories) + buildSpecialTable(stories, sectionId);
      }
    });
  }
}

async function renderSpecialSections() {
  const container = document.getElementById('special-sections-container');
  if (!container) return;

  const entries = Object.entries(SPECIAL_EPICS); // [[key, {label,icon}], ...]
  container.innerHTML = entries.map(([epicKey, meta]) => {
    const sId = epicKey.replace('-', '_');
    return `
      <div class="sp-section">
        <div class="sp-header" onclick="toggleSpecialSection('${sId}')">
          <span class="sp-icon" id="sp-icon-${sId}">▶</span>
          <span class="sp-title">${meta.icon} ${meta.label}</span>
          <span class="sp-hint">Clic para expandir</span>
        </div>
        <div class="sp-body" id="sp-body-${sId}" style="display:none" data-epickey="${epicKey}">
          <div id="sp-content-${sId}">
            <div id="sp-loading-${sId}" style="padding:16px 20px;color:var(--text-muted);font-size:13px">Cargando historias...</div>
          </div>
        </div>
      </div>`;
  }).join('');
}

// ── PESTAÑA ENTREGABLES ─────────────────────────────────────

function getSemaforoEnt(e) {
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const fin = e.duedate ? new Date(e.duedate+'T12:00:00') : null;
  const vencido = fin && fin < hoy;
  const tieneReplan = !!e.replanificacion;
  // 1. Producción (prioridad máxima)
  const statusLow = (e.status||'').toLowerCase();
  if (statusLow === 'producción' || statusLow === 'produccion') return { color:'#3B82F6', label:'Producción', textColor:'#fff', border:'#1D4ED8' };
  // 2. Vencido
  if (vencido)     return { color:'#ef4444', label:'Vencido',       textColor:'#fff' };
  // 3. Replanificado
  if (tieneReplan) return { color:'#F5B800', label:'Replanificado', textColor:'#1a1a1a' };
  // 4. En plazo
  return             { color:'#4ade80', label:'En plazo',      textColor:'#1a1a1a' };
}




// ── TARJETAS STAND BY Y BACKLOG EN ENTREGABLES ──────────────

function renderEntKpiCards() {
  // Reutiliza el mismo renderKpiEjecutivo existente ya en ent-kpi-wrap
  // Agrega tarjetas Stand By y Backlog en ent-cards-wrap
  const wrap = document.getElementById('ent-cards-wrap');
  if (!wrap) return;

  const allEpics = (epics || []).filter(e => !SPECIAL_EPIC_KEYS.includes(e.key));
  const standbyList = allEpics.filter(e => (e.status||'').toLowerCase() === 'stand by');
  const backlogList = allEpics.filter(e => (e.status||'').toLowerCase() === 'backlog');

  // Calcular días promedio en Stand By (desde fechaInicio si existe)
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const diasSB = standbyList.map(e => {
    if (!e.fechaInicio) return null;
    const d = new Date(e.fechaInicio+'T12:00:00');
    return Math.max(0, Math.round((hoy - d) / 86400000));
  }).filter(v => v !== null);
  const avgSB = diasSB.length ? Math.round(diasSB.reduce((a,b)=>a+b,0)/diasSB.length) : null;

  const diasBL = backlogList.map(e => {
    if (!e.fechaInicio) return null;
    const d = new Date(e.fechaInicio+'T12:00:00');
    return Math.max(0, Math.round((hoy - d) / 86400000));
  }).filter(v => v !== null);
  const avgBL = diasBL.length ? Math.round(diasBL.reduce((a,b)=>a+b,0)/diasBL.length) : null;

  wrap.innerHTML = `
    <div class="kpi ent-kpi-clickable" onclick="openEntDrawer('standby')" style="cursor:pointer" title="Ver proyectos Stand By">
      <div class="kpi-label" style="display:flex;align-items:center;gap:5px">
        ${WARN_ICON} Proyectos con Bloqueantes
      </div>
      <div class="kpi-value" style="color:#F5B800">${standbyList.length}</div>
      <div class="kpi-sub">Stand By${avgSB!==null?' · Prom: '+avgSB+'d':''}</div>
    </div>
    <div class="kpi ent-kpi-clickable" onclick="openEntDrawer('backlog')" style="cursor:pointer" title="Ver proyectos Backlog">
      <div class="kpi-label" style="display:flex;align-items:center;gap:5px">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>
        Backlog
      </div>
      <div class="kpi-value c-white">${backlogList.length}</div>
      <div class="kpi-sub">Pendientes de iniciar${avgBL!==null?' · Prom: '+avgBL+'d':''}</div>
    </div>`;
}

// Drawer propio para Stand By y Backlog
function openEntDrawer(tipo) {
  const allEpics = (epics || []).filter(e => !SPECIAL_EPIC_KEYS.includes(e.key));
  const lista = tipo === 'standby'
    ? allEpics.filter(e => (e.status||'').toLowerCase() === 'stand by')
    : allEpics.filter(e => (e.status||'').toLowerCase() === 'backlog');

  const titulo = tipo === 'standby' ? 'Proyectos Stand By' : 'Proyectos Backlog';
  const icono = tipo === 'standby'
    ? WARN_ICON
    : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>';

  const epicIcon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#818cf8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>';
  const items = lista.map(e => `
    <div class="det-proj-card" onclick="openEntDetalle('${e.key}')" style="cursor:pointer">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
        ${epicIcon}
        <a href="${JIRA_BASE}${e.key}" target="_blank" onclick="event.stopPropagation()" style="font-size:11px;font-weight:600;color:var(--blue);text-decoration:none">${esc(e.codigo||e.key)}</a>
      </div>
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
        <span style="font-size:13px;font-weight:600;color:var(--text-primary)">${esc(e.summary)}</span>
      </div>
      <div style="font-size:11px;color:var(--text-muted);display:flex;gap:12px;flex-wrap:wrap">
        <span><span class="badge badge-${sbClass(e.status)}">${esc(e.status)}</span></span>
        ${e.sponsor?`<span>Sponsor: ${esc(e.sponsor)}</span>`:''}
        ${e.asignado?`<span>Resp: ${esc(e.asignado)}</span>`:''}
        ${e.duedate?`<span>Fin: ${fmtD(e.duedate)}</span>`:''}
      </div>
    </div>`).join('');

  document.getElementById('ent-drawer-title').textContent = titulo;
  document.getElementById('ent-drawer-body').innerHTML =
    items || '<div style="padding:20px;color:var(--text-muted)">No hay proyectos en este estado.</div>';
  const ov = document.getElementById('ent-drawer-overlay');
  ov.style.display = 'flex';
}

function closeEntDrawer(event) {
  if (event && event.target !== document.getElementById('ent-drawer-overlay')) return;
  document.getElementById('ent-drawer-overlay').style.display = 'none';
  document.getElementById('ent-det-overlay').style.display = 'none';
}

// Panel de detalle dentro del drawer (bitácora, próximos pasos, etc.)
function openEntDetalle(key) {
  const e = (epics||[]).find(x => x.key === key);
  if (!e) return;
  const hoy = new Date(); hoy.setHours(0,0,0,0);

  // Calcular días en estado actual desde fechaInicio
  const diasEst = e.fechaInicio
    ? Math.max(0, Math.round((hoy - new Date(e.fechaInicio+'T12:00:00')) / 86400000))
    : null;

  const bitHtml = e.bitacora
    ? `<div class="log-box">${esc(e.bitacora)}</div>`
    : `<div class="log-box empty">Sin bitácora registrada</div>`;
  const proxHtml = e.proximosPasos
    ? `<div class="log-box">${esc(e.proximosPasos)}</div>`
    : `<div class="log-box empty">Sin próximos pasos definidos</div>`;
  const condHtml = e.condicion
    ? `<div class="log-box">${esc(e.condicion)}</div>`
    : `<div class="log-box empty">Sin información</div>`;

  const ov = document.getElementById('ent-det-overlay');
  document.getElementById('ent-det-nombre').textContent = e.summary;
  document.getElementById('ent-det-body').innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:var(--border-light);margin-bottom:16px;border-radius:6px;overflow:hidden">
      <div style="background:var(--bg-surface);padding:12px;text-align:center">
        <div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;margin-bottom:4px">Estado</div>
        <span class="badge badge-${sbClass(e.status)}">${esc(e.status)}</span>
      </div>
      <div style="background:var(--bg-surface);padding:12px;text-align:center">
        <div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;margin-bottom:4px">Días en estado</div>
        <div style="font-size:20px;font-weight:700;color:var(--yellow)">${diasEst!==null?diasEst:'—'}</div>
      </div>
      <div style="background:var(--bg-surface);padding:12px;text-align:center">
        <div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;margin-bottom:4px">Fecha Fin</div>
        <div style="font-size:13px;font-weight:600;color:var(--text-primary)">${fmtD(e.duedate)||'—'}</div>
      </div>
    </div>
    <div class="gm-section">
      <div class="gm-item"><span class="gm-lbl">Área</span><span class="gm-val">${esc(e.area)||'—'}</span></div>
      <div class="gm-item"><span class="gm-lbl">Sponsor</span><span class="gm-val">${esc(e.sponsor)||'—'}</span></div>
      <div class="gm-item"><span class="gm-lbl">Responsable</span><span class="gm-val">${esc(e.asignado)||'—'}</span></div>
      <div class="gm-item"><span class="gm-lbl">Fecha Inicio</span><span class="gm-val">${fmtD(e.fechaInicio)||'—'}</span></div>
      <div class="gm-item"><span class="gm-lbl">COND.</span><span class="gm-val">${esc(e.condicion)||'—'}</span></div>
    </div>
    <div class="log-section" style="margin-top:12px">
      <div class="log-title"><div class="log-title-bar" style="background:var(--blue)"></div>Detalles clave</div>
      ${condHtml}
      <div class="log-spacer"></div>
      <div class="log-title"><div class="log-title-bar"></div>Bitácora</div>
      ${bitHtml}
      <div class="log-spacer"></div>
      <div class="log-title"><div class="log-title-bar"></div>Próximos pasos</div>
      ${proxHtml}
    </div>`;
  ov.style.display = 'flex';
  ov.style.flexDirection = 'column';
}

// ── TARJETA KPI EJECUTIVO ENTREGABLES ───────────────────────
function renderKpiEjecutivo() {
  const wrap = document.getElementById('ent-kpi-wrap');
  if (!wrap) return;

  const desde = document.getElementById('ent-desde')?.value || '';
  const hasta  = document.getElementById('ent-hasta')?.value  || '';

  const allEpics = (epics || []).filter(e => !SPECIAL_EPIC_KEYS.includes(e.key));
  const excluded = ['stand by','backlog','desestimado','planificado'];
  // Indicadores y Cumplimiento General: todos los proyectos con fecha fin desde el 1 de enero
  // del año en curso, sin límite final y sin importar el filtro Desde/Hasta (igual que el
  // correo del Reporte PMO). El estado se calcula al corte de hoy.
  const iniAnio = `${new Date().getFullYear()}-01-01`;
  const data = allEpics.filter(e => {
    if (!e.duedate) return false;
    if (excluded.includes((e.status||'').toLowerCase())) return false;
    return e.duedate >= iniAnio;
  });
  const total = data.length;
  const nStandby = allEpics.filter(e => (e.status||'').toLowerCase()==='stand by').length;
  const nBacklog  = allEpics.filter(e => (e.status||'').toLowerCase()==='backlog').length;

  let nPlazo=0, nProd=0, nReplan=0, nVencido=0;
  data.forEach(e => {
    const s = getSemaforoEnt(e).label;
    if (s==='En plazo')        nPlazo++;
    else if (s==='Producción') nProd++;
    else if (s==='Replanificado') nReplan++;
    else if (s==='Vencido')    nVencido++;
  });

  const pct = n => total ? Math.round(n/total*100) : 0;

  const cumplimiento = pct(nPlazo + nProd);
  const hoyD = new Date();
  const cumSub = `Proyectos desde ene ${hoyD.getFullYear()} · corte ${hoyD.toLocaleDateString('es-PE',{day:'2-digit',month:'2-digit',year:'numeric'})}`;
  const cumColor = cumplimiento>=80?'var(--green)':cumplimiento>=60?'var(--yellow)':'var(--red)';

  const rowInteractive = (onclick, icon, label, num, numColor) =>
    `<div class="ent-kpi-row ent-kpi-btn" onclick="${onclick}" title="Ver proyectos">
      <span class="ent-kpi-lbl">${icon} ${label}</span>
      <div class="ent-kpi-vals"><span class="ent-kpi-num" style="color:${numColor||'var(--text-primary)'}">${num}</span></div>
    </div>`;

  wrap.innerHTML = `
    <div class="ent-kpi-card">
      <div class="ent-kpi-card-title">📊 Indicadores del Portafolio</div>
      <div class="ent-kpi-row">
        <span class="ent-kpi-lbl">📦 Total entregables</span>
        <div class="ent-kpi-vals"><span class="ent-kpi-num">${total}</span></div>
      </div>
      <div class="ent-kpi-row">
        <span class="ent-kpi-lbl"><span style="color:#4ade80">●</span> En plazo</span>
        <div class="ent-kpi-vals"><span class="ent-kpi-num" style="color:#4ade80">${nPlazo}</span><span class="ent-kpi-pct">${pct(nPlazo)}%</span></div>
      </div>
      <div class="ent-kpi-row">
        <span class="ent-kpi-lbl"><span style="color:#3B82F6">●</span> Producción</span>
        <div class="ent-kpi-vals"><span class="ent-kpi-num" style="color:#14B8A6">${nProd}</span><span class="ent-kpi-pct">${pct(nProd)}%</span></div>
      </div>
      <div class="ent-kpi-row">
        <span class="ent-kpi-lbl"><span style="color:#F5B800">●</span> Replanificados</span>
        <div class="ent-kpi-vals"><span class="ent-kpi-num" style="color:#F5B800">${nReplan}</span><span class="ent-kpi-pct">${pct(nReplan)}%</span></div>
      </div>
      <div class="ent-kpi-row">
        <span class="ent-kpi-lbl"><span style="color:#ef4444">●</span> Vencidos</span>
        <div class="ent-kpi-vals"><span class="ent-kpi-num" style="color:#ef4444">${nVencido}</span><span class="ent-kpi-pct">${pct(nVencido)}%</span></div>
      </div>
      ${rowInteractive("openEntDrawer('standby')", WARN_ICON, 'Proyectos con Bloqueantes', nStandby, '#F5B800')}
      ${rowInteractive("openEntDrawer('backlog')", '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>', 'Backlog', nBacklog, 'var(--text-primary)')}
      <hr class="ent-kpi-divider">
      <div class="ent-kpi-cumplimiento">
        <div class="ent-kpi-cum-lbl">📈 Cumplimiento General</div>
        <div class="ent-kpi-cum-val" style="color:${cumColor}">${cumplimiento}%</div>
        <div class="ent-kpi-cum-lbl" style="margin-top:2px">${cumSub}</div>
      </div>
    </div>`;
}

// ── RESUMEN MENSUAL ENTREGABLES ──────────────────────────────
function renderResumenMensual() {
  renderKpiEjecutivo();
  const wrap = document.getElementById('ent-resumen-wrap');
  if (!wrap) return;

  // Todos los entregables sin filtro de fechas, excluyendo Stand By, Backlog y Desestimado
  const EXCLUIR_RESUMEN = ['stand by','standby','stand-by','backlog','desestimado'];
  const data = (epics || []).filter(e => !SPECIAL_EPIC_KEYS.includes(e.key) && e.duedate && !EXCLUIR_RESUMEN.includes((e.status||'').toLowerCase()));
  if (!data.length) { wrap.innerHTML = ''; return; }

  // Rango de meses: desde el mínimo hasta el máximo de fechas fin
  const fechas = data.map(e => e.duedate).sort();
  const dMin = new Date(fechas[0]+'T12:00:00');
  const dMax = new Date(fechas[fechas.length-1]+'T12:00:00');
  dMin.setDate(1); dMax.setDate(1);

  // Agrupar por mes
  const byMonth = {};
  data.forEach(e => {
    const d = new Date(e.duedate+'T12:00:00');
    const mk = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    if (!byMonth[mk]) byMonth[mk] = [];
    byMonth[mk].push(e);
  });

  // Orden de estados para mostrar bloques
  const ORDEN = ['En plazo','Replanificado','Vencido','Producción'];
  const COLORS = {
    'En plazo':      '#4ade80',
    'Replanificado': '#F5B800',
    'Vencido':       '#ef4444',
    'Producción':    '#3B82F6'
  };

  // Generar todas las filas de meses en el rango
  let html = '<div class="ent-resumen-title">Resumen mensual de entregables</div><div class="ent-resumen-grid">';

  let cur = new Date(dMin);
  while (cur <= dMax) {
    const mk = `${cur.getFullYear()}-${String(cur.getMonth()+1).padStart(2,'0')}`;
    const mesLabel = cur.toLocaleDateString('es-PE', { month:'long', year:'numeric' });
    const items = byMonth[mk] || [];

    html += `<div class="ent-mes-row">
      <span class="ent-mes-label">${mesLabel.charAt(0).toUpperCase()+mesLabel.slice(1)}</span>`;

    if (!items.length) {
      html += '<span class="ent-mes-vacio">Sin entregables</span>';
    } else {
      // Agrupar por estado
      const grupos = {};
      items.forEach(e => {
        const sem = getSemaforoEnt(e);
        if (!grupos[sem.label]) grupos[sem.label] = [];
        grupos[sem.label].push(e);
      });

      html += '<div class="ent-mes-bloques">';
      ORDEN.forEach(estado => {
        const grupo = grupos[estado] || [];
        if (!grupo.length) return;
        const col = COLORS[estado];
        html += `<div class="ent-grupo">`;
        grupo.forEach(e => {
          const bit = esc(e.bitacora || 'Sin bitácora').replace(/"/g,'&quot;');
          const tip = `${esc(e.codigo||e.key)} · ${esc(e.summary)}&#10;Fin: ${fmtD(e.duedate)||e.duedate}&#10;Estado: ${estado}&#10;${bit}`;
          html += `<div class="ent-bloque" style="background:${col}" title="${tip}" onclick="showEntDetalle(event,'${e.key}')"></div>`;
        });
        html += `<span class="ent-grupo-count">${grupo.length}</span></div>`;
      });
      html += '</div>';
    }

    html += '</div>';
    cur.setMonth(cur.getMonth()+1);
  }

  html += '</div>';
  wrap.innerHTML = html;
}

function limpiarEntFiltros() {
  document.getElementById('ent-desde').value = '';
  document.getElementById('ent-hasta').value = '';
  const s = document.getElementById('ent-search'); if(s) s.value = '';
  renderEntregables();
}

function renderEntregables() {
  renderResumenMensual();
  const wrap = document.getElementById('ent-gantt-wrap');
  if (!wrap) return;

  const desde = document.getElementById('ent-desde')?.value || '';
  const hasta = document.getElementById('ent-hasta')?.value || '';
  const search = (document.getElementById('ent-search')?.value || '').toLowerCase().trim();

  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const hoyIso = hoy.toISOString().slice(0,10);

  const EXCLUIR_GANTT = ['backlog','desestimado','stand by','standby','stand-by','bloqueado','blocked'];
  let data = (epics || []).filter(e => {
    if (SPECIAL_EPIC_KEYS.includes(e.key)) return false;
    if (!e.duedate) return false;
    if (EXCLUIR_GANTT.includes((e.status||'').toLowerCase())) return false;
    if (desde && e.duedate < desde) return false;
    if (hasta && e.duedate > hasta) return false;
    if (search && !(e.codigo||'').toLowerCase().includes(search) && !e.summary.toLowerCase().includes(search) && !e.key.toLowerCase().includes(search)) return false;
    return true;
  }).sort((a,b) => a.duedate.localeCompare(b.duedate));

  if (!data.length) {
    wrap.innerHTML = '<div class="ent-empty">No hay entregables con fecha fin en el rango seleccionado.</div>';
    return;
  }

  // Rango del Gantt: desde hoy (o la más temprana si ya venció) hasta la más lejana + 7 días
  const fechas = data.map(e => e.duedate);
  const minFin = fechas.reduce((a,b) => a<b?a:b);
  const maxFin = fechas.reduce((a,b) => a>b?a:b);
  const ganttStart = new Date(Math.min(hoy, new Date(minFin+'T12:00:00')));
  ganttStart.setHours(0,0,0,0);
  const ganttEnd = new Date(maxFin+'T12:00:00');
  ganttEnd.setDate(ganttEnd.getDate() + 10);
  ganttEnd.setHours(0,0,0,0);

  const totalDays = Math.round((ganttEnd - ganttStart) / 86400000);
  const COL_W = 28; // px por día
  const ROW_H = 36;
  const LABEL_W = 320;
  const ganttW = totalDays * COL_W;

  // Construir cabeceras: meses y días
  let months = [];
  let days = [];
  let cur = new Date(ganttStart);
  while (cur <= ganttEnd) {
    const iso = cur.toISOString().slice(0,10);
    const dow = cur.getDay();
    const isWE = dow === 0 || dow === 6;
    const isHoy = iso === hoyIso;
    days.push({ iso, day: cur.getDate(), dow, isWE, isHoy });
    // mes
    const mKey = `${cur.getFullYear()}-${cur.getMonth()}`;
    if (!months.length || months[months.length-1].key !== mKey) {
      months.push({ key: mKey, label: cur.toLocaleDateString('es-PE',{month:'short',year:'numeric'}), count: 1 });
    } else {
      months[months.length-1].count++;
    }
    cur.setDate(cur.getDate()+1);
  }

  // Función para calcular posición X de una fecha
  function xOf(isoDate) {
    const d = new Date(isoDate+'T12:00:00'); d.setHours(0,0,0,0);
    return Math.round((d - ganttStart) / 86400000) * COL_W;
  }

  const totalW = LABEL_W + ganttW;

  let html = `<div style="overflow-x:auto;overflow-y:auto;max-height:calc(100vh - 180px)">
  <div class="ent-gantt-tbl" style="width:${totalW}px">
    <div style="position:sticky;top:0;z-index:6;background:var(--bg-base)">
      <div style="display:flex">
        <div style="width:${LABEL_W}px;min-width:${LABEL_W}px;background:var(--bg-base);border-bottom:1px solid var(--border-light);border-right:1px solid var(--border-light);padding:4px 10px;font-size:11px;color:var(--text-muted);display:flex;align-items:center;box-sizing:border-box">Proyecto</div>
        <div style="display:flex;border-bottom:1px solid var(--border-light)">`;
  months.forEach(m => {
    html += `<div style="width:${m.count*COL_W}px;min-width:${m.count*COL_W}px;padding:4px 6px;font-size:10px;font-weight:700;color:var(--text-muted);text-transform:uppercase;border-right:1px solid var(--border-light);overflow:hidden;white-space:nowrap;box-sizing:border-box">${m.label}</div>`;
  });
  html += `</div>
      </div>
      <div style="display:flex">
        <div style="width:${LABEL_W}px;min-width:${LABEL_W}px;background:var(--bg-base);border-bottom:1px solid var(--border-light);border-right:1px solid var(--border-light);box-sizing:border-box"></div>
        <div style="display:flex;border-bottom:1px solid var(--border-light)">`;
  days.forEach(d => {
    const bg = d.isHoy ? 'rgba(59,130,246,.25)' : d.isWE ? 'rgba(255,255,255,.03)' : 'transparent';
    const col = d.isHoy ? '#60a5fa' : d.isWE ? 'var(--text-dim)' : 'var(--text-muted)';
    html += `<div style="width:${COL_W}px;min-width:${COL_W}px;text-align:center;font-size:9px;padding:3px 0;background:${bg};color:${col};border-right:1px solid rgba(255,255,255,.04);box-sizing:border-box">${d.day}</div>`;
  });
  html += `</div>
      </div>
    </div>`;

  // Línea de hoy (posición)
  const hoyX = xOf(hoyIso);

  data.forEach((e, i) => {
    const sem = getSemaforoEnt(e);
    const fin = new Date(e.duedate+'T12:00:00'); fin.setHours(0,0,0,0);
    const vencido = fin < hoy;

    // Barra: SOLO la columna de la Fecha Fin (1 día de ancho = hito)
    const bx = xOf(e.duedate);
    const bw = COL_W;

    const bg = i%2===0 ? 'transparent' : 'rgba(255,255,255,.015)';

    html += `<div style="display:flex;height:${ROW_H}px;background:${bg}">
      <div style="width:${LABEL_W}px;min-width:${LABEL_W}px;padding:4px 10px;border-right:1px solid var(--border-light);border-bottom:1px solid rgba(255,255,255,.05);overflow:hidden;white-space:nowrap;text-overflow:ellipsis;box-sizing:border-box">
        <div style="font-size:11px;font-weight:600;color:var(--blue)"><a href="${JIRA_BASE}${e.key}" target="_blank" onclick="event.stopPropagation()" style="color:var(--blue);text-decoration:none">${esc(e.codigo||e.key)}</a></div>
        <div style="font-size:11px;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(e.summary)}">${esc(e.summary)}</div>
      </div>
      <div style="width:${ganttW}px;min-width:${ganttW}px;border-bottom:1px solid rgba(255,255,255,.05);position:relative;box-sizing:border-box">
        <!-- grid lines fin de semana -->
        <div style="display:flex;height:100%;position:absolute;inset:0">`;
    days.forEach(d => {
      const colBg = d.isHoy ? 'rgba(59,130,246,.08)' : d.isWE ? 'rgba(255,255,255,.025)' : 'transparent';
      html += `<div style="width:${COL_W}px;min-width:${COL_W}px;height:100%;background:${colBg};border-right:1px solid rgba(255,255,255,.035)"></div>`;
    });
    html += `</div>
        <!-- barra -->
        <div style="position:absolute;top:50%;transform:translateY(-50%);left:${bx}px;width:${bw}px;height:22px;background:${sem.color};border-radius:4px;display:flex;align-items:center;padding:0 8px;cursor:pointer;box-sizing:border-box;overflow:hidden;white-space:nowrap"
             onclick="showEntDetalle(event,'${e.key}')" title="${esc(e.summary)} · ${fmtD(e.duedate)}">

        </div>
        <!-- línea de hoy -->
        <div style="position:absolute;top:0;bottom:0;left:${hoyX}px;width:2px;background:#3b82f6;opacity:.6;pointer-events:none"></div>
      </div>
    </div>`;
  });

  html += `</div></div>`;
  wrap.innerHTML = html;
}

function showEntDetalle(event, key) {
  event.stopPropagation();
  const e = (epics||[]).find(x => x.key === key);
  if (!e) return;
  const sem = getSemaforoEnt(e);
  const tt = document.getElementById('ent-tooltip');
  document.getElementById('ent-tooltip-title').textContent = `${e.codigo||e.key} · ${e.summary}`;
  document.getElementById('ent-tooltip-fecha').textContent = `Fecha Fin: ${fmtD(e.duedate)||'—'} · ${sem.label}`;
  document.getElementById('ent-tooltip-bit').textContent = e.replanificacion || e.bitacora || 'Sin información registrada.';
  const x = Math.min(event.clientX + 12, window.innerWidth - 380);
  const y = Math.min(event.clientY + 12, window.innerHeight - 300);
  tt.style.left = x + 'px';
  tt.style.top  = y + 'px';
  tt.style.display = 'block';
}

document.addEventListener('click', e => {
  const tt = document.getElementById('ent-tooltip');
  if (tt && !tt.contains(e.target)) tt.style.display = 'none';
});


// La exportacion de archivos esta deshabilitada: se retiran los botones del DOM.
['btn-export-port','btn-export-rec','btn-export-cap'].forEach(function(id){
  document.getElementById(id)?.remove();
});


// ═══════════════════════════════════════════════════════════
//  MÉTRICAS — desvío de entrega de desarrollo
//  Desvío = "Fecha de entrega desarrollo" − "Fecha de vencimiento"
// ═══════════════════════════════════════════════════════════
let metricasLoaded = false;
let metRows = [];
let metBugsMes = [];   // universo completo de bugs para el gráfico mensual
let metHistRows = [];  // historias entregables medidas (para las donas de historias)
let metPeriodoHist = ''; // periodo de las donas de historias: '' = últimos 6 meses · 'AAAA-MM' = un mes
// Épicas cuyos bugs se ubican en un mes fijo en Métricas (decisión PMO).
// PTS-128: bugs de la migración Laravel T1, cargados en setiembre pero de junio.
const MT_MES_POR_EPICA = { 'PTS-128': '2026-06' };
// Bugs individuales ubicados en un mes fijo en Métricas (decisión PMO).
// PTS-1798..PTS-1817: bugs Viax (PTS-132) cargados en setiembre, corresponden a junio 2026.
const MT_MES_POR_BUG = {};
for (let n = 1798; n <= 1817; n++) MT_MES_POR_BUG['PTS-' + n] = '2026-06';
// Bugs que no se consideran en los gráficos de Métricas (decisión PMO)
const MT_BUGS_EXCLUIDOS = ['PTS-1398','PTS-1399'];
let metHorasBugs = []; // horas del Registro de actividad de bugs: {bug,resumen,recurso,mes,horas}

// Desvío en días efectivos: no se cuentan los domingos.
// Los feriados sí cuentan como días.
function mtDias(entrega, vence){
  if(!entrega||!vence) return 0;
  const ini=new Date(vence+'T00:00:00'), fin=new Date(entrega+'T00:00:00');
  if(ini.getTime()===fin.getTime()) return 0;
  const signo = fin<ini ? -1 : 1;
  let d=new Date(signo>0?ini:fin); const hasta=new Date(signo>0?fin:ini); let n=0;
  d.setDate(d.getDate()+1);              // no se cuenta el propio día de vencimiento
  while(d<=hasta){
    if(d.getDay()!==0) n++;              // 0 = domingo
    d.setDate(d.getDate()+1);
  }
  return signo*n;
}

function mtColor(d){ return d<=0?'#3fb950' : d<=3?'#F5B800' : '#ef4444'; }

async function loadMetricas(){
  const cont=document.getElementById('mt-contenido');
  cont.innerHTML='<div class="mt-empty">Cargando métricas…</div>';
  try{
    const [r,rb,rh]=await Promise.all([
      fetch('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'metricas'})}),
      fetch('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'bugs'})}),
      fetch('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'bugHoras'})})
    ]);
    const j=await r.json();
    if(!r.ok) throw new Error(j.error||'Error de API');

    // Bugs por mes: universo completo de Errores, no solo los que ya tienen
    // cargada la fecha de entrega. El mes sale del vencimiento; si no hay
    // vencimiento —o es anterior a la creación— se usa el mes de registro.
    try{
      const jb=await rb.json();
      metBugsMes=(jb.bugs||[]).map(b=>{
        const f=b.fields||{};
        // Fecha de registro del bug = su "Fecha de inicio" en Jira; si no tiene, la de creación
        const created=(f.customfield_10015||f.created||'').slice(0,10);
        const due=f.duedate||null;
        // Mes del bug = mes de su Fecha de vencimiento (aunque se haya registrado después);
        // sin vencimiento, el mes de su Fecha de inicio
        const usaDue=!!due;
        const epKey=f.parent?.key||f._epica?.key||null;
        const mesFijo=MT_MES_POR_BUG[b.key]||(epKey?MT_MES_POR_EPICA[epKey]:null);
        return {
          key:b.key,
          resumen:f.summary||b.key,
          // Aplicación del campo del propio bug en Jira
          aplicacion:f._aplicacion||'Sin aplicación',
          responsable:(()=>{ const dn=f.assignee?.displayName; if(!dn) return 'Sin asignar';
            return resolveNombreDesdeJira(dn)?.nombre||dn; })(),
          cerrado:bgEstadoCls(f.status?.name).g==='Cerrado',
          // Datos para listar el bug en la tabla aunque no tenga Fecha cierre bug
          estado:f.status?.name||'—', vence:due,
          proyKey:epKey||'', proyecto:f._epica?.summary||f.parent?.fields?.summary||'Sin épica',
          codigo:f._epica?.codigo||'',
          mes:mesFijo||(usaDue?due:created).slice(0,7),
          estimado:!usaDue
        };
      }).filter(x=>/^\d{4}-\d{2}$/.test(x.mes) && !MT_BUGS_EXCLUIDOS.includes(x.key));
    }catch(e){ metBugsMes=[]; }

    // Horas registradas en bugs (worklogs), por bug, recurso y mes
    try{
      const jh=await rh.json();
      metHorasBugs=(jh.registros||[]).map(x=>({
        bug:x.bug, resumen:x.resumen||x.bug, mes:x.mes, horas:+x.horas||0,
        recurso:resolveNombreDesdeJira(x.autor)?.nombre||x.autor||'Sin autor'
      })).filter(x=>x.horas>0 && /^\d{4}-\d{2}$/.test(x.mes) && !MT_BUGS_EXCLUIDOS.includes(x.bug));
    }catch(e){ metHorasBugs=[]; }

    metRows=(j.items||[]).map(it=>{
      const f=it.fields||{}, ep=f._epica||null;
      const tipo=(f.issuetype?.name||'').toLowerCase()==='error'?'Bug':'Historia';
      const esEpica=f.issuetype?.hierarchyLevel===1||f.issuetype?.name==='Epic';
      const dn=f.assignee?.displayName||'';
      const nom=dn?resolveNombreDesdeJira(dn):null;
      const pais=nom?.pais||null;   // solo para mostrar junto al responsable
      return {
        key:it.key, resumen:f.summary||it.key, tipo, esEpica,
        proyKey:ep?.key||'', proyecto:ep?.summary||'Sin épica', codigo:ep?.codigo||'',
        aplicacion:ep?.aplicacion||'Sin aplicación',
        estado:f.status?.name||'—',
        // Historias: Responsable = "Resp. Desarrollo" (varios separados por coma)
        // Bugs: Responsable = "Persona asignada"
        responsable: tipo==='Bug'
          ? (dn ? (nom?.nombre||dn) : 'Sin asignar')
          : (Array.isArray(f.customfield_11451)?f.customfield_11451:[])
              .map(o=>(o&&(o.value||o.name||o.displayName))||'').filter(Boolean).join(', ')||'Sin asignar', pais,
        entregable:f._entregable,   // null = el campo no existe en esta instancia
        // Historias: Vence = Fecha fin plan desarrollo · Entrega = Fecha fin real desarrollo
        // Bugs:      Vence = Fecha de vencimiento · Entrega = Fecha cierre bug
        vence:f._vence||null, entrega:f._entrega||null, inicio:f.customfield_10015||null,
        // Desvío = Entrega − Vence, en días (sin domingos). null = falta alguna fecha
        desvio:(f._vence&&f._entrega)?mtDias(f._entrega,f._vence):null,
        // Plan = fecha fin desarrollo − inicio. El % de desviación es real/plan.
        plan:f._vence?mtDias(f._vence,f.customfield_10015):0,
        get pct(){ return (this.desvio!==null && this.plan>0) ? Math.round(this.desvio/this.plan*1000)/10 : null; }
      };
    }).sort((a,b)=>(b.desvio??-Infinity)-(a.desvio??-Infinity));
    metricasLoaded=true;
    renderMetricas();
  }catch(e){
    cont.innerHTML=`<div class="mt-empty">No se pudieron cargar las métricas.<br><span style="font-size:11px">${esc(e.message)}</span></div>`;
  }
}

function metFiltradas(){
  const t=document.getElementById('mt-tipo')?.value||'';
  return metRows.filter(r=>!t||r.tipo===t);
}

function renderMetricas(){
  const cont=document.getElementById('mt-contenido');
  if(!metRows.length){
    cont.innerHTML=mtDonasFila()+
      '<div class="mt-empty">Ninguna historia o bug tiene cargada la <b>Fecha fin real desarrollo</b> en Jira.<br>'+
      '<span style="font-size:11px">La métrica de desvío se activa sola en cuanto el campo empiece a llenarse.</span></div>';
    return;
  }
  cont.innerHTML=`
    <div class="bg-filtros" style="margin-bottom:14px">
      <select id="mt-tipo"><option value="">Historias y bugs</option><option>Historia</option><option>Bug</option></select>
      <button class="btn-export" id="mt-csv" type="button">CSV</button>
    </div>
    <div id="mt-cuerpo"></div>`;
  document.getElementById('mt-tipo').addEventListener('change',renderMetricasCuerpo);
  document.getElementById('mt-csv').addEventListener('click',exportMetricasCSV);
  renderMetricasCuerpo();
}

function renderMetricasCuerpo(){
  // Las épicas no se miden. De las historias, solo las marcadas Entregable = Sí.
  const rows=metFiltradas().filter(r=>!r.esEpica && (r.tipo!=='Historia'||r.entregable===true));
  const cuerpo=document.getElementById('mt-cuerpo');
  if(!rows.length){ cuerpo.innerHTML='<div class="mt-empty">Sin resultados para el filtro.</div>'; return; }

  // KPIs globales sobre el total filtrado
  const soloHistorias=(document.getElementById('mt-tipo')?.value||'')==='Historia';
  metHistRows=rows.filter(r=>r.tipo==='Historia');
  cuerpo.innerHTML = `<div id="mt-proy">${mtSeccionProyectos()}</div>`
    + mtKpis(rows)
    + mtDonasHistorias()
    + `<div id="mt-sec-hist">${mtSeccion('HISTORIAS', mtHistPeriodo())}</div>`
    + (soloHistorias?'':`<div style="margin-top:22px">${mtDonasFila()}</div>`)
    + `<div id="mt-sec-bugs">${mtSeccion('BUGS', mtBugsPeriodo(metBugRowsTabla=mtBugsUniverso(rows.filter(r=>r.tipo==='Bug'))))}</div>`;
}

function mtPct(v){ return (Math.round(v*10)/10).toString().replace('.',',')+'%'; }

// ═══════════════════════════════════════════════════════════
//  MÉTRICAS · SECCIÓN PROYECTOS
//  Mismo cálculo que el Informe y Portafolio (avResumenEpica sobre la respuesta del informe).
//  Proyectos: épicas con entregables en Pendiente, Análisis, Desarrollo, Pruebas o Producción.
//  Periodo: mes del Término estimado (vencimiento de la épica).
// ═══════════════════════════════════════════════════════════
let metPeriodoProy = '';
// Estado de la épica normalizado a los 5 estados de proyecto; null = no se considera
const MT_ESTADOS_PROY = ['Pendiente','Análisis','Desarrollo','Pruebas','Producción'];
function mtEstadoEpica(nombre){
  const t=ganttNorm(nombre);
  if(!t) return null;
  if(t.includes('produccion')||t.includes('marcha blanca')) return 'Producción';
  if(t.includes('prueba')||t==='qa'||t==='uat'||t.includes(' qa')||t.includes(' uat')) return 'Pruebas';
  if(t.includes('desarrollo')) return 'Desarrollo';
  if(t.includes('analisis')) return 'Análisis';
  if(t.includes('pendiente')||t.includes('backlog')||t.includes('planific')||t.includes('por hacer')) return 'Pendiente';
  return null;   // Stand by, Desestimado, Cancelado, etc.
}
function mtProyDatos(){
  if(!infProyectos) return null;
  const hoy=new Date().toISOString().slice(0,10);
  const out=[];
  infProyectos.forEach(p=>{
    const d=infCache[p.key]; if(!d) return;
    const ep=(epics||[]).find(e=>e.key===p.key)||{};
    // Solo épicas en Pendiente, Análisis, Desarrollo, Pruebas o Producción
    const fase=mtEstadoEpica(ep.status||d.epica?.estado||'');
    if(!fase) return;
    const pr=avResumenEpica(d,hoy); if(!pr) return;
    const vence=d.epica?.vence||ep.duedate||null;
    const semaforo = pr.plan===null ? 'Sin plan' : pr.desvio>=-5 ? 'En control' : pr.desvio>=-10 ? 'Alerta' : 'Crítico';
    out.push({ key:p.key, codigo:ep.codigo||d.epica?.codigo||p.key, nombre:ep.summary||d.epica?.summary||p.key,
      sponsor:ep.sponsor||'Sin sponsor', pr, vence, fase, semaforo,
      vencido: !!(vence && vence<hoy && pr.real<99.95), terminado: pr.real>=99.95,
      bugsAbiertos:(d.bugs||[]).filter(infBugAbierto).length,
      mes: vence ? vence.slice(0,7) : null });
  });
  return out;
}
function mtSeccionProyectos(){
  const todos=mtProyDatos();
  if(!todos){
    if(typeof portAvanceCalcular==='function') portAvanceCalcular();
    return `<div class="mt-empty" style="margin-bottom:16px">Calculando el avance de los proyectos…</div>`;
  }
  if(!todos.length) return `<div style="display:flex;justify-content:flex-end;margin-bottom:12px">${mtSelectorPeriodo()}</div>`;
  const meses=[...new Set(todos.filter(x=>x.mes).map(x=>x.mes))].sort();
  const lista = metPeriodoProy ? todos.filter(x=>x.mes===metPeriodoProy) : todos;
  const n=lista.length;
  const cnt=k=>lista.filter(x=>x.semaforo===k).length;
  const conPlan=lista.filter(x=>x.pr.plan!==null);
  const prom=a=>a.length?a.reduce((s,v)=>s+v,0)/a.length:null;
  const spi=prom(conPlan.filter(x=>x.pr.indice).map(x=>x.pr.indice));
  const atr=prom(conPlan.map(x=>x.pr.atraso||0));
  const venc=lista.filter(x=>x.vencido).length;
  const term=lista.filter(x=>x.terminado).length;
  const dec=(v,d=2)=>v===null?'–':v.toFixed(d).replace('.',',');
  const kpi=(l,v,c,sub)=>`<div class="mt-kpi"><div class="mt-kpi-lbl">${l}</div><div class="mt-kpi-val" style="color:${c||'var(--text-primary)'}">${v}</div>${sub?`<div class="mt-kpi-sub">${sub}</div>`:''}</div>`;
  const kpis=`<div class="mt-kpis">
    ${kpi('PROYECTOS',n,null,`${lista.filter(x=>x.fase!=='Producción').length} en curso · ${lista.filter(x=>x.fase==='Producción').length} en producción`)}
    ${kpi('EN CONTROL',cnt('En control'),'#3fb950','desvío ≥ −5%')}
    ${kpi('ALERTA',cnt('Alerta'),'#F5B800','−5% a −10%')}
    ${kpi('CRÍTICOS',cnt('Crítico'),'#ef4444','desvío < −10%')}
    ${kpi('CUMPLIMIENTO PROM.',dec(spi),spi===null?null:spi>=0.95?'#3fb950':spi>=0.90?'#F5B800':'#ef4444','real ÷ plan')}
    ${kpi('ATRASO PROMEDIO',atr===null?'–':`${Math.round(atr)} día${Math.round(atr)===1?'':'s'}`,atr>0?'#F5B800':'#3fb950','frente al plan')}
    ${kpi('VENCIDOS',venc,venc?'#ef4444':'#3fb950','término estimado pasado')}
    ${kpi('TERMINADOS',`${term} de ${n}`,null,'avance real 100%')}
  </div>`;
  // Donas
  const SEM={ 'En control':'#3fb950', 'Alerta':'#F5B800', 'Crítico':'#ef4444', 'Sin plan':'#8b949e' };
  const itemsSem=Object.keys(SEM).map(k=>({ lbl:k, v:cnt(k), c:SEM[k], tip:k,
    sub:lista.filter(x=>x.semaforo===k).map(x=>x.codigo).slice(0,4).join(', ')+(cnt(k)>4?'…':'') })).filter(x=>x.v);
  // Dona por estado de la épica: solo los 5 estados de proyecto, en orden del flujo
  const COL_FASE={ 'Pendiente':'#8b949e','Análisis':'#a371f7','Desarrollo':'#58a6ff','Pruebas':'#39c5cf','Producción':'#3fb950' };
  const itemsFase=MT_ESTADOS_PROY.map(k=>{ const v=lista.filter(x=>x.fase===k).length;
    return { lbl:k, v, c:COL_FASE[k], tip:k, sub:v===1?'1 proyecto':v+' proyectos' }; }).filter(x=>x.v);
  // Dona por sponsor: proyectos en control y en riesgo (alerta o crítico)
  const porSp={};
  lista.forEach(x=>{ const m=porSp[x.sponsor]=porSp[x.sponsor]||{v:0,ok:0,riesgo:0};
    m.v++; (x.semaforo==='Alerta'||x.semaforo==='Crítico')?m.riesgo++:m.ok++; });
  const itemsSp=mtTop(porSp,'Otros',x=>`${x.ok} en control · ${x.riesgo} en riesgo`);
  const donas=`<div class="mt-cuatro" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-bottom:12px">
    ${mtDonaCard('PROYECTOS POR SEMÁFORO', itemsSem, n, 'PROYECTOS', v=>v)}
    ${mtDonaCard('PROYECTOS POR ESTADO (ÉPICA)', itemsFase, n, 'PROYECTOS', v=>v)}
    ${mtDonaCard('PROYECTOS POR SPONSOR', itemsSp, n, 'PROYECTOS', v=>v)}
  </div>`;
  // Tabla: peor desvío primero
  const fC=v=>{ if(!v) return '–'; const [y,m,d]=v.split('-'); return `${d}-${['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'][+m-1]}`; };
  const pc=v=>v===null||v===undefined?'–':(Math.round(v*10)/10).toString().replace('.',',')+'%';
  const ord=lista.slice().sort((a,b)=>(a.pr.plan===null?999:a.pr.desvio)-(b.pr.plan===null?999:b.pr.desvio));
  const filas=ord.map(x=>{
    const dv=x.pr.plan===null?null:x.pr.desvio;
    return `<tr>
      <td style="white-space:nowrap"><a class="jlink" href="#" onclick="event.preventDefault();infSel='${x.key}';infGuardarUltimo('${x.key}');document.querySelector('.tab[data-tab=informe]')?.click();">${esc(x.codigo)}</a></td>
      <td style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(x.nombre)}">${esc(x.nombre)}</td>
      <td>${esc(x.sponsor)}</td>
      <td style="text-align:right">${pc(x.pr.plan)}</td>
      <td style="text-align:right;font-weight:600">${pc(x.pr.real)}</td>
      <td style="text-align:right;font-weight:700;color:${SEM[x.semaforo]}">${dv===null?'–':(dv>=0?'+':'−')+pc(Math.abs(dv))}</td>
      <td style="text-align:right">${x.pr.plan===null?'–':x.pr.atraso?x.pr.atraso+' d':'Al día'}</td>
      <td style="white-space:nowrap;color:${x.vencido?'#ef4444':'inherit'}">${fC(x.vence)}</td>
      <td style="text-align:right">${x.bugsAbiertos}</td>
    </tr>`; }).join('');
  return `<div style="display:flex;align-items:center;justify-content:space-between;margin:4px 0 10px">
      <div><span style="font-size:13px;font-weight:700;color:#58a6ff;letter-spacing:.04em">PROYECTOS</span>
        <span style="font-size:11px;color:var(--text-muted);margin-left:8px">${n} proyectos · cumplimiento ${dec(spi)} · ${venc} vencido${venc===1?'':'s'}</span></div>
      ${mtSelectorPeriodo()}
    </div>
    ${kpis}${donas}
    <div class="mt-card"><div class="mt-card-t">DETALLE DE PROYECTOS</div>
      <div style="overflow-x:auto"><table class="mt-tabla"><thead><tr>
        <th>Código</th><th>Proyecto</th><th>Sponsor</th><th style="text-align:right">Plan</th><th style="text-align:right">Real</th>
        <th style="text-align:right">Desvío</th><th style="text-align:right">Atraso</th><th>Término</th><th style="text-align:right">Bugs abiertos</th>
      </tr></thead><tbody>${filas}</tbody></table></div>
      <div style="font-size:10px;color:var(--text-dim);margin-top:8px">Mismo cálculo que el Informe: desvío = avance real − plan; verde ≥ −5%, ámbar −5% a −10%, rojo &lt; −10%. Periodo = mes del Término estimado de la épica. Clic en el código para abrir su Informe.</div>
    </div>
    <div style="height:22px"></div>`;
}
// ── Periodo único de Métricas: aplica a proyectos, historias y bugs ──
// '' = proyectos activos + últimos 6 meses de historias y bugs; 'AAAA-MM' = ese mes en las tres secciones
function mtMesesGlobales(){
  const m=new Set();
  (mtProyDatos()||[]).forEach(x=>{ if(x.mes) m.add(x.mes); });
  (metHistRows||[]).forEach(r=>{ if(r.vence) m.add(r.vence.slice(0,7)); });
  (typeof mtMesesDisponibles==='function'?mtMesesDisponibles():[]).forEach(x=>m.add(x));
  return [...m].sort();
}
function mtSelectorPeriodo(){
  const v=metPeriodoProy;
  const opc=[`<option value="">Todos (proyectos · últimos 6 meses)</option>`]
    .concat(mtMesesGlobales().reverse().map(m=>`<option value="${m}"${m===v?' selected':''}>${mtMesCorto(m)} ${m.slice(0,4)}</option>`)).join('');
  return `<div style="display:flex;align-items:center;gap:8px"><span style="font-size:11px;color:var(--text-muted)">Periodo</span>
    <select id="mt-periodo-global" onchange="mtCambiarPeriodo(this.value)">${opc}</select></div>`;
}
function mtCambiarPeriodo(v){
  metPeriodoProy=v; metPeriodoHist=v; metPeriodo=v;
  mtRefrescarProyectos(); mtRefrescarDonasHist(); mtRefrescarDonas();
}

function mtRefrescarProyectos(){
  const el=document.getElementById('mt-proy');
  if(el) el.innerHTML=mtSeccionProyectos();
}

function mtResumen(rows){
  // Solo se miden las filas con ambas fechas; las demás se cuentan aparte
  const sinFin=rows.filter(r=>r.desvio===null).length;
  rows=rows.filter(r=>r.desvio!==null);
  if(!rows.length) return {mediana:0, prom:0, enFecha:0, peor:0, n:0, medPct:null, nPct:0, sinFin};
  const ds=rows.map(r=>r.desvio).sort((a,b)=>a-b);
  const mediana=ds.length%2?ds[(ds.length-1)/2]:Math.round((ds[ds.length/2-1]+ds[ds.length/2])/2);
  const prom=Math.round(ds.reduce((s,x)=>s+x,0)/ds.length*10)/10;
  const ps=rows.map(r=>r.pct).filter(p=>p!==null).sort((a,b)=>a-b);
  const medPct = ps.length ? (ps.length%2?ps[(ps.length-1)/2]:Math.round((ps[ps.length/2-1]+ps[ps.length/2])/2*10)/10) : null;
  return {mediana, prom, enFecha:rows.filter(r=>r.desvio<=0).length, peor:ds[ds.length-1],
          n:rows.length, medPct, nPct:ps.length, sinFin};
}

function mtKpis(rows){
  const r=mtResumen(rows);
  const kpi=(l,v,c,sub)=>`<div class="mt-kpi"><div class="mt-kpi-lbl">${l}</div>
    <div class="mt-kpi-val" style="color:${c||'var(--text-primary)'}">${v}</div>
    ${sub?`<div class="mt-kpi-sub">${sub}</div>`:''}</div>`;
  return `<div class="mt-kpis">
    ${kpi('MEDIANA',(r.mediana>0?'+':'')+r.mediana+' d',mtColor(r.mediana))}
    ${kpi('PROMEDIO',(r.prom>0?'+':'')+r.prom+' d',mtColor(r.prom))}
    ${kpi('EN FECHA',r.enFecha,r.enFecha?'#3fb950':'var(--text-dim)','de '+r.n)}
    ${kpi('PEOR CASO',(r.peor>0?'+':'')+r.peor+' d',mtColor(r.peor))}
    ${kpi('DESVIACIÓN', r.medPct===null?'—':(r.medPct>0?'+':'')+mtPct(r.medPct),
        r.medPct===null?'var(--text-dim)':mtColor(r.medPct),
        r.medPct===null?'sin fecha de inicio':`mediana de ${r.nPct}`)}
    ${kpi('MEDIDOS',r.n,'var(--text-primary)', r.sinFin?`${r.sinFin} sin fecha fin`:'con ambas fechas')}
  </div>`;
}

// Bloque completo (desvíos + detalle) para un tipo: Historias o Bugs
function mtSeccion(titulo, rows){
  if(!rows.length) return '';
  const r=mtResumen(rows);
  const esBug=titulo==='BUGS';
  const col=esBug?'#ef4444':'#58a6ff';
  const filas=rows.map(x=>`<tr>
    <td style="font-weight:500;white-space:nowrap"><a class="jlink" href="${JIRA_BASE}${x.key}" target="_blank">${esc(x.codigo||x.key)}</a></td>
    <td style="max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(x.proyecto)}">${esc(x.proyecto)}</td>
    <td style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(x.resumen)}">${esc(x.resumen)}</td>
    <td style="white-space:nowrap">${esc(x.responsable)}</td>
    <td style="white-space:nowrap">${x.vence?fmtD(x.vence):`<span style="color:var(--text-muted)">${esBug?'sin vencimiento':'sin fecha fin'}</span>`}</td>
    <td style="white-space:nowrap">${x.entrega?fmtD(x.entrega):'<span style="color:var(--text-muted)">—</span>'}</td>
    ${x.desvio===null
      ? '<td style="text-align:right;white-space:nowrap;color:var(--text-muted)">—</td>'
      : `<td style="text-align:right;font-weight:700;white-space:nowrap;color:${mtColor(x.desvio)}">${x.desvio>0?'+':''}${x.desvio} d</td>`}
  </tr>`).join('');

  return `
  <div style="display:flex;align-items:center;gap:10px;margin:22px 0 12px">
    <span style="font-size:13px;font-weight:700;letter-spacing:.05em;color:${col}">${titulo}</span>
    <span style="font-size:11px;color:var(--text-muted)">${rows.length} ${esBug?'bug':'historia'}${rows.length===1?'':'s'} · mediana ${r.mediana>0?'+':''}${r.mediana} d · ${r.enFecha} en fecha${r.sinFin?` · ${r.sinFin} ${esBug?'sin vencimiento':'sin fecha fin'}`:''}</span>
  </div>
  <div class="mt-card">
    <div class="mt-card-t">DETALLE DE ${titulo}</div>
    <div style="overflow-x:auto"><table class="mt-tabla">
      <thead><tr><th>CÓDIGO</th><th>PROYECTO</th><th>${esBug?'BUG':'ENTREGABLE'}</th><th>RESPONSABLE</th><th>VENCE</th><th>ENTREGA</th>
      <th style="text-align:right">DESVÍO</th></tr></thead>
      <tbody>${filas}</tbody></table></div>
  </div>`;
}

function exportMetricasCSV(){
  const rows=metFiltradas();
  const q=v=>`"${String(v??'').replace(/"/g,'""')}"`;
  const csv=[['Tipo','Codigo','Proyecto','Detalle','Responsable','Pais','Vence','Entrega','Desvio (dias efectivos)'].join(',')]
    .concat(rows.map(r=>[r.tipo,r.codigo,r.proyecto,r.resumen,r.responsable,r.pais||'',r.vence||'',r.entrega||'',r.desvio??''].map(q).join(',')))
    .join('\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8;'}));
  a.download=`metricas_entrega_${new Date().toISOString().slice(0,10)}.csv`;
  a.click();
}

// ── Bugs por mes: columnas apiladas, abiertos vs cerrados ────
// Cada mes trae dos columnas (abierto / cerrado) apiladas por aplicación
// o por responsable. El mes sale de la fecha de vencimiento; si no hay
// —o es anterior a la creación— se usa la de registro y se marca con *.
const MT_COLORES=['#58a6ff','#F5B800','#f0883e','#3fb950','#a371f7','#ef4444','#39c5cf','#db61a2'];
const MT_MESES=['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio',
  'Agosto','Setiembre','Octubre','Noviembre','Diciembre'];

function mtMesCorto(m){
  const [a,ms]=m.split('-');
  return MT_MESES[+ms-1]+(+a.slice(2)!==new Date().getFullYear()%100?` ${a.slice(2)}`:'');
}

// ── Fila de tres donas: bugs y horas en bugs ────────────────
// Mismo diseño que el donut de la pestaña Bugs. Un selector de periodo
// aplica a las cuatro (por defecto, los últimos 6 meses con actividad).
let metPeriodo='';   // '' = últimos 6 meses · 'AAAA-MM' = un mes

function mtMesesDisponibles(){
  return [...new Set([...metBugsMes.map(d=>d.mes), ...metHorasBugs.map(d=>d.mes)])].sort();
}
function mtEnPeriodo(lista){
  if(metPeriodo) return lista.filter(d=>d.mes===metPeriodo);
  const ult=mtMesesDisponibles().slice(-6);
  return lista.filter(d=>ult.includes(d.mes));
}

// Agrupa en top 6 + resto; cada item {lbl, v, c, sub, tip}
function mtTop(mapa, resto, subDe, tipDe, max=6){
  const orden=Object.keys(mapa).sort((a,b)=>mapa[b].v-mapa[a].v);
  const top=orden.slice(0,max), otros=orden.slice(max);
  const items=top.map((k,i)=>({lbl:k, v:mapa[k].v, c:MT_COLORES[i%MT_COLORES.length],
    sub:subDe(mapa[k],k), tip:tipDe?tipDe(k):k}));
  if(otros.length){
    const acc={v:0,ab:0,ce:0,n:0,bugs:new Set()};
    otros.forEach(k=>{ const m=mapa[k]; acc.v+=m.v; acc.ab+=m.ab||0; acc.ce+=m.ce||0;
      (m.bugs||new Set()).forEach(b=>acc.bugs.add(b)); });
    items.push({lbl:resto, v:acc.v, c:'#6e7681', sub:subDe(acc,resto), tip:`${resto}: ${otros.length}`});
  }
  return items;
}

function mtDonasFila(){
  if(!metBugsMes.length && !metHorasBugs.length) return '';
  const meses=mtMesesDisponibles();
  const opciones=[`<option value="">Últimos ${Math.min(6,meses.length)} meses</option>`]
    .concat(meses.slice().reverse().map(m=>`<option value="${m}"${m===metPeriodo?' selected':''}>${mtMesCorto(m)} ${m.slice(0,4)}</option>`)).join('');

  const bugs=mtEnPeriodo(metBugsMes), horas=mtEnPeriodo(metHorasBugs);
  const fmtH=h=>(Math.round(h*10)/10).toString().replace('.',',');

  // Conteo de bugs por dimensión, con abiertos / cerrados
  const porConteo=dim=>{
    const m={};
    bugs.forEach(d=>{ const k=d[dim]||(dim==='aplicacion'?'Sin aplicación':'Sin asignar');
      m[k]=m[k]||{v:0,ab:0,ce:0}; m[k].v++; d.cerrado?m[k].ce++:m[k].ab++; });
    return m;
  };
  const subConteo=x=>`${x.ab} abierto${x.ab===1?'':'s'} · ${x.ce} cerrado${x.ce===1?'':'s'}`;

  // Horas por recurso
  const hRec={};
  horas.forEach(d=>{ hRec[d.recurso]=hRec[d.recurso]||{v:0,bugs:new Set()}; hRec[d.recurso].v+=d.horas;
    hRec[d.recurso].bugs.add(d.bug); });

  const tarjetas=[
    mtDonaCard('BUGS POR APLICACIÓN',
      mtTop(porConteo('aplicacion'),'Otras',subConteo,null,7), bugs.length, 'BUGS', v=>v),
    mtDonaCard('BUGS POR DESARROLLADOR',
      mtTop(porConteo('responsable'),'Otros',subConteo,null,7), bugs.length, 'BUGS', v=>v),
    mtDonaCard('HORAS EN BUGS POR RECURSO',
      mtTop(hRec,'Otros',x=>`${x.bugs.size} bug${x.bugs.size===1?'':'s'}`),
      Object.values(hRec).reduce((a,x)=>a+x.v,0), 'HORAS', v=>fmtH(v)+'h')
  ].join('');

  return `<div id="mt-donas" style="margin-bottom:16px">
    <style>
      .mt-cuatro{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
      @media (max-width:1100px){.mt-cuatro{grid-template-columns:repeat(2,minmax(0,1fr))}}
      @media (max-width:700px){.mt-cuatro{grid-template-columns:1fr}}
    </style>
    <div class="mt-cuatro">${tarjetas}</div>
    <div style="font-size:10px;color:var(--text-dim);text-align:center;margin-top:8px">
      Bugs: mes de vencimiento (o de la fecha de inicio si no tiene) · Horas: Registro de actividad del bug y sus subtareas, por mes del trabajo
    </div>
  </div>`;
}

// ── Fila de tres donas: historias entregables ───────────────
// Mismo diseño que las donas de bugs y el mismo selector de periodo.
// El mes de cada entregable es el de su Vence (Fecha fin desarrollo).
// Un entregable con varios responsables cuenta para cada uno.
function mtDonasHistorias(){
  const todas=(metHistRows||[]).filter(r=>r.desvio!==null && r.vence)
    .map(r=>({...r, mes:r.vence.slice(0,7)}));
  if(!todas.length) return '';
  const meses=[...new Set(todas.map(r=>r.mes))].sort();
  const ult=meses.slice(-6);
  const rows=metPeriodoHist ? todas.filter(r=>r.mes===metPeriodoHist) : todas.filter(r=>ult.includes(r.mes));
  const opciones=[`<option value="">Últimos ${ult.length} ${ult.length===1?'mes':'meses'}</option>`]
    .concat(meses.slice().reverse().map(m=>`<option value="${m}"${m===metPeriodoHist?' selected':''}>${mtMesCorto(m)} ${m.slice(0,4)}</option>`)).join('');
  const fmtD1=v=>(Math.round(v*10)/10).toString().replace('.',',');
  const sgn=v=>(v>0?'+':'')+fmtD1(v)+' d';
  const devs=r=>(r.responsable||'Sin asignar').split(',').map(x=>x.trim()).filter(Boolean);

  // 1) Cumplimiento: en fecha / 1–3 d / >3 d (mismos tramos que la columna Desvío)
  const tramos=[
    {lbl:'En fecha', c:'#3fb950', f:d=>d<=0},
    {lbl:'1–3 días', c:'#F5B800', f:d=>d>0&&d<=3},
    {lbl:'Más de 3 días', c:'#ef4444', f:d=>d>3}];
  const cumpl=tramos.map(t=>{
    const g=rows.filter(r=>t.f(r.desvio));
    const prom=g.length?g.reduce((a,r)=>a+r.desvio,0)/g.length:0;
    return {lbl:t.lbl, v:g.length, c:t.c, tip:t.lbl,
      sub:g.length?`prom. ${sgn(prom)} · ${g.length===1?'1 entregable':g.length+' entregables'}`:''};
  });

  // 2) y 3) Por desarrollador: conteo y días de desvío
  const porDev={};
  rows.forEach(r=>devs(r).forEach(d=>{
    const m=porDev[d]=porDev[d]||{v:0,ok:0,tarde:0,dias:0};
    m.v++; r.desvio<=0?m.ok++:m.tarde++; m.dias+=Math.max(0,r.desvio);
  }));
  const conteo={}, dias={};
  Object.entries(porDev).forEach(([k,m])=>{
    conteo[k]={...m};
    dias[k]={v:m.dias, n:m.v, prom:m.dias/m.v};
  });
  const partic=Object.values(conteo).reduce((a,x)=>a+x.v,0);
  const diasTot=Object.values(dias).reduce((a,x)=>a+x.v,0);
  const promGral=rows.reduce((a,r)=>a+r.desvio,0)/rows.length;
  const n=rows.length;

  const tarjetas=[
    mtDonaCard('ENTREGABLES POR CUMPLIMIENTO', cumpl, n, 'ENTREGABLES', v=>v),
    mtDonaCard('ENTREGABLES POR DESARROLLADOR',
      mtTop(conteo,'Otros',x=>`${x.ok} en fecha · ${x.tarde} con desvío`),
      partic, 'ENTREGABLES', v=>v, n),
    mtDonaCard('DÍAS DE DESVÍO POR DESARROLLADOR',
      mtTop(dias,'Otros',x=>`${x.n} entregable${x.n===1?'':'s'} · prom. ${sgn(x.v/x.n)}`),
      diasTot, 'PROMEDIO', v=>fmtD1(v)+' d', sgn(promGral), true)
  ].join('');

  return `<div id="mt-donas-hist" style="margin-top:16px;margin-bottom:4px">
    <style>
      .mt-cuatro{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
      @media (max-width:1100px){.mt-cuatro{grid-template-columns:repeat(2,minmax(0,1fr))}}
      @media (max-width:700px){.mt-cuatro{grid-template-columns:1fr}}
    </style>
    <div class="mt-cuatro">${tarjetas}</div>
    <div style="font-size:10px;color:var(--text-dim);text-align:center;margin-top:8px">
      Historias entregables: mes de Vence (Fecha fin plan desarrollo) · Desvío en días sin domingos · Un entregable con varios responsables cuenta para cada uno
    </div>
  </div>`;
}

function mtRefrescarDonas(){
  const el=document.getElementById('mt-donas');
  if(el) el.outerHTML=mtDonasFila();
  // La tabla de bugs usa el mismo periodo que las donas de bugs
  const sb=document.getElementById('mt-sec-bugs');
  if(sb) sb.innerHTML=mtSeccion('BUGS', mtBugsPeriodo(metBugRowsTabla));
}

// Bugs de la tabla en el periodo de las donas de bugs, con el mismo criterio de mes que las donas.
// Sin fecha: solo se muestran en "Últimos N meses".
let metBugRowsTabla = [];
// Universo de la tabla de bugs = todos los bugs (los mismos de las donas). Los que tienen
// Fecha cierre bug traen Entrega y Desvío; los demás se listan con Entrega "—"
function mtBugsUniverso(medidos){
  const porKey=new Map((medidos||[]).map(r=>[r.key,r]));
  const extra=(metBugsMes||[]).filter(b=>!porKey.has(b.key)).map(b=>({
    key:b.key, resumen:b.resumen, tipo:'Bug', esEpica:false,
    proyKey:b.proyKey, proyecto:b.proyecto, codigo:b.codigo, aplicacion:b.aplicacion,
    estado:b.estado, responsable:b.responsable, pais:null, entregable:null,
    vence:b.vence||null, entrega:null, inicio:null, desvio:null, plan:0, pct:null
  }));
  return (medidos||[]).filter(r=>!MT_BUGS_EXCLUIDOS.includes(r.key)).concat(extra);
}
function mtBugsPeriodo(lista){
  // Mismo mes que usan las donas de bugs (vencimiento, o registro si vence antes de registrarse);
  // si el bug no está en ese universo, se usa su Vence o su Fecha cierre bug
  const mesDona=new Map((metBugsMes||[]).map(b=>[b.key,b.mes]));
  const conMes=(lista||[]).map(r=>({ r, mes:mesDona.get(r.key)||(r.vence||r.entrega||'').slice(0,7)||null }));
  if(metPeriodo) return conMes.filter(x=>x.mes===metPeriodo).map(x=>x.r);
  const ult=mtMesesDisponibles().slice(-6);
  if(!ult.length) return conMes.map(x=>x.r);
  return conMes.filter(x=>!x.mes || ult.includes(x.mes)).map(x=>x.r);
}

function mtRefrescarDonasHist(){
  const eh=document.getElementById('mt-donas-hist');
  if(eh) eh.outerHTML=mtDonasHistorias();
  // La tabla de historias usa el mismo periodo que las donas
  const sh=document.getElementById('mt-sec-hist');
  if(sh) sh.innerHTML=mtSeccion('HISTORIAS', mtHistPeriodo());
}

// Historias del periodo seleccionado (mes de Vence = Fecha fin plan desarrollo);
// sin mes elegido, los últimos 6 meses con datos
function mtHistPeriodo(){
  const todas=(metHistRows||[]);
  const meses=[...new Set(todas.filter(r=>r.vence).map(r=>r.vence.slice(0,7)))].sort();
  if(metPeriodoHist) return todas.filter(r=>r.vence && r.vence.slice(0,7)===metPeriodoHist);
  const ult=meses.slice(-6);
  return todas.filter(r=>!r.vence || ult.includes(r.vence.slice(0,7)));
}

function mtDonaCard(titulo, items, total, centro, fmtV, centroTxt, sinValor){
  return `<div class="mt-card" style="margin:0;padding:12px 8px">
    <div class="mt-card-t" style="text-align:center">${titulo}</div>
    ${mtDona(items,total,centro,fmtV,centroTxt,sinValor)}
  </div>`;
}

// Donut compacto con etiquetas repartidas a los lados y ramita a su porción
function mtDona(items, total, centro, fmtV, centroTxt, sinValor){
  items=items.filter(i=>i.v>0);
  if(!total||!items.length) return '<div style="font-size:12px;color:var(--text-muted);padding:40px 0;text-align:center">Sin datos en el periodo</div>';
  const W=620, H=340, cx=310, cy=170, R=76, r=47, COD=36;
  let ang=-Math.PI/2, segs=[], paths='';
  items.forEach(it=>{
    const frac=it.v/total, a2=ang+Math.min(frac,0.9999)*Math.PI*2, large=(a2-ang)>Math.PI?1:0;
    const p=(rad,a)=>`${(cx+rad*Math.cos(a)).toFixed(1)} ${(cy+rad*Math.sin(a)).toFixed(1)}`;
    paths+=`<path d="M${p(R,ang)} A${R} ${R} 0 ${large} 1 ${p(R,a2)} L${p(r,a2)} A${r} ${r} 0 ${large} 0 ${p(r,ang)} Z"
      fill="${it.c}" stroke="var(--bg-surface)" stroke-width="2"><title>${esc(it.tip)}: ${fmtV(it.v)}</title></path>`;
    segs.push({...it, am:(ang+a2)/2});
    ang=a2;
  });

  const GAP=40, TOP=26, BOT=H-22;
  ['der','izq'].forEach(lado=>{
    const arr=segs.filter(x=>(Math.cos(x.am)>=0)===(lado==='der'))
      .map(x=>{ x.y=cy+(R+14)*Math.sin(x.am); x.lado=lado; return x; })
      .sort((a,b)=>a.y-b.y);
    for(let i=1;i<arr.length;i++) if(arr[i].y-arr[i-1].y<GAP) arr[i].y=arr[i-1].y+GAP;
    if(arr.length){
      const ex=arr[arr.length-1].y-BOT; if(ex>0) arr.forEach(a=>a.y-=ex);
      if(arr[0].y<TOP){ const d=TOP-arr[0].y; arr.forEach(a=>a.y+=d); }
    }
  });

  const etiquetas=segs.map(x=>{
    const der=x.lado==='der', sg=der?1:-1;
    const xa=cx+(R+3)*Math.cos(x.am), ya=cy+(R+3)*Math.sin(x.am);
    const xb=cx+(R+18)*Math.cos(x.am), yb=cy+(R+18)*Math.sin(x.am);
    const xc=cx+sg*(R+COD), xt=xc+sg*8, an=der?'start':'end';
    return `<g><title>${esc(x.tip)}: ${fmtV(x.v)}</title>
      <path d="M${xa.toFixed(1)} ${ya.toFixed(1)} L${xb.toFixed(1)} ${yb.toFixed(1)} L${xc.toFixed(1)} ${x.y.toFixed(1)}"
        fill="none" stroke="${x.c}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" opacity=".75"/>
      <circle cx="${xc.toFixed(1)}" cy="${x.y.toFixed(1)}" r="3" fill="${x.c}"/>
      <text x="${xt.toFixed(1)}" y="${(x.y-2).toFixed(1)}" text-anchor="${an}" font-size="14" font-weight="700" fill="${x.c}">${sinValor?'':fmtV(x.v)}<tspan font-size="12.5" font-weight="500" fill="var(--text-primary)">${sinValor?'':' '}${esc(x.lbl.length>18?x.lbl.slice(0,17)+'…':x.lbl)}</tspan></text>
      <text x="${xt.toFixed(1)}" y="${(x.y+13).toFixed(1)}" text-anchor="${an}" font-size="10.5" fill="var(--text-muted)">${esc(x.sub||'')}</text>
    </g>`;
  }).join('');

  return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block" role="img" aria-label="${esc(centro)}">
    <circle cx="${cx}" cy="${cy}" r="${R+5}" fill="none" stroke="var(--border)" stroke-width="1" opacity=".5"/>
    ${paths}${etiquetas}
    <text x="${cx}" y="${cy+4}" text-anchor="middle" font-size="26" font-weight="700" fill="var(--text-primary)">${centroTxt??fmtV(total)}</text>
    <text x="${cx}" y="${cy+21}" text-anchor="middle" font-size="9.5" fill="var(--text-muted)" letter-spacing="1.5">${esc(centro)}</text>
  </svg>`;
}

// ═══════════════════════════════════════════════════════════
//  INFORME POR PROYECTO — estatus de una épica
//  1. Avance · 2. Cronograma · 3. Costos · 4. Estado de proyecto
//  Entregables = historias de la épica con el campo Entregable = Sí.
// ═══════════════════════════════════════════════════════════
const INF_LS_KEY = 'pmo.informe.epica';      // último proyecto consultado
// % de avance: 100% = en producción. Sin bugs abiertos en UAT = 95%.
// Con bugs abiertos se parte de INF_BASE_OBS y se descuenta por prioridad.
const INF_BASE_OBS = 90;
const INF_DESC_PRIO = { highest:5, high:5, medium:3, low:1, lowest:1 };
const INF_TOPE_DESARROLLO = 85;              // avance por horas antes de QA
// Las horas de estas áreas no se cuentan como horas del proyecto (QA/gestión)
const INF_AREAS_SIN_HORAS = ['PM','PMO'];
// Costo por hora de cada colaborador (planilla dic-2026), por iniciales de NOMENCLATURA
const COSTO_HORA = {
  'RP':  { moneda:'PEN', valor:57.67 },    'AA':  { moneda:'PEN', valor:76.63 },
  'HR':  { moneda:'PEN', valor:44.21 },    'AR':  { moneda:'PEN', valor:25.44 },
  'DV2': { moneda:'PEN', valor:50.89 },    'ALL': { moneda:'PEN', valor:23.08 },
  'SD':  { moneda:'COP', valor:34208.74 }, 'HS':  { moneda:'COP', valor:62093.93 },
  'DV':  { moneda:'COP', valor:35815.88 },
  'AM':  { moneda:'MXN', valor:256.13 },   'EC':  { moneda:'MXN', valor:160.94 },
  'JC':  { moneda:'MXN', valor:173.00 },
};
// Tipo de cambio referencial: unidades de moneda local por 1 USD (editar al actualizar)
const TIPO_CAMBIO_USD = { USD:1, PEN:3.40, COP:3445.69, MXN:18.30 };   // COP: análisis económico 21/12/2026
// Costo estimado mensual de operación al pasar a producción, por código de proyecto (análisis económico 21/12/2026).
// Cada concepto: nombre, valor USD/mes y detalle del cálculo (se muestra en un desplegable).
const INF_N8N_MES = 706800/12/TIPO_CAMBIO_USD.COP;   // VPS Hostinger n8n, US$/mes (5 proyectos, 20% c/u)
const infF = (v,d=2)=>v.toLocaleString('es-PE',{minimumFractionDigits:d,maximumFractionDigits:d});
const infN8n = (pct,txt)=>({ c:'Servidor n8n', v:INF_N8N_MES*pct, d:`Hostinger VPS, pagado por año: COP 706.800 ÷ 12 = COP 58.900 al mes (<b>US$ ${infF(INF_N8N_MES)}</b>).<br>${txt} = <b>US$ ${infF(INF_N8N_MES*pct)}</b>.` });
const infPend = c=>({ c, v:null, d:'Consumo pendiente de cuantificar (análisis económico 21/12/2026). No es costo cero.' });
const INF_NOTA_COMPARTIDO = 'Incluye la parte del servidor n8n compartido (5 proyectos, 20% c/u). Los consumos pendientes no se suman al total.';
const infOtro = (pct,txt)=>({ nota:INF_NOTA_COMPARTIDO, items:[ infN8n(pct,txt), infPend('WhatsApp'), infPend('Llamadas IA') ] });
const INF_COSTO_OPERACION = {
  'ASIMU':     infOtro(0.20,'Se comparte entre 5 proyectos: 20% para Muelles'),
  'DESPIA':    infOtro(0.20,'Se comparte entre 5 proyectos: 20% para Dispatch IA'),
  // Cámaras IA tiene dos épicas: su 20% se divide en partes iguales para no duplicarlo
  'CAMIA-001': infOtro(0.10,'20% de Cámaras IA, dividido entre Colombia y Perú: 10% para Colombia'),
  'CAMIA-002': infOtro(0.10,'20% de Cámaras IA, dividido entre Colombia y Perú: 10% para Perú'),
  'TCSP':      infOtro(0.20,'Se comparte entre 5 proyectos: 20% para Torre de Control T1'),
  'AGENIATC': (()=>{
    const n8n=706800/12/TIPO_CAMBIO_USD.COP*0.20;           // VPS Hostinger anual, 20% (5 proyectos)
    const viajes=1050, msj=4, tWA=0.0008, esc=0.20, min=2, tVoz=0.091;
    const wa=viajes*msj*tWA, voz=viajes*esc*min*tVoz;
    const f=(v,d=2)=>v.toLocaleString('es-PE',{minimumFractionDigits:d,maximumFractionDigits:d});
    return { nota:'Incluye la parte del servidor compartido y los canales que se activan cuando el conductor deja de interactuar con la app Viax (Viax no tiene costo).', items:[
      { c:'Servidor n8n', v:n8n, d:`Hostinger VPS, pagado por año: COP 706.800 ÷ 12 = COP 58.900 al mes (<b>US$ ${f(706800/12/TIPO_CAMBIO_USD.COP)}</b>).<br>Se comparte entre 5 proyectos: 20% para este = <b>US$ ${f(n8n)}</b>.` },
      { c:'WhatsApp', v:wa, d:`Se envía si el conductor no responde en 30 minutos. US$ ${f(tWA,4)} por mensaje × ${msj} mensajes por viaje = <b>US$ ${f(tWA*msj,4)} por viaje</b>.<br>${f(viajes,0)} viajes al mes × US$ ${f(tWA*msj,4)} = <b>US$ ${f(wa)}</b>.` },
      { c:'Llamadas IA', v:voz, d:`ElevenLabs, si tampoco responde por WhatsApp: <b>US$ ${f(tVoz,3)} por minuto</b>, llamadas de ${min} minutos.<br>${esc*100}% de ${f(viajes,0)} viajes = ${f(viajes*esc,0)} viajes × ${min} min = ${f(viajes*esc*min,0)} min × US$ ${f(tVoz,3)} = <b>US$ ${f(voz)}</b>.` },
    ]};
  })(),
};
function costoHoraDe(nombre){ const r=resolveNombreDesdeJira(nombre); return r ? COSTO_HORA[r.ini]||null : null; }
function costoUSD(nombre, seg){ const t=costoHoraDe(nombre); return t ? (seg/3600)*t.valor/TIPO_CAMBIO_USD[t.moneda] : null; }
function infFmtUSD(v){ return 'US$ '+(v||0).toLocaleString('es-PE',{minimumFractionDigits:2,maximumFractionDigits:2}); }
const INF_MAX_DONA = 10;                     // porciones; el resto va a "Otros"
const INF_COLORES = ['#1f6feb','#58a6ff','#f0883e','#F5B800','#3fb950','#a371f7',
                     '#ef4444','#39c5cf','#db61a2','#d29922'];
const INF_COLOR_OTROS = '#6e7681';
const INF_SIN_KEY = '_sin';                  // fila "Sin entregable asignado"

let infProyectos = null;     // [{key, summary, entregables}]
let infSel = null;           // épica seleccionada
const infCache = {};         // epicKey → respuesta de la API

// El botón "Actualizar" general del dashboard también refresca el informe
function infInvalidar(){
  infProyectos=null;
  Object.keys(infCache).forEach(k=>delete infCache[k]);
  rsDatos=null;   // el Resumen se recalcula al volver a abrirlo
  if(document.getElementById('panel-informe')?.classList.contains('active')) renderInforme();
}

function infLeerUltimo(){ try{ return localStorage.getItem(INF_LS_KEY); }catch(e){ return null; } }
function infGuardarUltimo(k){ try{ localStorage.setItem(INF_LS_KEY,k); }catch(e){} }

function infFmtH(seg){
  const min=Math.round((seg||0)/60), h=Math.floor(min/60), m=min%60;
  if(!h) return `${m} min`;
  return m ? `${h} h ${String(m).padStart(2,'0')} min` : `${h} h`;
}
function infBugAbierto(b){ return b.estadoCat!=='done' && !esEstadoCerrado(b.estado); }

// Estado y % de avance de un entregable
function infAvance(e, abiertos){
  const s=ganttNorm(e.estado);
  if(s.includes('produccion')||e.estadoCat==='done')
    return { pct:100, lbl:'En producción', c:'#3fb950', ord:1 };
  if(abiertos.length){
    const desc=abiertos.reduce((a,b)=>a+(INF_DESC_PRIO[(b.prioridad||'').toLowerCase()]??1),0);
    return { pct:Math.max(0,INF_BASE_OBS-desc), lbl:'En levantamiento de observaciones', c:'#f0883e', ord:4 };
  }
  if(s.includes('uat')) return { pct:95, lbl:'Pendiente de validación usuario', c:'#a371f7', ord:2 };
  if(s.includes('qa'))  return { pct:INF_BASE_OBS, lbl:'En pruebas QA', c:'#58a6ff', ord:3 };
  // Antes de QA el avance sale de horas registradas / horas estimadas
  const ratio = e.horasEstimadas>0 ? (e.segRegistrados/3600)/e.horasEstimadas : 0;
  const pct = Math.min(INF_TOPE_DESARROLLO, Math.round(ratio*100));
  if(s.includes('desarrollo')) return { pct, lbl:'Desarrollo', c:'#39c5cf', ord:5 };
  if(s.includes('analisis'))   return { pct, lbl:'Análisis', c:'#8b949e', ord:6 };
  if(s.includes('blocked')||s.includes('bloque')) return { pct, lbl:'Bloqueado', c:'#ef4444', ord:7 };
  return { pct, lbl:'Pendiente', c:'#8b949e', ord:8 };
}

// Estado de la historia tal como está en Jira, con color y orden para el informe
function infEstadoJira(e){
  const lbl=e.estado||'Sin estado', s=ganttNorm(lbl);
  if(s.includes('produccion')||e.estadoCat==='done') return { lbl, c:'#3fb950', ord:1 };
  if(s.includes('uat'))        return { lbl, c:'#a371f7', ord:2 };
  if(s.includes('qa')||s.includes('prueba')) return { lbl, c:'#58a6ff', ord:3 };
  if(s.includes('desarrollo')) return { lbl, c:'#39c5cf', ord:5 };
  if(s.includes('analisis'))   return { lbl, c:'#d29922', ord:6 };
  if(s.includes('blocked')||s.includes('bloque')) return { lbl, c:'#ef4444', ord:7 };
  return { lbl, c:'#8b949e', ord:8 };
}

// Especificación del entregable según el estado de su historia y los bugs del proyecto
// (documento "Informe - PMO Dashboard"). resp = campo de Jira del que sale el responsable.
//  Backlog/creada → Pendiente · Análisis → En análisis (Resp. Análisis)
//  Desarrollo → En desarrollo (Resp. Desarrollo) · Pruebas QA → Validación QA (Resp. QA)
//  Pruebas UAT → Validación de usuario (Resp. UAT)
//  Pruebas QA/UAT con algún bug del proyecto en Tareas por hacer, En curso u Observado
//    → Corrección de observaciones (Resp. Desarrollo)
//  Pruebas QA/UAT con todos los bugs no cerrados En revisión → En revisión de observaciones (Resp. QA)
//  Producción → En producción (Resp. Producción)
//  Marcha blanca → Soporte y seguimiento, medición en operación
function infEspecificacion(e, bugsProyecto){
  const s=ganttNorm(e.estado);
  if(s.includes('marcha blanca')) return { lbl:'Soporte y seguimiento, medición en operación', c:'#3fb950', resp:null };
  if(s.includes('produccion')) return { lbl:'Desplegado en producción', c:'#3fb950', resp:'respProduccion' };
  // Historia en estado Cerrado: entregable finalizado
  if(s.startsWith('cerrad')) return { lbl:'Finalizado', c:'#3fb950', resp:null };
  const enQA=s.includes('qa'), enUAT=s.includes('uat');
  if(enQA||enUAT){
    const noCerrados=(bugsProyecto||[]).filter(infBugAbierto);
    const enCorreccion=noCerrados.some(b=>{
      const t=ganttNorm(b.estado);
      return t==='tareas por hacer'||t==='en curso'||t.startsWith('observ');
    });
    if(enCorreccion) return { lbl:'Corrección de observaciones', c:'#f0883e', resp:'respDesarrollo' };
    if(noCerrados.length && noCerrados.every(b=>ganttNorm(b.estado).includes('revision')))
      return { lbl:'Revisión de observaciones corregidas', c:'#d29922', resp:'respQA' };
    return enUAT ? { lbl:'Pruebas de aceptación del usuario', c:'#a371f7', resp:'respUAT' }
                 : { lbl:'Pruebas internas de calidad', c:'#58a6ff', resp:'respQA' };
  }
  if(s.includes('desarrollo')) return { lbl:'Construcción de la solución', c:'#39c5cf', resp:'respDesarrollo' };
  if(s.includes('analisis'))   return { lbl:'Levantamiento y documentación funcional', c:'#d29922', resp:'respAnalisis' };
  if(s.includes('blocked')||s.includes('bloque')) return { lbl:'Bloqueado: requiere decisión o insumo', c:'#ef4444', resp:null };
  return { lbl:'Por iniciar', c:'#8b949e', resp:null };
}

// ═══════════════════════════════════════════════════════════
//  % DE AVANCE POR FASES — historia y proyecto
//  Historia = 15% Análisis + 45% Desarrollo + 20% Pruebas QA + 15% Pruebas UAT + 5% Producción
//   · Análisis: Documento de análisis 40% + Estimación de tiempos 30% + Matriz de casos 30%
//   · Desarrollo: subtareas de desarrollo cerradas ÷ total (sin subtareas [QA]/[UAT])
//   · QA / UAT: casos conformes ÷ total de casos (UAT = 100% si "Conformidad" = Sí)
//   · Producción y Marcha blanca = 100% · Pendiente = 0% · Bloqueado mantiene lo medido
//  Plan a una fecha: mismas fases y pesos, con las ventanas de fechas:
//   Análisis: inicio historia → día previo a la 1.ª subtarea · Desarrollo: subtareas
//   vencidas ÷ total · QA: fin desarrollo → Fecha fin QA · UAT: → vencimiento historia
//   (sin Fecha fin QA, el tramo QA+UAT se reparte 20:15). Días sin domingos.
//  Proyecto: promedio simple de sus historias entregables.
// ═══════════════════════════════════════════════════════════
// Pesos por fase: el 5% del pase a producción hace que el 100% solo se alcance en Producción
const AV_PESOS = { analisis:15, desarrollo:45, qa:20, uat:15, produccion:5 };
const AV_FASES = ['analisis','desarrollo','qa','uat','produccion'];
const AV_ANALISIS = [ {k:'documento', p:40}, {k:'planificacion', p:30}, {k:'matriz', p:30} ];

const avD = s => new Date(s+'T00:00:00');
const avISO = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const avSumar = (s,n) => { const d=avD(s); d.setDate(d.getDate()+n); return avISO(d); };
// Días sin domingo entre a y b, ambos incluidos
function avHabiles(a,b){
  if(!a||!b||b<a) return 0;
  let n=0; for(let d=avD(a), f=avD(b); d<=f; d.setDate(d.getDate()+1)) if(d.getDay()!==0) n++;
  return n;
}
// Avanza n días hábiles (sin domingos) desde una fecha
function avSumarHabiles(s,n){
  let d=avD(s); while(n>0){ d.setDate(d.getDate()+1); if(d.getDay()!==0) n--; } return avISO(d);
}
// % lineal de una ventana [a,b] a la fecha f
function avLineal(v,f){
  if(!v) return null;
  const [a,b]=v;
  if(f<a) return 0;
  if(f>=b) return 100;
  const tot=avHabiles(a,b);
  return tot ? Math.min(100, avHabiles(a,f)/tot*100) : 100;
}
// Subtareas de fase (no son trabajo de desarrollo): "Análisis …", "Pruebas QA …",
// "Pruebas UAT …", "Pase a producción …", o con [QA]/[UAT] en el nombre
const avEsSubPruebas = st => {
  const t=ganttNorm(st.summary);
  return /\[(qa|uat)\]/.test(t) || /^(analisis|pruebas? (de )?(qa|uat)|pase a produccion)\b/.test(t);
};
const avSubDev = e => (e.subtareas||[]).filter(st=>!avEsSubPruebas(st));
const avSubCerrada = st => st.estadoCat==='done' || esEstadoCerrado(st.estado);

// Fase actual según el estado de la historia: 0 Pendiente · 1 Análisis · 2 Desarrollo
// 3 QA · 4 UAT · 5 Producción/Marcha blanca · -1 Bloqueado
function avFase(e){
  const s=ganttNorm(e.estado);
  if(s.includes('marcha blanca')||s.includes('produccion')||e.estadoCat==='done') return 5;
  if(s.includes('blocked')||s.includes('bloque')) return -1;
  if(s.includes('uat')) return 4;
  if(s.includes('qa')||s.includes('prueba')) return 3;
  if(s.includes('desarrollo')) return 2;
  if(s.includes('analisis')) return 1;
  return 0;
}

// Avance real de una historia: { pct, fases:{...}, fase, avisos:[] }
function avReal(e){
  const f=avFase(e), avisos=[];
  const fases={ analisis:0, desarrollo:0, qa:0, uat:0, produccion:0 };
  if(f===5){ AV_FASES.forEach(k=>fases[k]=100); return { pct:100, fases, fase:f, avisos }; }

  // Medido en Jira (null = sin datos)
  let mAn=null;
  if(Array.isArray(e.analisis)){
    const sel=e.analisis.map(ganttNorm);
    mAn=AV_ANALISIS.reduce((a,x)=>a+(sel.some(t=>t.includes(x.k))?x.p:0),0);
  }
  const dev=avSubDev(e);
  const mDev=dev.length ? dev.filter(avSubCerrada).length/dev.length*100 : null;
  const casos=c=>(c&&c.total>0&&c.conformes!==null) ? Math.min(100,Math.max(0,c.conformes/c.total*100)) : null;
  const mQA=casos(e.casosQA);
  // Conformidad del usuario (campo "Conformidad" = Sí) → Pruebas UAT al 100%,
  // aunque no haya casos de UAT registrados; si no, se calcula por casos
  const conforme=(e.conformidad||[]).some(v=>['si','yes','true','conforme'].includes(ganttNorm(v)));
  const mUAT=conforme ? 100 : casos(e.casosUAT);

  // Fase ya superada: vale lo medido (si falta algo se avisa); sin datos se asume completa
  const pasada=(n,m,lbl)=>{
    if(m===null) return 100;
    if(m<100) avisos.push(`Pasó ${lbl} sin completarla (${Math.round(m)}%)`);
    return m;
  };
  if(f===-1){
    fases.analisis=mAn??0; fases.desarrollo=mDev??0; fases.qa=mQA??0; fases.uat=mUAT??0;
  } else {
    fases.analisis = f>1 ? pasada(1,mAn,'Análisis') : (f===1 ? (mAn??0) : 0);
    // Desarrollo cuenta solo desde que la historia está en esa fase (antes es una fase futura = 0%)
    fases.desarrollo = f>2 ? pasada(2,mDev,'Desarrollo') : (f===2 ? (mDev??0) : 0);
    fases.qa = f>3 ? pasada(3,mQA,'Pruebas QA') : (f===3 ? (mQA??0) : 0);
    fases.uat = f===4 ? (mUAT??0) : 0;
    if(f===2 && mDev===null) avisos.push('En Desarrollo sin subtareas');
    if(f===3 && mQA===null)  avisos.push('En Pruebas QA sin casos de prueba registrados');
    if(f===4 && mUAT===null) avisos.push('En Pruebas UAT sin casos de prueba registrados');
  }
  const pct=AV_FASES.reduce((a,k)=>a+AV_PESOS[k]*fases[k]/100,0);
  return { pct, fases, fase:f, avisos };
}

// Ventanas de plan de una historia (null si no hay fechas suficientes)
function avVentanas(e, ref){
  // Fecha fin del plan: el vencimiento de la historia. Una historia sin fechas propias
  // aún no está estimada: queda fuera del plan (no hereda las fechas de la épica).
  const fin = e.vence || null;
  if(!fin) return null;
  const finEpica = false;
  const dev=avSubDev(e).filter(st=>st.vence && st.vence<=fin);
  // Fecha inicio QA registrada en Jira: marca el inicio real del tramo de pruebas en el plan
  const iniQA=(e.fechasFases?.qa||[])[0]||null;
  if(!dev.length){
    // Sin fechas en las subtareas: las fases se reparten entre el inicio y la fecha fin
    // según sus pesos (Análisis 15, Desarrollo 45, QA 20, UAT 15); producción en la fecha fin
    const ini = e.inicio || null;
    if(!ini || ini>fin) return null;
    if(iniQA && iniQA>ini && iniQA<=fin){
      // Con Fecha inicio QA: Análisis y Desarrollo (15:45) van del inicio al día anterior a QA,
      // y QA y UAT del inicio de QA al vencimiento (Fecha fin plan QA o reparto 20:15)
      const finDev=avSumar(iniQA,-1), totA=Math.max(1,avHabiles(ini,finDev));
      const nAn=Math.max(1,Math.round(totA*AV_PESOS.analisis/(AV_PESOS.analisis+AV_PESOS.desarrollo)));
      let finAn=avSumarHabiles(avSumar(ini,-1),nAn); if(finAn>finDev) finAn=finDev;
      const an=[ini,finAn], devWin=[finAn<finDev?avSumar(finAn,1):finDev, finDev];
      let qa, uat;
      if(e.finQA && e.finQA>=iniQA && e.finQA<=fin){ qa=[iniQA,e.finQA]; uat=[avSumar(e.finQA,1),fin]; }
      else { const t=avHabiles(iniQA,fin), nQA=Math.max(1,Math.round(t*AV_PESOS.qa/(AV_PESOS.qa+AV_PESOS.uat)));
        const fQA=t>1?avSumarHabiles(avSumar(iniQA,-1),nQA):fin; qa=[iniQA,fQA]; uat=[avSumar(fQA,1),fin]; }
      if(uat[0]>uat[1]) uat=[uat[1],uat[1]];
      return { an, devWin, devIni:devWin[0], vences:null, qa, uat, fin, estimado:!e.finQA, repartido:true, finEpica };
    }
    const tot=Math.max(1,avHabiles(ini,fin));
    const pesos=[AV_PESOS.analisis,AV_PESOS.desarrollo,AV_PESOS.qa,AV_PESOS.uat];
    const sum=pesos.reduce((a,b)=>a+b,0);
    let cursor=ini, acum=0; const win=[];
    pesos.forEach((w,k)=>{
      acum+=w;
      const hasta = k===pesos.length-1 ? fin : avSumarHabiles(avSumar(ini,-1), Math.max(1,Math.round(tot*acum/sum)));
      const v=[cursor, hasta<cursor?cursor:(hasta>fin?fin:hasta)];
      win.push(v); cursor=avSumar(v[1],1); if(cursor>fin) cursor=fin;
    });
    return { an:win[0], devWin:win[1], devIni:win[1][0], vences:null, qa:win[2], uat:win[3], fin, estimado:true, repartido:true, finEpica };
  }
  const devIni=dev.map(st=>st.inicio||st.vence).sort()[0];
  const devFin=dev.map(st=>st.vence).sort().slice(-1)[0];
  const an = e.inicio && e.inicio<devIni ? [e.inicio, avSumar(devIni,-1)] : null;
  // Las pruebas empiezan en la Fecha inicio QA si está registrada; si no, el día después de la última subtarea
  const pruIni=(iniQA && iniQA<=fin) ? iniQA : avSumar(devFin,1);
  let qa, uat, estimado=false;
  if(e.finQA && e.finQA>=pruIni && e.finQA<=fin){
    qa=[pruIni, e.finQA]; uat=[avSumar(e.finQA,1), fin];
  } else {
    // Sin Fecha fin QA: el tramo QA+UAT se reparte según los pesos (20:15)
    estimado=true;
    const tot=avHabiles(pruIni,fin);
    const nQA=Math.max(1,Math.round(tot*AV_PESOS.qa/(AV_PESOS.qa+AV_PESOS.uat)));
    const finQA=tot>1?avSumarHabiles(avSumar(pruIni,-1),nQA):fin;
    qa=[pruIni, finQA]; uat=[avSumar(finQA,1), fin];
  }
  if(qa[0]>qa[1]) qa=[qa[1],qa[1]];
  if(uat[0]>uat[1]) uat=[uat[1],uat[1]];
  return { an, devIni, vences:dev.map(st=>st.vence), qa, uat, fin, estimado, finEpica };
}
// Plan de una historia a la fecha f
function avPlanEn(v,f){
  if(!v) return null;
  const an = v.an ? avLineal(v.an,f) : (f>=v.devIni?100:0);
  const dv = v.vences ? v.vences.filter(x=>x<=f).length/v.vences.length*100 : avLineal(v.devWin,f);
  const qa = avLineal(v.qa,f), uat = avLineal(v.uat,f);
  const pr = f>=v.fin ? 100 : 0;   // pase a producción planificado para el vencimiento de la historia
  return (AV_PESOS.analisis*an + AV_PESOS.desarrollo*dv + AV_PESOS.qa*qa + AV_PESOS.uat*uat + AV_PESOS.produccion*pr)/100;
}

// Indicadores del proyecto a partir de sus historias entregables
function avProyecto(hist, hoy, venceProyecto){
  const vivas=hist.filter(h=>!/desestim|cancel/.test(ganttNorm(h.estado)));
  if(!vivas.length) return null;
  const prom=a=>a.reduce((x,y)=>x+y,0)/a.length;
  const fases={}; AV_FASES.forEach(k=>fases[k]=prom(vivas.map(h=>h.real.fases[k])));
  const real=prom(vivas.map(h=>h.real.pct));
  const pruebas=(AV_PESOS.qa*fases.qa+AV_PESOS.uat*fases.uat)/(AV_PESOS.qa+AV_PESOS.uat);
  // Un entregable ya entregado (Producción, Marcha blanca o Cerrado) sin fechas válidas
  // (faltan o están invertidas) cuenta con plan 100%: ya no se le exige un plan por fechas
  const entregado=h=>h.real.fase===5;
  const conPlan=vivas.filter(h=>h.vent || entregado(h));
  const r={ n:vivas.length, real, fases, pruebas,
    devTerminado:vivas.filter(h=>h.real.fase>=3).length,
    qaTerminado:vivas.filter(h=>h.real.fase>=4).length,
    uatTerminado:vivas.filter(h=>h.real.fases.uat>=99.95).length,   // UAT al 100% (casos o conformidad)
    enProduccion:vivas.filter(h=>h.real.fase===5).length,
    sinPlan:vivas.length-conPlan.length, plan:null };
  if(!conPlan.length) return r;
  // Todas las historias cuentan en el plan y en el desvío (nov-2026). Una historia sin fechas
  // estimadas aporta 0% al plan (aún no se le exige avance) y su avance real.
  const planEn=f=>prom(vivas.map(h=>h.vent?avPlanEn(h.vent,f):(entregado(h)?100:0)));
  const realSub=real;
  // El día de corte aún está en curso: el plan exige lo que debía estar hecho al cierre del día anterior
  const corteEf=avSumar(hoy,-1);
  r.plan=planEn(corteEf); r.realSub=realSub;
  r.desvio=realSub-r.plan;
  r.indice=r.plan>0?realSub/r.plan:null;
  // Rangos de desviación: > 0% Adelantado · 0% a −5% En control (verde) ·
  // −5% a −10% Alerta (ámbar) · < −10% Crítico (rojo)
  r.semaforo = r.desvio>=-5 ? '#3fb950' : r.desvio>=-10 ? '#F5B800' : '#ef4444';
  r.estadoDesvio = r.desvio>0 ? 'Adelantado' : r.desvio>=-5 ? 'En control' : r.desvio>=-10 ? 'Alerta' : 'Crítico';
  // Atraso en días: hoy − fecha en que el plan alcanzaba el % real actual
  r.atraso=0;
  if(realSub<r.plan-0.05){
    let f=corteEf;
    for(let i=0;i<500;i++){ f=avSumar(f,-1); if(planEn(f)<=realSub+0.05) break; }
    r.atraso=avHabiles(avSumar(f,1),corteEf);
    r.fechaEquivalente=f;
  }
  // Proyecto vencido (pasó el Término estimado = Fecha de vencimiento de la épica, sin llegar al 100%):
  // el atraso se cuenta desde esa fecha (días sin domingos), igual que "vencido hace N días"
  if(venceProyecto && hoy>venceProyecto && realSub<99.95){
    r.atraso=avHabiles(avSumar(venceProyecto,1),hoy);
    r.atrasoDesdeVence=venceProyecto;
    r.fechaEquivalente=null;
  }
  // Término estimado al ritmo actual
  // Fin del proyecto: Fecha de vencimiento de la épica; si no tiene, el último vencimiento de sus entregables
  r.finPlan=venceProyecto||conPlan.filter(h=>h.vent).map(h=>h.vent.fin).sort().slice(-1)[0]||null;   // entregados sin fechas no tienen ventana
  if(realSub>=99.95 || !r.finPlan) r.termino=null;
  else if(r.finPlan<=hoy) r.vencido=true;
  else if(r.indice>0){
    const resta=avHabiles(avSumar(hoy,1),r.finPlan);
    r.termino=avSumarHabiles(hoy,Math.ceil(resta/Math.min(1,r.indice)));
  }
  return r;
}

// ── Avance de cada proyecto en Portafolio = mismo cálculo que el Informe ──
// Resumen de una épica a partir de la respuesta del informe (avance por fases)
function avResumenEpica(d, hoy){
  const epPort = Array.isArray(typeof epics!=='undefined'?epics:null) ? epics.find(x=>x.key===d.epica?.key) : null;
  const ref = { vence: d.epica?.vence || epPort?.duedate || null, inicio: d.epica?.inicio || epPort?.fechaInicio || null };
  const hist=(d.entregables||[]).map(e=>({ ...e, real:avReal(e), vent:avVentanas(e, ref) }));
  return avProyecto(hist, hoy, ref.vence);
}
// Regla (nov-2026): una épica en Producción, Marcha blanca o Cerrado sin datos de avance
// (sin entregables o con entregables sin fechas) se considera terminada: Plan 100%, Real 100%, Desvío 0% y Des/Pru 100%/100%.
// Aplica en Portafolio, Detalle y Resumen (todos leen estos mismos valores de la épica).
function portEpicaTerminada(e){
  const s=(e.status||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  return s.includes('produccion') || s.includes('marcha blanca') || s.startsWith('cerrad');
}
function portAvanceTerminadosSinEntregables(){
  (epics||[]).forEach(ep=>{
    if(SPECIAL_EPIC_KEYS.includes(ep.key) || ep.avanceInforme || !portEpicaTerminada(ep)) return;
    // Si el cálculo del Informe no dio valores (sin entregables, o entregables sin fechas ni datos),
    // la épica terminada cuenta al 100%
    ep.planPct=1; ep.realPct=1; ep.desvioPct=0;
    ep.pctDesarrollo=1; ep.pctPruebas=1;
    ep.avanceInforme=true; ep.avanceRevisado=true; ep.avanceSinEntregables=true;
    ep.avInf={ plan:100, real:100, desvio:0 };
  });
}
let portAvanceEnCurso=false;
async function portAvanceCalcular(){
  if(portAvanceEnCurso) return;
  portAvanceEnCurso=true;
  try{
    if(!infProyectos){
      const r=await Sesion.pedir('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({type:'informeProyectos'})});
      const j=await r.json();
      if(!r.ok) throw new Error(j.error||'Error de API');
      infProyectos=(j.proyectos||[]).filter(p=>!SPECIAL_EPIC_KEYS.includes(p.key));
    }
    const hoy=new Date().toISOString().slice(0,10);
    const cola=infProyectos.map(p=>p.key);
    const trabajar=async()=>{
      while(cola.length){
        const k=cola.shift();
        try{
          if(!infCache[k]){
            const r=await Sesion.pedir('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},
              body:JSON.stringify({type:'informe',epicKey:k})});
            const j=await r.json(); if(!r.ok) continue;
            infCache[k]=j;
          }
          const pr=avResumenEpica(infCache[k],hoy);
          const ep=epics.find(e=>e.key===k);
          if(ep){
            ep.avanceRevisado=true;   // ya se calculó con el Informe (tenga o no entregables)
            // Responsables del proyecto: los mismos de la columna Responsable del Informe
            // (uno por entregable, sin repetir)
            // Prioridad: entregables en curso (Análisis a UAT); si no hay, los pendientes;
            // si todos están terminados, los de los entregables terminados
            const d=infCache[k], grupos={curso:[],pend:[],fin:[]};
            (d.entregables||[]).forEach(en=>{ try{
              const real=avReal(en), f=real.fase||0;
              const g=f>=5?'fin':f>=1?'curso':'pend';
              infEspYResponsable(en,d.bugs||[],real).resp.forEach(n=>{ if(n && !grupos[g].includes(n)) grupos[g].push(n); });
            }catch(_){} });
            ep.respInforme=grupos.curso.length?grupos.curso:grupos.pend.length?grupos.pend:grupos.fin;
          }
          if(!ep || !pr) continue;
          // Mismos valores que las tarjetas del Informe (en fracción, como los campos de Jira)
          // Épica terminada cuyo plan no se pudo calcular: plan 100%
          if(pr.plan===null && portEpicaTerminada(ep)){ pr.plan=100; pr.desvio=pr.real-100; }
          ep.planPct    = pr.plan===null ? null : pr.plan/100;
          ep.realPct    = pr.real/100;
          ep.desvioPct  = pr.plan===null ? null : pr.desvio/100;
          ep.pctDesarrollo = pr.fases.desarrollo/100;
          ep.pctPruebas    = pr.pruebas/100;
          ep.avanceInforme = true;
          // Valores del Informe en %, sin redondear (pestaña Detalle)
          ep.avInf = { plan:pr.plan, real:pr.real, desvio:pr.plan===null?null:pr.desvio };
        }catch(_){}
      }
    };
    await Promise.all([1,2,3,4].map(trabajar));   // 4 consultas en paralelo
    portAvanceTerminadosSinEntregables();
    renderTable(sortedData(getFiltered()));   // también actualiza los KPIs
    mtRefrescarProyectos();                   // sección Proyectos de Métricas
    if(document.getElementById('panel-detalle')?.classList.contains('active')) renderDetalleProyectos();
    if(typeof rsDatos!=='undefined' && rsDatos) rsRender();   // pestaña Resumen (plazo en vivo)
  }catch(e){ console.warn('Avance de portafolio:', e.message); }
  finally{ portAvanceEnCurso=false; }
}


// ═══════════════════════════════════════════════════════════
//  RESUMEN DEL PORTAFOLIO — índice de salud y 6 dimensiones, por mes, con histórico
//  Flujo (se reconstruye desde Jira para cualquier mes): entrega, calidad, capacidad,
//  costos, gobierno. Plazo: el mes en curso se calcula en vivo con el mismo cálculo del
//  Informe; los meses anteriores se reconstruyen con el historial de estados (changelog).
//  Cada KPI puntúa verde 100 · ámbar 60 · rojo 20; dimensión = promedio de sus KPI;
//  índice = promedio ponderado de las dimensiones con datos.
// ═══════════════════════════════════════════════════════════
// Periodo del Resumen: desde marzo de 2026 hasta el mes en curso
const RS_DESDE = '2026-03';
const rsMesesDesde = () => { const h=new Date(), [y,m]=RS_DESDE.split('-').map(Number);
  return Math.max(1,(h.getFullYear()-y)*12+(h.getMonth()+1-m)+1); };
const RS_PESOS = { plazo:25, entrega:20, calidad:20, capacidad:15, costos:15, gobierno:5 };
const RS_NOMBRES = { plazo:'Plazo', entrega:'Entrega de desarrollo', calidad:'Calidad', capacidad:'Capacidad', costos:'Costos', gobierno:'Gobierno y datos' };
const RS_G='#3fb950', RS_A='#F5B800', RS_R='#ef4444', RS_B='#58a6ff';
let rsDatos=null, rsHist=null, rsMes=null, rsCargando=false;

const rsIso = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const rsFinMes = m => { const [y,mm]=m.split('-').map(Number); return rsIso(new Date(y,mm,0)); };
const rsDias = (a,b) => Math.round((new Date(b+'T00:00:00')-new Date(a+'T00:00:00'))/864e5);
const rsCol = s => s===null?'var(--text-muted)':s>=75?RS_G:s>=50?RS_A:RS_R;
// Puntaje de un KPI: dir +1 (mayor es mejor) o −1, con umbral verde y ámbar
function rsPts(v, verde, ambar, dir=1){
  if(v===null||v===undefined||isNaN(v)) return null;
  return dir>0 ? (v>=verde?100:v>=ambar?60:20) : (v<=verde?100:v<=ambar?60:20);
}
const rsColPts = p => p===null?'var(--text-muted)':p===100?RS_G:p===60?RS_A:RS_R;
const rsProm = a => { const b=a.filter(x=>x!==null&&x!==undefined); return b.length?Math.round(b.reduce((s,x)=>s+x,0)/b.length):null; };
const rsFmt = (v,d=0) => v===null||v===undefined||isNaN(v)?'–':(Math.round(v*10**d)/10**d).toLocaleString('es-PE',{minimumFractionDigits:d,maximumFractionDigits:d});

// Meses del rango (más antiguo → actual)
function rsMeses(){
  const out=[], hoy=new Date();
  for(let i=(rsDatos?.meses||6)-1;i>=0;i--){ const d=new Date(hoy.getFullYear(),hoy.getMonth()-i,1); out.push(rsIso(d).slice(0,7)); }
  return out;
}

// Plazo del mes en curso: mismo cálculo del Informe sobre los proyectos en curso
function rsPlazoActual(){
  const lista=(typeof mtProyDatos==='function'?(mtProyDatos()||[]):[]).filter(x=>x.fase!=='Producción');
  if(!lista.length) return null;
  const conPlan=lista.filter(x=>x.pr.plan!==null);
  const prom=a=>a.length?a.reduce((s,v)=>s+v,0)/a.length:null;
  return { total:lista.length,
    control:lista.filter(x=>x.semaforo==='En control').length,
    alerta:lista.filter(x=>x.semaforo==='Alerta').length,
    critico:lista.filter(x=>x.semaforo==='Crítico').length,
    spi:prom(conPlan.filter(x=>x.pr.indice).map(x=>x.pr.indice)),
    atraso:prom(conPlan.map(x=>x.pr.atraso||0)),
    vencidos:lista.filter(x=>x.vencido).length };
}

// Estado de una incidencia a una fecha, según su historial de estados (changelog de Jira).
// null = aún no existía a esa fecha.
function rsEstadoEn(actual, estados, creado, fecha){
  if(creado && creado>fecha) return null;
  if(!Array.isArray(estados) || !estados.length) return actual;
  let est = estados[0].de || actual;          // estado con el que se creó
  for(const h of estados){ if(h.fecha<=fecha) est=h.a; else break; }
  return est;
}
// Plazo a una fecha pasada: el mismo cálculo del Informe sobre los proyectos y entregables
// tal como estaban ese día (estados del changelog y subtareas cerradas hasta esa fecha)
function rsPlazoEn(fecha){
  if(!infProyectos) return null;
  const lista=[];
  infProyectos.forEach(p=>{
    const d=infCache[p.key]; if(!d) return;
    const ep=d.epica||{};
    const fase=mtEstadoEpica(rsEstadoEn(ep.estado, ep.estados, ep.creado, fecha)||'');
    if(!fase || fase==='Producción') return;           // solo proyectos en curso a esa fecha
    const ents=(d.entregables||[]).map(e=>{
      const est=rsEstadoEn(e.estado, e.estados, e.creado, fecha);
      if(est===null) return null;
      return { ...e, estado:est, estadoCat:'',
        subtareas:(e.subtareas||[]).map(st=>{ const ok=!!(st.cierre && st.cierre<=fecha);
          return { ...st, estadoCat: ok?'done':'indeterminate', estado: ok?(st.estado||'Cerrado'):'En curso' }; }) };
    }).filter(Boolean);
    if(!ents.length) return;
    const pr=avResumenEpica({ ...d, entregables:ents }, fecha);
    if(!pr) return;
    const vence=ep.vence||null;
    lista.push({ pr, semaforo: pr.plan===null?'Sin plan':pr.desvio>=-5?'En control':pr.desvio>=-10?'Alerta':'Crítico',
      vencido: !!(vence && vence<fecha && pr.real<99.95) });
  });
  if(!lista.length) return null;
  const conPlan=lista.filter(x=>x.pr.plan!==null);
  const prom=a=>a.length?a.reduce((s,v)=>s+v,0)/a.length:null;
  return { total:lista.length,
    control:lista.filter(x=>x.semaforo==='En control').length,
    alerta:lista.filter(x=>x.semaforo==='Alerta').length,
    critico:lista.filter(x=>x.semaforo==='Crítico').length,
    spi:prom(conPlan.filter(x=>x.pr.indice).map(x=>x.pr.indice)),
    atraso:prom(conPlan.map(x=>x.pr.atraso||0)),
    vencidos:lista.filter(x=>x.vencido).length, reconstruido:true };
}

// Proyectos terminados (pasaron a Producción): En plazo · Replanificado · Retraso
// Retraso: producción más de 2 días hábiles después del término vigente.
// Replanificado: en término, pero la Fecha de vencimiento cambió al menos una vez.
// En plazo: en o antes del término (±2 días hábiles) y sin cambios de fecha.
const RS_TERM = { 'En plazo':'#3fb950', 'Replanificado':'#F5B800', 'Retraso':'#ef4444' };
function rsClasificarTerminado(t){
  // Desvío = Fecha fin real producción − Fecha fin plan producción (días hábiles sin domingos).
  // Si la épica no tiene alguna de las dos fechas, no hay desvío ni clasificación.
  const real = t.finRealProd!==undefined ? t.finRealProd : t.produccion;
  const plan = t.finPlanProd!==undefined ? t.finPlanProd : t.termino;
  if(!real || !plan) return { ...t, clase:'Sin plan', dias:null };
  const dias = real>plan ? avHabiles(avSumar(plan,1), real)
             : real<plan ? -avHabiles(avSumar(real,1), plan) : 0;
  const clase = dias>2 ? 'Retraso' : (t.replanificaciones>0 ? 'Replanificado' : 'En plazo');
  const diasOriginal = t.original && t.original!==plan
    ? (real>t.original ? avHabiles(avSumar(t.original,1), real) : -avHabiles(avSumar(real,1), t.original)) : dias;
  return { ...t, clase, dias, diasOriginal };
}

// Indicadores de un mes
function rsCalcular(mes){
  // mes = 'AAAA-MM' o 'todos' (acumulado de los meses del rango)
  const d=rsDatos, hoyIso=rsIso(new Date()), todos = mes==='todos';
  const lista = todos ? rsMeses() : [mes];
  const m0 = lista[0], m1 = lista[lista.length-1];
  const fin=rsFinMes(m1);
  const corte = fin<hoyIso ? fin : hoyIso;
  const enMes = x => !!x && x.slice(0,7)>=m0 && x.slice(0,7)<=m1;
  const r={ mes };

  // ── Plazo: en vivo para el mes actual (y para "Todos": estado actual de la cartera);
  //    reconstruido con el historial de Jira para meses anteriores
  const pl = (todos || mes===hoyIso.slice(0,7)) ? rsPlazoActual() : rsPlazoEn(fin);
  r.plazo = pl ? { ...pl, pts:[ rsPts(pl.spi,0.95,0.90), rsPts(pl.total?pl.critico/pl.total*100:null,10,25,-1),
    rsPts(pl.vencidos,0,2,-1), rsPts(pl.atraso,5,15,-1) ] } : null;

  // ── Proyectos terminados en el mes (o en el periodo, con "Todos")
  const term=(d.terminados||[]).map(rsClasificarTerminado).filter(t=>enMes(t.produccion));
  const conPlanT=term.filter(t=>t.clase!=='Sin plan');
  r.term={ lista:term, total:term.length,
    enPlazo:term.filter(t=>t.clase==='En plazo').length,
    replan:term.filter(t=>t.clase==='Replanificado').length,
    retraso:term.filter(t=>t.clase==='Retraso').length,
    sinPlan:term.length-conPlanT.length,
    cumplimiento: conPlanT.length ? term.filter(t=>t.clase==='En plazo').length/conPlanT.length*100 : null };
  r.term.pt = rsPts(r.term.cumplimiento,85,70);

  // ── Entrega: entregables con fin plan desarrollo en el mes
  const comp=(d.entregables||[]).filter(e=>enMes(e.plan));
  const entr=comp.filter(e=>e.real && e.real<=fin);
  const aTiempo=entr.filter(e=>e.real<=e.plan);
  const leads=entr.filter(e=>e.inicio).map(e=>Math.max(0,rsDias(e.inicio,e.real)));
  const prod=comp.filter(e=>e.cat==='done'||/produc/i.test(e.estado)).length;
  r.entrega = comp.length ? { lista:comp, comp:comp.length, entr:entr.length, aTiempo:aTiempo.length, tarde:entr.length-aTiempo.length,
    efic:entr.length/comp.length*100, pctTiempo:entr.length?aTiempo.length/entr.length*100:null,
    lead:leads.length?leads.reduce((a,b)=>a+b,0)/leads.length:null, prod } : null;
  if(r.entrega) r.entrega.pts=[ rsPts(r.entrega.efic,90,75), rsPts(r.entrega.pctTiempo,85,70), rsPts(r.entrega.lead,30,45,-1) ];

  // ── Calidad
  const bugs=d.bugs||[];
  const cierreDe=b=>b.cat==='done'&&b.cambio?b.cambio.slice(0,10):null;
  const mesBug=b=>(b.vence||b.inicio||b.creado||'').slice(0,7);
  const delMes=bugs.filter(b=>enMes(mesBug(b)+'-01'));
  const abiertos=bugs.filter(b=>b.creado<=corte && !(cierreDe(b) && cierreDe(b)<=corte));
  const prioN=p=>{ const t=(p||'').toLowerCase(); return t==='highest'?'Crítico':t==='high'?'Alto':t==='medium'?'Medio':'Bajo'; };
  const porPrio={Crítico:0,Alto:0,Medio:0,Bajo:0}; abiertos.forEach(b=>porPrio[prioN(b.prio)]++);
  const viejos=abiertos.filter(b=>rsDias(b.inicio||b.creado,corte)>15).length;
  // MTTR: bugs cerrados en el mes; se excluyen los cierres masivos (10 o más en la misma hora)
  const cerr=bugs.filter(b=>enMes(cierreDe(b)));
  const porHora={}; cerr.forEach(b=>{ const h=b.cambio.slice(0,13); porHora[h]=(porHora[h]||0)+1; });
  const cerrReal=cerr.filter(b=>porHora[b.cambio.slice(0,13)]<10);
  const tts=cerrReal.map(b=>Math.max(0,rsDias(b.inicio||b.creado,cierreDe(b))));
  const mttr=tts.length?tts.reduce((a,b)=>a+b,0)/tts.length:null;
  const dens=comp.length?delMes.length/comp.length:null;
  r.calidad={ lista:delMes, delMes:delMes.length, dens, abiertos:abiertos.length, porPrio, critAlto:porPrio.Crítico+porPrio.Alto, viejos, mttr,
    masivos:cerr.length-cerrReal.length, cerrados:cerr.length,
    conCierre:cerr.filter(b=>b.cierreBug).length };
  r.calidad.pts=[ rsPts(dens,2,4,-1), rsPts(r.calidad.critAlto,5,10,-1), rsPts(mttr,3,7,-1), rsPts(viejos,0,3,-1) ];

  // ── Capacidad: horas registradas (Registro de actividad) del equipo de Desarrollo
  const equipo=Object.values(NOMENCLATURA).filter(p=>p.area==='Desarrollo');
  const porPersona=equipo.map(p=>{
    const dias=lista.reduce((a,m)=>{ const [yy,mm]=m.split('-').map(Number);
      return a+diasLaborablesDelMes(yy,mm-1,p.pais,p.nombre).filter(x=>x<=corte).length; },0);
    const filas=(capRows||[]).filter(x=>x.persona===p.nombre && enMes(x.fecha));
    const h=filas.reduce((a,x)=>a+(x.horas||0),0), hb=filas.filter(x=>x.esBug).reduce((a,x)=>a+(x.horas||0),0);
    return { nombre:p.nombre, horas:h, horasBug:hb, cap:dias*8 };
  });
  const H=porPersona.reduce((a,x)=>a+x.horas,0), C=porPersona.reduce((a,x)=>a+x.cap,0), HB=porPersona.reduce((a,x)=>a+x.horasBug,0);
  r.capacidad = capRows&&capRows.length ? { horas:H, cap:C, util:C?H/C*100:null, porPersona:porPersona.sort((a,b)=>b.horas-a.horas),
    sobre:porPersona.filter(x=>x.cap&&x.horas>x.cap*1.1).length, pctBug:H?HB/H*100:null } : null;
  if(r.capacidad){ const u=r.capacidad.util;
    r.capacidad.pts=[ u===null?null:(u>=70&&u<=100?100:(u>=50&&u<=115?60:20)), rsPts(r.capacidad.sobre,0,1,-1), rsPts(r.capacidad.pctBug,15,25,-1) ]; }

  // ── Costos: subtareas cerradas en el mes con estimación y horas registradas
  const sc=(d.subCerradas||[]).filter(s=>enMes(s.cierre)&&s.est>0&&s.seg>0);
  const est=sc.reduce((a,s)=>a+s.est,0), reg=sc.reduce((a,s)=>a+s.seg/3600,0);
  r.costos = sc.length ? { n:sc.length, est, reg, cpi:est/reg, desv:(reg-est)/est*100 } : null;
  if(r.costos) r.costos.pts=[ rsPts(r.costos.cpi,0.95,0.90), rsPts(r.costos.desv,5,10,-1) ];

  // ── Gobierno y datos
  const sn=(d.subNuevas||[]).filter(s=>enMes(s.creado));
  r.gobierno={ subN:sn.length, subEst:sn.filter(s=>s.est>0).length,
    pctEst:sn.length?sn.filter(s=>s.est>0).length/sn.length*100:null,
    pctCierre:cerr.length?r.calidad.conCierre/cerr.length*100:null,
    pctFechas:comp.length?comp.filter(e=>e.plan&&e.real).length/comp.length*100:null,
    util:r.capacidad?.util??null };
  r.gobierno.pts=[ rsPts(r.gobierno.pctEst,95,80), rsPts(r.gobierno.pctCierre,90,60), rsPts(r.gobierno.pctFechas,95,80) ];

  // ── Puntajes
  r.score={};
  Object.keys(RS_PESOS).forEach(k=>{ r.score[k]= r[k] ? rsProm(r[k].pts) : null; });
  // Plazo también considera el cumplimiento de término de los proyectos terminados
  r.score.plazo = rsProm([ ...(r.plazo?.pts||[]), r.term.pt ]);
  let sp=0, sw=0;
  Object.entries(RS_PESOS).forEach(([k,w])=>{ if(r.score[k]!==null){ sp+=r.score[k]*w; sw+=w; } });
  r.salud = sw ? Math.round(sp/sw) : null;
  return r;
}

// ── Gráficos (SVG) ──
function rsArc(cx,cy,rad,a0,a1){ const p=a=>[cx+rad*Math.cos(a),cy-rad*Math.sin(a)]; const [x0,y0]=p(a0),[x1,y1]=p(a1);
  return `M${x0.toFixed(1)},${y0.toFixed(1)} A${rad},${rad} 0 0 1 ${x1.toFixed(1)},${y1.toFixed(1)}`; }
function rsGauge(v,max,c,txt,sub,w=130){
  const a=Math.PI*(1-Math.max(0,Math.min(v??0,max))/max);
  return `<svg viewBox="0 0 140 86" width="${w}"><path d="${rsArc(70,70,52,Math.PI,0)}" stroke="var(--border)" stroke-width="12" fill="none"/>
  ${v===null||v===undefined?'':`<path d="${rsArc(70,70,52,Math.PI,a)}" stroke="${c}" stroke-width="12" fill="none" stroke-linecap="round"/>`}
  <text x="70" y="66" text-anchor="middle" font-size="20" font-weight="700" fill="var(--text-primary)">${txt}</text>
  <text x="70" y="82" text-anchor="middle" font-size="9" fill="var(--text-muted)">${sub}</text></svg>`;
}
function rsDonut(parts,center,sub,w=104){
  const tot=parts.reduce((a,p)=>a+p[1],0)||1, C=2*Math.PI*38; let a=0, s='';
  parts.forEach(([,v,c])=>{ const len=v/tot*C; if(len>0) s+=`<circle cx="55" cy="55" r="38" fill="none" stroke="${c}" stroke-width="14" stroke-dasharray="${len} ${C-len}" stroke-dashoffset="${-a}" transform="rotate(-90 55 55)"/>`; a+=len; });
  return `<svg viewBox="0 0 110 110" width="${w}"><circle cx="55" cy="55" r="38" fill="none" stroke="var(--border)" stroke-width="14" opacity=".4"/>${s}
  <text x="55" y="58" text-anchor="middle" font-size="18" font-weight="700" fill="var(--text-primary)">${center}</text>
  <text x="55" y="72" text-anchor="middle" font-size="9" fill="var(--text-muted)">${sub}</text></svg>`;
}
const rsBar=(l,v,max,c,txt)=>`<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-muted);margin:6px 0 3px"><span>${l}</span><span style="color:var(--text-primary);font-weight:600">${txt}</span></div>
  <div style="height:7px;background:var(--border);border-radius:4px;overflow:hidden"><div style="width:${v===null?0:Math.max(0,Math.min(v/max*100,100))}%;height:100%;background:${c}"></div></div>`;
const rsLeg=a=>`<div style="display:flex;gap:10px;flex-wrap:wrap;font-size:10px;color:var(--text-muted);margin-top:4px">${a.map(([l,c])=>`<span><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${c};margin-right:3px"></i>${l}</span>`).join('')}</div>`;
// Tendencia mensual de un indicador (el mes elegido se resalta)
function rsSpark(vals,meses,sel,colFn,fmt,titulo,derecha=''){
  const W=300,h=46,pad=6, nums=vals.filter(v=>v!==null&&v!==undefined);
  if(!nums.length) return derecha?`<div style="margin-top:8px;border-top:1px solid var(--border);padding-top:6px;display:flex;justify-content:space-between"><span style="font-size:10px;color:var(--text-muted)">${titulo} · histórico (sin datos)</span>${derecha}</div>`:'';
  const min=Math.min(...nums), max=Math.max(...nums), rg=(max-min)||1;
  const x=i=>18+i*((W-36)/Math.max(1,vals.length-1)), y=v=>pad+(h-2*pad)*(1-(v-min)/rg);
  let pts=vals.map((v,i)=>v===null||v===undefined?null:`${x(i)},${y(v)}`).filter(Boolean).join(' ');
  let s=`<polyline points="${pts}" fill="none" stroke="var(--text-muted)" stroke-width="1.3"/>`;
  vals.forEach((v,i)=>{ if(v===null||v===undefined) return;
    s+=`<circle cx="${x(i)}" cy="${y(v)}" r="${i===sel?4.5:2.8}" fill="${colFn(v)}" stroke="${i===sel?'var(--text-primary)':'none'}" stroke-width="1.2"><title>${mtMesCorto(meses[i])}: ${fmt(v)}</title></circle>`; });
  meses.forEach((m,i)=>{ s+=`<text x="${x(i)}" y="${h+10}" font-size="9" text-anchor="middle" fill="${i===sel?'var(--text-primary)':'var(--text-muted)'}">${mtMesCorto(m).slice(0,3)}</text>`; });
  return `<div style="margin-top:8px;border-top:1px solid var(--border);padding-top:6px"><div style="display:flex;justify-content:space-between;align-items:baseline"><span style="font-size:10px;color:var(--text-muted)">${titulo} · histórico</span>${derecha}</div><svg viewBox="0 0 ${W} ${h+14}" width="100%">${s}</svg></div>`;
}

function rsCard(titulo,fuente,score,body,nota,spark){
  return `<div class="mt-card" style="margin:0;padding:12px 14px">
    <div style="display:flex;justify-content:space-between;align-items:baseline"><span style="font-size:13px;font-weight:700;color:var(--text-primary)">${titulo}</span>
    <span style="font-size:12px;font-weight:700;color:${rsCol(score)}">${score===null?'sin datos':score+' / 100'}</span></div>
    <div style="font-size:10px;color:var(--text-muted);margin-bottom:6px">${fuente}</div>${body}
    ${nota?`<div style="font-size:10px;color:var(--text-muted);margin-top:6px">${nota}</div>`:''}${spark||''}</div>`;
}

function rsRender(){
  const cont=document.getElementById('rs-contenido'); if(!cont) return;
  const meses=rsMeses(); if(!rsMes||(rsMes!=='todos'&&!meses.includes(rsMes))) rsMes=meses[meses.length-1];
  const all=meses.map(m=>rsCalcular(m)), hoyM=rsIso(new Date()).slice(0,7);
  const esTodos=rsMes==='todos';
  const i=esTodos?-1:meses.indexOf(rsMes), r=esTodos?rsCalcular('todos'):all[i];
  const etiquetaMes=esTodos?`Acumulado ${mtMesCorto(meses[0]).toLowerCase()}–${mtMesCorto(meses[meses.length-1]).toLowerCase()} ${meses[meses.length-1].slice(0,4)}`:`${mtMesCorto(rsMes)} ${rsMes.slice(0,4)}`;
  const serie=fn=>all.map(x=>{ try{ return fn(x); }catch(_){ return null; } });
  const sp=(fn,colFn,fmt,t,der)=>rsSpark(serie(fn),meses,i,colFn,fmt,t,der);
  const opc=`<option value="todos"${esTodos?' selected':''}>Todos (desde ${mtMesCorto(meses[0]).toLowerCase()} ${meses[0].slice(0,4)})</option>`
    + meses.slice().reverse().map(m=>`<option value="${m}"${m===rsMes?' selected':''}>${mtMesCorto(m)} ${m.slice(0,4)}${m===hoyM?' (en curso)':''}</option>`).join('');

  // Cabecera: índice + dimensiones + histórico del índice
  const dims=Object.keys(RS_PESOS);
  const hist=all.map((x,k)=>`<div style="flex:1;text-align:center;cursor:pointer" onclick="rsMes='${x.mes}';rsRender()">
    <div style="height:46px;display:flex;align-items:flex-end;justify-content:center"><div style="width:60%;height:${(x.salud||0)*0.46}px;background:${rsCol(x.salud)};border-radius:3px 3px 0 0;opacity:${k===i?1:.45}"></div></div>
    <div style="font-size:10px;color:${k===i?'var(--text-primary)':'var(--text-muted)'};font-weight:${k===i?700:400}">${mtMesCorto(x.mes).slice(0,3)}</div>
    <div style="font-size:10px;color:${rsCol(x.salud)}">${x.salud??'–'}</div></div>`).join('');
  let html=`<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
    <div><span style="font-size:15px;font-weight:700;color:var(--text-primary)">Resumen del portafolio</span>
    <span style="font-size:11px;color:var(--text-muted);margin-left:8px">Datos de Jira PTS · actualizado ${new Date().toLocaleString('es-PE',{dateStyle:'short',timeStyle:'short'})}</span></div>
    <div style="display:flex;align-items:center;gap:8px"><span style="font-size:11px;color:var(--text-muted)">Mes</span>
    <select onchange="rsMes=this.value;rsRender()">${opc}</select></div></div>
  <div class="mt-card" style="margin:0 0 12px;padding:14px 16px;display:grid;grid-template-columns:170px 1fr 260px;gap:18px;align-items:center">
    <div style="text-align:center">${rsGauge(r.salud,100,rsCol(r.salud),r.salud??'–',r.salud===null?'sin datos':`de 100 · ${r.salud>=75?'Saludable':r.salud>=50?'En observación':'En riesgo'}`,160)}</div>
    <div><div style="font-size:14px;font-weight:700;color:var(--text-primary)">Índice de salud del portafolio · ${etiquetaMes}</div>
      <div style="font-size:10px;color:var(--text-muted);margin:2px 0 8px">Promedio ponderado de las dimensiones · cada KPI: verde 100, ámbar 60, rojo 20</div>
      ${dims.map(k=>`<div style="display:grid;grid-template-columns:130px 1fr 50px;gap:8px;align-items:center;font-size:11px;margin:3px 0">
        <span style="color:var(--text-muted)">${RS_NOMBRES[k]} · ${RS_PESOS[k]}%</span>
        <div style="height:8px;background:var(--border);border-radius:4px;overflow:hidden"><div style="width:${r.score[k]||0}%;height:100%;background:${rsCol(r.score[k])}"></div></div>
        <span style="text-align:right;color:${rsCol(r.score[k])}">${r.score[k]??'–'}</span></div>`).join('')}</div>
    <div><div style="font-size:10px;color:var(--text-muted);margin-bottom:4px">Histórico del índice (clic para ver el mes)</div><div style="display:flex;gap:2px">${hist}</div></div>
  </div><div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px">`;

  // 1. Plazo: dona de proyectos terminados (En plazo · Replanificado · Retraso), medidor SPI de la
  //    cartera en curso, vencidos y atraso; "Detalle" abre la ventana con los proyectos terminados
  const p=r.plazo, t=r.term;
  const donaTerm = t.total
    ? rsDonut([['En plazo',t.enPlazo,RS_TERM['En plazo']],['Replanificado',t.replan,RS_TERM['Replanificado']],['Retraso',t.retraso,RS_TERM['Retraso']],['Sin plan',t.sinPlan,'#8b949e']],t.total,'terminados')
    : `<div style="width:104px;text-align:center;font-size:11px;color:var(--text-muted)">Sin proyectos terminados</div>`;
  html+=rsCard('1. Plazo', esTodos?'Proyectos terminados en el periodo · SPI de la cartera en curso':rsMes===hoyM?'Proyectos terminados en el mes · SPI en vivo':`Proyectos terminados en el mes · SPI reconstruido al ${rsFinMes(rsMes).slice(8)}/${rsMes.slice(5)}`, r.score.plazo,
    `<div style="display:flex;align-items:center;gap:10px">${donaTerm}
      <div style="flex:1">${p?rsGauge(p.spi,1.1,rsColPts(rsPts(p.spi,0.95,0.90)),rsFmt(p.spi,2),'cumplimiento (SPI)',120):`<div class="mt-empty" style="padding:10px 0">${infProyectos?'Sin proyectos en curso':'Calculando el SPI…'}</div>`}</div></div>
     ${rsLeg([[`En plazo ${t.enPlazo}`,RS_TERM['En plazo']],[`Replanificado ${t.replan}`,RS_TERM['Replanificado']],[`Retraso ${t.retraso}`,RS_TERM['Retraso']]].concat(t.sinPlan?[[`Sin plan ${t.sinPlan}`,'#8b949e']]:[]))}
     <div style="font-size:11px;color:var(--text-muted);margin-top:4px">Cumplimiento de término (en plazo ÷ terminados con plan): <b style="color:${rsColPts(t.pt)}">${t.cumplimiento===null?'–':Math.round(t.cumplimiento)+'%'}</b></div>
     ${p?`${rsBar('Proyectos vencidos (en curso)',p.vencidos,Math.max(p.total,1),rsColPts(rsPts(p.vencidos,0,2,-1)),`${p.vencidos} de ${p.total}`)}
     ${rsBar('Atraso promedio (en curso)',p.atraso,60,rsColPts(rsPts(p.atraso,5,15,-1)),`${rsFmt(p.atraso)} días`)}`:''}`,
    '', sp(x=>x.plazo?.spi??null,v=>rsColPts(rsPts(v,0.95,0.90)),v=>rsFmt(v,2),'SPI',
      `<a href="#" onclick="event.preventDefault();rsDetalleTerminados()" style="font-size:11px;color:var(--accent,#58a6ff)">Detalle</a>`));

  // 2. Entrega
  const e=r.entrega;
  html+=rsCard('2. Entrega de desarrollo',esTodos?'Entregables con fin de desarrollo en el periodo':'Entregables con fin de desarrollo en el mes', r.score.entrega,
    e ? `<div style="display:flex;align-items:center;gap:10px">${rsDonut([['A tiempo',e.aTiempo,RS_G],['Tarde',e.tarde,RS_R],['Pendientes',e.comp-e.entr,'#8b949e']],(e.pctTiempo===null?'–':Math.round(e.pctTiempo)+'%'),'a tiempo')}
      <div style="flex:1">${rsGauge(e.efic,100,rsColPts(rsPts(e.efic,90,75)),Math.round(e.efic)+'%','eficiencia de entrega',120)}</div></div>
      ${rsLeg([[`A tiempo ${e.aTiempo}`,RS_G],[`Tarde ${e.tarde}`,RS_R],[`Sin entregar ${e.comp-e.entr}`,'#8b949e']])}
      ${rsBar('En producción',e.prod,e.comp,RS_B,`${e.prod} de ${e.comp}`)}
      ${rsBar('Lead time (inicio → fin real)',e.lead,45,rsColPts(rsPts(e.lead,30,45,-1)),`${rsFmt(e.lead)} días`)}`
      : `<div class="mt-empty" style="padding:24px 0">No hay entregables con fin de desarrollo en este mes.</div>`,
    '', sp(x=>x.entrega?.pctTiempo??null,v=>rsColPts(rsPts(v,85,70)),v=>Math.round(v)+'%','Entrega a tiempo',
      `<a href="#" onclick="event.preventDefault();rsDetalleEntregables()" style="font-size:11px;color:var(--accent,#58a6ff)">Detalle</a>`));

  // 3. Calidad
  const c=r.calidad, pr=[['Crítico',RS_R],['Alto','#f0883e'],['Medio',RS_A],['Bajo','#8b949e']], mx=Math.max(1,...pr.map(([k])=>c.porPrio[k]));
  html+=rsCard('3. Calidad',`Bugs PTS · abiertos al ${esTodos||rsMes===hoyM?'día de hoy':'cierre del mes'}${esTodos?' · resto acumulado del periodo':''}`, r.score.calidad,
    `${(()=>{ // Bugs del periodo por aplicación (mismo gráfico de la pestaña Métricas)
        const mapa={};
        c.lista.forEach(b=>{ const k=b.aplicacion||'Sin aplicación'; const m=mapa[k]=mapa[k]||{v:0,ab:0,ce:0};
          m.v++; b.cat==='done'?m.ce++:m.ab++; });
        const items=mtTop(mapa,'Otras',x=>`${x.ab} abiertos · ${x.ce} cerrados`,null,7);
        const ab=c.lista.filter(b=>b.cat!=='done').length;
        return `<div style="font-size:11px;color:var(--text-muted)">Bugs ${esTodos?'del periodo':'del mes'} por aplicación (${c.delMes}) · ${ab} abiertos</div>
          ${c.delMes?`<div style="display:flex;justify-content:center">${mtDona(items,c.delMes,'BUGS',v=>v)}</div>
          <div style="margin-top:4px">${items.map(x=>`<div style="display:flex;justify-content:space-between;font-size:10px;color:var(--text-muted);margin:2px 0"><span><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${x.c};margin-right:4px"></i>${esc(x.lbl)}</span><span>${x.v} · ${x.sub||''}</span></div>`).join('')}</div>`
          :'<div class="mt-empty" style="padding:16px 0">Sin bugs en el periodo</div>'}`; })()}
     ${rsBar('Abiertos con más de 15 días',c.viejos,Math.max(c.abiertos,1),rsColPts(rsPts(c.viejos,0,3,-1)),`${c.viejos} de ${c.abiertos}`)}
     ${rsBar('MTTR (meta ≤ 3 d)',c.mttr,12,rsColPts(rsPts(c.mttr,3,7,-1)),`${rsFmt(c.mttr,1)} días`)}
     ${rsBar('Bugs del mes por entregable',c.dens,8,rsColPts(rsPts(c.dens,2,4,-1)),`${c.delMes} · ${rsFmt(c.dens,1)}`)}`,
    c.masivos?`MTTR sin ${c.masivos} cierres masivos (10 o más en la misma hora).`:'',
    sp(x=>x.calidad?.critAlto??null,v=>rsColPts(rsPts(v,5,10,-1)),v=>v,'Bugs críticos y altos abiertos',
      `<a href="#" onclick="event.preventDefault();rsDetalleBugs()" style="font-size:11px;color:var(--accent,#58a6ff)">Detalle</a>`));

  // 4. Capacidad
  const k=r.capacidad;
  html+=rsCard('4. Capacidad','Horas registradas del equipo de Desarrollo', r.score.capacidad,
    k ? `<div style="display:flex;align-items:center;gap:10px">${rsGauge(k.util,100,rsColPts(k.util>=70&&k.util<=100?100:k.util>=50&&k.util<=115?60:20),Math.round(k.util)+'%','registradas ÷ capacidad',112)}
      <div style="font-size:11px;color:var(--text-muted)">${rsFmt(k.horas)} h de ${rsFmt(k.cap)} h<br>${k.sobre} sobreasignados<br>${rsFmt(k.pctBug)}% en bugs</div></div>
      ${k.porPersona.map(x=>`<div style="display:grid;grid-template-columns:104px 1fr 40px;gap:6px;align-items:center;font-size:10px;margin:3px 0"><span style="color:var(--text-muted)">${esc(x.nombre)}</span>
        <div style="height:7px;background:var(--border);border-radius:4px;overflow:hidden"><div style="width:${x.cap?Math.min(x.horas/x.cap*100,100):0}%;height:100%;background:${x.cap&&x.horas/x.cap>=.7?RS_G:x.cap&&x.horas/x.cap>=.4?RS_A:RS_R}"></div></div>
        <span style="text-align:right;color:var(--text-muted)">${Math.round(x.horas)} h</span></div>`).join('')}`
      : `<div class="mt-empty" style="padding:24px 0">Cargando el registro de actividad…</div>`,
    k&&k.util<50?'Un porcentaje bajo suele indicar horas no registradas más que baja carga real.':'',
    sp(x=>x.capacidad?.util??null,v=>rsColPts(v>=70&&v<=100?100:v>=50&&v<=115?60:20),v=>Math.round(v)+'%','Utilización'));

  // 5. Costos
  const o=r.costos;
  html+=rsCard('5. Costos',`Subtareas cerradas en el ${esTodos?'periodo':'mes'} · estimado vs registrado`, r.score.costos,
    o ? `<div style="display:flex;align-items:center;gap:10px">${rsGauge(o.cpi,1.2,rsColPts(rsPts(o.cpi,0.95,0.90)),rsFmt(o.cpi,2),'CPI',120)}
      <svg viewBox="0 0 130 100" width="130">${(()=>{ const m2=Math.max(o.est,o.reg)||1, he=o.est/m2*70, hr=o.reg/m2*70;
        return `<rect x="15" y="${88-he}" width="38" height="${he}" rx="3" fill="${RS_B}"/><rect x="72" y="${88-hr}" width="38" height="${hr}" rx="3" fill="${o.reg>o.est?RS_R:RS_G}"/>
        <text x="34" y="${83-he}" text-anchor="middle" font-size="11" font-weight="700" fill="var(--text-primary)">${Math.round(o.est)} h</text><text x="91" y="${83-hr}" text-anchor="middle" font-size="11" font-weight="700" fill="var(--text-primary)">${Math.round(o.reg)} h</text>`; })()}</svg></div>
      ${rsLeg([['Estimadas',RS_B],['Registradas',o.reg>o.est?RS_R:RS_G]])}
      ${rsBar('Desviación de horas',Math.abs(o.desv),30,rsColPts(rsPts(o.desv,5,10,-1)),`${o.desv>0?'+':''}${rsFmt(o.desv)}%`)}`
      : `<div class="mt-empty" style="padding:24px 0">No hay subtareas cerradas con estimación y horas en este mes.</div>`,
    o?`${o.n} subtareas · por cada hora invertida se avanzan ${rsFmt(o.cpi,2)} h de lo estimado.`:'',
    sp(x=>x.costos?.cpi??null,v=>rsColPts(rsPts(v,0.95,0.90)),v=>rsFmt(v,2),'CPI'));

  // 6. Gobierno y datos
  const g=r.gobierno;
  html+=rsCard('6. Gobierno y datos',`Calidad del registro en Jira en el ${esTodos?'periodo':'mes'}`, r.score.gobierno,
    `${rsBar('Entregables con fechas plan/real',g.pctFechas,100,rsColPts(rsPts(g.pctFechas,95,80)),g.pctFechas===null?'–':Math.round(g.pctFechas)+'%')}
     ${rsBar('Subtareas nuevas con horas estimadas',g.pctEst,100,rsColPts(rsPts(g.pctEst,95,80)),g.pctEst===null?'–':`${g.subEst} de ${g.subN} · ${Math.round(g.pctEst)}%`)}
     ${rsBar('Bugs cerrados con fecha de cierre',g.pctCierre,100,rsColPts(rsPts(g.pctCierre,90,60)),g.pctCierre===null?'–':`${c.conCierre} de ${c.cerrados} · ${Math.round(g.pctCierre)}%`)}
     ${rsBar('Horas registradas vs capacidad',g.util,100,rsColPts(g.util===null?null:g.util>=70?100:g.util>=50?60:20),g.util===null?'–':Math.round(g.util)+'%')}`,
    'Una baja cobertura limita la precisión de Calidad, Capacidad y Costos.',
    sp(x=>x.gobierno?.pctEst??null,v=>rsColPts(rsPts(v,95,80)),v=>Math.round(v)+'%','Subtareas estimadas'));

  cont.innerHTML=html+'</div>';

}

// Bloque "Proyectos terminados" de la tarjeta Plazo: barras por mes y enlace al detalle
function rsTermBloque(all,meses,sel,r){
  const W=300,h=70, mx=Math.max(1,...all.map(x=>x.term.total));
  const x=k=>16+k*((W-32)/Math.max(1,meses.length-1));
  let svg='';
  all.forEach((a,k)=>{ let y=h; const cx=x(k);
    [['En plazo',a.term.enPlazo],['Replanificado',a.term.replan],['Retraso',a.term.retraso]].forEach(([c,v])=>{
      if(!v) return; const hh=v/mx*(h-14); y-=hh;
      svg+=`<rect x="${cx-10}" y="${y}" width="20" height="${hh}" fill="${RS_TERM[c]}" opacity="${sel===-1||k===sel?1:.4}"><title>${mtMesCorto(meses[k])}: ${c} ${v}</title></rect>`; });
    svg+=`<text x="${cx}" y="${y-3}" text-anchor="middle" font-size="9" fill="var(--text-primary)">${a.term.total||''}</text>
      <text x="${cx}" y="${h+11}" text-anchor="middle" font-size="9" fill="${k===sel?'var(--text-primary)':'var(--text-muted)'}">${mtMesCorto(meses[k]).slice(0,3)}</text>`; });
  const t=r.term;
  return `<div style="margin-top:10px;border-top:1px solid var(--border);padding-top:8px">
    <div style="display:flex;justify-content:space-between;align-items:baseline">
      <span style="font-size:11px;color:var(--text-primary);font-weight:600">Proyectos terminados${sel===-1?' en el periodo':' en el mes'}: ${t.total}</span>
      <a href="#" onclick="event.preventDefault();rsDetalleTerminados()" style="font-size:11px;color:var(--accent,#58a6ff)">Detalle</a></div>
    <div style="display:flex;gap:10px;font-size:10px;color:var(--text-muted);margin:4px 0">
      ${Object.entries(RS_TERM).map(([c,col])=>`<span><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${col};margin-right:3px"></i>${c} ${c==='En plazo'?t.enPlazo:c==='Replanificado'?t.replan:t.retraso}</span>`).join('')}
      <span style="margin-left:auto">Cumplimiento <b style="color:${rsColPts(t.pt)}">${t.cumplimiento===null?'–':Math.round(t.cumplimiento)+'%'}</b></span></div>
    <svg viewBox="0 0 ${W} ${h+14}" width="100%">${svg}</svg></div>`;
}
// Popup con el detalle de los proyectos terminados del mes elegido (o del periodo)
function rsDetalleTerminados(){
  const r=rsCalcular(rsMes||'todos'), lst=r.term.lista.slice().sort((a,b)=>(a.produccion||'').localeCompare(b.produccion||''));
  const fC=v=>{ if(!v) return '–'; const [y,m,d]=v.split('-'); return `${d}-${['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'][+m-1]}`; };
  const col=c=>RS_TERM[c]||'var(--text-muted)';
  document.getElementById('rs-modal')?.remove();
  const m=document.createElement('div'); m.id='rs-modal';
  m.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  m.innerHTML=`<div style="background:var(--bg-surface,#161b22);border:1px solid var(--border);border-radius:12px;max-width:980px;width:100%;max-height:85vh;overflow:auto;padding:16px 18px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
      <span style="font-size:14px;font-weight:700;color:var(--text-primary)">Proyectos terminados · ${rsMes==='todos'?'periodo completo':mtMesCorto(rsMes)+' '+rsMes.slice(0,4)}</span>
      <button onclick="document.getElementById('rs-modal').remove()" style="background:none;border:none;color:var(--text-muted);font-size:18px;cursor:pointer">✕</button></div>
    ${lst.length?`<table class="mt-tabla"><thead><tr><th>Código</th><th>Proyecto</th><th>Inicio</th><th>Fin</th><th>Producción</th>
      <th style="text-align:right">Desvío</th><th>Clasificación</th></tr></thead><tbody>
      ${lst.map(t=>`<tr><td><a class="jlink" href="${JIRA_BASE}${t.key}" target="_blank">${esc(t.codigo)}</a></td>
        <td style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(t.nombre)}">${esc(t.nombre)}</td>
        <td title="Fecha de inicio de la épica">${fC(t.inicio)}</td>
        <td title="Fecha fin plan producción">${t.finPlanProd?fC(t.finPlanProd):'<span style="color:var(--text-muted)">–</span>'}</td>
        <td title="Fecha fin real producción">${t.finRealProd?fC(t.finRealProd):`<span style="color:var(--text-muted)" title="Sin Fecha fin real producción · pasó a Producción el ${fC(t.produccion)}">–</span>`}</td>
        <td style="text-align:right;color:${t.dias===null?'var(--text-muted)':t.dias>2?RS_R:RS_G}">${t.dias===null?'–':(t.dias>0?'+':'')+t.dias+' d'}</td>
        <td style="color:${col(t.clase)};font-weight:600">${t.clase}${t.clase==='Replanificado'&&t.diasOriginal>0?` · +${t.diasOriginal} d sobre el original`:''}</td></tr>`).join('')}
      </tbody></table>`:'<div class="mt-empty">No hay proyectos terminados en este periodo.</div>'}
    <div style="font-size:10px;color:var(--text-muted);margin-top:8px">Inicio: Fecha de inicio de la épica. Fin: la Fecha de vencimiento real de la épica; si no tiene, la última Fecha fin plan producción de sus historias entregables (o la de la épica). Producción: la última Fecha fin real producción de sus historias entregables (o la de la épica). Desvío: Fecha fin real producción − Fecha fin plan producción, en días hábiles sin domingos; tolerancia de 2 días. Sin alguna de las dos fechas no se calcula el desvío (“Sin plan”). Replanificado: la fecha Fin cambió en el historial de Jira.</div></div>`;
  m.addEventListener('click',ev=>{ if(ev.target===m) m.remove(); });
  document.body.appendChild(m);
}

// ── Ventanas de detalle (mismo formato que las tablas de la pestaña Métricas) ──
function rsModal(titulo, cabecera, filas, nota){
  document.getElementById('rs-modal')?.remove();
  const m=document.createElement('div'); m.id='rs-modal';
  m.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  m.innerHTML=`<div style="background:var(--bg-surface,#161b22);border:1px solid var(--border);border-radius:12px;max-width:1200px;width:100%;max-height:85vh;overflow:auto;padding:16px 18px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
      <span style="font-size:14px;font-weight:700;color:var(--text-primary)">${titulo}</span>
      <button onclick="document.getElementById('rs-modal').remove()" style="background:none;border:none;color:var(--text-muted);font-size:18px;cursor:pointer">✕</button></div>
    ${filas.length?`<div style="overflow-x:auto"><table class="mt-tabla"><thead><tr>${cabecera}</tr></thead><tbody>${filas.join('')}</tbody></table></div>`:'<div class="mt-empty">Sin registros en este periodo.</div>'}
    ${nota?`<div style="font-size:10px;color:var(--text-muted);margin-top:8px">${nota}</div>`:''}</div>`;
  m.addEventListener('click',ev=>{ if(ev.target===m) m.remove(); });
  document.body.appendChild(m);
}
const rsFC = v => { if(!v) return '–'; const [y,m,d]=v.slice(0,10).split('-'); return `${d} ${['ene','feb','mar','abr','may','jun','jul','ago','set','oct','nov','dic'][+m-1]}. ${y}`; };
// Desvío en días hábiles sin domingos (igual que Métricas): positivo = tarde
const rsDesv = (plan, real) => !plan || !real ? null
  : real>plan ? avHabiles(avSumar(plan,1), real) : real<plan ? -avHabiles(avSumar(real,1), plan) : 0;
const rsDesvTd = d => d===null?'<td style="text-align:right;color:var(--text-muted)">–</td>'
  : `<td style="text-align:right;font-weight:700;white-space:nowrap;color:${d>0?RS_R:RS_G}">${d>0?'+':''}${d} d</td>`;
const rsPeriodoTxt = () => rsMes==='todos' ? 'periodo completo' : `${mtMesCorto(rsMes)} ${rsMes.slice(0,4)}`;

function rsDetalleEntregables(){
  const r=rsCalcular(rsMes||'todos'), lst=(r.entrega?.lista||[]).map(e=>({ ...e, d:rsDesv(e.plan,e.real) }))
    .sort((a,b)=>(b.d??-999)-(a.d??-999));
  rsModal(`Entregables con fin de desarrollo · ${rsPeriodoTxt()}`,
    `<th>Código</th><th>Proyecto</th><th>Entregable</th><th>Responsable</th><th>Vence</th><th>Entrega</th><th style="text-align:right">Desvío</th>`,
    lst.map(e=>`<tr><td style="white-space:nowrap"><a class="jlink" href="${JIRA_BASE}${e.key}" target="_blank">${esc(e.codigo||e.key)}</a></td>
      <td style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(e.proyecto||'')}">${esc(e.proyecto||'')}</td>
      <td style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(e.resumen||'')}">${esc(e.resumen||e.key)}</td>
      <td>${esc((e.responsable||[]).join?.(', ')||e.responsable||'Sin asignar')}</td>
      <td style="white-space:nowrap">${rsFC(e.plan)}</td><td style="white-space:nowrap">${e.real?rsFC(e.real):'<span style="color:var(--text-muted)">sin entregar</span>'}</td>${rsDesvTd(e.d)}</tr>`),
    'Vence: Fecha fin plan desarrollo · Entrega: Fecha fin real desarrollo · Desvío en días hábiles sin domingos.');
}
function rsDetalleBugs(){
  const r=rsCalcular(rsMes||'todos'), lst=(r.calidad?.lista||[]).map(b=>({ ...b, d:rsDesv(b.vence,b.cierreBug) }))
    .sort((a,b)=>(b.d??-999)-(a.d??-999));
  const prio=p=>{ const t=(p||'').toLowerCase(); return t==='highest'?'Crítico':t==='high'?'Alto':t==='medium'?'Medio':t?'Bajo':'—'; };
  rsModal(`Bugs · ${rsPeriodoTxt()}`,
    `<th>Código</th><th>Proyecto</th><th>Bug</th><th>Aplicación</th><th>Prioridad</th><th>Estado</th><th>Responsable</th><th>Vence</th><th>Entrega</th><th style="text-align:right">Desvío</th>`,
    lst.map(b=>`<tr><td style="white-space:nowrap"><a class="jlink" href="${JIRA_BASE}${b.key}" target="_blank">${esc(b.codigo||b.key)}</a></td>
      <td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(b.proyecto||'')}">${esc(b.proyecto||'')}</td>
      <td style="max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(b.resumen||'')}">${esc(b.resumen||b.key)}</td>
      <td>${esc(b.aplicacion||'Sin aplicación')}</td><td>${prio(b.prio)}</td><td>${esc(b.estado||'')}</td>
      <td>${esc(b.responsable?((typeof resolveNombreDesdeJira==='function'&&resolveNombreDesdeJira(b.responsable)?.nombre)||b.responsable):'Sin asignar')}</td>
      <td style="white-space:nowrap">${b.vence?rsFC(b.vence):'<span style="color:var(--text-muted)">sin vencimiento</span>'}</td>
      <td style="white-space:nowrap">${rsFC(b.cierreBug)}</td>${rsDesvTd(b.d)}</tr>`),
    'Mes del bug: Fecha de vencimiento (o Fecha de inicio). Entrega: Fecha cierre bug. Desvío en días hábiles sin domingos.');
}

let rsFotoGuardada=null;
async function rsGuardarFoto(mes,foto){
  const firma=JSON.stringify(foto);
  if(rsFotoGuardada===firma) return;   // una vez por sesión salvo que cambie
  rsFotoGuardada=firma;
  try{
    await Sesion.pedir('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({type:'resumenHistorico',accion:'guardar',mes,foto})});
    rsHist=rsHist||{}; rsHist[mes]=foto;
  }catch(_){}
}

async function renderResumen(){
  const cont=document.getElementById('rs-contenido'); if(!cont) return;
  if(rsDatos){ rsRender(); return; }
  if(rsCargando) return;
  rsCargando=true;
  cont.innerHTML='<div class="mt-empty">Calculando el resumen del portafolio…</div>';
  try{
    const pedir=b=>Sesion.pedir('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}).then(async r=>{ const j=await r.json(); if(!r.ok) throw new Error(j.error||'Error de API'); return j; });
    rsDatos=await pedir({type:'resumen',meses:rsMesesDesde()}); rsHist={};
    // Capacidad necesita el registro de actividad; el plazo, el avance de los proyectos
    if(!capacityLoaded && typeof loadCapacity==='function') Promise.resolve(loadCapacity()).then(()=>rsRender()).catch(()=>{});
    if(typeof portAvanceCalcular==='function') Promise.resolve(portAvanceCalcular()).then(()=>rsRender()).catch(()=>{});
    rsRender();
  }catch(e){
    cont.innerHTML=`<div class="mt-empty">No se pudo cargar el resumen.<br><span style="font-size:11px">${esc(e.message)}</span></div>`;
  }finally{ rsCargando=false; }
}

async function renderInforme(){
  const cont=document.getElementById('inf-contenido');
  if(!infProyectos){
    cont.innerHTML='<div class="mt-empty">Cargando proyectos…</div>';
    try{
      const r=await Sesion.pedir('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({type:'informeProyectos'})});
      const j=await r.json();
      if(!r.ok) throw new Error(j.error||'Error de API');
      infProyectos=(j.proyectos||[]).filter(p=>!SPECIAL_EPIC_KEYS.includes(p.key));
    }catch(e){
      cont.innerHTML=`<div class="mt-empty">No se pudo cargar la lista de proyectos.<br>
        <span style="font-size:11px">${esc(e.message)}</span></div>`;
      return;
    }
  }
  if(!infSel){
    const ult=infLeerUltimo();
    if(ult && infProyectos.some(p=>p.key===ult)) infSel=ult;
  }
  const codigoDe=k=>(epics||[]).find(e=>e.key===k)?.codigo||'';
  // Lista ordenada por nombre del proyecto (ascendente)
  const listaOrd=infProyectos.slice().sort((a,b)=>(a.summary||'').localeCompare(b.summary||'','es',{sensitivity:'base',numeric:true}));
  const opcionesDe=filtro=>{
    const f=(filtro||'').trim().toLowerCase();
    return listaOrd.filter(p=>!f || codigoDe(p.key).toLowerCase().includes(f) || p.key.toLowerCase().includes(f))
      .map(p=>{
        const cod=codigoDe(p.key);
        return `<option value="${esc(p.key)}"${p.key===infSel?' selected':''}>${esc((cod?cod+' · ':'')+p.summary)} (${p.entregables} entregable${p.entregables===1?'':'s'})</option>`;
      }).join('');
  };
  const opciones=opcionesDe('');

  cont.innerHTML=`
    <div class="inf-barra" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <label class="inf-barra-l" for="inf-proy">PROYECTO</label>
      <select id="inf-proy" class="filter-input inf-select">
        <option value=""${infSel?'':' selected'}>Selecciona un proyecto</option>${opciones}
      </select>
      <button type="button" id="inf-copiar" style="margin-left:auto;padding:6px 12px;border:1px solid var(--border);border-radius:6px;background:var(--bg-elevated,#21262d);color:var(--text-primary);font-size:12px;cursor:pointer;white-space:nowrap" title="Copia el informe como imagen para pegarlo en un correo">📋 Copiar para correo</button>
      <button type="button" id="inf-png" style="margin-left:8px;padding:6px 12px;border:1px solid var(--border);border-radius:6px;background:var(--bg-elevated,#21262d);color:var(--text-primary);font-size:12px;cursor:pointer;white-space:nowrap" title="Descarga el informe como imagen PNG">⬇ Descargar imagen</button>
    </div>
    <div class="inf-barra" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px">
      <label class="inf-barra-l" for="inf-buscar-cod">CÓDIGO</label>
      <input id="inf-buscar-cod" type="text" class="filter-input" placeholder="Buscar por código de proyecto (ej. EFLEBI-009)" autocomplete="off" style="min-width:300px"/>
      <span id="inf-buscar-res" style="font-size:11px;color:var(--text-muted)"></span>
    </div>
    <div id="inf-cuerpo"></div>`;
  document.getElementById('inf-copiar').addEventListener('click',()=>infExportar('copiar'));
  document.getElementById('inf-png').addEventListener('click',()=>infExportar('descargar'));
  // Búsqueda por código: filtra la lista; con una sola coincidencia, abre ese proyecto
  document.getElementById('inf-buscar-cod').addEventListener('input',ev=>{
    const q=ev.target.value;
    const sel=document.getElementById('inf-proy');
    sel.innerHTML=`<option value=""${infSel?'':' selected'}>Selecciona un proyecto</option>`+opcionesDe(q);
    const n=sel.options.length-1;
    const res=document.getElementById('inf-buscar-res');
    res.textContent=q.trim()?(n?`${n} proyecto${n===1?'':'s'}`:'Sin coincidencias'):'';
    if(q.trim() && n===1 && sel.options[1].value!==infSel){
      sel.selectedIndex=1; infSel=sel.value; infGuardarUltimo(infSel); infCargar(infSel);
    }
  });
  document.getElementById('inf-proy').addEventListener('change',ev=>{
    infSel=ev.target.value||null;
    if(infSel){ infGuardarUltimo(infSel); infCargar(infSel); }
    else infVacio();
  });
  if(!infProyectos.length){
    document.getElementById('inf-cuerpo').innerHTML='<div class="mt-empty">Ningún proyecto tiene historias marcadas como Entregable en Jira.</div>';
    return;
  }
  if(infSel) infCargar(infSel); else infVacio();
}

// ── Exportar el informe como imagen (para insertar en un correo) ──
// Se captura el informe tal como se ve en pantalla (mismo formato, colores y tamaño).
// "Copiar" deja la imagen en el portapapeles para pegarla en Gmail/Outlook con Ctrl+V;
// "Descargar" guarda un PNG en alta resolución para adjuntarlo o insertarlo.
const INF_ANCHO_CORREO = 900;   // ancho de la imagen para correo (px): cabe sin barra horizontal

function infCargarHtml2canvas(){
  if(window.html2canvas) return Promise.resolve(window.html2canvas);
  return new Promise((ok,err)=>{
    const sc=document.createElement('script');
    sc.src='https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
    sc.onload=()=>ok(window.html2canvas);
    sc.onerror=()=>err(new Error('No se pudo cargar el generador de imágenes'));
    document.head.appendChild(sc);
  });
}
async function infExportar(modo){
  const cuerpo=document.getElementById('inf-cuerpo');
  const btn=document.getElementById(modo==='copiar'?'inf-copiar':'inf-png');
  if(!cuerpo || !infSel || !infCache[infSel]){ alert('Primero selecciona un proyecto y espera a que se genere el informe.'); return; }
  const txt=btn.textContent; btn.disabled=true; btn.textContent='Generando…';
  try{
    const h2c=await infCargarHtml2canvas();
    // Fondo del informe: el del contenedor o, si es transparente, el de la página
    let fondo=getComputedStyle(cuerpo).backgroundColor;
    if(!fondo || fondo==='rgba(0, 0, 0, 0)' || fondo==='transparent') fondo=getComputedStyle(document.body).backgroundColor;
    // Se arma una copia del informe con ancho fijo apto para correo, fuera de la vista,
    // para que la imagen no supere el ancho del correo (sin barra de desplazamiento horizontal).
    const caja=document.createElement('div');
    caja.style.cssText=`position:absolute;left:-20000px;top:0;width:${INF_ANCHO_CORREO}px;background:${fondo};padding:12px;box-sizing:border-box`;
    const copia=cuerpo.cloneNode(true);
    copia.removeAttribute('id');
    copia.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'));
    // "Calidad de datos" es de uso interno y el generador de imágenes no respeta
    // los desplegables cerrados (dibuja su contenido encimado): se quita de la imagen
    // Excepción: los desplegables de costos (data-exp) se muestran abiertos, como bloques fijos
    copia.querySelectorAll('details[data-exp]').forEach(el=>{
      const bloque=document.createElement('div'); bloque.style.cssText=el.getAttribute('style')||'';
      [...el.children].forEach(ch=>{
        const n=document.createElement('div'); n.style.cssText=ch.getAttribute('style')||''; n.innerHTML=ch.innerHTML;
        if(ch.tagName==='SUMMARY'){ n.style.cursor='default'; n.querySelectorAll('[data-flecha]').forEach(f=>f.remove()); }
        bloque.appendChild(n);
      });
      el.replaceWith(bloque);
    });
    copia.querySelectorAll('details').forEach(el=>el.remove());
    caja.className='inf-correo';
    // Ajustes para el ancho de correo: las tablas se ajustan al ancho (el texto puede
    // pasar a dos líneas) y las tarjetas de indicadores bajan de fila si no caben
    caja.innerHTML=`<style>
      .inf-correo .inf-tabla-wrap{overflow:visible!important}
      .inf-correo table{width:100%!important;table-layout:auto}
      .inf-correo td,.inf-correo th{white-space:normal!important}
      .inf-correo .mt-kpis{display:flex!important;flex-wrap:wrap!important}
      .inf-correo svg{max-width:100%}
    </style>`;
    caja.appendChild(copia);
    cuerpo.parentNode.appendChild(caja);   // mismo contenedor, para conservar los estilos
    let canvas;
    try{
      canvas=await h2c(caja,{ backgroundColor:fondo, scale: modo==='copiar'?1:2, useCORS:true, logging:false,
        width:INF_ANCHO_CORREO, windowWidth:INF_ANCHO_CORREO });
    } finally { caja.remove(); }
    const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));
    const cod=(epics||[]).find(e=>e.key===infSel)?.codigo||infSel;
    const nombre=`Informe_${cod}_${new Date().toISOString().slice(0,10)}.png`;
    let copiado=false;
    if(modo==='copiar' && navigator.clipboard && window.ClipboardItem){
      try{ await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]); copiado=true; }catch(_){}
    }
    if(copiado){
      btn.textContent='✓ Copiado: pégalo en el correo (Ctrl+V)';
      setTimeout(()=>{ btn.textContent=txt; },3500);
    } else {
      const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=nombre;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),2000);
      btn.textContent = modo==='copiar' ? 'Descargado (el navegador no permite copiar imágenes)' : '✓ Descargado';
      setTimeout(()=>{ btn.textContent=txt; },3500);
    }
  }catch(e){
    btn.textContent=txt; alert('No se pudo generar la imagen del informe: '+e.message);
  }finally{ btn.disabled=false; }
}

function infVacio(){
  const c=document.getElementById('inf-cuerpo');
  if(c) c.innerHTML='<div class="mt-empty">Selecciona un proyecto para generar el informe.</div>';
}

async function infCargar(epicKey){
  const cuerpo=document.getElementById('inf-cuerpo');
  if(!infCache[epicKey]){
    cuerpo.innerHTML='<div class="mt-empty">Generando informe…</div>';
    try{
      const r=await Sesion.pedir('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({type:'informe',epicKey})});
      const j=await r.json();
      if(!r.ok) throw new Error(j.error||'Error de API');
      infCache[epicKey]=j;
    }catch(e){
      cuerpo.innerHTML=`<div class="mt-empty">No se pudo generar el informe.<br>
        <span style="font-size:11px">${esc(e.message)}</span></div>`;
      return;
    }
  }
  if(infSel!==epicKey) return;              // el usuario cambió de proyecto mientras cargaba
  cuerpo.innerHTML=infHtml(infCache[epicKey]);
}

// Especificación y Responsable de un entregable (los usa la tabla del Informe y la pestaña Detalle)
function infEspYResponsable(e,bugs,real){
  let esp=infEspecificacion(e,bugs);
  // En Pruebas UAT con UAT al 100% (casos conformes o Conformidad = Sí) y sin observaciones
  // pendientes: listo para el pase a producción
  if(esp.lbl==='Pruebas de aceptación del usuario' && (real||avReal(e)).fases.uat>=99.95)
    esp={ lbl:'Listo para pase a producción', c:'#3fb950', resp:'respProduccion' };
  // Responsable: el campo de Jira que corresponde a la especificación;
  // en etapas sin campo (Pendiente, Bloqueado, Marcha blanca) se mantiene Resp. Desarrollo o el asignado
  const resp=(esp.resp ? (e[esp.resp]||[])
    : (e.respDesarrollo&&e.respDesarrollo.length?e.respDesarrollo:(e.asignado?[e.asignado]:[])))
    .map(n=>resolveNombreDesdeJira(n)?.nombre||n);
  return { esp, resp };
}

function infHtml(d){
  const hoy=new Date().toISOString().slice(0,10);
  const bugs=d.bugs||[];
  const abiertosDe=k=>bugs.filter(b=>b.entregable===k && infBugAbierto(b));

  // Fechas de la épica: vencimiento (Término estimado) e inicio. Las envía la API del informe;
  // si no vienen, se toman de la épica ya cargada en Portafolio
  const epPort = Array.isArray(typeof epics!=='undefined'?epics:null) ? epics.find(x=>x.key===d.epica?.key) : null;
  const venceEpica = d.epica?.vence || epPort?.duedate || null;
  const inicioEpica = d.epica?.inicio || epPort?.fechaInicio || null;
  const refEpica = { vence:venceEpica, inicio:inicioEpica };

  // ── 1. Avance por entregable ────────────────────────────
  const filas=(d.entregables||[]).map(e=>{
    const ab=abiertosDe(e.key);
    const real=avReal(e), vent=avVentanas(e, refEpica);
    const { esp, resp }=infEspYResponsable(e,bugs,real);
    const plan=vent ? avPlanEn(vent,avSumar(hoy,-1))   // el día de corte aún no termina
                    : (real.fase===5 ? 100 : null);      // entregado sin fechas válidas: plan 100%
    // En Análisis, Vence = "Fecha fin plan análisis" de Jira (la Desviación se mide contra ella)
    const enAnalisis=esp.resp==='respAnalisis';
    return { ...e, vence:enAnalisis?(e.finPlanAnalisis||null):e.vence, abiertos:ab.length, totalBugs:bugs.filter(b=>b.entregable===e.key).length,
      real, vent, plan, av:{pct:Math.round(real.pct)}, est:infEstadoJira(e), esp, resp:resp.length?resp.join(', '):'Sin asignar' };
  }).sort((a,b)=>(a.vence?0:1)-(b.vence?0:1) || (a.vence||'').localeCompare(b.vence||'')
                 || b.av.pct-a.av.pct || a.summary.localeCompare(b.summary,'es'));

  const sinAb=abiertosDe(null);
  const sinTiene=bugs.some(b=>!b.entregable) || (d.sinEntregable?.segRegistrados||0)>0;
  const totalAb=bugs.filter(infBugAbierto).length;

  // Vence y desviación: días entre la fecha de vencimiento y la fecha de corte
  const MESES=['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
  const fmtVence=v=>{ const [y,m,dd]=v.split('-'); return `${dd}-${MESES[+m-1]}`; };
  const desv=f=>{
    // Entregado solo con pase a producción
    if(f.real && f.real.fase===5) return {t:'Entregado',c:'var(--text-muted)'};
    if(!f.vence) return {t:'Sin fecha',c:'var(--text-muted)'};
    const n=Math.round((new Date(f.vence+'T00:00:00')-new Date(hoy+'T00:00:00'))/86400000);
    if(n===0) return {t:'Vence hoy',c:'#d29922'};
    const t=`${n>0?'+':'−'}${Math.abs(n)} día${Math.abs(n)===1?'':'s'}`;
    return {t,c:n<0?'#f0883e':'var(--text-primary)'};
  };

  const td='class="inf-td"';
  const filasHtml=filas.map(f=>{ const dv=desv(f); return `<tr>
      <td ${td} style="white-space:nowrap"><a class="jlink" href="${JIRA_BASE}${f.key}" target="_blank">${esc(f.key)}</a></td>
      <td ${td}>${esc(f.summary)}</td>
      <td ${td} style="white-space:nowrap"><span style="color:${f.est.c};font-weight:600">${esc(f.est.lbl)}</span></td>
      <td ${td}><span style="color:${f.esp.c};font-weight:600">${esc(f.esp.lbl)}</span></td>
      <td ${td} style="text-align:center;font-weight:700" title="${
        `Análisis ${Math.round(f.real.fases.analisis)}% · Desarrollo ${Math.round(f.real.fases.desarrollo)}% · QA ${Math.round(f.real.fases.qa)}% · UAT ${Math.round(f.real.fases.uat)}%`}">${f.av.pct}%</td>
      <td ${td} style="text-align:center;color:var(--text-muted)">${f.plan===null?'–':Math.round(f.plan)+'%'}</td>
      <td ${td} style="white-space:nowrap">${esc(f.resp)}</td>
      <td ${td} style="text-align:center;white-space:nowrap">${f.vence?fmtVence(f.vence):'–'}</td>
      <td ${td} style="text-align:center;white-space:nowrap;color:${dv.c}">${dv.t}</td>
    </tr>`; }).join('');
  const hayFechas=filas.some(f=>f.vence);

  const porEstado={};
  filas.forEach(f=>{ porEstado[f.est.lbl]=(porEstado[f.est.lbl]||{n:0,ord:f.est.ord}); porEstado[f.est.lbl].n++; });
  // Frase del resumen según el estado (con plural cuando corresponde)
  // Frase del resumen con el estado de Jira (con plural cuando corresponde)
  const fraseEst=(l,n)=>{
    const pl=n===1?'':'s', t=ganttNorm(l);
    if(t==='pendiente'||t==='backlog') return `pendiente${pl}`;
    if(t.includes('blocked')||t.includes('bloque')) return `bloqueado${pl}`;
    return 'en '+esc(l);
  };
  const resumenEst=Object.entries(porEstado).sort((a,b)=>a[1].ord-b[1].ord)
    .map(([l,v])=>`${v.n} ${fraseEst(l,v.n)}`);
  const unir=a=>a.length<=1?a.join(''):a.slice(0,-1).join(', ')+' y '+a[a.length-1];

  const pr=avProyecto(filas,hoy,venceEpica);
  const MESES2=['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
  const fCorta=v=>{ const [y,m,dd]=v.split('-'); return `${dd}-${MESES2[+m-1]}`; };
  const pctTxt=v=>v===null||v===undefined?'–':`${Math.round(v*10)/10}`.replace('.',',')+'%';
  const kpiAv=(l,v,c,sub)=>`<div class="mt-kpi"><div class="mt-kpi-lbl">${l}</div>
    <div class="mt-kpi-val" style="color:${c||'var(--text-primary)'}">${v}</div>${sub?`<div class="mt-kpi-sub">${sub}</div>`:''}</div>`;
  // Desviación de plazo (enfoque PMO): línea base = Fecha de vencimiento ORIGINAL de la épica.
  // Término = Fecha de vencimiento real (o la vigente); si el proyecto sigue abierto y ya pasó, se mide hasta la fecha de corte.
  // Días hábiles = lunes a viernes. % = días de desviación ÷ días hábiles del plazo plan (Fecha de inicio → línea base).
  const habLV=(a,b)=>{ if(!a||!b||b<a) return 0; let n=0; for(let x=avD(a),f=avD(b); x<=f; x.setDate(x.getDate()+1)){ const w=x.getDay(); if(w!==0&&w!==6) n++; } return n; };
  const pz=(()=>{
    const base=d.epica?.venceBase||venceEpica; if(!base) return null;
    const real=d.epica?.venceReal||null, termino=real||venceEpica||base;
    const terminado=!!(pr && pr.real>=99.95);
    const fin=terminado?termino:(hoy>termino?hoy:termino);
    const inicio=d.epica?.inicio||null;
    const plan=inicio?habLV(inicio,base):0;
    const dias=fin>base?habLV(avSumar(base,1),fin):0;
    const pct=plan?dias/plan*100:(dias?100:0);
    const color=!dias?'#3fb950':pct<=5?'#3fb950':pct<=10?'#d29922':'#f85149';
    return {base,real,termino,terminado,fin,inicio,plan,dias,pct,color,pctTxt:(Math.round(pct*10)/10+'').replace('.',',')+'%'};
  })();
  // Línea de tiempo de la épica (se muestra en 2. Cronograma)
  const lineaTiempo=(()=>{
    if(!pz||!pz.inicio) return '';
    const totPlan=Math.max(1,pz.plan), tot=totPlan+pz.dias, wPlan=totPlan/tot*100, wDes=pz.dias/tot*100;
    const mk=(left,extra,html,col)=>`<div style="position:absolute;top:0;left:${left}%;${extra};font-size:11px;white-space:nowrap">${html}<i style="display:block;width:2px;height:44px;margin-top:2px;background:${col};${extra.includes('-100%')?'margin-left:auto':''}${extra.includes('-50%')?'margin-left:auto;margin-right:auto':''}"></i></div>`;
    return `<div style="background:var(--bg-elevated,#161b22);border:1px solid var(--border,#30363d);border-radius:12px;padding:14px 18px;margin-top:14px">
      <div style="font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--text-muted)">Línea de tiempo</div>
      <div style="position:relative;height:56px;margin:16px 10px 6px">
        <div style="position:absolute;top:22px;left:0;width:${wPlan}%;height:12px;border-radius:6px;background:#3fb950"></div>
        ${pz.dias?`<div style="position:absolute;top:22px;left:${wPlan}%;width:${wDes}%;height:12px;border-radius:0 6px 6px 0;background:#f85149"></div>`:''}
        ${mk(0,'',`<b>${fCorta(pz.inicio)}</b> Inicio`,'#8b949e')}
        ${pz.dias
          ? mk(wPlan,'transform:translateX(-50%);text-align:center',`<b>${fCorta(pz.base)}</b> Vencimiento (línea base)`,'#e6edf3')
            + mk(100,'transform:translateX(-100%);text-align:right',`<b style="color:#ff7b72">${fCorta(pz.fin)}</b> ${pz.terminado?'Término real':'Fecha de corte'}`,'#f85149')
          : mk(100,'transform:translateX(-100%);text-align:right',`<b>${fCorta(pz.base)}</b> Vencimiento (línea base)`,'#e6edf3')}
      </div>
      <div style="display:flex;gap:18px;font-size:11px;color:var(--text-muted);margin-top:6px">
        <span><span style="color:#3fb950">■</span> Plazo plan: ${pz.plan} días hábiles</span>
        ${pz.dias?`<span><span style="color:#f85149">■</span> Desviación: ${pz.dias} día${pz.dias===1?'':'s'} hábil${pz.dias===1?'':'es'}</span>`:''}
      </div></div>`;
  })();
  const bloqueProy = pr ? `<div class="mt-kpis" style="margin-bottom:12px">
      ${kpiAv('AVANCE PLAN',pctTxt(pr.plan),null,pr.sinPlan?`${pr.sinPlan} sin fechas, cuenta${pr.sinPlan===1?'':'n'} con 0%`:'a la fecha de corte')}
      ${kpiAv('AVANCE REAL',pctTxt(pr.real),null,`${pr.n} entregable${pr.n===1?'':'s'}`)}
      ${(()=>{
        if(!pz) return kpiAv('VENCIMIENTO (LÍNEA BASE)','–',null,'la épica no tiene fecha de vencimiento');
        return kpiAv('VENCIMIENTO (LÍNEA BASE)',fCorta(pz.base),null,'Fecha de vencimiento épica');
      })()}
      ${(()=>{
        if(!pz) return kpiAv('TÉRMINO REAL','–');
        if(pz.terminado) return kpiAv('TÉRMINO REAL',fCorta(pz.termino),null,pz.real?'Fecha venc. real · en producción':'proyecto terminado');
        let sub, color=null;
        if(hoy<pz.termino){ const n=avHabiles(avSumar(hoy,1),pz.termino); sub=`estimado · faltan ${n} día${n===1?'':'s'}`; }
        else if(hoy===pz.termino){ sub='estimado · vence hoy'; color='#F5B800'; }
        else { const n=avHabiles(avSumar(pz.termino,1),hoy); sub=`estimado · vencido hace ${n} día${n===1?'':'s'}`; color='#ef4444'; }
        return kpiAv('TÉRMINO ESTIMADO',fCorta(pz.termino),color,sub);
      })()}
      ${pz?kpiAv('DESVIACIÓN DE PLAZO',pz.dias?`+${pz.dias} día${pz.dias===1?'':'s'}`:'Al día',pz.color,
        pz.dias?`hábiles · +${pz.pctTxt} del plazo plan`:'dentro de la línea base'):''}
      ${kpiAv('ANÁLISIS',pctTxt(pr.fases.analisis))}
      ${kpiAv('DESARROLLO',pctTxt(pr.fases.desarrollo),null,`terminado en ${pr.devTerminado} de ${pr.n}`)}
      ${kpiAv('PRUEBAS QA',pctTxt(pr.fases.qa),null,`terminado en ${pr.qaTerminado} de ${pr.n}`)}
      ${kpiAv('PRUEBAS UAT',pctTxt(pr.fases.uat),null,`terminado en ${pr.uatTerminado} de ${pr.n}`)}
      ${kpiAv('EN PRODUCCIÓN',`${pr.enProduccion} de ${pr.n}`)}
    </div>` : '';
  const avisos=[];
  filas.forEach(f=>{
    f.real.avisos.forEach(a=>avisos.push(`<b>${esc(f.key)}</b>: ${esc(a)}`));
    if(!f.vent) avisos.push(f.real?.fase===5
      ? `<b>${esc(f.key)}</b>: Fecha de inicio y Fecha de vencimiento faltan o están invertidas; como ya está entregado, cuenta con 100% en el plan (conviene corregir las fechas en Jira)`
      : `<b>${esc(f.key)}</b>: sin fechas estimadas (Fecha de inicio y Fecha de vencimiento): cuenta con 0% en el plan`);
    else {
      if(f.vent.finEpica) avisos.push(`<b>${esc(f.key)}</b>: sin fecha de vencimiento, el plan usa el Término estimado de la épica`);
      if(f.vent.repartido && f.real.fase<5) avisos.push(`<b>${esc(f.key)}</b>: subtareas sin fechas, plan repartido entre inicio y fin según los pesos de cada fase`);
      else if(f.vent.estimado && f.real.fase<5) avisos.push(`<b>${esc(f.key)}</b>: sin Fecha fin plan QA, plan de QA/UAT estimado (20:15)`);
    }
    if(f.vent && avSubDev(f).some(st=>st.vence && st.vence>f.vent.fin))
      avisos.push(`<b>${esc(f.key)}</b>: hay subtareas que vencen después que la historia`);
  });
  const camposAv=d.camposAvance||{};
  const faltan=[['analisis','Entregables de análisis'],['qaTotal','Casos QA total'],['qaConformes','Casos QA conformes'],
    ['uatTotal','Casos UAT total'],['uatConformes','Casos UAT conformes'],['finQA','Fecha fin QA']]
    .filter(([k])=>!camposAv[k]).map(([,n])=>n);
  const calidad = (avisos.length||faltan.length) ? `<details class="inf-nota" style="margin-top:8px"><summary>Calidad de datos (${avisos.length+(faltan.length?1:0)})</summary>
      ${faltan.length?`<div>Campos no encontrados en Jira: ${faltan.map(esc).join(', ')}. Mientras no existan, las fases ya superadas se consideran completas.</div>`:''}
      ${avisos.map(a=>`<div>${a}</div>`).join('')}</details>` : '';

  const sec1 = filas.length ? `${bloqueProy}
    <div class="inf-tabla-wrap"><table class="inf-tabla inf-tabla-av inf-tabla-ent">
      <thead><tr><th>Clave</th><th>Entregable</th><th>Estado</th><th>Especificación</th><th style="text-align:center">% Real</th><th style="text-align:center">% Plan</th>
        <th>Responsable</th><th style="text-align:center">Vence</th><th style="text-align:center">Desviación</th></tr></thead>
      <tbody>${filasHtml}</tbody></table></div>
    <p class="inf-nota">% Real = 15% Análisis (Doc Funcional 40%, matriz de casos 30%, planificación del análisis 30%: responsable, fecha inicio y fecha fin plan) + 45% Desarrollo (subtareas cerradas ÷ total) + 20% Pruebas QA + 15% Pruebas UAT (casos conformes ÷ total; 100% con Conformidad = Sí) + 5% pase a Producción. % Plan: lo que debería estar hecho a la fecha de corte según las fechas de la historia y sus subtareas (días sin domingos). El avance del proyecto es el promedio de sus entregables; desvío (Real − Plan): de 0% a −5% en control (verde), de −5% a −10% alerta (ámbar), menor a −10% crítico (rojo); positivo = adelantado. ${hayFechas?'Desviación: días entre la fecha de vencimiento del entregable en Jira y la fecha de corte (negativo = vencido).':'Los entregables no tienen fecha de vencimiento registrada en Jira, por lo que no se calcula desviación.'}</p>${calidad}
    <p class="inf-p">${filas.length===1?'El único entregable está':`De los ${filas.length} entregables,`} ${filas.length===1?resumenEst[0].replace(/^1 /,''):unir(resumenEst)}.</p>`
    : `<div class="mt-empty" style="padding:24px 0">El proyecto no tiene historias marcadas como Entregable.</div>
       ${sinTiene?`<p class="inf-p">Hay ${sinAb.length} bug${sinAb.length===1?'':'s'} abierto${sinAb.length===1?'':'s'} sin entregable asignado.</p>`:''}`;

  // ── 3. Observaciones de pruebas (bugs) ──────────────────
  // La dona muestra los bugs abiertos; si no hay abiertos, muestra los registrados
  const bugsDona=totalAb?bugs.filter(infBugAbierto):bugs;
  const totalDona=bugsDona.length;
  const porEnt={};
  bugsDona.forEach(b=>{ const k=b.entregable||INF_SIN_KEY; porEnt[k]=(porEnt[k]||0)+1; });
  const nombreEnt=k=>k===INF_SIN_KEY?'Sin entregable asignado':((d.entregables||[]).find(e=>e.key===k)?.summary||k);
  let porciones=Object.entries(porEnt).map(([k,v])=>({k,lbl:nombreEnt(k),v})).sort((a,b)=>b.v-a.v||a.lbl.localeCompare(b.lbl,'es'));
  if(porciones.length>INF_MAX_DONA){
    const resto=porciones.slice(INF_MAX_DONA-1);
    porciones=porciones.slice(0,INF_MAX_DONA-1)
      .concat([{k:'_otros',lbl:`Otros (${resto.length} entregables)`,v:resto.reduce((a,x)=>a+x.v,0)}]);
  }
  porciones.forEach((p,i)=>{ p.c=p.k==='_otros'?INF_COLOR_OTROS:INF_COLORES[i%INF_COLORES.length]; });

  const cerr=bugs.length-totalAb;
  // Prioridades: de los abiertos; si no hay abiertos, de los registrados (cerrados)
  const prioCnt={alta:0,media:0,baja:0,sin:0};
  bugsDona.forEach(b=>{
    const p=(b.prioridad||'').toLowerCase();
    if(p==='highest'||p==='high') prioCnt.alta++; else if(p==='medium') prioCnt.media++;
    else if(p==='low'||p==='lowest') prioCnt.baja++; else prioCnt.sin++;
  });
  const estCnt={};
  bugs.filter(infBugAbierto).forEach(b=>{
    // Los bugs sin iniciar (categoría "Por hacer") se agrupan como pendientes de atención
    const est=b.estadoCat==='new'?'__pend':(b.estado||'Sin estado');
    estCnt[est]=(estCnt[est]||0)+1;
  });
  const prioTxt=[prioCnt.alta&&`${prioCnt.alta} de prioridad alta`,prioCnt.media&&`${prioCnt.media} ${prioCnt.alta?'':'de prioridad '}media`,
                 prioCnt.baja&&`${prioCnt.baja} ${prioCnt.alta||prioCnt.media?'':'de prioridad '}baja`,prioCnt.sin&&`${prioCnt.sin} sin prioridad`].filter(Boolean);
  // Orden del texto: en revisión, observados, en curso, otros estados y pendientes al final
  const ordEst=e=>{ const t=e.toLowerCase();
    return e==='__pend'?9:t.includes('revisi')?1:t.startsWith('observ')?2:t==='en curso'?3:5; };
  const estTxt=Object.entries(estCnt).sort((a,b)=>ordEst(a[0])-ordEst(b[0])||b[1]-a[1]).map(([e,n])=>{
    const pl=n!==1, t=e.toLowerCase();
    let frase;
    if(e==='__pend') frase=`pendiente${pl?'s':''} de atención`;
    else if(t.includes('revisi')) frase=`se encuentra${pl?'n':''} en revisión`;
    else if(t.startsWith('observ')) frase=`observado${pl?'s':''}`;
    else frase=t.startsWith('en ')?esc(t):'en '+esc(t);
    return `<b>${n} ${frase}</b>`;
  });

  const sec2 = bugs.length ? `
    ${infDona(porciones,totalDona,totalAb?'bugs abiertos':`bug${totalDona===1?'':'s'} registrado${totalDona===1?'':'s'}`)}
    ${totalAb?'':'<p class="inf-nota" style="margin-top:4px">No hay bugs abiertos: el gráfico muestra los bugs registrados (todos cerrados) por entregable.</p>'}
    <p class="inf-p">Se tienen <b>${bugs.length} bug${bugs.length===1?'':'s'} registrado${bugs.length===1?'':'s'}</b>, de los cuales
      <b>${cerr} ${cerr===1?'está cerrado':'están cerrados'}</b>${!totalAb&&prioTxt.length?' ('+unir(prioTxt)+')':''} y <b>${totalAb} abierto${totalAb===1?'':'s'}</b>${totalAb&&prioTxt.length?': '+unir(prioTxt):''}.
      ${estTxt.length?`De los abiertos, ${unir(estTxt)}.`:'No hay bugs pendientes de atención.'}</p>`
    : '<div class="mt-empty" style="padding:18px 0">El proyecto no tiene bugs registrados.</div>';

  // ── 4. Horas invertidas ──────────────────────────────────
  const cuenta=a=>{ const r=resolveNombreDesdeJira(a); return !(r && INF_AREAS_SIN_HORAS.includes(r.area)); };
  const nomAutor=a=>resolveNombreDesdeJira(a)?.nombre||a;
  const horas=(d.horas||[]).filter(h=>cuenta(h.autor)).map(h=>({...h,autor:nomAutor(h.autor)}));
  const porAutor={};
  horas.forEach(h=>{ porAutor[h.autor]=(porAutor[h.autor]||0)+h.seg; });
  const autores=Object.entries(porAutor).sort((a,b)=>b[1]-a[1]).map(([a])=>a);
  const colAutor={}; autores.forEach((a,i)=>{ colAutor[a]=INF_COLORES[(i+1)%INF_COLORES.length]; });
  const totalSeg=Object.values(porAutor).reduce((a,b)=>a+b,0);

  const filasH=filas.map(f=>({k:f.key,lbl:f.summary}));
  if(horas.some(h=>!h.entregable)) filasH.push({k:null,lbl:'Sin entregable asignado'});
  filasH.forEach(r=>{
    r.porAutor={};
    horas.filter(h=>(h.entregable||null)===r.k).forEach(h=>{ r.porAutor[h.autor]=(r.porAutor[h.autor]||0)+h.seg; });
    r.seg=Object.values(r.porAutor).reduce((a,b)=>a+b,0);
  });
  filasH.sort((a,b)=>b.seg-a.seg);
  const maxSeg=Math.max(1,...filasH.map(r=>r.seg));
  const ANCHO=320;
  // Costo en USD = horas registradas × costo/hora del colaborador (planilla) ÷ tipo de cambio
  const costoEnt=r=>Object.entries(r.porAutor).reduce((a,[au,sg])=>a+(costoUSD(au,sg)||0),0);
  const costoAutor={}; autores.forEach(a=>{ costoAutor[a]=costoUSD(a,porAutor[a]); });
  const costoTotal=autores.reduce((a,x)=>a+(costoAutor[x]||0),0);
  const sinTarifa=autores.filter(a=>costoAutor[a]===null);
  // ── Plantilla: Desarrollo a la fecha + Costo estimado mensual al pasar a producción ──
  const usd=v=>'US$ '+(v||0).toLocaleString('es-PE',{minimumFractionDigits:2,maximumFractionDigits:2});
  const usd0=v=>'US$ '+Math.round(v||0).toLocaleString('es-PE');
  const horasTxt=seg=>{ const h=seg/3600; return (Number.isInteger(h)?h:h.toFixed(1).replace('.',','))+' h'; };
  const maxAut=Math.max(1,...autores.map(a=>porAutor[a]));
  const caja='background:var(--bg-elevated,#161b22);border:1px solid var(--border,#30363d);border-radius:12px;padding:18px 20px';
  const lbl='font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--text-muted)';
  const barrasAut=autores.map(a=>`
      <div style="margin-top:10px">
        <div style="display:flex;justify-content:space-between;gap:10px;font-size:13px"><span>${esc(a)}</span>
          <span style="color:var(--text-muted);white-space:nowrap">${horasTxt(porAutor[a])} · <b style="color:var(--text-primary)">${costoAutor[a]===null?'sin tarifa':usd0(costoAutor[a])}</b></span></div>
        <div style="height:8px;background:var(--bg,#0d1117);border-radius:4px;margin-top:5px"><div style="width:${Math.max(2,porAutor[a]/maxAut*100).toFixed(1)}%;height:8px;background:${colAutor[a]};border-radius:4px"></div></div>
      </div>`).join('');
  // Desviación de costo: horas registradas (worklogs) después de la Fecha de vencimiento original del entregable
  const segFueraEnt={}, segFueraAut={}, lbEnt={};
  horas.forEach(h=>{ const k=h.entregable||null;
    segFueraEnt[k]=segFueraEnt[k]||{}; segFueraEnt[k][h.autor]=(segFueraEnt[k][h.autor]||0)+(h.segFuera||0);
    segFueraAut[h.autor]=(segFueraAut[h.autor]||0)+(h.segFuera||0); if(h.lineaBase && !lbEnt[k]) lbEnt[k]=h.lineaBase; });
  const costoDe=obj=>Object.entries(obj||{}).reduce((a,[au,sg])=>a+(costoUSD(au,sg)||0),0);
  const costoFuera=costoDe(segFueraAut), costoPlazo=costoTotal-costoFuera;
  const segFueraTot=Object.values(segFueraAut).reduce((a,b)=>a+b,0);
  const pctDe=(fu,pl)=>pl>0?fu/pl*100:(fu>0?100:0);
  const pctDesv=pctDe(costoFuera,costoPlazo);
  const semC=p=>p<=5?['#3fb950','En control']:p<=10?['#d29922','Alerta']:['#f85149','Crítico'];
  const fmtPct=p=>p?('+'+p.toFixed(1).replace('.',',')+'%'):'0%';
  const fmtFecha=f=>{ if(!f) return '—'; const [y,m,dd]=f.split('-'); return `${+dd}-${['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'][+m-1]}`; };
  const [semCol,semTxt]=semC(pctDesv);
  const kpi=(l,v,sub,col,bd,bg)=>`<div style="flex:1;min-width:180px;background:${bg||'var(--bg-elevated,#161b22)'};border:1px solid ${bd||'var(--border,#30363d)'};border-radius:12px;padding:14px 16px">
      <div style="${lbl}">${l}</div><div style="font-size:24px;font-weight:700;color:${col};margin-top:4px">${v}</div>
      <div style="font-size:12px;color:var(--text-muted);margin-top:2px">${sub}</div></div>`;
  const filasD=filasH.filter(r=>r.seg>0).map(r=>{
    const tot=costoEnt(r), fu=costoDe(segFueraEnt[r.k]), pl=tot-fu, p=pctDe(fu,pl), sf=Object.values(segFueraEnt[r.k]||{}).reduce((a,b)=>a+b,0);
    const resp=Object.keys(r.porAutor).sort((a,b)=>r.porAutor[b]-r.porAutor[a]).map(esc).join(', ');
    return `<tr>
      <td class="inf-td" style="color:#58a6ff;white-space:nowrap">${r.k?esc(r.k):'—'}</td>
      <td class="inf-td">${esc(r.lbl)}<div style="font-size:11px;color:var(--text-muted)">${resp}</div></td>
      <td class="inf-td" style="text-align:center;white-space:nowrap">${fmtFecha(lbEnt[r.k])}</td>
      <td class="inf-td" style="text-align:right;white-space:nowrap;color:#3fb950">${usd0(pl)} <span style="color:var(--text-muted)">· ${horasTxt(r.seg-sf)}</span></td>
      <td class="inf-td" style="text-align:right;white-space:nowrap;color:${fu?'#ff7b72':'var(--text-muted)'}">${fu?`+${usd0(fu)} <span style="color:var(--text-muted)">· ${horasTxt(sf)}</span>`:'—'}</td>
      <td class="inf-td" style="text-align:right;white-space:nowrap"><b>${usd0(tot)}</b></td>
      <td class="inf-td" style="text-align:right;white-space:nowrap;color:${semC(p)[0]};font-weight:700">${fmtPct(p)}</td>
      <td class="inf-td" style="width:160px"><div style="height:8px;border-radius:4px;background:var(--bg,#0d1117);display:flex;overflow:hidden">
        <div style="width:${tot?pl/tot*100:0}%;background:#3fb950"></div><div style="width:${tot?fu/tot*100:0}%;background:#f85149"></div></div></td>
    </tr>`; }).join('');
  const bloqueDev=`
    <div style="${caja};display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding:12px 16px">
      <span style="background:${semCol};color:#0d1117;font-weight:700;font-size:11px;padding:4px 10px;border-radius:10px;letter-spacing:.04em">${semTxt.toUpperCase()}</span>
      <span style="font-size:14px">Costo del proyecto <b>${usd0(costoTotal)}</b> · desviación de costo <b style="color:#ff7b72">+${usd0(costoFuera)} (${fmtPct(pctDesv)})</b> por horas registradas después del vencimiento</span>
    </div>
    <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:12px">
      ${kpi('Costo total registrado',usd0(costoTotal),`${infFmtH(totalSeg)} registradas en Jira${sinTarifa.length?` · ${infFmtH(sinTarifa.reduce((a,x)=>a+porAutor[x],0))} sin costo/hora`:''}`,'var(--text-primary)')}
      ${kpi('En plazo (línea base)',usd0(costoPlazo),'horas hasta la fecha de vencimiento','#3fb950')}
      ${kpi('Desviación de costo','+'+usd0(costoFuera),`${infFmtH(segFueraTot)} después del vencimiento · ${fmtPct(pctDesv)}`,'#ff7b72','#f85149','rgba(248,81,73,.08)')}
    </div>
    <div class="inf-tabla-wrap" style="margin-top:14px"><table class="inf-tabla">
      <thead><tr><th>Clave</th><th>Entregable</th><th style="text-align:center">Vence (línea base)</th><th style="text-align:right">En plazo</th>
        <th style="text-align:right">Fuera de plazo</th><th style="text-align:right">Costo total</th><th style="text-align:right">Desv.</th><th>Composición</th></tr></thead>
      <tbody>${filasD}</tbody></table></div>
    <div style="display:flex;gap:16px;flex-wrap:wrap;font-size:11px;color:var(--text-muted);margin-top:8px">
      <span><span style="color:#3fb950">■</span> En plazo</span><span><span style="color:#f85149">■</span> Desviación de costo</span><span>Semáforo: ≤5% en control · 5–10% alerta · &gt;10% crítico</span></div>
    <div style="font-size:11px;color:var(--text-muted);margin-top:6px">Fuente: horas registradas en Jira (fecha de cada registro) × costo/hora de planilla. Línea base = Fecha de vencimiento de cada entregable (plan original). Desv. % = costo fuera de plazo ÷ costo en plazo.</div>`;
  const opCfg=INF_COSTO_OPERACION[(d.epica.codigo||'').trim().toUpperCase()]||null;
  const op=opCfg?opCfg.items:null;
  const opTotal=op?op.reduce((a,x)=>a+(x.v||0),0):0;
  const opPend=op?op.filter(x=>x.v===null).length:0;
  const filaOp=x=>`<details data-exp="1" style="border-bottom:1px solid var(--border,#30363d)">
      <summary style="list-style:none;cursor:pointer;display:flex;justify-content:space-between;padding:11px 12px;font-size:14px">
        <span><span data-flecha="1" style="color:#58a6ff;display:inline-block;width:16px">▸</span>${esc(x.c)}</span>${x.v===null?'<span style="color:#d29922">Pendiente de confirmar</span>':`<span>${usd(x.v)}</span>`}</summary>
      <div style="padding:2px 12px 12px 28px;font-size:13px;line-height:1.6;color:var(--text-secondary,#c9d1d9)">${x.d}</div>
    </details>`;
  const bloqueOp=op?`<div style="margin-top:22px">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><span style="font-size:15px;font-weight:700">Costo estimado mensual al pasar a producción</span>
        <span style="background:#d29922;color:#0d1117;font-weight:700;font-size:11px;padding:3px 9px;border-radius:10px;letter-spacing:.06em">ESTIMADO</span></div>
      <div style="font-size:12px;color:var(--text-muted);margin:6px 0 10px">${opCfg.nota} Anual: <b style="color:var(--text-primary)">${usd0(opTotal*12)}</b>${opPend?' + pendientes':''}.</div>
      <div style="border:1px solid var(--border,#30363d);border-radius:8px;overflow:hidden">
        <div style="display:flex;justify-content:space-between;background:#1f3864;color:#fff;padding:9px 12px;font-size:11px;font-weight:700;letter-spacing:.05em;text-transform:uppercase"><span>Concepto</span><span>Costo estimado / mes</span></div>
        ${op.map(filaOp).join('')}
        <div style="display:flex;justify-content:space-between;padding:11px 12px;font-size:15px;font-weight:700;color:#F5B800;background:var(--bg-elevated,#161b22)"><span>Total estimado / mes</span><span>${usd(opTotal)}${opPend?' <span style="font-size:11px;font-weight:400;color:#d29922">+ pendientes</span>':''}</span></div>
      </div>
    </div>`:'';

  const sec3 = totalSeg ? `${bloqueDev}${bloqueOp}` : (op?`<div class="mt-empty" style="padding:18px 0">El proyecto no tiene horas registradas.</div>${bloqueOp}`:'<div class="mt-empty" style="padding:18px 0">El proyecto no tiene horas registradas.</div>');

  return `
    <div class="inf-cab">
      <div class="inf-cab-t">${esc(d.epica.codigo?d.epica.codigo+' · ':'')}${esc(d.epica.summary)}</div>
      <div class="inf-cab-s">INFORME DE ESTADO · <a class="jlink" href="${JIRA_BASE}${d.epica.key}" target="_blank">${esc(d.epica.key)}</a> · ${esc(d.epica.estado)} · Corte ${fmtD(hoy)}</div>
    </div>
    <div class="mt-card"><div class="inf-sec">1. Avance</div>${sec1}</div>
    <div class="mt-card"><div class="inf-sec">2. Cronograma</div>${infCronogramaHtml(filas, hoy, { vence:venceEpica })}${lineaTiempo}</div>
    <div class="mt-card"><div class="inf-sec">3. Costos</div>${sec3}</div>
    <div class="mt-card"><div class="inf-sec">4. Estado de proyecto</div>${
      infProximosHtml(d.epica.estadoProyecto)||`<div class="mt-empty" style="padding:18px 0">El proyecto no tiene estado de proyecto registrado en Jira.</div>`}</div>
    ${d.campoEntregable?'':'<p class="inf-nota">No se encontró el campo "Entregable" en Jira.</p>'}`;
}

// ── 2. Cronograma: una fila por entregable con la barra de cada fase ──
// Barra clara = plan (Fecha inicio → Fecha fin plan de la fase en Jira), relleno = avance
// real de la fase (mismo cálculo del % Real), borde rojo = fase con fin plan anterior al
// corte y sin terminar, línea roja = fecha de corte.
const INF_FASES_CRONO=[
  ['analisis','Análisis','#38BDF8'],['desarrollo','Desarrollo','#EF8A27'],
  ['qa','Pruebas QA','#C5E89A'],['uat','Pruebas UAT','#4ADE80'],['produccion','Producción','#3B82F6']];
function infCronogramaHtml(filas, hoy, proy={}){
  const DIA=86400000, MESES=['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
  const MESES_L=['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
  const ABR={analisis:'Análisis',desarrollo:'Desarrollo',qa:'QA',uat:'UAT',produccion:'Prod.'};
  const ms=v=>new Date(v+'T00:00:00').getTime();
  const fmt=t=>{const d=new Date(t);return `${d.getDate()} ${MESES[d.getMonth()]}`;};
  const corte=ms(hoy), ROJO='#f85149', HOY_C='#F5B800', AZUL='#58a6ff', GRIS='#8b949e', PROD=INF_FASES_CRONO[4][2];

  // ── Datos: barras por fase (Fecha inicio → Fecha fin plan en Jira) y pase a producción ──
  const datos=filas.map(f=>{
    const ff=f.fechasFases||{}, fase=f.real?.fase||0;
    // Producción no es un tramo: es el pase, un hito en una fecha. Se dibuja aparte.
    const barras=INF_FASES_CRONO.filter(([k])=>k!=='produccion').map(([k,lbl,col])=>{
      let [a,b]=ff[k]||[];
      if(!a&&!b) return null;
      const ia=a||b, ib=b||a; a=ms(ia); b=ms(ib);
      const inv=b<a; if(inv) a=b;   // fechas invertidas en Jira: solo el día del fin plan
      const real=Math.round(f.real?.fases?.[k]||0);
      // ✓ de fase terminada según su fecha de fin: con Fecha fin real registrada, cuando esa fecha
      // ya llegó; sin ella, cuando la fase está completa y su Fecha fin plan ya llegó
      const fr=(f.finRealFases||{})[k];
      const hecha=fr ? ms(fr)<=corte : (real>=100 && b<=corte);
      return {k,lbl,col,a,b:b+DIA,fa:a,fb:b+DIA,real,inv,hecha,venc:!inv && (b+DIA)<=corte && real<100 && !fr};
    }).filter(Boolean);
    // Fases que se cruzan: en el dibujo se colocan una tras otra (el detalle conserva las fechas de Jira).
    // Si empiezan el mismo día, la más corta va primero y la otra empieza donde esta termina.
    const ord=[...barras].sort((p,q)=>p.a-q.a || (p.b-p.a)-(q.b-q.a));
    ord.forEach((bb,ix)=>{ const sig=ord[ix+1]; if(!sig || sig.a>=bb.b) return;
      if(sig.a>bb.a) bb.b=sig.a; else if(sig.b>bb.b) sig.a=bb.b; });
    // El rombo de Producción solo se dibuja con fechas de producción registradas en Jira:
    // entregado → Fecha fin real producción (o, si falta, Fecha fin plan producción);
    // no entregado → Fecha fin plan producción. Sin esas fechas no hay rombo (no se usa el vencimiento).
    let entrega=null, pasePlan=null;
    const entregado=fase===5;
    if(entregado){ const fe=f.finRealProduccion || (ff.produccion||[])[1] || null; if(fe) entrega=ms(fe); }
    else if((ff.produccion||[])[1]) pasePlan=ms(ff.produccion[1]);
    const paseVencido=!!pasePlan && pasePlan<corte;
    return {f,barras,entrega,entregado,pasePlan,fase,atraso:barras.some(b=>b.venc)||paseVencido};
  });
  const todas=datos.flatMap(x=>x.barras.map(b=>({a:b.a,b:b.b})).concat(x.entrega?[{a:x.entrega,b:x.entrega+DIA}]:[],x.pasePlan?[{a:x.pasePlan,b:x.pasePlan+DIA}]:[]));
  if(!todas.length) return '<div class="mt-empty" style="padding:18px 0">Ningún entregable tiene fechas por fase registradas en Jira.</div>';
  const pFin=proy.vence?ms(proy.vence):null;
  // Proyecto con todos sus entregables en producción: sin línea "Hoy" y la escala termina en lo entregado
  const verHoy=!datos.every(d=>d.entregado);
  const D0=Math.min(...(verHoy?[corte]:[]),...todas.map(b=>b.a))-3*DIA;
  const D1=Math.max(...(verHoy?[corte+DIA]:[]),...todas.map(b=>b.b),...(pFin?[pFin+DIA]:[]))+4*DIA;
  // Escala solo de días hábiles: sábados y domingos no ocupan espacio en el gráfico.
  // Cada fecha se ubica según los días de lunes a viernes que hay entre el inicio de la escala y ella;
  // una fecha en fin de semana cae en el borde del lunes siguiente.
  const habilAntes={}; let nH=0;
  for(let t=D0; t<=D1+DIA; t+=DIA){ habilAntes[t]=nH; const w=new Date(t).getDay(); if(w!==0&&w!==6) nH++; }
  const NH=Math.max(1,habilAntes[D1]);
  const posH=t=>{ if(t<=D0) return 0; if(t>=D1) return NH; const d=new Date(t); d.setHours(0,0,0,0); return habilAntes[d.getTime()] ?? NH; };
  const x=t=>+(posH(t)/NH*100).toFixed(3);
  const dias=NH, paso=dias<=40?5:dias<=100?10:20;

  // ── Mensaje ejecutivo ──
  const n=datos.length, nEnt=datos.filter(d=>d.entregado).length, nAtr=datos.filter(d=>!d.entregado&&d.atraso).length;
  const conFechas=d=>d.barras.length||d.pasePlan;
  const nCurso=datos.filter(d=>!d.entregado&&!d.atraso&&conFechas(d)&&d.fase>=1).length;
  const nIni=datos.filter(d=>!d.entregado&&!d.atraso&&conFechas(d)&&d.fase<1).length;
  const nSin=datos.filter(d=>!d.entregado&&!conFechas(d)).length;
  const pill=(t,c)=>`<span style="display:inline-flex;align-items:center;gap:6px;padding:4px 11px;border:1px solid ${c}66;border-radius:14px;font-size:11.5px;color:${c};white-space:nowrap"><span style="width:7px;height:7px;border-radius:50%;background:${c}"></span>${t}</span>`;
  const ultimo=nEnt?Math.max(...datos.filter(d=>d.entrega).map(d=>d.entrega)):null;
  const resta=pFin?Math.round((pFin-corte)/DIA):null;
  const titular = nEnt===n ? `Los ${n} entregables están en producción${ultimo?`; el último pase fue el ${fmt(ultimo)}`:''}.`
    : nAtr ? ''   // con atraso no se muestra frase: lo indican las etiquetas de la derecha
    : `El proyecto avanza según el plan: ${nEnt?`${nEnt} entregado${nEnt===1?'':'s'}, `:''}${nCurso} en curso y ${nIni} por iniciar.`;
  const cabecera=`<div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px;margin-bottom:16px">
      <div style="flex:1;min-width:260px;font-size:14px;font-weight:600;line-height:1.4">${titular}</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        ${nEnt?pill(`${nEnt} entregado${nEnt===1?'':'s'}`,PROD):''}${nCurso?pill(`${nCurso} en curso`,'#EF8A27'):''}${nIni?pill(`${nIni} por iniciar`,GRIS):''}${nAtr?pill(`${nAtr} con atraso`,ROJO):''}${nSin?pill(`${nSin} sin fechas`,'#6e7681'):''}
        ${pFin?pill(nEnt===n?`Término ${fmt(pFin)} · cumplido`:resta>=0?`Término ${fmt(pFin)} · faltan ${resta} d`:`Término ${fmt(pFin)} · vencido ${-resta} d`, nEnt===n?'#3fb950':resta<0?ROJO:AZUL):''}
      </div></div>`;

  // ── Escala: meses, semanas, hoy y término ──
  let meses='', semanas='', guias='';
  for(let m=new Date(new Date(D0).getFullYear(),new Date(D0).getMonth(),1).getTime(); m<D1; ){
    const d=new Date(m), sig=new Date(d.getFullYear(),d.getMonth()+1,1).getTime(), a=Math.max(m,D0), b=Math.min(sig,D1);
    if(b>a) meses+=`<div style="position:absolute;left:${x(a)}%;width:${x(b)-x(a)}%;top:0;height:20px;border-left:1px solid var(--border);box-sizing:border-box;padding-left:8px;font-size:10.5px;font-weight:700;letter-spacing:.08em;line-height:20px;white-space:nowrap;overflow:hidden;color:var(--text-muted);text-transform:uppercase">${MESES_L[d.getMonth()]} ${d.getFullYear()}</div>`;
    m=sig;
  }
  // Días del calendario: solo de lunes a viernes, un número por día (cada 2 días en proyectos
  // largos, uno por semana en los muy largos); línea guía al inicio de cada semana (lunes)
  const pasoDia=dias<=55?1:dias<=110?2:5;
  const anchoDia=100/NH;
  let ix=0;
  for(let t=D0; t<D1; t+=DIA){
    const d=new Date(t), w=d.getDay(), finDe=w===0||w===6, esHoy=verHoy&&t===corte;
    if(finDe) continue;
    ix++;
    if(w===1) guias+=`<div style="position:absolute;left:${x(t)}%;top:0;bottom:0;border-left:1px dotted var(--border)"></div>`;
    if((ix-1)%pasoDia===0 || esHoy)
      semanas+=`<div style="position:absolute;left:${x(t)}%;width:${anchoDia*Math.max(pasoDia===7?1:pasoDia,1)}%;top:24px;text-align:center;font-size:${dias<=40?10.5:9.5}px;line-height:16px;${esHoy?`color:#0d1117;font-weight:700;background:${HOY_C};border-radius:8px;`:`color:${finDe?'#6e7681':'var(--text-muted)'};`}white-space:nowrap">${d.getDate()}</div>`;
  }
  const marcaHoy=!verHoy?'':`<div style="position:absolute;left:${x(corte)+anchoDia/2}%;top:44px;transform:translateX(-50%);white-space:nowrap;font-size:10.5px;font-weight:700;color:${HOY_C};border:1px solid ${HOY_C};border-radius:10px;padding:0 8px;background:var(--bg-card,#161b22)">Hoy ${fmt(corte)}</div>`;
  const marcaFin=pFin?`<div style="position:absolute;left:${x(pFin+DIA)}%;top:44px;transform:translateX(-50%);white-space:nowrap;font-size:10.5px;font-weight:700;color:${AZUL};border:1px dashed ${AZUL};border-radius:10px;padding:0 8px;background:var(--bg-card,#161b22)">⚑ Término ${fmt(pFin)}</div>`:'';
  const fondo=`${guias}${verHoy?`<div style="position:absolute;left:${x(corte)+anchoDia/2}%;top:0;bottom:0;width:1.5px;margin-left:-.75px;background:${HOY_C}"></div>`:''}${pFin?`<div style="position:absolute;left:${x(pFin+DIA)}%;top:0;bottom:0;border-left:1.5px dashed ${AZUL};opacity:.8"></div>`:''}`;

  // ── Barras: solo contorno, con el nombre de la fase cuando cabe ──
  const seg=b=>{
    const w=Math.max(x(b.b)-x(b.a),0.8);
    const borde=b.inv?`1.5px dashed ${ROJO}`:b.venc?`1.5px solid ${ROJO}`:`1.5px solid ${b.col}`;
    const tip=`${b.lbl}${b.inv?' · fechas invertidas en Jira':''} · ${fmt(b.fa)} → ${fmt(b.fb-DIA)} · avance ${b.real}%`;
    // Sigla de la fase dentro de la figura (AN, DEV, QA, UAT); banderita del color de la fase en la esquina si está terminada (el mismo símbolo ⚑ del rótulo Término; al ser texto, también sale en la imagen copiada).
    // Si el periodo es muy corto, la figura se ensancha lo justo para que quepa, centrada en sus fechas.
    const hecha=b.hecha, color=b.venc||b.inv?ROJO:b.col;
    const SIGLA={analisis:'AN',desarrollo:'DEV',qa:'QA',uat:'UAT'};
    const centro=x(b.a)+w/2;
    return `<div title="${tip}" style="position:absolute;top:50%;height:20px;margin-top:-10px;left:${centro}%;transform:translateX(-50%);width:calc(${w}% - 3px);min-width:max-content;padding:0 5px;border-radius:10px;border:${borde};box-sizing:border-box;display:flex;align-items:center;justify-content:center;font-size:9.5px;font-weight:700;letter-spacing:.02em;color:${color};white-space:nowrap;background:var(--bg-card,#161b22)">${SIGLA[b.k]}${hecha?`<span style="position:absolute;top:-17px;right:-7px;font-size:16px;line-height:17px;font-weight:400;color:${color}">⚑</span>`:''}</div>`;
  };
  const riel=bs=>{ if(bs.length<2) return ''; const a=Math.min(...bs.map(b=>b.a)), b=Math.max(...bs.map(b=>b.b));
    return `<div style="position:absolute;top:50%;left:${x(a)}%;width:${x(b)-x(a)}%;border-top:1px dashed var(--border)"></div>`; };
  // Producción: rombo de contorno en la fecha del pase. Realizado = línea continua;
  // planificado (aún no entregado) = línea punteada, roja si la fecha ya pasó
  const hito=t=>`<div title="Producción · pase realizado: ${fmt(t)}" style="position:absolute;top:50%;left:${x(t)+(x(t+DIA)-x(t))/2}%;width:12px;height:12px;margin:-7px 0 0 -7px;border:2px solid ${PROD};background:var(--bg-card,#161b22);transform:rotate(45deg)"></div>`;
  const hitoPlan=(t,venc)=>`<div title="Producción · pase planificado: ${fmt(t)}${venc?' (vencido)':''}" style="position:absolute;top:50%;left:${x(t)+(x(t+DIA)-x(t))/2}%;width:12px;height:12px;margin:-7px 0 0 -7px;border:2px dashed ${venc?ROJO:PROD};background:var(--bg-card,#161b22);transform:rotate(45deg)"></div>`;

  // Estado: el mismo de la tabla de la sección 1, tomado del estado de la historia en Jira
  const estado=d=>{
    const est=d.f.est||infEstadoJira(d.f);
    return `<span style="color:${est.c}">● ${esc(est.lbl)}</span>`;
  };
  const COLS='minmax(180px,250px) minmax(0,1fr) 170px';
  const filasHtml=datos.map((d,ix)=>{
    const barras=[...d.barras].sort((p,q)=>(q.b-q.a)-(p.b-p.a)).map(seg).join('');
    const vacio=(!d.barras.length&&!d.entrega&&!d.pasePlan)?`<div style="position:absolute;left:10px;top:50%;margin-top:-8px;font-size:11px;color:#6e7681;font-style:italic">Sin fechas estimadas</div>`:'';
    return `<div style="display:grid;grid-template-columns:${COLS};align-items:center;border-top:1px solid var(--border);min-height:46px">
      <div style="display:flex;align-items:center;gap:10px;padding:6px 12px 6px 0;min-width:0">
        <span style="flex:none;font-size:11px;font-weight:700;color:var(--text-muted);width:18px;text-align:right">${String(ix+1).padStart(2,'0')}</span>
        <span style="font-size:12.5px;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden" title="${esc(d.f.summary)}">${esc(d.f.summary)}</span></div>
      <div style="position:relative;height:46px">${fondo}${barras}${d.entrega?hito(d.entrega):''}${d.pasePlan?hitoPlan(d.pasePlan,d.pasePlan<corte):''}${vacio}</div>
      <div style="padding-left:16px;font-size:11.5px;font-weight:600;white-space:nowrap">${estado(d)}</div></div>`;
  }).join('');

  const chip=(sw,lbl)=>`<span style="display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--text-muted)">${sw}${lbl}</span>`;
  const leyenda=INF_FASES_CRONO.filter(([k])=>k!=='produccion').map(([,lbl,col])=>chip(`<span style="width:18px;height:10px;border-radius:5px;border:1.5px solid ${col};box-sizing:border-box"></span>`,lbl)).join('')
    +chip(`<span style="width:9px;height:9px;border:2px solid ${PROD};transform:rotate(45deg);box-sizing:border-box"></span>`,'Producción');

  return `<div style="font-size:12px;color:var(--text-primary)">
    ${cabecera}
    <div style="display:grid;grid-template-columns:${COLS};min-height:44px">
      <div style="align-self:end;padding-bottom:6px;font-size:10.5px;font-weight:700;letter-spacing:.08em;color:var(--text-muted);text-transform:uppercase">Entregable</div>
      <div style="position:relative;height:${(verHoy||pFin)?64:44}px">${meses}${semanas}${marcaHoy}${marcaFin}</div>
      <div style="align-self:end;padding:0 0 6px 16px;font-size:10.5px;font-weight:700;letter-spacing:.08em;color:var(--text-muted);text-transform:uppercase">Estado</div>
    </div>
    ${filasHtml}
    <div style="border-top:1px solid var(--border);padding-top:12px;display:flex;flex-wrap:wrap;gap:8px 18px">${leyenda}</div>
  </div>`;
}

// Próximos pasos de la épica (campo "Próximos pasos", ADF o texto) → HTML
function infProximosHtml(v){
  if(!v) return '';
  if(typeof v==='string'){
    const lineas=v.split(/\r?\n/).map(l=>l.trimEnd()).filter(l=>l.trim());
    if(!lineas.length) return '';
    let html='', enLista=false;
    const inline=t=>esc(t).replace(/\*\*(.+?)\*\*/g,'<b>$1</b>');
    lineas.forEach(l=>{
      const m=l.match(/^\s*(?:[*\-•]|\d+[.)])\s+(.*)$/);
      if(m){ if(!enLista){html+='<ul>';enLista=true;} html+=`<li>${inline(m[1])}</li>`; }
      else { if(enLista){html+='</ul>';enLista=false;} html+=`<p>${inline(l)}</p>`; }
    });
    if(enLista) html+='</ul>';
    return `<div class="inf-prox">${html}</div>`;
  }
  const nodo=n=>{
    if(!n) return '';
    const hijos=()=>(n.content||[]).map(nodo).join('');
    switch(n.type){
      case 'doc': return hijos();
      case 'paragraph': return `<p>${hijos()}</p>`;
      case 'heading': return `<p><b>${hijos()}</b></p>`;
      case 'bulletList': return `<ul>${hijos()}</ul>`;
      case 'orderedList': return `<ol>${hijos()}</ol>`;
      case 'listItem': return `<li>${hijos()}</li>`;
      case 'hardBreak': return '<br>';
      case 'mention': return `<b>${esc((n.attrs?.text||'').startsWith('@')?n.attrs.text:'@'+(n.attrs?.text||''))}</b>`;
      case 'emoji': return esc(n.attrs?.text||n.attrs?.shortName||'');
      case 'inlineCard': case 'blockCard': {
        const u=n.attrs?.url||''; return /^https?:\/\//.test(u)?`<a class="jlink" href="${esc(u)}" target="_blank">${esc(u)}</a>`:'';
      }
      case 'text': {
        let t=esc(n.text||'');
        (n.marks||[]).forEach(m=>{
          if(m.type==='strong') t=`<b>${t}</b>`;
          else if(m.type==='em') t=`<i>${t}</i>`;
          else if(m.type==='underline') t=`<u>${t}</u>`;
          else if(m.type==='link'&&/^https?:\/\//.test(m.attrs?.href||'')) t=`<a class="jlink" href="${esc(m.attrs.href)}" target="_blank">${t}</a>`;
        });
        return t;
      }
      default: return hijos();
    }
  };
  const html=nodo(v);
  return html.replace(/<[^>]+>|\s|&nbsp;/g,'')?`<div class="inf-prox">${html}</div>`:'';
}

// Dona de bugs con leyenda a la derecha (cantidad y %)
function infDona(items, total, subtitulo='bugs abiertos'){
  const S=200, cx=100, cy=100, R=88, r=56;
  let ang=-Math.PI/2, paths='';
  const p=(rad,a)=>`${(cx+rad*Math.cos(a)).toFixed(2)} ${(cy+rad*Math.sin(a)).toFixed(2)}`;
  if(items.length===1) paths=`<circle cx="${cx}" cy="${cy}" r="${(R+r)/2}" fill="none" stroke="${items[0].c}"
      stroke-width="${R-r}"><title>${esc(items[0].lbl)}: ${items[0].v}</title></circle>`;
  else items.forEach(it=>{
    const a2=ang+Math.min(it.v/total,0.9999)*Math.PI*2, large=(a2-ang)>Math.PI?1:0;
    paths+=`<path d="M${p(R,ang)} A${R} ${R} 0 ${large} 1 ${p(R,a2)} L${p(r,a2)} A${r} ${r} 0 ${large} 0 ${p(r,ang)} Z"
      fill="${it.c}" stroke="var(--bg-surface)" stroke-width="2"><title>${esc(it.lbl)}: ${it.v}</title></path>`;
    ang=a2;
  });
  const leyenda=items.map(it=>`<div class="inf-ley-row">
      <i style="background:${it.c}"></i><span class="inf-ley-n" title="${esc(it.lbl)}">${esc(it.lbl)}</span>
      <b>${it.v}</b><span class="inf-ley-p">${Math.round(it.v/total*100)}%</span></div>`).join('');
  return `<div class="inf-dona">
    <svg viewBox="0 0 ${S} ${S}" width="210" height="210" role="img" aria-label="${total} ${subtitulo}">
      ${paths}
      <text x="${cx}" y="${cy+4}" text-anchor="middle" font-size="30" font-weight="700" fill="var(--text-primary)">${total}</text>
      <text x="${cx}" y="${cy+24}" text-anchor="middle" font-size="11" fill="var(--text-muted)">${subtitulo}</text>
    </svg>
    <div class="inf-ley">${leyenda}</div>
  </div>`;
}

// Carga de bugs sin tocar el panel del módulo de gestión
async function cargarBugsSilencioso(){
  const r=await fetch('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'bugs'})});
  const j=await r.json();
  if(!r.ok) throw new Error(j.error||'Error');
  bugsData=j.bugs||[];
  bugsRows=bugsData.filter(b=>b.fields?.assignee?.displayName).map(b=>{
    const f=b.fields||{}, ep=f._epica||null;
    return { key:b.key, resumen:f.summary||b.key, estado:f.status?.name||'—',
      grupo:bgEstadoCls(f.status?.name).g,
      proyecto:ep?.summary||'Sin épica', codigo:ep?.codigo||'',
      fin:f.duedate||null, est:f._estTotal||0, reg:+(((f._segTotal||0)/3600).toFixed(1)) };
  });
}


// ═══════════════════════════════════════════════════════════
//  PESTAÑA SEGUIMIENTO — todas las subtareas del proyecto
// ═══════════════════════════════════════════════════════════
let sgLoaded = false;
let sgRows = [];
let sgEstSel = new Set();   // estados seleccionados (multi)
let sgRecSel = new Set();   // recursos seleccionados (multi)
let sgAreaSel = new Set();  // áreas (equipos) seleccionadas
let sgSortCol = null, sgSortDir = 1;   // columna y sentido del ordenamiento

function sgOrdenar(campo){
  if(sgSortCol===campo) sgSortDir=-sgSortDir; else { sgSortCol=campo; sgSortDir=1; }
  renderSeguimientoTabla();
}
function sgAplicarOrden(rows){
  if(!sgSortCol) return rows;
  const val=r=>{
    const v=r[sgSortCol];
    if(v===null||v===undefined||v==='') return sgSortDir===1?'\uffff':'';
    return String(v).toLowerCase();
  };
  return rows.slice().sort((a,b)=>val(a).localeCompare(val(b),'es',{numeric:true})*sgSortDir);
}
function sgTh(label,campo,extra){
  const act=sgSortCol===campo;
  const flecha=act?(sgSortDir===1?'▲':'▼'):'⇅';
  return `<th style="cursor:pointer;user-select:none;${extra||''}" onclick="sgOrdenar('${campo}')">${label}
    <span style="color:${act?'var(--blue)':'var(--text-dim)'};font-size:9px;margin-left:3px">${flecha}</span></th>`;
}

function sgDias(f){
  if(!f) return null;
  const hoy=new Date(); hoy.setHours(0,0,0,0);
  return Math.round((new Date(f+'T00:00:00')-hoy)/86400000);
}

async function loadSeguimiento(){
  const cont=document.getElementById('sg-contenido');
  cont.innerHTML='<div class="mt-empty">Cargando entregables…</div>';
  try{
    const r=await fetch('/api/jira',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({type:'seguimiento'})});
    const j=await r.json();
    if(!r.ok) throw new Error(j.error||'Error de API');
    // Se excluyen las épicas operativas (Soporte Requerimientos y Gestión PMO-TI)
    sgRows=(j.items||[]).filter(it=>!SPECIAL_EPIC_KEYS.includes(it.fields?._epica?.key)).map(it=>{
      const f=it.fields||{}, ep=f._epica||null;
      const dn=f.assignee?.displayName||'';
      // Personas responsables: en Desarrollo, las de "Resp. Desarrollo"; si no, una sola
      const personas=(()=>{
        // Desarrollo → "Resp. Desarrollo" · Pruebas QA → "Resp. QA" · Pruebas UAT → "Resp. UAT"
        const deCampo=Array.isArray(f._respDesarrollo)&&f._respDesarrollo.length ? f._respDesarrollo
                     : Array.isArray(f._respFase)&&f._respFase.length ? f._respFase : null;
        if(deCampo)
          return deCampo.map(n=>({nombre:resolveNombreDesdeJira(n)?.nombre||n,
                                  area:resolveNombreDesdeJira(n)?.area||'Sin área'}));
        if(f._sinAsignar) return [];
        const n=f._responsableFase||dn;
        return n?[{nombre:resolveNombreDesdeJira(n)?.nombre||n, area:resolveNombreDesdeJira(n)?.area||'Sin área'}]:[];
      })();
      const areasP=[...new Set(personas.map(p=>p.area))];
      return {
        key:it.key,
        subtarea:f.summary||it.key,
        codigo:ep?.codigo||ep?.key||'—',
        epicaKey:ep?.key||'',
        proyecto:ep?.summary||'Sin épica',
        estado:f.status?.name||'—',
        // Varios responsables se muestran separados por coma
        responsable:personas.length?personas.map(p=>p.nombre).join(', '):'Sin asignar',
        responsables:personas.length?personas.map(p=>p.nombre):['Sin asignar'],
        area:areasP.length?areasP.join(', '):'Sin área',
        areas:areasP.length?areasP:['Sin área'],
        fase:f._fase||null,
        respDesarrollo:!!(f._respDesarrollo&&f._respDesarrollo.length),
        respCampo:(f._respDesarrollo&&f._respDesarrollo.length)?'Resp. Desarrollo':(f._respFaseCampo||null),
        derivado:!!f._responsableFase||!!f._sinAsignar||!!(f._respDesarrollo&&f._respDesarrollo.length)||!!f._respFaseCampo,
        inicio:f._ini||null,
        vence:f._fin||null
      };
    });
    sgLoaded=true;
    renderSeguimientoUI();
  }catch(e){
    cont.innerHTML=`<div class="mt-empty">No se pudieron cargar las subtareas.<br>
      <span style="font-size:11px">${esc(e.message)}</span></div>`;
  }
}

function sgFiltradas(){
  const q=(document.getElementById('sg-q')?.value||'').toLowerCase();
  const est=sgEstSel;
  const desde=document.getElementById('sg-desde')?.value||'';
  const hasta=document.getElementById('sg-hasta')?.value||'';
  return sgRows.filter(r=>{
    if(desde||hasta){
      // La subtarea entra si su periodo se cruza con el rango
      const ini=r.inicio||r.vence, fin=r.vence||r.inicio;
      if(!ini&&!fin) return false;              // sin fechas no se puede ubicar
      if(hasta && ini > hasta) return false;
      if(desde && fin < desde) return false;
    }
    if(sgRecSel.size && !r.responsables.some(p=>sgRecSel.has(p))) return false;
    if(est.size && !est.has(r.estado)) return false;
    if(sgAreaSel.size && !r.areas.some(a=>sgAreaSel.has(a))) return false;
    if(q && !(r.subtarea.toLowerCase().includes(q) || r.key.toLowerCase().includes(q)
              || r.proyecto.toLowerCase().includes(q) || (r.codigo||'').toLowerCase().includes(q))) return false;
    return true;
  });
}

function renderSeguimientoUI(){
  const cont=document.getElementById('sg-contenido');
  if(!sgRows.length){ cont.innerHTML='<div class="mt-empty">Ninguna historia está marcada como Entregable en Jira.</div>'; return; }
  const recs=[...new Set(sgRows.flatMap(r=>r.responsables))].sort();
  // Estados del flujo de historias en orden, más los que aparezcan en los datos
  const SG_BASE=['Pendiente','Análisis','Desarrollo','Pruebas QA','Pruebas UAT','Producción','Blocked'];
  const presentes=[...new Set(sgRows.map(r=>r.estado))];
  const ests=[...SG_BASE, ...presentes.filter(x=>!SG_BASE.includes(x)).sort()];
  const areas=[...new Set(sgRows.flatMap(r=>r.areas))].sort();
  cont.innerHTML=`
    <div class="sg-filtros">
      <input id="sg-q" type="text" placeholder="Buscar entregable o proyecto…" style="min-width:230px"/>
      <div class="rec-user-dd" id="sg-rec-dd">
        <button type="button" class="rec-user-dd-btn" id="sg-rec-btn">Recursos <span id="sg-rec-count">${sgRecSel.size?`(${sgRecSel.size})`:''}</span> ▾</button>
        <div class="rec-user-dd-panel" id="sg-rec-panel">${
          recs.map(x=>`<label class="rec-user-dd-item"><input type="checkbox" class="sg-rec-cb" value="${esc(x)}"${sgRecSel.has(x)?' checked':''}>${esc(x)}</label>`).join('')}</div>
      </div>
      <span id="sg-area-chips" class="rec-area-btns">${
        areas.map(x=>`<button type="button" class="rec-area-btn${sgAreaSel.has(x)?' active':''}" data-area="${esc(x)}">${esc(x)}</button>`).join('')}</span>
      <div class="rec-user-dd" id="sg-est-dd">
        <button type="button" class="rec-user-dd-btn" id="sg-est-btn">Estado <span id="sg-est-count"></span> ▾</button>
        <div class="rec-user-dd-panel" id="sg-est-panel">${
          ests.map(x=>`<label class="rec-user-dd-item"><input type="checkbox" class="sg-est-cb" value="${esc(x)}"${sgEstSel.has(x)?' checked':''}>${esc(x)}</label>`).join('')}</div>
      </div>
      <button class="btn-limpiar" id="sg-limpiar" type="button">Limpiar</button>
      <button class="btn-export" id="sg-csv" type="button">CSV</button>
    </div>
    <div class="sg-rango">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
      <span class="sg-rango-t">RANGO DE FECHAS</span>
      <span style="font-size:11px;color:var(--text-muted)">Desde</span>
      <input id="sg-desde" type="date"/>
      <span style="font-size:11px;color:var(--text-muted)">Hasta</span>
      <input id="sg-hasta" type="date"/>
      <button class="btn-rango" id="sg-rango-limpiar" type="button">Limpiar rango</button>
    </div>
    <div id="sg-cuerpo"></div>`;
  document.getElementById('sg-q').addEventListener('input',renderSeguimientoTabla);
  ['sg-desde','sg-hasta'].forEach(id=>document.getElementById(id).addEventListener('change',renderSeguimientoTabla));
  // Recursos: selección múltiple con checkbox
  const recBtn=document.getElementById('sg-rec-btn'), recPanel=document.getElementById('sg-rec-panel');
  recBtn.addEventListener('click',ev=>{ ev.stopPropagation(); document.getElementById('sg-est-panel')?.classList.remove('open'); recPanel.classList.toggle('open'); });
  document.addEventListener('click',ev=>{ if(!document.getElementById('sg-rec-dd')?.contains(ev.target)) recPanel.classList.remove('open'); });
  recPanel.querySelectorAll('.sg-rec-cb').forEach(cb=>cb.addEventListener('change',()=>{
    if(cb.checked) sgRecSel.add(cb.value); else sgRecSel.delete(cb.value);
    document.getElementById('sg-rec-count').textContent = sgRecSel.size ? `(${sgRecSel.size})` : '';
    renderSeguimientoTabla();
  }));
  document.getElementById('sg-area-chips').addEventListener('click',ev=>{
    const b=ev.target.closest('.rec-area-btn'); if(!b) return;
    const v=b.dataset.area;
    if(sgAreaSel.has(v)) sgAreaSel.delete(v); else sgAreaSel.add(v);
    b.classList.toggle('active',sgAreaSel.has(v));
    renderSeguimientoTabla();
  });
  const estBtn=document.getElementById('sg-est-btn'), estPanel=document.getElementById('sg-est-panel');
  estBtn.addEventListener('click',ev=>{ ev.stopPropagation(); document.getElementById('sg-rec-panel')?.classList.remove('open'); estPanel.classList.toggle('open'); });
  document.addEventListener('click',ev=>{ if(!document.getElementById('sg-est-dd')?.contains(ev.target)) estPanel.classList.remove('open'); });
  estPanel.querySelectorAll('.sg-est-cb').forEach(cb=>cb.addEventListener('change',()=>{
    if(cb.checked) sgEstSel.add(cb.value); else sgEstSel.delete(cb.value);
    document.getElementById('sg-est-count').textContent = sgEstSel.size ? `(${sgEstSel.size})` : '';
    renderSeguimientoTabla();
  }));
  document.getElementById('sg-rango-limpiar').addEventListener('click',()=>{
    ['sg-desde','sg-hasta'].forEach(id=>{const el=document.getElementById(id); if(el) el.value='';});
    renderSeguimientoTabla();
  });
  document.getElementById('sg-limpiar').addEventListener('click',()=>{
    ['sg-q','sg-desde','sg-hasta'].forEach(id=>{const el=document.getElementById(id); if(el) el.value='';});
    sgEstSel.clear(); sgAreaSel.clear(); sgRecSel.clear();
    document.querySelectorAll('.sg-est-cb,.sg-rec-cb').forEach(cb=>cb.checked=false);
    const rc=document.getElementById('sg-rec-count'); if(rc) rc.textContent='';
    document.querySelectorAll('#sg-area-chips .rec-area-btn').forEach(c=>c.classList.remove('active'));
    const cnt=document.getElementById('sg-est-count'); if(cnt) cnt.textContent='';
    renderSeguimientoTabla();
  });
  document.getElementById('sg-csv').addEventListener('click',exportSeguimientoCSV);
  renderSeguimientoTabla();
}

function renderSeguimientoTabla(){
  const rows=sgAplicarOrden(sgFiltradas());
  const cuerpo=document.getElementById('sg-cuerpo');
  if(!rows.length){ cuerpo.innerHTML='<div class="mt-empty">Sin resultados para el filtro.</div>'; return; }

  const cerr=rows.filter(r=>esEstadoCerrado(r.estado)).length;
  const abiertas=rows.length-cerr;
  const venc=rows.filter(r=>{const d=sgDias(r.vence); return d!==null&&d<0&&!esEstadoCerrado(r.estado);}).length;
  const sinF=rows.filter(r=>!r.vence&&!esEstadoCerrado(r.estado)).length;
  const kpi=(l,v,c,s)=>`<div class="sg-kpi"><div class="sg-kpi-l">${l}</div>
    <div class="sg-kpi-v" style="color:${c||'var(--text-primary)'}">${v}</div>
    ${s?`<div class="sg-kpi-s">${s}</div>`:''}</div>`;

  const filas=rows.map(r=>{
    const st=clsActStatus(r.estado);
    const d=sgDias(r.vence);
    const cerrada=esEstadoCerrado(r.estado);
    // Vencido rojo · ≤5 días ámbar · >5 días verde tenue · sin fecha gris neutro
    const colFin = cerrada ? 'var(--text-muted)'
      : d===null ? 'var(--text-muted)'
      : d<0      ? '#ef4444'
      : d<=5     ? '#F5B800'
      :            '#6a9a55';
    return `<tr>
      <td style="font-weight:500;white-space:nowrap">${r.epicaKey?`<a class="jlink" href="${JIRA_BASE}${r.epicaKey}" target="_blank">${esc(r.codigo)}</a>`:esc(r.codigo)}</td>
      <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(r.proyecto)}">${esc(r.proyecto)}</td>
      <td style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(r.subtarea)}">${esc(r.subtarea)}</td>
      <td style="white-space:nowrap" title="${r.respCampo?esc(r.respCampo)+' de la historia':r.derivado?'Responsable de la fase '+esc(r.fase||''):'Asignado de la historia'}">${esc(r.responsable)}${
        r.derivado?'':'<span style="color:var(--text-dim);font-size:10px"> ·</span>'}</td>
      <td><span class="det-badge det-badge-${st.cls}">${esc(r.estado)}</span></td>
      <td style="white-space:nowrap;color:var(--text-muted)">${r.inicio?fmtD(r.inicio):'—'}</td>
      <td style="white-space:nowrap;color:${colFin}">${r.vence?fmtD(r.vence):'sin fecha'}</td>
    </tr>`;}).join('');

  cuerpo.innerHTML=`
    <div class="sg-kpis">
      ${kpi('ENTREGABLES',rows.length,null,`de ${sgRows.length} en total`)}
      ${kpi('ABIERTAS',abiertas,abiertas?'#F5B800':'#3fb950')}
      ${kpi('CERRADAS',cerr,'#3fb950')}
      ${kpi('VENCIDAS',venc,venc?'#ef4444':'#3fb950')}
      ${kpi('SIN FECHA',sinF,sinF?'#F5B800':'var(--text-dim)')}
    </div>
    <div style="overflow-x:auto"><table class="sg-tabla">
      <thead><tr>${sgTh('CÓDIGO','codigo')}${sgTh('PROYECTO','proyecto')}${sgTh('ENTREGABLE','subtarea')}
      ${sgTh('RESPONSABLE','responsable')}${sgTh('ESTADO','estado')}${sgTh('INICIO','inicio')}${sgTh('VENCE','vence')}</tr></thead>
      <tbody>${filas}</tbody></table></div>`;
}

function exportSeguimientoCSV(){
  const rows=sgFiltradas();
  const q=v=>`"${String(v??'').replace(/"/g,'""')}"`;
  const csv=[['Codigo','Proyecto','Entregable','Responsable','Estado','Inicio','Vence'].join(',')]
    .concat(rows.map(r=>[r.codigo,r.proyecto,r.subtarea,r.responsable,r.estado,r.inicio||'',r.vence||''].map(q).join(',')))
    .join('\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8;'}));
  a.download=`seguimiento_entregables_${new Date().toISOString().slice(0,10)}.csv`;
  a.click();
}


// ═══════════════════════════════════════════════════════════
//  PESTAÑA DETALLE — una fila por proyecto (épica)
//  % Plan y % Real: los mismos del Portafolio y del Informe. Pendientes = "Estatus de proyecto",
//  Próximos pasos = "Próximos pasos" y Responsable = "Responsable" de la épica en Jira.
// ═══════════════════════════════════════════════════════════
let dpEstados=new Set(), dpQ='', dpSort='inicio', dpDir=1;   // por defecto: fecha de inicio, la más antigua primero
let dpActualizado=null, dpCargando=false;
// Al abrir la pestaña se vuelven a leer las épicas desde Jira, para que Estado, Responsable,
// Estatus de proyecto (pendientes) y Próximos pasos muestren lo último registrado.
async function dpRefrescarDesdeJira(){
  if(dpCargando) return;
  dpCargando=true; renderDetalleProyectos();
  try{
    const data=await fetchAllEpics();
    const nuevas=(data.issues||[]).map(parseIssue);
    const porKey=Object.fromEntries(nuevas.map(n=>[n.key,n]));
    // Se actualizan los campos de texto; % Plan y % Real siguen siendo los calculados (Informe)
    epics.forEach(e=>{ const n=porKey[e.key]; if(!n) return;
      ['codigo','summary','status','assignee','asignado','estadoProyecto','proximosPasos','contextoDesarrollo'].forEach(k=>{ e[k]=n[k]; });
    });
    nuevas.filter(n=>!epics.some(e=>e.key===n.key)).forEach(n=>epics.push(n));
    dpActualizado=new Date();
  }catch(err){ console.warn('Detalle: no se pudo actualizar desde Jira', err); }
  finally{ dpCargando=false; renderDetalleProyectos(); }
}
// Proyectos que no se muestran en la pestaña Detalle (por código)
const DP_EXCLUIR_CODIGOS = ['MGLAT1','MGPT','SIESAT2'];
const dpExcluido = e => DP_EXCLUIR_CODIGOS.includes(String(e.codigo||'').trim().toUpperCase());
function dpFilas(){
  const q=dpQ.toLowerCase();
  return (epics||[]).filter(e=>!SPECIAL_EPIC_KEYS.includes(e.key) && !dpExcluido(e))
    .filter(e=>!dpEstados.size || dpEstados.has(e.status))
    .filter(e=>!q || [e.codigo,e.key,e.summary,e.asignado,e.assignee,e.estadoProyecto,e.proximosPasos]
      .some(v=>String(v||'').toLowerCase().includes(q)))
    // % Plan, % Real y Desvío: solo los del cálculo del Informe (no los campos % de la épica)
    .map(e=>({ e, codigo:e.codigo||e.key, proyecto:e.summary||'', estado:e.status||'',
      inicio:e.fechaInicio||'', fin:e.duedate||'',
      plan:e.avInf?e.avInf.plan:null, real:e.avInf?e.avInf.real:null, desvInf:e.avInf?e.avInf.desvio:null,
      // Responsable: el de la columna Responsable del Informe (todos los de sus entregables)
      resp:Array.isArray(e.respInforme)?e.respInforme.join(', '):'', respPend:!Array.isArray(e.respInforme), pend:e.estadoProyecto||'', prox:e.proximosPasos||'' }))
    .map(r=>({ ...r, desv:r.desvInf }))
    .sort((a,b)=>{
      const va=a[dpSort], vb=b[dpSort];
      if(va==null||va==='') return 1; if(vb==null||vb==='') return -1;
      return (typeof va==='number'?va-vb:String(va).localeCompare(String(vb),'es',{numeric:true}))*dpDir;
    });
}
// Responsable de la épica: el campo puede venir como texto, persona, opción o lista
function dpNombres(v){
  const arr=Array.isArray(v)?v:(v?[v]:[]);
  return arr.map(o=>typeof o==='string'?o:(o&&(o.displayName||o.value||o.name))||'').filter(Boolean).join(', ');
}
function dpOrdenar(c){ if(dpSort===c) dpDir=-dpDir; else { dpSort=c; dpDir=1; } renderDetalleProyectos(); }
function renderDetalleProyectos(){
  const cont=document.getElementById('dp-contenido'); if(!cont) return;
  if(!Array.isArray(epics)||!epics.length){ cont.innerHTML='<div class="mt-empty">Cargando proyectos…</div>'; return; }
  const filas=dpFilas();
  const estados=[...new Set((epics||[]).filter(e=>!SPECIAL_EPIC_KEYS.includes(e.key) && !dpExcluido(e)).map(e=>e.status).filter(Boolean))].sort();
  const th=(l,c,al)=>`<th style="cursor:pointer;white-space:nowrap;${al?'text-align:'+al:''}" onclick="dpOrdenar('${c}')">${l}<span style="font-size:9px;margin-left:3px;color:${dpSort===c?'var(--blue)':'var(--text-dim)'}">${dpSort===c?(dpDir===1?'▲':'▼'):'⇅'}</span></th>`;
  // Mismo formato del Informe: un decimal con coma
  const num=v=>`${Math.round(v*10)/10}`.replace('.',',');
  const pct=v=>v==null?'<span style="color:var(--text-dim)">—</span>':num(v)+'%';
  const colDesv=d=>d==null?'var(--text-dim)':d>=-5?'#3fb950':d>=-10?'#F5B800':'#ef4444';
  // Texto completo, sin barra de desplazamiento
  const texto=t=>t?`<div style="white-space:pre-line;line-height:1.45;font-size:11.5px">${esc(t)}</div>`
                  :'<span style="color:var(--text-dim)">—</span>';
  const cuerpo=filas.map(r=>`<tr>
      <td style="white-space:nowrap;vertical-align:top"><a class="jlink" href="${JIRA_BASE}${r.e.key}" target="_blank">${esc(r.codigo)}</a></td>
      <td style="width:380px;min-width:300px;max-width:420px;white-space:normal;word-break:break-word;line-height:1.35;vertical-align:top;cursor:pointer" title="Abrir el proyecto" onclick="openModal('${r.e.key}')">${esc(r.proyecto)}</td>
      <td style="white-space:nowrap;vertical-align:top;color:var(--text-muted)">${r.inicio?fmtD(r.inicio):'—'}</td>
      <td style="white-space:nowrap;vertical-align:top;color:var(--text-muted)">${r.fin?fmtD(r.fin):'—'}</td>
      <td style="white-space:nowrap;vertical-align:top"><span class="badge badge-${sbClass(r.estado)}">${esc(r.estado)}</span></td>
      <td style="text-align:right;vertical-align:top">${pct(r.plan)}</td>
      <td style="text-align:right;vertical-align:top;font-weight:600">${pct(r.real)}</td>
      <td style="text-align:right;vertical-align:top;color:${colDesv(r.desv)}">${r.desv==null?'—':(r.desv>0?'+':'')+num(r.desv)+'%'}</td>
      <td style="white-space:nowrap;vertical-align:top">${r.resp?esc(r.resp):`<span style="color:var(--text-dim)">${r.respPend?'—':'Sin asignar'}</span>`}</td>
      <td style="min-width:300px;vertical-align:top">${texto(r.pend)}</td>
      <td style="min-width:300px;vertical-align:top">${texto(r.prox)}</td>
    </tr>`).join('');
  const calculando=(typeof portAvanceEnCurso!=='undefined'&&portAvanceEnCurso);
  cont.innerHTML=`
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px">
      <input id="dp-q" type="text" placeholder="Buscar código, proyecto, responsable o texto…" value="${esc(dpQ)}" style="min-width:280px"/>
      <button class="btn-limpiar" id="dp-limpiar" type="button">Limpiar</button>
      <button class="btn-export" id="dp-csv" type="button">CSV</button>
      <span style="font-size:11px;color:var(--text-muted);margin-left:auto">${filas.length} proyecto${filas.length===1?'':'s'}${calculando?' · calculando avance…':''}${dpCargando?' · actualizando desde Jira…':dpActualizado?' · Jira '+dpActualizado.toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit'}):''}</span>
      <button type="button" id="dp-copiar" style="padding:6px 12px;border:1px solid var(--border);border-radius:6px;background:var(--bg-elevated,#21262d);color:var(--text-primary);font-size:12px;cursor:pointer;white-space:nowrap" title="Copia la tabla como imagen para pegarla en un correo">📋 Copiar para correo</button>
      <button type="button" id="dp-html" style="padding:6px 12px;border:1px solid var(--border);border-radius:6px;background:var(--bg-elevated,#21262d);color:var(--text-primary);font-size:12px;cursor:pointer;white-space:nowrap" title="Descarga la tabla (con los filtros aplicados) como página HTML">⬇ HTML</button>
      <button type="button" id="dp-png" style="padding:6px 12px;border:1px solid var(--border);border-radius:6px;background:var(--bg-elevated,#21262d);color:var(--text-primary);font-size:12px;cursor:pointer;white-space:nowrap" title="Descarga la tabla como imagen PNG">⬇ Descargar imagen</button>
    </div>
    <div style="margin-bottom:12px">
      <div style="font-size:10px;letter-spacing:.06em;color:var(--text-muted);margin-bottom:6px">ESTADO</div>
      <div id="dp-estados" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,max-content));gap:4px 18px">${
        estados.map(x=>`<label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text-secondary);cursor:pointer"><input type="checkbox" class="dp-est-cb" value="${esc(x)}"${dpEstados.has(x)?' checked':''}>${esc(x)}</label>`).join('')}</div>
    </div>
    <div id="dp-cuerpo"><div style="overflow-x:auto"><table class="sg-tabla">
      <thead><tr>${th('CÓDIGO','codigo')}${th('PROYECTO','proyecto')}${th('INICIO','inicio')}${th('FIN','fin')}${th('ESTADO','estado')}${th('% PLAN','plan','right')}${th('% REAL','real','right')}${th('DESVÍO','desv','right')}${th('RESPONSABLE','resp')}${th('ESTATUS','pend')}${th('PRÓXIMOS PASOS','prox')}</tr></thead>
      <tbody>${cuerpo||'<tr><td colspan="11" class="mt-empty">Sin resultados para el filtro.</td></tr>'}</tbody>
    </table></div></div>
    <div style="font-size:10.5px;color:var(--text-dim);margin-top:8px">Inicio y Fin = Fecha de inicio y Fecha de vencimiento de la épica. % Plan, % Real y Desvío: mismo cálculo de la pestaña Informe ("—" si el proyecto no tiene entregables en el Informe). Estatus = campo "Estatus de proyecto" de la épica; Próximos pasos = campo "Próximos pasos"; Responsable = el de la pestaña Informe para los entregables en curso (si no hay, los pendientes; si todo está terminado, los terminados). Clic en el nombre para abrir el proyecto.</div>`;
  const q=document.getElementById('dp-q');
  q.addEventListener('input',()=>{ dpQ=q.value; const pos=q.selectionStart; renderDetalleProyectos(); const n=document.getElementById('dp-q'); n.focus(); n.setSelectionRange(pos,pos); });
  document.querySelectorAll('.dp-est-cb').forEach(cb=>cb.addEventListener('change',()=>{
    if(cb.checked) dpEstados.add(cb.value); else dpEstados.delete(cb.value);
    renderDetalleProyectos();
  }));
  document.getElementById('dp-limpiar').addEventListener('click',()=>{ dpEstados.clear(); dpQ=''; renderDetalleProyectos(); });
  document.getElementById('dp-copiar').addEventListener('click',()=>dpExportar('copiar'));
  document.getElementById('dp-png').addEventListener('click',()=>dpExportar('descargar'));
  document.getElementById('dp-html').addEventListener('click',()=>dpExportarHtml(filas));
  document.getElementById('dp-csv').addEventListener('click',()=>{
    const c=v=>`"${String(v??'').replace(/"/g,'""')}"`;
    const num1=v=>String(Math.round(v*10)/10);
    const csv=[['Codigo','Proyecto','Inicio','Fin','Estado','% Plan','% Real','Desvio','Responsable','Estatus','Proximos pasos'].join(',')]
      .concat(filas.map(r=>[r.codigo,r.proyecto,r.inicio,r.fin,r.estado,r.plan!=null?num1(r.plan):'',r.real!=null?num1(r.real):'',r.desv!=null?num1(r.desv):'',r.resp,r.pend,r.prox].map(c).join(','))).join('\n');
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8;'}));
    a.download=`detalle_proyectos_${new Date().toISOString().slice(0,10)}.csv`; a.click();
  });
}

// Copiar para correo / Descargar imagen de la pestaña Detalle (igual que en el Informe):
// la tabla filtrada se dibuja como imagen, con título y fecha, sin los íconos de orden.
const DP_ANCHO_IMAGEN = 1400;
async function dpExportar(modo){
  const cuerpo=document.getElementById('dp-cuerpo');
  const btn=document.getElementById(modo==='copiar'?'dp-copiar':'dp-png');
  if(!cuerpo || !btn) return;
  const txt=btn.textContent; btn.disabled=true; btn.textContent='Generando…';
  try{
    const h2c=await infCargarHtml2canvas();
    let fondo=getComputedStyle(cuerpo).backgroundColor;
    if(!fondo || fondo==='rgba(0, 0, 0, 0)' || fondo==='transparent') fondo=getComputedStyle(document.body).backgroundColor;
    const caja=document.createElement('div');
    caja.className='dp-correo';
    caja.style.cssText=`position:absolute;left:-20000px;top:0;width:${DP_ANCHO_IMAGEN}px;background:${fondo};padding:14px;box-sizing:border-box`;
    const hoy=new Date().toLocaleDateString('es-PE',{day:'2-digit',month:'short',year:'numeric'});
    const filtro=dpEstados.size?` · Estados: ${[...dpEstados].join(', ')}`:'';
    caja.innerHTML=`<style>
        .dp-correo table{width:100%!important}
        .dp-correo td,.dp-correo th{white-space:normal!important}
        .dp-correo th span{display:none}
      </style>
      <div style="font-size:16px;font-weight:700;color:var(--text-primary);margin-bottom:2px">Detalle de proyectos</div>
      <div style="font-size:11px;color:var(--text-muted);margin-bottom:10px">Corte ${hoy}${esc(filtro)}</div>`;
    const copia=cuerpo.cloneNode(true);
    copia.removeAttribute('id'); copia.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'));
    copia.querySelectorAll('[style*="overflow"]').forEach(el=>{ el.style.overflow='visible'; });
    caja.appendChild(copia);
    cuerpo.parentNode.appendChild(caja);
    let canvas;
    try{
      canvas=await h2c(caja,{ backgroundColor:fondo, scale: modo==='copiar'?1:2, useCORS:true, logging:false,
        width:DP_ANCHO_IMAGEN, windowWidth:DP_ANCHO_IMAGEN });
    } finally { caja.remove(); }
    const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));
    const nombre=`Detalle_proyectos_${new Date().toISOString().slice(0,10)}.png`;
    let copiado=false;
    if(modo==='copiar' && navigator.clipboard && window.ClipboardItem){
      try{ await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]); copiado=true; }catch(_){}
    }
    if(copiado){ btn.textContent='✓ Copiado: pégalo en el correo (Ctrl+V)'; }
    else {
      const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=nombre;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),2000);
      btn.textContent = modo==='copiar' ? 'Descargado (el navegador no permite copiar imágenes)' : '✓ Descargado';
    }
    setTimeout(()=>{ const b=document.getElementById(modo==='copiar'?'dp-copiar':'dp-png'); if(b) b.textContent=txt; },3500);
  }catch(e){
    btn.textContent=txt; alert('No se pudo generar la imagen: '+e.message);
  }finally{ btn.disabled=false; }
}

// Descargar HTML de la pestaña Detalle: página independiente desde el encabezado de la tabla,
// con los proyectos que muestran los filtros actuales (por ejemplo, Análisis, Desarrollo y Pruebas).
function dpExportarHtml(filas){
  const e=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const num=v=>`${Math.round(v*10)/10}`.replace('.',',');
  const pct=v=>v==null?'—':num(v)+'%';
  const colDesv=d=>d==null?'#8b949e':d>=-5?'#3fb950':d>=-10?'#d29922':'#f85149';
  const fecha=v=>v?fmtD(v):'—';
  const txt=t=>t?`<div class="t">${e(t)}</div>`:'<span class="dim">—</span>';
  const hoy=new Date().toLocaleDateString('es-PE',{day:'2-digit',month:'short',year:'numeric'});
  const filtro=dpEstados.size?`Estados: ${[...dpEstados].join(', ')}`:'Todos los estados';
  const cuerpo=filas.map(r=>`<tr>
    <td class="nw c-cod" data-label="Código"><a href="${JIRA_BASE}${e(r.e.key)}" target="_blank">${e(r.codigo)}</a></td>
    <td class="proy c-proy" data-label="Proyecto">${e(r.proyecto)}</td>
    <td class="nw dim c-ini" data-label="Inicio">${fecha(r.inicio)}</td>
    <td class="nw dim c-fin" data-label="Fin">${fecha(r.fin)}</td>
    <td class="nw c-est" data-label="Estado"><span class="est">${e(r.estado)}</span></td>
    <td class="num c-pl" data-label="% Plan">${pct(r.plan)}</td>
    <td class="num b c-re" data-label="% Real">${pct(r.real)}</td>
    <td class="num c-de" data-label="Desvío" style="color:${colDesv(r.desv)}">${r.desv==null?'—':(r.desv>0?'+':'')+num(r.desv)+'%'}</td>
    <td class="nw c-resp" data-label="Responsable">${r.resp?e(r.resp):'<span class="dim">Sin asignar</span>'}</td>
    <td class="txt c-st" data-label="Estatus">${txt(r.pend)}</td>
    <td class="txt c-px" data-label="Próximos pasos">${txt(r.prox)}</td></tr>`).join('');
  const html=`<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Detalle de proyectos · ${e(hoy)}</title>
<style>
  :root{color-scheme:dark}
  body{margin:0;padding:24px;background:#0d1117;color:#e6edf3;font:13px/1.45 "Segoe UI",system-ui,-apple-system,Arial,sans-serif}
  h1{font-size:18px;margin:0 0 2px}
  .sub{color:#8b949e;font-size:12px;margin-bottom:14px}
  .wrap{overflow-x:auto;border:1px solid #30363d;border-radius:8px}
  table{border-collapse:collapse;width:100%;min-width:1400px}
  th{position:sticky;top:0;background:#161b22;color:#8b949e;font-size:10.5px;letter-spacing:.05em;text-transform:uppercase;text-align:left;padding:9px 10px;border-bottom:1px solid #30363d;white-space:nowrap}
  td{padding:9px 10px;border-bottom:1px solid #21262d;vertical-align:top}
  tr:nth-child(even) td{background:rgba(255,255,255,.015)}
  a{color:#58a6ff;text-decoration:none;font-family:ui-monospace,Consolas,monospace;font-size:11.5px}
  .nw{white-space:nowrap}.num{text-align:right;white-space:nowrap}.b{font-weight:700}
  .dim{color:#8b949e}.proy{min-width:300px;max-width:420px}
  .txt{min-width:300px}.t{white-space:pre-line;font-size:12px}
  .est{display:inline-block;font-size:10px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;padding:2px 8px;border-radius:4px;background:rgba(210,153,34,.15);color:#d29922}
  .nota{color:#6e7681;font-size:11px;margin-top:10px}
  /* Responsive: en pantallas angostas cada proyecto se muestra como tarjeta */
  @media (max-width:820px){
    body{padding:12px}
    .wrap{border:none;overflow:visible}
    table,thead,tbody,tr,td{display:block;min-width:0}
    table{min-width:0}
    thead{display:none}
    tbody tr{box-sizing:border-box;background:#161b22;border:1px solid #30363d;border-radius:10px;padding:10px 12px;margin-bottom:10px;
      display:grid;grid-template-columns:1fr 1fr 1fr;column-gap:10px;
      grid-template-areas:"cod cod est" "proy proy proy" "ini fin fin" "pl re de" "resp resp resp" "st st st" "px px px"}
    tr:nth-child(even) td{background:transparent}
    td{box-sizing:border-box;border:none;padding:4px 0;min-width:0;max-width:none;text-align:left!important;white-space:normal}
    td::before{content:attr(data-label);display:block;font-size:10px;letter-spacing:.05em;text-transform:uppercase;color:#8b949e;margin-bottom:2px}
    td.c-cod::before,td.c-est::before,td.c-proy::before{display:none}
    .c-cod{grid-area:cod}.c-est{grid-area:est;text-align:right!important}.c-proy{grid-area:proy;font-size:14px;font-weight:600}
    .c-ini{grid-area:ini}.c-fin{grid-area:fin}.c-pl{grid-area:pl}.c-re{grid-area:re}.c-de{grid-area:de}.c-resp{grid-area:resp}
    .c-st{grid-area:st}.c-px{grid-area:px}
    td.txt{border-top:1px solid #30363d;padding-top:8px;margin-top:4px}
  }
</style></head><body>
<h1>Detalle de proyectos</h1>
<div class="sub">Corte ${e(hoy)} · ${e(filtro)} · ${filas.length} proyecto${filas.length===1?'':'s'}</div>
<div class="wrap"><table>
<thead><tr><th>Código</th><th>Proyecto</th><th>Inicio</th><th>Fin</th><th>Estado</th><th>% Plan</th><th>% Real</th><th>Desvío</th><th>Responsable</th><th>Estatus</th><th>Próximos pasos</th></tr></thead>
<tbody>${cuerpo||'<tr><td colspan="11" class="dim">Sin proyectos para el filtro.</td></tr>'}</tbody>
</table></div>
<div class="nota">Inicio y Fin = Fecha de inicio y Fecha de vencimiento de la épica. % Plan, % Real y Desvío: cálculo de la pestaña Informe. Estatus = "Estatus de proyecto"; Próximos pasos = "Próximos pasos"; Responsable = el de la pestaña Informe. Fuente: PMO Dashboard — Efletexia (Jira PTS).</div>
</body></html>`;
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
  a.download=`Detalle_proyectos_${new Date().toISOString().slice(0,10)}.html`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}
