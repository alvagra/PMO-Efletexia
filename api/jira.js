const https = require('https');
const { requireAuth } = require('../lib/auth');

function jiraGet(auth, cloud, path) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: `${cloud}.atlassian.net`,
      path,
      method: 'GET',
      headers: { 'Authorization': `Basic ${auth}`, 'Accept': 'application/json' },
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch(e) { reject(new Error('Parse error: ' + data.slice(0,200))); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// PUT con cuerpo JSON (para guardar propiedades del proyecto, p. ej. el histórico del Resumen)
function jiraPut(auth, cloud, path, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const options = {
      hostname: `${cloud}.atlassian.net`, path, method: 'PUT',
      headers: { 'Authorization': `Basic ${auth}`, 'Accept': 'application/json',
                 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    };
    const req = https.request(options, (res) => {
      let out = ''; res.on('data', c => { out += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: out }));
    });
    req.on('error', reject); req.write(data); req.end();
  });
}

// Id del campo "Entregable". No está fijo en el código porque puede variar
// entre instancias; se resuelve por nombre una vez y queda cacheado.
let _cfEntregable;
async function idCampoEntregable(auth, cloud, keyMuestra) {
  if (_cfEntregable) return _cfEntregable;            // solo se cachea el acierto
  const buscar = obj => {
    const pares = Array.isArray(obj)
      ? obj.map(f => [f.id, f.name])                  // /rest/api/3/field
      : Object.entries(obj || {}).map(([id, n]) => [id, n]);  // expand=names
    const norm = t => (t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ').trim().toLowerCase();
    const hit = pares.find(([, n]) => norm(n) === 'entregable');
    return hit ? hit[0] : null;
  };
  try {
    const r = await jiraGet(auth, cloud, '/rest/api/3/field');
    if (r.status === 200) _cfEntregable = buscar(r.body);
  } catch (e) { /* sin permiso para listar campos: se intenta por la incidencia */ }
  if (!_cfEntregable && keyMuestra) {
    try {
      const r = await jiraGet(auth, cloud,
        `/rest/api/3/issue/${encodeURIComponent(keyMuestra)}?expand=names&fields=summary`);
      if (r.status === 200) _cfEntregable = buscar(r.body?.names);
    } catch (e) { /* queda sin resolver: el frontend lo avisa */ }
  }
  return _cfEntregable || null;
}


// Busca el id de un campo por su nombre (sin tildes, sin distinguir mayúsculas)
const _cfPorNombre = {};
async function idCampoPorNombre(auth, cloud, nombre) {
  const clave = nombre.toLowerCase();
  if (_cfPorNombre[clave] !== undefined) return _cfPorNombre[clave];
  const norm = t => (t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ').trim().toLowerCase();
  const objetivo = norm(nombre);
  try {
    const r = await jiraGet(auth, cloud, '/rest/api/3/field');
    if (r.status === 200 && Array.isArray(r.body)) {
      const hit = r.body.find(f => norm(f.name) === objetivo);
      _cfPorNombre[clave] = hit ? hit.id : null;
    }
  } catch (e) { _cfPorNombre[clave] = null; }
  return _cfPorNombre[clave] || null;
}

// Todos los ids de campo con ese nombre. En Jira puede haber campos duplicados
// con el mismo nombre (p. ej. dos "Responsable análisis"); el informe lee el
// primero que tenga valor en cada incidencia.
const _idsPorNombre = {};
async function idsCampoPorNombre(auth, cloud, nombre) {
  const clave = nombre.toLowerCase();
  if (_idsPorNombre[clave]) return _idsPorNombre[clave];
  const norm = t => (t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ').trim().toLowerCase();
  const objetivo = norm(nombre);
  try {
    const r = await jiraGet(auth, cloud, '/rest/api/3/field');
    if (r.status === 200 && Array.isArray(r.body)) {
      _idsPorNombre[clave] = r.body.filter(f => norm(f.name) === objetivo).map(f => f.id);
      return _idsPorNombre[clave];
    }
  } catch (e) { /* sin catálogo: no se cachea */ }
  return [];
}

// "Sí" en cualquiera de las formas en que Jira devuelve el campo
function esEntregable(v) {
  if (v === true) return true;
  const t = (typeof v === 'object' && v !== null ? (v.value ?? v.name) : v);
  return ['si', 'sí', 'yes', 'true'].includes(String(t || '').trim().toLowerCase());
}

// ── Equivalencia de responsables en subtareas ────────────────────────────
// En Jira las subtareas del soporte figuran a nombre de la cuenta genérica
// "Soporte Efletexia"; el responsable real es Hamhner Remuzgo, que no tiene
// cuenta asignable en Jira. Solo se cambia lo que muestra el dashboard:
// Jira no se modifica. Aplica únicamente a subtareas (no a historias ni bugs).
const EQUIV_RESPONSABLE_SUBTAREA = {
  'soporte efletexia': 'Hamhner Remuzgo',
};
const normEquiv = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\s+/g, ' ').trim().toLowerCase();

// Subtarea: por su tipo; si la consulta no trajo el tipo, porque su padre es
// una historia/bug (nivel 0) y no una épica (nivel 1).
function esSubtarea(issue) {
  const it = issue?.fields?.issuetype;
  if (it) return it.subtask === true;
  const pit = issue?.fields?.parent?.fields?.issuetype;
  return !!pit && pit.subtask !== true && pit.hierarchyLevel === 0;
}

// Persona (assignee o autor de worklog) con el nombre equivalente, si aplica
function personaEquivalente(persona) {
  const nuevo = persona && EQUIV_RESPONSABLE_SUBTAREA[normEquiv(persona.displayName)];
  return nuevo ? { ...persona, displayName: nuevo } : persona;
}

function aplicarEquivalenciaSubtarea(issue) {
  if (issue?.fields?.assignee && esSubtarea(issue))
    issue.fields.assignee = personaEquivalente(issue.fields.assignee);
  return issue;
}

// "Fecha de vencimiento real": si tiene valor, reemplaza a "Fecha de vencimiento" (duedate).
// El valor original queda en fields._duedatePlan.
const CF_VENCE_REAL = 'customfield_11570';
function aplicarVenceReal(issue) {
  const f = issue && issue.fields;
  if (f && f[CF_VENCE_REAL]) { f._duedatePlan = f.duedate || null; f.duedate = f[CF_VENCE_REAL]; }
  return issue;
}

async function fetchAllPages(auth, cloud, jql, fields) {
  let fieldsArr = Array.isArray(fields) ? fields.slice() : String(fields).split(',');
  if (fieldsArr.includes('duedate') && !fieldsArr.includes(CF_VENCE_REAL)) fieldsArr.push(CF_VENCE_REAL);
  const fieldsStr = fieldsArr.join(',');
  let allIssues = [];
  let nextPageToken = null;
  do {
    const params = new URLSearchParams({ jql, fields: fieldsStr, maxResults: 100 });
    if (nextPageToken) params.set('nextPageToken', nextPageToken);
    const result = await jiraGet(auth, cloud, `/rest/api/3/search/jql?${params.toString()}`);
    if (result.status !== 200) throw new Error(`Jira ${result.status}: ${JSON.stringify(result.body)}`);
    const page = result.body;
    allIssues = allIssues.concat((page.issues || []).map(aplicarEquivalenciaSubtarea).map(aplicarVenceReal));
    nextPageToken = page.isLast ? null : page.nextPageToken;
    if (allIssues.length >= 10000) break;
  } while (nextPageToken);
  return allIssues;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const user = requireAuth(req, res);
  if (!user) return;

  // ── Alcance por perfil ────────────────────────────────────────────────
  // El analista solo ve lo suyo. El filtro va aquí, en el servidor: si se
  // hiciera en el navegador, los datos del resto del equipo igual viajarían
  // al cliente y serían visibles desde las herramientas de desarrollo.
  const soloPropio = user.perfil === 'analista';
  const normNom = (s) => String(s || '')
    .toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Se compara contra el nombre de la sesión y contra la parte local del
  // usuario (eric.cacho@efletexia.com → "eric cacho").
  const idsUsuario = [normNom(user.nombre), normNom(String(user.sub || '').split('@')[0])]
    .filter(Boolean);
  const esDelUsuario = (persona) => {
    const dn = normNom(persona?.displayName);
    if (!dn) return false;
    return idsUsuario.some((id) => {
      if (!id) return false;
      if (id === dn) return true;
      // "Alexander R." contra "Alexander Romero": mismo nombre y misma inicial.
      const a = id.split(' '), b = dn.split(' ');
      return a[0] === b[0] && !!a[1] && !!b[1] &&
             (a[1].startsWith(b[1].replace('.', '')) || b[1].startsWith(a[1].replace('.', '')));
    });
  };

  const JIRA_EMAIL = process.env.JIRA_EMAIL;
  const JIRA_TOKEN = process.env.JIRA_TOKEN;
  const JIRA_CLOUD = process.env.JIRA_CLOUD || 'efletexia';

  if (!JIRA_EMAIL || !JIRA_TOKEN) {
    return res.status(500).json({ error: 'Credenciales no configuradas.' });
  }

  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_TOKEN}`).toString('base64');
  const { type } = req.body || {};

  try {
    if (type === 'ventas') {
      // Fetch all Ventas issues (mismos campos custom que Épicas)
      const VENTA_FIELDS = [
        'summary', 'status', 'assignee', 'duedate', 'parent',
        'customfield_10015', // Fecha inicio
        'customfield_10930', // Área
        'customfield_10592', // País
        'customfield_10931', // Sponsor
        'customfield_10929', // Categoría
        'customfield_10725', // % Plan
        'customfield_10726', // % Real
        'customfield_10759', // Desvío %
        'customfield_10895', // % Análisis
        'customfield_10928', // % Desarrollo
        'customfield_10969', // % Pruebas
        'customfield_11003', // Bloqueante
        'customfield_11136', // Horas Estimadas
        'customfield_11137', // Horas Pendientes
      ];
      const issues = await fetchAllPages(
        auth, JIRA_CLOUD,
        'project = PTS AND issuetype = Venta ORDER BY assignee ASC',
        VENTA_FIELDS
      );
      return res.status(200).json({ issues, total: issues.length, type: 'ventas' });

    } else if (type === 'recursos') {
      // Subtareas: parent = Tarea, Tarea.parent = Épica
      const SUBTAREA_FIELDS = [
        'summary', 'status', 'assignee', 'parent', 'duedate', 'created', 'issuetype',
        'customfield_10015', // Fecha inicio
        'customfield_10930', // Área
        'customfield_10592', // País
        'customfield_11003', // Bloqueante
        'customfield_11136', // Horas Estimadas
        'customfield_11137', // Horas Pendientes
        'timespent',         // Horas registradas (Registro de actividad), en segundos
      ];
      // No se filtra por nombre de tipo ('Subtarea') porque el proyecto puede tener
      // variantes (Subtask, Sub-tarea, Subtarea) y esas subtareas quedaban fuera.
      // Se traen todos los issues con padre y se filtra por issuetype.subtask = true.
      const issuesRaw = await fetchAllPages(
        auth, JIRA_CLOUD,
        'project = PTS AND parent IS NOT EMPTY ORDER BY assignee ASC',
        SUBTAREA_FIELDS
      );
      // Subtareas + Errores (bugs). Los Errores cuelgan directo de la Épica,
      // por eso más abajo se resuelve el padre según sea Tarea o Épica.
      const issues = issuesRaw.filter(i =>
        (i.fields?.issuetype?.subtask === true ||
         i.fields?.issuetype?.name === 'Error') &&
        (!soloPropio || esDelUsuario(i.fields?.assignee))
      );

      // Resolver el segundo nivel: Subtarea→Tarea→Épica
      // Recopilar todas las Tareas padre únicas que aún no conocemos la épica
      const tareaKeys = [...new Set(
        issues
          .map(i => i.fields.parent?.key)
          .filter(Boolean)
      )];

      // Traer solo las Tareas necesarias para obtener su parent (Épica)
      const tareaMap = {};
      const CHUNK = 50;
      for (let i = 0; i < tareaKeys.length; i += CHUNK) {
        const chunk = tareaKeys.slice(i, i + CHUNK);
        const jqlChunk = `key in (${chunk.join(',')})`;
        const tareas = await fetchAllPages(auth, JIRA_CLOUD, jqlChunk, ['summary', 'parent', 'description', 'issuetype']);
        tareas.forEach(t => { tareaMap[t.key] = t; });
      }

      // Enriquecer cada subtarea con la épica de su tarea padre
      // También se traen los campos "Código" (customfield_10934), "Contexto del desarrollo" (customfield_11335),
      // "Fecha de inicio" (customfield_10015) y "Fecha de vencimiento" (duedate) de la épica
      // Épicas a consultar: las de las Tareas padre, y las que ya son padre directo (caso Error)
      const esEpica = t => (t?.fields?.issuetype?.hierarchyLevel === 1) || (t?.fields?.issuetype?.name === 'Epic');
      const epicaKeysUnicas = [...new Set(
        Object.values(tareaMap)
          .map(t => esEpica(t) ? t.key : t.fields?.parent?.key)
          .filter(Boolean)
      )];
      const epicaCodigoMap = {};
      const epicaContextoMap = {};
      const epicaFechasMap = {};
      for (let i = 0; i < epicaKeysUnicas.length; i += CHUNK) {
        const batch = epicaKeysUnicas.slice(i, i + CHUNK);
        const epicasIss = await fetchAllPages(auth, JIRA_CLOUD,
          `key in (${batch.join(',')})`,
          ['summary', 'customfield_10934', 'customfield_11335', 'customfield_10015', 'duedate']);
        epicasIss.forEach(iss => {
          epicaCodigoMap[iss.key] = iss.fields?.customfield_10934 || '';
          epicaContextoMap[iss.key] = iss.fields?.customfield_11335 || null;
          epicaFechasMap[iss.key] = { inicio: iss.fields?.customfield_10015 || null, fin: iss.fields?.duedate || null };
        });
      }

      issues.forEach(sub => {
        const padreKey = sub.fields.parent?.key;
        const padre    = padreKey ? tareaMap[padreKey] : null;
        // Si el padre ya es la Épica (caso Error), no hay Tarea intermedia.
        const padreEsEpica = esEpica(padre);
        sub.fields._tareaParent = (padre && !padreEsEpica) ? { key: padre.key, summary: padre.fields?.summary } : null;

        const epKey     = padreEsEpica ? padre.key : padre?.fields?.parent?.key;
        const epSummary = padreEsEpica ? padre.fields?.summary : padre?.fields?.parent?.fields?.summary;
        sub.fields._epicaParent = epKey
          ? { key: epKey, summary: epSummary, codigo: epicaCodigoMap[epKey] || '', contexto: epicaContextoMap[epKey] || null, fechaInicio: epicaFechasMap[epKey]?.inicio || null, fechaFin: epicaFechasMap[epKey]?.fin || null }
          : null;
        sub.fields._esBug = sub.fields?.issuetype?.name === 'Error';
      });

      return res.status(200).json({ issues, total: issues.length, type: 'recursos' });

    } else if (type === 'stories') {
      const { epicKey } = req.body;
      if (!epicKey) return res.status(400).json({ error: 'epicKey requerido' });

      const STORY_FIELDS = ['summary','status','assignee','parent','customfield_10015','duedate','subtasks','customfield_10725','customfield_10726','issuetype','customfield_10930','customfield_11070','customfield_11004','customfield_10895','customfield_10928','customfield_10929','customfield_10934','story_points','customfield_10016','timespent'];
      const SUBTASK_FIELDS = ['summary','status','assignee','parent','customfield_10015','duedate','issuetype','timespent','customfield_10934','customfield_11136'];

      // Buscar todos los hijos directos de la épica (Next-gen: parent=EPIC; clásico: Epic Link)
      let storiesFinal = await fetchAllPages(auth, JIRA_CLOUD,
        `project = PTS AND parent = ${epicKey} ORDER BY created ASC`,
        STORY_FIELDS);

      if (!storiesFinal.length) {
        storiesFinal = await fetchAllPages(auth, JIRA_CLOUD,
          `project = PTS AND "Epic Link" = ${epicKey} AND issuetype not in subTaskIssueTypes() ORDER BY created ASC`,
          STORY_FIELDS);
      }

      // Filtrar solo historias/tareas (excluir subtareas que puedan aparecer)
      storiesFinal = storiesFinal.filter(s => {
        const it = (s.fields?.issuetype?.name || '').toLowerCase();
        return !['subtarea','subtask','sub-task','sub-tarea'].includes(it);
      });

      // Subtareas de cada historia
      const storyKeys = storiesFinal.map(s => s.key);
      const subtaskMap = {};
      for (let i = 0; i < storyKeys.length; i += 50) {
        const chunk = storyKeys.slice(i, i + 50);
        if (!chunk.length) continue;
        const subs = await fetchAllPages(auth, JIRA_CLOUD,
          `project = PTS AND parent in (${chunk.join(',')}) ORDER BY created ASC`,
          SUBTASK_FIELDS);
        subs.forEach(sub => {
          const pk = sub.fields.parent?.key;
          if (pk) { if (!subtaskMap[pk]) subtaskMap[pk] = []; subtaskMap[pk].push(sub); }
        });
      }

      storiesFinal.forEach(s => { s.fields._subtasks = subtaskMap[s.key] || []; });
      return res.status(200).json({ stories: storiesFinal, total: storiesFinal.length, type: 'stories' });


    } else if (type === 'metricas') {
      // Desvío de entrega (historias) = "Fecha fin real desarrollo" − "Fecha fin plan desarrollo".
      // Aplica a historias y a bugs; solo entran los que tienen ambas fechas.
      const MET_FIELDS = [
        'summary', 'status', 'assignee', 'parent', 'duedate', 'issuetype',
        'customfield_10015', // Fecha inicio
        'customfield_10934', // Código
        'customfield_11451', // Resp. Desarrollo (selección múltiple)
      ];
      // Campo "Entregable": solo las historias marcadas con Sí entran a la métrica
      let CF_ENT = await idCampoEntregable(auth, JIRA_CLOUD);
      if (CF_ENT) MET_FIELDS.push(CF_ENT);
      // Historias: Vence = "Fecha fin plan desarrollo" · Entrega = "Fecha fin real desarrollo".
      // Se resuelven por nombre; si no, se usan los ids conocidos de PTS (11449 / 11450).
      const CF_FIN  = (await idCampoPorNombre(auth, JIRA_CLOUD, 'Fecha fin plan desarrollo')) || 'customfield_11449';
      const CF_REAL = (await idCampoPorNombre(auth, JIRA_CLOUD, 'Fecha fin real desarrollo')) || 'customfield_11450';
      [CF_FIN, CF_REAL].forEach(c => { if (!MET_FIELDS.includes(c)) MET_FIELDS.push(c); });
      const nReal = CF_REAL.replace('customfield_', '');
      // Bugs: Entrega = "Fecha cierre bug" · Vence = "Fecha de vencimiento" (duedate)
      const CF_CIERRE = await idCampoPorNombre(auth, JIRA_CLOUD, 'Fecha cierre bug');
      if (CF_CIERRE && !MET_FIELDS.includes(CF_CIERRE)) MET_FIELDS.push(CF_CIERRE);
      // Historias entran por "Fecha fin real desarrollo"; bugs por "Fecha cierre bug"
      const nCierre = CF_CIERRE ? CF_CIERRE.replace('customfield_', '') : null;
      const MET_JQL = nCierre
        ? `project = PTS AND ((issuetype != Error AND cf[${nReal}] IS NOT EMPTY) OR (issuetype = Error AND cf[${nCierre}] IS NOT EMPTY)) ORDER BY created DESC`
        : `project = PTS AND cf[${nReal}] IS NOT EMPTY ORDER BY cf[${nReal}] DESC`;
      let items = await fetchAllPages(auth, JIRA_CLOUD, MET_JQL, MET_FIELDS);

      // Épica de cada item, para mostrar código y nombre de proyecto
      const padres = [...new Set(items.map(i => i.fields.parent?.key).filter(Boolean))];
      const pMap = {};
      for (let i = 0; i < padres.length; i += 50) {
        const chunk = padres.slice(i, i + 50);
        if (!chunk.length) continue;
        const eps = await fetchAllPages(auth, JIRA_CLOUD, `key in (${chunk.join(',')})`,
          ['summary', 'parent', 'customfield_10934', 'customfield_11203', 'issuetype']);
        eps.forEach(e => { pMap[e.key] = e; });
      }
      items.forEach(it => {
        // Una épica no tiene padre: se describe a sí misma
        const tipoIt = it.fields.issuetype || {};
        if (tipoIt.hierarchyLevel === 1 || tipoIt.name === 'Epic') {
          it.fields._epica = { key: it.key, summary: it.fields.summary || it.key,
            codigo: it.fields.customfield_10934 || '', aplicacion: null };
          return;
        }
        const pk = it.fields.parent?.key;
        const padre = pk ? pMap[pk] : null;
        const esEpica = (padre?.fields?.issuetype?.hierarchyLevel === 1) ||
                        (padre?.fields?.issuetype?.name === 'Epic');
        const epKey = esEpica ? padre?.key : padre?.fields?.parent?.key;
        const epSum = esEpica ? padre?.fields?.summary : padre?.fields?.parent?.fields?.summary;
        const ep = esEpica ? padre : (padre?.fields?.parent?.key ? pMap[padre.fields.parent.key] : null);
        it.fields._epica = epKey
          ? { key: epKey, summary: epSum || epKey,
              codigo: (esEpica ? padre?.fields?.customfield_10934 : ep?.fields?.customfield_10934) || '',
              aplicacion: (ep?.fields?.customfield_11203?.value) || null }
          : null;
      });

      // Si no se pudo resolver por el catálogo, se reintenta con una incidencia real
      if (!CF_ENT && items.length) {
        CF_ENT = await idCampoEntregable(auth, JIRA_CLOUD, items[0].key);
        if (CF_ENT) {
          MET_FIELDS.push(CF_ENT);
          items = await fetchAllPages(auth, JIRA_CLOUD, MET_JQL, MET_FIELDS);
        }
      }
      items.forEach(it => {
        it.fields._entregable = CF_ENT ? esEntregable(it.fields[CF_ENT]) : null;
        const esBug = it.fields.issuetype?.name === 'Error';
        // Historias: Vence = "Fecha fin plan desarrollo" · Entrega = "Fecha fin real desarrollo"
        // Bugs:      Vence = "Fecha de vencimiento" · Entrega = "Fecha cierre bug"
        it.fields._vence   = (esBug ? it.fields.duedate : it.fields[CF_FIN]) || null;
        it.fields._entrega = (esBug ? (CF_CIERRE ? it.fields[CF_CIERRE] : null)
                                    : it.fields[CF_REAL]) || null;
      });
      return res.status(200).json({ items, total: items.length, type: 'metricas',
        campoEntregable: CF_ENT || null, campoFin: CF_FIN, campoReal: CF_REAL, campoCierreBug: CF_CIERRE || null });

    } else if (type === 'seguimiento') {
      // Seguimiento por entregable: historias con el campo Entregable = Sí.
      // El estado y las fechas son los de la propia historia.
      let CF_ENT = await idCampoEntregable(auth, JIRA_CLOUD);
      const CF_INI = await idCampoPorNombre(auth, JIRA_CLOUD, 'Fecha inicio desarrollo');
      const CF_FIN = await idCampoPorNombre(auth, JIRA_CLOUD, 'Fecha fin desarrollo');
      // Responsables de QA y UAT de la historia (se resuelven por nombre del campo)
      const idDe = async nombres => {
        for (const n of nombres) { const id = await idCampoPorNombre(auth, JIRA_CLOUD, n); if (id) return id; }
        return null;
      };
      const CF_RESP_QA  = await idDe(['Resp. QA', 'Resp QA', 'Responsable QA']);
      const CF_RESP_UAT = await idDe(['Resp. UAT', 'Resp UAT', 'Responsable UAT']);

      const CAMPOS = ['summary', 'status', 'assignee', 'parent', 'duedate',
                      'customfield_10015', 'issuetype',
                      'customfield_11451'];   // Resp. Desarrollo (selección múltiple)
      [CF_ENT, CF_INI, CF_FIN, CF_RESP_QA, CF_RESP_UAT].forEach(c => { if (c && !CAMPOS.includes(c)) CAMPOS.push(c); });

      const JQL = 'project = PTS AND issuetype not in subTaskIssueTypes() ORDER BY duedate ASC';
      let items = await fetchAllPages(auth, JIRA_CLOUD, JQL, CAMPOS);

      if (!CF_ENT && items.length) {
        CF_ENT = await idCampoEntregable(auth, JIRA_CLOUD, items[0].key);
        if (CF_ENT) { CAMPOS.push(CF_ENT); items = await fetchAllPages(auth, JIRA_CLOUD, JQL, CAMPOS); }
      }

      // Solo historias marcadas como entregable (se excluyen las épicas)
      items = items.filter(it => {
        const t = it.fields.issuetype || {};
        if (t.hierarchyLevel === 1 || t.name === 'Epic') return false;
        return CF_ENT ? esEntregable(it.fields[CF_ENT]) === true : false;
      });

      // Épica de cada historia, para código y nombre de proyecto
      const padres = [...new Set(items.map(i => i.fields.parent?.key).filter(Boolean))];
      const pMap = {};
      for (let i = 0; i < padres.length; i += 50) {
        const chunk = padres.slice(i, i + 50);
        if (!chunk.length) continue;
        const eps = await fetchAllPages(auth, JIRA_CLOUD, `key in (${chunk.join(',')})`,
          ['summary', 'parent', 'customfield_10934', 'issuetype']);
        eps.forEach(e => { pMap[e.key] = e; });
      }
      items.forEach(it => {
        const pk = it.fields.parent?.key;
        const padre = pk ? pMap[pk] : null;
        const esEp = (padre?.fields?.issuetype?.hierarchyLevel === 1) ||
                     (padre?.fields?.issuetype?.name === 'Epic');
        const epKey = esEp ? padre?.key : padre?.fields?.parent?.key;
        const ep = esEp ? padre : (padre?.fields?.parent?.key ? pMap[padre.fields.parent.key] : null);
        it.fields._epica = epKey
          ? { key: epKey,
              summary: (esEp ? padre?.fields?.summary : padre?.fields?.parent?.fields?.summary) || epKey,
              codigo: (esEp ? padre?.fields?.customfield_10934 : ep?.fields?.customfield_10934) || '' }
          : null;
        // Fechas de desarrollo; si el campo no existe se cae a las fechas estándar
        it.fields._ini = (CF_INI ? it.fields[CF_INI] : null) || it.fields.customfield_10015 || null;
        it.fields._fin = (CF_FIN ? it.fields[CF_FIN] : null) || it.fields.duedate || null;
      });

      // ── Responsable por fase ───────────────────────────────────────────
      // El responsable se deriva de las subtareas de la fase en curso:
      // el estado de la historia indica qué fase mirar.
      const nz = t => (t || '').toLowerCase().normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '').replace(/[.\u00B7]/g, '')
        .replace(/\s+/g, ' ').trim();
      const faseDeSubtarea = nombre => {
        const n = nz(nombre);
        if (n.includes('uat')) return 'uat';
        if (n.includes('qa')) return 'qa';
        if (n.includes('produccion')) return 'produccion';
        if (n.includes('analisis')) return 'analisis';
        return 'desarrollo';          // todo lo demás es construcción
      };
      const faseDeEstado = estado => {
        const n = nz(estado);
        if (n === 'analisis') return 'analisis';
        if (n === 'desarrollo') return 'desarrollo';
        if (n.includes('uat')) return 'uat';
        if (n.includes('qa')) return 'qa';
        if (n.includes('produccion')) return 'produccion';
        return null;                  // Backlog, Pendiente, Blocked…
      };

      const hKeys = items.map(i => i.key);
      const subsPorHistoria = {};
      for (let i = 0; i < hKeys.length; i += 50) {
        const chunk = hKeys.slice(i, i + 50);
        if (!chunk.length) continue;
        const subs = await fetchAllPages(auth, JIRA_CLOUD,
          `project = PTS AND parent in (${chunk.join(',')})`,
          ['summary', 'assignee', 'parent', 'status', 'duedate', 'customfield_10015']);
        subs.forEach(su => {
          const pk = su.fields.parent?.key;
          if (!pk) return;
          (subsPorHistoria[pk] = subsPorHistoria[pk] || []).push(su);
        });
      }

      items.forEach(it => {
        const fase = faseDeEstado(it.fields.status?.name);
        it.fields._fase = fase;
        it.fields._responsableFase = null;
        // Etapas del equipo de desarrollo: Desarrollo y las que no tienen fase en
        // curso (Pendiente, Backlog, Blocked). Ahí el responsable es "Resp.
        // Desarrollo" de la historia; si está vacío se deriva de las subtareas.
        // Análisis, QA, UAT y Producción mantienen el responsable de su fase.
        if (fase === 'desarrollo' || fase === null) {
          const rd = (Array.isArray(it.fields.customfield_11451) ? it.fields.customfield_11451 : [])
            .map(o => (o && (o.value || o.name || o.displayName)) || '').filter(Boolean);
          if (rd.length) { it.fields._respDesarrollo = rd; return; }
          // En Desarrollo, con Resp. Desarrollo vacío se muestra "Sin asignar"
          // (no se toma la persona asignada ni las subtareas)
          if (fase === 'desarrollo') { it.fields._sinAsignar = true; return; }
        }
        // Sin fase en curso (Pendiente, Backlog, Blocked) el responsable se toma
        // de las subtareas de desarrollo: el trabajo ya está repartido aunque
        // la historia no haya arrancado.
        const faseResp = fase || 'desarrollo';
        // Las subtareas cerradas no se consideran: ni su responsable ni sus fechas
        const cerrada = su => nz(su.fields.status?.name) === 'cerrado'
          || su.fields.status?.statusCategory?.key === 'done';
        const candidatas = (subsPorHistoria[it.key] || [])
          .filter(su => !cerrada(su) && faseDeSubtarea(su.fields.summary) === faseResp);
        // Responsable con más subtareas en esa fase
        const conteo = {};
        candidatas.forEach(su => {
          const dn = su.fields.assignee?.displayName;
          if (dn) conteo[dn] = (conteo[dn] || 0) + 1;
        });
        // Fechas: en Desarrollo se usan las de la historia; en el resto de
        // fases se toman de la subtarea correspondiente (min inicio, max fin).
        if (fase && fase !== 'desarrollo' && candidatas.length) {
          // Las fechas son las de la subtarea de la fase. Si no las tiene, quedan
          // vacías: no se heredan las de la historia, que son de desarrollo.
          const inis = candidatas.map(su => su.fields.customfield_10015).filter(Boolean);
          const fins = candidatas.map(su => su.fields.duedate).filter(Boolean);
          it.fields._ini = inis.length ? inis.reduce((a, b) => a < b ? a : b) : null;
          it.fields._fin = fins.length ? fins.reduce((a, b) => a > b ? a : b) : null;
        }

        // Pruebas QA → "Resp. QA" · Pruebas UAT → "Resp. UAT" de la historia.
        // Si el campo está vacío, se muestra "Sin asignar".
        const cfFase = fase === 'qa' ? CF_RESP_QA : fase === 'uat' ? CF_RESP_UAT : null;
        // Se decide por la fase, no por si el campo se encontró: en QA y UAT
        // nunca se usa la persona asignada ni las subtareas de desarrollo.
        if (fase === 'qa' || fase === 'uat') {
          const v = cfFase ? it.fields[cfFase] : null;
          const nombres = (Array.isArray(v) ? v : (v ? [v] : []))
            .map(o => (typeof o === 'string' ? o : (o && (o.value || o.name || o.displayName))) || '')
            .map(t => String(t).trim()).filter(Boolean);
          if (nombres.length) {
            it.fields._respFase = nombres;
            it.fields._respFaseCampo = fase === 'qa' ? 'Resp. QA' : 'Resp. UAT';
            return;
          }
          // Campo vacío: "Sin asignar" (no se toma la persona asignada ni las subtareas)
          it.fields._sinAsignar = true;
          return;
        }

        const top = Object.entries(conteo).sort((a, b) => b[1] - a[1])[0];
        if (top) { it.fields._responsableFase = top[0]; return; }
        // En QA y UAT la subtarea de la fase siempre debe tener responsable:
        // si no lo tiene, se muestra "Sin asignar" en vez del asignado de la historia.
        // "Sin asignar" solo si la subtarea de la fase existe y no tiene responsable.
        // Si no hay subtarea de esa fase, se usa la persona asignada de la historia.
        if (candidatas.length && (fase === 'qa' || fase === 'uat')) it.fields._sinAsignar = true;
      });

      return res.status(200).json({ items, total: items.length,
        campoEntregable: CF_ENT || null, campoInicio: CF_INI || null,
        campoFin: CF_FIN || null, type: 'seguimiento' });

    } else if (type === 'informeProyectos') {
      // Lista para el filtro de la pestaña Informe: épicas que tienen al menos
      // una historia con Entregable = Sí. Las subtareas no cuentan.
      let CF_ENT = await idCampoEntregable(auth, JIRA_CLOUD);
      const CAMPOS = ['summary', 'parent', 'issuetype'];
      if (CF_ENT) CAMPOS.push(CF_ENT);
      const JQL = CF_ENT
        ? `project = PTS AND issuetype not in subTaskIssueTypes() AND cf[${CF_ENT.replace('customfield_', '')}] IS NOT EMPTY`
        : 'project = PTS AND issuetype not in subTaskIssueTypes() AND "Entregable" IS NOT EMPTY';
      let items = await fetchAllPages(auth, JIRA_CLOUD, JQL, CAMPOS);
      if (!CF_ENT && items.length) {
        CF_ENT = await idCampoEntregable(auth, JIRA_CLOUD, items[0].key);
        if (CF_ENT) { CAMPOS.push(CF_ENT); items = await fetchAllPages(auth, JIRA_CLOUD, JQL, CAMPOS); }
      }
      const porEpica = {};
      items.forEach(it => {
        const t = it.fields.issuetype || {};
        if (t.subtask || t.hierarchyLevel === 1 || t.name === 'Epic' || t.name === 'Error') return;
        if (!CF_ENT || !esEntregable(it.fields[CF_ENT])) return;
        const p = it.fields.parent;
        if (!p?.key) return;
        if (!porEpica[p.key]) porEpica[p.key] = { key: p.key, summary: p.fields?.summary || p.key, entregables: 0 };
        porEpica[p.key].entregables += 1;
      });
      const proyectos = Object.values(porEpica).sort((a, b) => a.summary.localeCompare(b.summary, 'es'));
      return res.status(200).json({ proyectos, campoEntregable: CF_ENT || null, type: 'informeProyectos' });

    } else if (type === 'informe') {
      // Informe individual de un proyecto (épica):
      //  · Entregables = historias de la épica con Entregable = Sí.
      //  · Bugs, subtareas y horas se asignan al entregable del que cuelgan
      //    (directo o a través de un bug/subtarea intermedia). Lo que cuelga de
      //    la épica o de una historia no entregable queda "sin entregable".
      const { epicKey } = req.body || {};
      if (!epicKey || !/^[A-Z][A-Z0-9]*-\d+$/.test(String(epicKey))) {
        return res.status(400).json({ error: 'epicKey inválido' });
      }
      let CF_ENT = await idCampoEntregable(auth, JIRA_CLOUD, epicKey);
      const CAMPOS = ['summary', 'status', 'issuetype', 'parent', 'assignee', 'priority',
                      'timespent', 'duedate', 'issuelinks', 'statuscategorychangedate', 'created',
                      'customfield_10934',   // Código
                      'customfield_11136',   // Horas estimadas (enteras)
                      'customfield_11451'];  // Resp. Desarrollo (selección múltiple)
      if (CF_ENT) CAMPOS.push(CF_ENT);
      // Responsables por etapa del entregable (se resuelven por nombre del campo)
      const idPrimero = async nombres => {
        for (const n of nombres) { const id = await idCampoPorNombre(auth, JIRA_CLOUD, n); if (id) return id; }
        return null;
      };
      // Todos los ids de los campos con alguno de esos nombres (puede haber duplicados)
      const idsTodos = async nombres => {
        const out = [];
        for (const n of nombres) (await idsCampoPorNombre(auth, JIRA_CLOUD, n))
          .forEach(id => { if (!out.includes(id)) out.push(id); });
        return out;
      };
      // Fase de Análisis: "Responsable análisis" y "Fecha fin plan análisis"
      const CF_ANALISIS = {
        resp: await idsTodos(['Responsable análisis', 'Resp. Análisis', 'Resp Análisis']),
        fin:  await idsTodos(['Fecha fin plan análisis']),
        ini:  await idsTodos(['Fecha inicio análisis']),
        // Puede haber campos duplicados con estos nombres: se revisan todos
        doc:    await idsTodos(['Doc Funcional', 'Documento funcional']),
        matriz: await idsTodos(['Matriz de casos de prueba', 'Matriz de casos']),
      };
      CF_ANALISIS.resp.concat(CF_ANALISIS.fin, CF_ANALISIS.ini, CF_ANALISIS.doc, CF_ANALISIS.matriz).forEach(id => { if (!CAMPOS.includes(id)) CAMPOS.push(id); });
      // Cronograma: fechas de inicio y fin plan de cada fase (todos los campos con ese nombre)
      const CF_FASES = {
        iniDev:  await idsTodos(['Fecha inicio desarrollo']),
        finDev:  await idsTodos(['Fecha fin plan desarrollo']),
        iniQA:   await idsTodos(['Fecha inicio QA']),
        finQA:   await idsTodos(['Fecha fin plan QA']),
        iniUAT:  await idsTodos(['Fecha inicio UAT']),
        finUAT:  await idsTodos(['Fecha fin plan UAT']),
        iniProd: await idsTodos(['Fecha inicio producción', 'Fecha inicio produccion']),
        finProd: await idsTodos(['Fecha fin plan producción', 'Fecha fin plan produccion']),
        realProd: await idsTodos(['Fecha fin real producción', 'Fecha fin real produccion']),
        realDev:  await idsTodos(['Fecha fin real desarrollo']),
        realQA:   await idsTodos(['Fecha fin real QA']),
        realUAT:  await idsTodos(['Fecha fin real UAT']),
      };
      Object.values(CF_FASES).flat().forEach(id => { if (!CAMPOS.includes(id)) CAMPOS.push(id); });
      const fechaDe = (f, ids) => ids.map(id => f[id]).find(Boolean) || null;
      const CF_RESP = {
        analisis:   await idPrimero(['Resp. Análisis', 'Resp Análisis', 'Responsable Análisis']),
        qa:         await idPrimero(['Resp. QA', 'Resp QA', 'Responsable QA']),
        uat:        await idPrimero(['Resp. UAT', 'Resp UAT', 'Responsable UAT']),
        produccion: await idPrimero(['Resp. PROD.', 'Resp. PROD', 'Resp PROD', 'Resp. Producción', 'Resp Producción', 'Responsable Producción']),
      };
      Object.values(CF_RESP).forEach(id => { if (id && !CAMPOS.includes(id)) CAMPOS.push(id); });
      // Campos del % de avance por fase (se resuelven por nombre; pueden no existir aún)
      const CF_AV = {
        analisis:     await idPrimero(['Entregables de análisis', 'Entregables de analisis']),
        qaTotal:      await idPrimero(['Casos QA total', 'Casos QA totales']),
        qaConformes:  await idPrimero(['Casos QA conformes']),
        uatTotal:     await idPrimero(['Casos UAT total', 'Casos UAT totales']),
        uatConformes: await idPrimero(['Casos UAT conformes']),
        finQA:        await idPrimero(['Fecha fin plan QA', 'Fecha fin QA']),
        conformidad:  await idPrimero(['Conformidad', 'Conformidad UAT', 'Conformidad usuario']),
        // Entregables de análisis registrados en campos propios de la historia
        docFuncional: await idPrimero(['Doc Funcional', 'Documento funcional']),
        matrizCasos:  await idPrimero(['Matriz de casos de prueba', 'Matriz de casos']),
        iniDev:       await idPrimero(['Fecha inicio desarrollo']),
        finPlanDev:   await idPrimero(['Fecha fin plan desarrollo']),
      };
      ['customfield_10015'].concat(Object.values(CF_AV))   // 10015 = Fecha de inicio
        .forEach(id => { if (id && !CAMPOS.includes(id)) CAMPOS.push(id); });

      const epicaRes = await fetchAllPages(auth, JIRA_CLOUD, `key = ${epicKey}`,
        ['summary', 'status', 'customfield_10934', 'issuetype', 'duedate', 'customfield_10015', 'created',
         'customfield_10862', 'customfield_11336']);   // Próximos pasos y Estado de proyecto (texto enriquecido)
      const epica = epicaRes[0];
      if (!epica) return res.status(404).json({ error: 'No se encontró el proyecto' });

      // Descendientes por niveles: hijos de la épica, nietos y bisnietos
      // (p. ej. Épica → Historia → Bug → Subtarea del bug).
      const todos = {};
      let nivel = await fetchAllPages(auth, JIRA_CLOUD,
        `project = PTS AND parent = ${epicKey} ORDER BY created ASC`, CAMPOS);
      for (let profundidad = 0; profundidad < 3 && nivel.length; profundidad++) {
        nivel.forEach(i => { todos[i.key] = i; });
        if (profundidad === 2) break;
        const keys = nivel.map(i => i.key);
        let siguiente = [];
        for (let i = 0; i < keys.length; i += 50) {
          const chunk = keys.slice(i, i + 50);
          const hijos = await fetchAllPages(auth, JIRA_CLOUD,
            `project = PTS AND parent in (${chunk.join(',')}) ORDER BY created ASC`, CAMPOS);
          siguiente = siguiente.concat(hijos);
        }
        nivel = siguiente.filter(i => !todos[i.key]);
      }
      const lista = Object.values(todos);

      const esBug = i => i.fields.issuetype?.name === 'Error';
      const esHistoriaEntregable = i => {
        const t = i.fields.issuetype || {};
        if (t.subtask || t.hierarchyLevel === 1 || t.name === 'Epic' || esBug(i)) return false;
        return i.fields.parent?.key === epicKey && !!CF_ENT && esEntregable(i.fields[CF_ENT]);
      };
      const entregableKeys = new Set(lista.filter(esHistoriaEntregable).map(i => i.key));
      // Entregable al que pertenece cada incidencia: se sube por los padres
      const entregablePorPadres = i => {
        let actual = i;
        for (let n = 0; n < 4 && actual; n++) {
          if (entregableKeys.has(actual.key)) return actual.key;
          const pk = actual.fields.parent?.key;
          if (!pk || pk === epicKey) return null;
          actual = todos[pk];
        }
        return null;
      };
      // Lo que cuelga directo de la épica (p. ej. bugs registrados en la épica):
      //  1. si está vinculado a una incidencia del proyecto, va al entregable de esa
      //     incidencia (o queda "sin entregable" si esa incidencia no es de un entregable);
      //  2. si su resumen menciona el nombre de un entregable, va a ese entregable;
      //  3. si la épica tiene una sola historia y es el entregable, va a ese entregable;
      //  4. si no, queda como "sin entregable".
      const historiasEpica = lista.filter(i => {
        const t = i.fields.issuetype || {};
        return i.fields.parent?.key === epicKey && !t.subtask && t.hierarchyLevel !== 1 && !esBug(i);
      });
      const unicoEntregable = entregableKeys.size === 1 && historiasEpica.length === 1
        ? [...entregableKeys][0] : null;
      const STOP = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'en', 'y', 'o', 'a', 'al',
        'para', 'por', 'con', 'sin', 'desde', 'que', 'un', 'una', 'opcion']);
      const tokens = txt => String(txt || '').toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/^\s*\d+\s*[.\-)]\s*/, '')
        .split(/[^a-z0-9]+/).filter(w => w.length > 1 && !STOP.has(w));
      const tokEnt = [...entregableKeys].map(k => ({ k, t: [...new Set(tokens(todos[k]?.fields.summary))] }))
        .filter(e => e.t.length >= 2);
      const entregablePorNombre = resumen => {
        const tb = new Set(tokens(resumen));
        let mejor = null, mejorScore = 0, empate = false;
        tokEnt.forEach(e => {
          const score = e.t.filter(w => tb.has(w)).length / e.t.length;
          if (score > mejorScore) { mejor = e.k; mejorScore = score; empate = false; }
          else if (score === mejorScore) empate = true;
        });
        return mejorScore >= 0.75 && !empate ? mejor : null;
      };
      const entregableDe = i => {
        const porPadres = entregablePorPadres(i);
        if (porPadres) return porPadres;
        // Sube hasta el elemento que cuelga directo de la épica
        let raiz = i;
        for (let n = 0; n < 4 && raiz; n++) {
          const pk = raiz.fields.parent?.key;
          if (!pk || pk === epicKey) break;
          raiz = todos[pk];
        }
        if (!raiz || raiz.fields.parent?.key !== epicKey) return null;
        const t = raiz.fields.issuetype || {};
        const esHistoria = !t.subtask && !esBug(raiz) && t.hierarchyLevel !== 1;
        if (esHistoria) return null;          // historia no entregable: no se reasigna
        const enlazados = (raiz.fields.issuelinks || [])
          .map(l => (l.inwardIssue || l.outwardIssue)?.key).filter(k => k && todos[k]);
        const vinculados = enlazados.map(k => entregablePorPadres(todos[k])).filter(Boolean);
        if (vinculados.length) return vinculados[0];
        // Vinculado a una historia/tarea del proyecto que no es entregable
        if (enlazados.some(k => !esBug(todos[k]))) return null;
        return entregablePorNombre(raiz.fields.summary) || unicoEntregable;
      };

      // Horas estimadas y registradas por entregable (historia + todo lo que cuelga)
      const estPor = {}, segPor = {};
      lista.forEach(i => {
        const ek = entregableDe(i) || '_sin';
        estPor[ek] = (estPor[ek] || 0) + (Number(i.fields.customfield_11136) || 0);
        segPor[ek] = (segPor[ek] || 0) + (i.fields.timespent || 0);
      });

      // Nombres de un campo de responsable: lista, opción única, usuario o texto
      const nombresDe = v => (Array.isArray(v) ? v : (v ? [v] : []))
        .map(o => (typeof o === 'string' ? o : (o && (o.value || o.name || o.displayName))) || '')
        .map(t => String(t).trim()).filter(Boolean);
      const respDe = f => nombresDe(f.customfield_11451);
      const respCampo = (f, id) => (id ? nombresDe(f[id]) : []);
      // Subtareas directas de cada entregable (para % Desarrollo y plan)
      const subtareasDe = k => lista.filter(x => x.fields.issuetype?.subtask && x.fields.parent?.key === k)
        .map(x => ({
          key: x.key,
          summary: x.fields.summary || x.key,
          estado: x.fields.status?.name || '',
          estadoCat: x.fields.status?.statusCategory?.key || '',
          inicio: x.fields.customfield_10015 || null,
          vence: x.fields.duedate || null,
          // Fecha en que pasó a "Listo" (para reconstruir el avance de meses anteriores)
          cierre: x.fields.status?.statusCategory?.key === 'done' ? (x.fields.statuscategorychangedate || '').slice(0, 10) || null : null,
        }));
      const num = v => (v === null || v === undefined || v === '' ? null : Number(v));
      const entregables = lista.filter(i => entregableKeys.has(i.key)).map(i => ({
        key: i.key,
        summary: i.fields.summary || i.key,
        estado: i.fields.status?.name || '',
        estadoCat: i.fields.status?.statusCategory?.key || '',
        respDesarrollo: respDe(i.fields),
        // Primer campo "Responsable análisis" con valor (hay campos duplicados en Jira)
        respAnalisis: (CF_ANALISIS.resp.map(id => nombresDe(i.fields[id])).find(v => v.length))
                      || respCampo(i.fields, CF_RESP.analisis),
        respQA: respCampo(i.fields, CF_RESP.qa),
        respUAT: respCampo(i.fields, CF_RESP.uat),
        respProduccion: respCampo(i.fields, CF_RESP.produccion),
        // Avance por fases
        inicio: i.fields.customfield_10015 || null,
        finQA: CF_AV.finQA ? (i.fields[CF_AV.finQA] || null) : null,
        // Fase de Análisis: Vence = "Fecha fin plan análisis" (Responsable = respAnalisis)
        finPlanAnalisis: CF_ANALISIS.fin.map(id => i.fields[id]).find(Boolean) || null,
        // Cronograma por fases: [inicio, fin plan]. Si Producción no tiene Fecha inicio,
        // empieza donde termina el plan de UAT.
        finRealProduccion: fechaDe(i.fields, CF_FASES.realProd),
        // Cronograma (pista real): Fecha fin real de cada fase
        finRealFases: {
          desarrollo: fechaDe(i.fields, CF_FASES.realDev),
          qa:         fechaDe(i.fields, CF_FASES.realQA),
          uat:        fechaDe(i.fields, CF_FASES.realUAT),
          produccion: fechaDe(i.fields, CF_FASES.realProd),
        },
        fechasFases: {
          analisis:   [fechaDe(i.fields, CF_ANALISIS.ini), fechaDe(i.fields, CF_ANALISIS.fin)],
          desarrollo: [fechaDe(i.fields, CF_FASES.iniDev), fechaDe(i.fields, CF_FASES.finDev)],
          qa:         [fechaDe(i.fields, CF_FASES.iniQA),  fechaDe(i.fields, CF_FASES.finQA)],
          uat:        [fechaDe(i.fields, CF_FASES.iniUAT), fechaDe(i.fields, CF_FASES.finUAT)],
          produccion: [fechaDe(i.fields, CF_FASES.iniProd) || fechaDe(i.fields, CF_FASES.finUAT), fechaDe(i.fields, CF_FASES.finProd)],
        },
        // Análisis: documento (Doc Funcional = Sí), matriz (Matriz de casos de prueba = Sí) y
        // estimación (Fecha inicio desarrollo y Fecha fin plan desarrollo registradas).
        // Si ninguno de esos campos existe se usa "Entregables de análisis"; null = sin datos
        // Análisis: Doc Funcional = Sí (40%), Matriz de casos de prueba = Sí (30%) y
        // planificación (30%) = Responsable análisis + Fecha inicio análisis + Fecha fin plan análisis.
        // Si ninguno de esos campos existe se usa "Entregables de análisis"; null = sin datos
        analisis: (() => {
          const si = v => nombresDe(v).some(x => /^s[ií]$|^yes$|^true$/i.test(String(x).trim()));
          const conValor = ids => ids.some(id => nombresDe(i.fields[id]).length || (i.fields[id] && typeof i.fields[id] === 'string'));
          const hayPlan = CF_ANALISIS.resp.length && CF_ANALISIS.ini.length && CF_ANALISIS.fin.length;
          const siEn = ids => ids.some(id => si(i.fields[id]));
          if (CF_ANALISIS.doc.length || CF_ANALISIS.matriz.length || hayPlan) {
            const out = [];
            if (siEn(CF_ANALISIS.doc)) out.push('documento');
            if (siEn(CF_ANALISIS.matriz)) out.push('matriz');
            if (hayPlan && conValor(CF_ANALISIS.resp) && conValor(CF_ANALISIS.ini) && conValor(CF_ANALISIS.fin))
              out.push('planificacion');
            return out;
          }
          return CF_AV.analisis ? nombresDe(i.fields[CF_AV.analisis]) : null;
        })(),
        casosQA:  { total: CF_AV.qaTotal ? num(i.fields[CF_AV.qaTotal]) : null,
                    conformes: CF_AV.qaConformes ? num(i.fields[CF_AV.qaConformes]) : null },
        casosUAT: { total: CF_AV.uatTotal ? num(i.fields[CF_AV.uatTotal]) : null,
                    conformes: CF_AV.uatConformes ? num(i.fields[CF_AV.uatConformes]) : null },
        conformidad: CF_AV.conformidad ? nombresDe(i.fields[CF_AV.conformidad]) : [],   // ["Sí"] = conformidad del usuario
        subtareas: subtareasDe(i.key),
        asignado: i.fields.assignee?.displayName || null,
        vence: i.fields.duedate || null,
        horasEstimadas: estPor[i.key] || 0,
        segRegistrados: segPor[i.key] || 0,
      }));
      const bugs = lista.filter(esBug).map(i => ({
        key: i.key,
        summary: i.fields.summary || i.key,
        estado: i.fields.status?.name || '',
        estadoCat: i.fields.status?.statusCategory?.key || '',
        prioridad: i.fields.priority?.name || null,
        asignado: i.fields.assignee?.displayName || null,
        entregable: entregableDe(i),
      }));

      // Horas por persona y entregable, desde el registro de actividad (worklogs)
      const traerWorklogs = async key => {
        let startAt = 0, todosW = [];
        for (let vuelta = 0; vuelta < 20; vuelta++) {
          const r = await jiraGet(auth, JIRA_CLOUD,
            `/rest/api/3/issue/${key}/worklog?startAt=${startAt}&maxResults=1000`);
          if (r.status !== 200) break;
          const w = r.body.worklogs || [];
          todosW = todosW.concat(w);
          startAt += w.length;
          if (!w.length || startAt >= (r.body.total || 0)) break;
        }
        return todosW;
      };
      const conHoras = lista.filter(i => (i.fields.timespent || 0) > 0);
      // Línea base de costo: Fecha de vencimiento ORIGINAL (no la real) del entregable; si no tiene, la de la épica.
      // Las horas registradas después de esa fecha son desviación de costo.
      const porKey = Object.fromEntries(lista.map(i => [i.key, i]));
      const baseEpica = epica?.fields?._duedatePlan || epica?.fields?.duedate || null;
      const lineaBase = ek => { const e = porKey[ek]; return (e && (e.fields._duedatePlan || e.fields.duedate)) || baseEpica; };
      const acum = {};   // "entregable|autor" → segundos
      const acumFuera = {};   // "entregable|autor" → segundos registrados después de la línea base
      for (let i = 0; i < conHoras.length; i += 10) {
        const lote = conHoras.slice(i, i + 10);
        const logs = await Promise.all(lote.map(x => traerWorklogs(x.key).catch(() => [])));
        lote.forEach((x, idx) => {
          const ek = entregableDe(x) || '';
          const sub = esSubtarea(x);
          logs[idx].forEach(w => {
            const autor = (sub ? personaEquivalente(w.author) : w.author)?.displayName || 'Sin autor';
            const k = `${ek}|${autor}`;
            acum[k] = (acum[k] || 0) + (w.timeSpentSeconds || 0);
            const lb = lineaBase(ek);
            if (lb && (w.started || '').slice(0, 10) > lb) acumFuera[k] = (acumFuera[k] || 0) + (w.timeSpentSeconds || 0);
          });
        });
      }
      const horas = Object.entries(acum).map(([k, seg]) => {
        const [ek, autor] = k.split('|');
        return { entregable: ek || null, autor, seg, segFuera: acumFuera[k] || 0, lineaBase: lineaBase(ek) };
      });

      // Historial de estados (changelog) de la épica y de cada entregable, para reconstruir
      // el avance y el plazo a la fecha de cierre de meses anteriores
      const historialEstados = async (key) => {
        const r = await jiraGet(auth, JIRA_CLOUD, `/rest/api/3/issue/${key}/changelog?maxResults=100`);
        if (r.status !== 200) return [];
        return (r.body?.values || []).flatMap(h => (h.items || [])
          .filter(it => it.field === 'status')
          .map(it => ({ fecha: (h.created || '').slice(0, 10), de: it.fromString || '', a: it.toString || '' })))
          .sort((a, b) => a.fecha.localeCompare(b.fecha));
      };
      const [histEpica, ...histEnt] = await Promise.all([epica.key, ...entregables.map(e => e.key)]
        .map(k => historialEstados(k).catch(() => [])));
      entregables.forEach((e, idx) => {
        const it = lista.find(x => x.key === e.key);
        e.creado = (it?.fields?.created || '').slice(0, 10) || null;
        e.estados = histEnt[idx] || [];
      });

      return res.status(200).json({
        type: 'informe',
        epica: { key: epica.key, summary: epica.fields?.summary || epica.key,
                 vence: epica.fields?.duedate || null,   // Fecha de vencimiento del proyecto
                 venceBase: epica.fields?._duedatePlan || epica.fields?.duedate || null,   // Fecha de vencimiento original (línea base)
                 venceReal: epica.fields?.[CF_VENCE_REAL] || null,   // Fecha de vencimiento real
                 inicio: epica.fields?.customfield_10015 || null,   // Fecha de inicio del proyecto
                 codigo: epica.fields?.customfield_10934 || '', estado: epica.fields?.status?.name || '',
                 proximosPasos: epica.fields?.customfield_10862 || null,
                 estadoProyecto: epica.fields?.customfield_11336 || null,   // Estado de proyecto
                 creado: (epica.fields?.created || '').slice(0, 10) || null, estados: histEpica || [] },
        campoEntregable: CF_ENT || null,
        camposResponsable: CF_RESP,
        camposAvance: CF_AV,
        entregables, bugs, horas,
        sinEntregable: { horasEstimadas: estPor._sin || 0, segRegistrados: segPor._sin || 0 },
      });

    } else if (type === 'bugs') {
      // Módulo de gestión de bugs: todos los Errores del proyecto con su épica,
      // fechas, horas estimadas y horas registradas (propias + de sus subtareas).
      const BUG_FIELDS = [
        'summary', 'status', 'assignee', 'parent', 'duedate', 'created', 'issuetype',
        'timespent', 'priority',
        'customfield_10015', // Fecha inicio
        'customfield_11136', // Horas estimadas
        'customfield_11203', // Aplicación (del propio bug)
      ];
      // "Fecha de entrega bug" se resuelve por nombre
      const CF_ENTREGA_BUG = await idCampoPorNombre(auth, JIRA_CLOUD, 'Fecha de entrega bug');
      if (CF_ENTREGA_BUG) BUG_FIELDS.push(CF_ENTREGA_BUG);
      const bugs = await fetchAllPages(
        auth, JIRA_CLOUD,
        'project = PTS AND issuetype = Error ORDER BY created DESC',
        BUG_FIELDS
      );

      // Subtareas colgadas de un bug: sus horas se suman al bug padre.
      const bugKeys = bugs.map(b => b.key);
      const subHoras = {};
      for (let i = 0; i < bugKeys.length; i += 50) {
        const chunk = bugKeys.slice(i, i + 50);
        if (!chunk.length) continue;
        const subs = await fetchAllPages(auth, JIRA_CLOUD,
          `project = PTS AND parent in (${chunk.join(',')})`,
          ['parent', 'timespent', 'customfield_11136']);
        subs.forEach(s => {
          const pk = s.fields.parent?.key;
          if (!pk) return;
          if (!subHoras[pk]) subHoras[pk] = { seg: 0, est: 0, n: 0 };
          subHoras[pk].seg += s.fields.timespent || 0;
          subHoras[pk].est += s.fields.customfield_11136 || 0;
          subHoras[pk].n += 1;
        });
      }

      // Épicas padre: nombre y código para agrupar por proyecto.
      const epKeys = [...new Set(bugs.map(b => b.fields.parent?.key).filter(Boolean))];
      const epMap = {};
      for (let i = 0; i < epKeys.length; i += 50) {
        const chunk = epKeys.slice(i, i + 50);
        if (!chunk.length) continue;
        const eps = await fetchAllPages(auth, JIRA_CLOUD,
          `key in (${chunk.join(',')})`,
          ['summary', 'parent', 'customfield_10934', 'customfield_11203', 'issuetype']);
        eps.forEach(e => { epMap[e.key] = e; });
      }

      bugs.forEach(b => {
        const pk = b.fields.parent?.key;
        const padre = pk ? epMap[pk] : null;
        const esEpica = (padre?.fields?.issuetype?.hierarchyLevel === 1) ||
                        (padre?.fields?.issuetype?.name === 'Epic');
        // Si el bug cuelga de una historia, se sube un nivel hasta la épica.
        const epKey = esEpica ? padre?.key : padre?.fields?.parent?.key;
        const epSum = esEpica ? padre?.fields?.summary : padre?.fields?.parent?.fields?.summary;
        const epica = esEpica ? padre : (epKey ? epMap[epKey] : null);
        b.fields._epica = epKey
          ? { key: epKey, summary: epSum || epKey,
              codigo: (esEpica ? padre?.fields?.customfield_10934 : '') || '',
              aplicacion: (epica?.fields?.customfield_11203?.value) || null }
          : null;
        const extra = subHoras[b.key] || { seg: 0, est: 0, n: 0 };
        b.fields._segTotal   = (b.fields.timespent || 0) + extra.seg;
        b.fields._estTotal   = (b.fields.customfield_11136 || 0) + extra.est;
        b.fields._nSubtareas = extra.n;
        // Aplicación registrada en el bug (no la de su épica)
        b.fields._aplicacion = b.fields.customfield_11203?.value || null;
        b.fields._entregaBug = CF_ENTREGA_BUG ? (b.fields[CF_ENTREGA_BUG] || null) : null;
      });

      return res.status(200).json({ bugs, total: bugs.length, type: 'bugs' });

    } else if (type === 'bugHoras') {
      // Horas registradas en bugs, desde el Registro de actividad (worklogs).
      // Se incluyen los worklogs de las subtareas del bug, sumados al bug padre.
      // El mes es el de la fecha en que se hizo el trabajo (worklog.started).
      const bugs = await fetchAllPages(auth, JIRA_CLOUD,
        'project = PTS AND issuetype = Error ORDER BY created DESC',
        ['summary', 'timespent']);
      const info = {};
      bugs.forEach(b => { info[b.key] = { resumen: b.fields.summary || b.key }; });

      // Incidencias con horas: el propio bug o sus subtareas (clave → bug padre)
      const conHoras = bugs.filter(b => (b.fields.timespent || 0) > 0)
        .map(b => ({ key: b.key, bug: b.key }));
      const bugKeys = bugs.map(b => b.key);
      for (let i = 0; i < bugKeys.length; i += 50) {
        const chunk = bugKeys.slice(i, i + 50);
        if (!chunk.length) continue;
        const subs = await fetchAllPages(auth, JIRA_CLOUD,
          `project = PTS AND parent in (${chunk.join(',')})`, ['parent', 'timespent']);
        subs.forEach(su => {
          const pk = su.fields.parent?.key;
          if (pk && (su.fields.timespent || 0) > 0) conHoras.push({ key: su.key, bug: pk });
        });
      }

      // Worklogs de cada incidencia, paginados, en lotes de 10 en paralelo
      const traerWorklogs = async key => {
        let startAt = 0, todos = [];
        for (let vuelta = 0; vuelta < 20; vuelta++) {
          const r = await jiraGet(auth, JIRA_CLOUD,
            `/rest/api/3/issue/${key}/worklog?startAt=${startAt}&maxResults=1000`);
          if (r.status !== 200) break;
          const w = r.body.worklogs || [];
          todos = todos.concat(w);
          startAt += w.length;
          if (!w.length || startAt >= (r.body.total || 0)) break;
        }
        return todos;
      };
      const acum = {};   // "bug|autor|mes" → segundos
      for (let i = 0; i < conHoras.length; i += 10) {
        const lote = conHoras.slice(i, i + 10);
        const logs = await Promise.all(lote.map(x => traerWorklogs(x.key).catch(() => [])));
        lote.forEach((x, idx) => {
          logs[idx].forEach(w => {
            const mes = (w.started || '').slice(0, 7);
            if (!/^\d{4}-\d{2}$/.test(mes)) return;
            const aw = x.key !== x.bug ? personaEquivalente(w.author) : w.author;   // subtarea del bug
            const autor = aw?.displayName || 'Sin autor';
            const k = `${x.bug}|${autor}|${mes}`;
            acum[k] = (acum[k] || 0) + (w.timeSpentSeconds || 0);
          });
        });
      }
      const registros = Object.entries(acum).map(([k, seg]) => {
        const [bug, autor, mes] = k.split('|');
        return { bug, resumen: info[bug]?.resumen || bug, autor, mes,
                 horas: Math.round(seg / 36) / 100 };
      });
      return res.status(200).json({ registros, total: registros.length, type: 'bugHoras' });

    } else if (type === 'bugHistory') {
      // Ciclo de vida de un bug: se reconstruye desde el changelog de Jira,
      // que conserva los valores anteriores aunque los campos se sobrescriban.
      const { key } = req.body;
      if (!key) return res.status(400).json({ error: 'Falta la clave del bug' });
      const r = await jiraGet(auth, JIRA_CLOUD,
        `/rest/api/3/issue/${encodeURIComponent(key)}?expand=changelog&fields=summary,status,duedate,created,customfield_10015`);
      if (!r.ok) return res.status(r.status).json({ error: 'No se pudo leer el historial' });
      const d = r.body || {};
      // Se devuelve solo lo necesario: evita mandar avatares y campos irrelevantes.
      const eventos = [];
      (d.changelog?.histories || []).forEach(h => {
        (h.items || []).forEach(it => {
          const fid = (it.fieldId || it.field || '').toLowerCase();
          let tipo = null;
          if (fid === 'status') tipo = 'estado';
          else if (fid === 'duedate') tipo = 'vence';
          else if (fid === 'customfield_10015') tipo = 'inicio';
          else if (fid === 'assignee') tipo = 'responsable';
          else if (fid === 'customfield_11136') tipo = 'horas';
          if (!tipo) return;
          eventos.push({
            t: h.created,
            tipo,
            de: it.fromString || it.from || null,
            a: it.toString || it.to || null,
            autor: h.author?.displayName || '—'
          });
        });
      });
      eventos.sort((a, b) => new Date(a.t) - new Date(b.t));
      return res.status(200).json({
        key: d.key,
        summary: d.fields?.summary || '',
        estadoActual: d.fields?.status?.name || '',
        creado: d.fields?.created || null,
        eventos,
        type: 'bugHistory'
      });

    } else if (type === 'resumen') {
      // ── RESUMEN DEL PORTAFOLIO: datos de los últimos N meses ─────────────
      // Se devuelven datos compactos; los indicadores se calculan en el navegador.
      if (!(user.permisos || []).includes('tab.resumen'))
        return res.status(403).json({ error: 'No tienes permiso para ver el Resumen del portafolio.' });
      const meses = Math.min(Math.max(+(req.body?.meses) || 6, 1), 24);
      const hoy = new Date();
      const ini = new Date(hoy.getFullYear(), hoy.getMonth() - (meses - 1), 1);
      const iniIso = `${ini.getFullYear()}-${String(ini.getMonth() + 1).padStart(2, '0')}-01`;
      const ini2 = new Date(ini); ini2.setMonth(ini2.getMonth() - 3);
      const ini2Iso = `${ini2.getFullYear()}-${String(ini2.getMonth() + 1).padStart(2, '0')}-01`;
      const cfPor = async (nombres, def) => {
        for (const n of nombres) { const id = await idCampoPorNombre(auth, JIRA_CLOUD, n); if (id) return id; }
        return def;
      };
      const CF_PLAN = await cfPor(['Fecha fin plan desarrollo'], 'customfield_11449');
      const CF_REAL = await cfPor(['Fecha fin real desarrollo'], 'customfield_11450');
      const CF_CIERRE = await cfPor(['Fecha cierre bug'], 'customfield_11484');
      const CF_ENT = await idCampoEntregable(auth, JIRA_CLOUD).catch(() => null);
      const n = id => id.replace('customfield_', '');
      const f = (iss, k) => iss.fields?.[k] ?? null;

      // 1) Entregables con fecha fin plan desarrollo en el rango
      const entJql = `project = PTS AND issuetype != Error AND cf[${n(CF_PLAN)}] >= "${iniIso}"`
        + (CF_ENT ? ` AND cf[${n(CF_ENT)}] = "Sí"` : '');
      const ent = await fetchAllPages(auth, JIRA_CLOUD, entJql,
        ['status', 'customfield_10015', 'summary', 'parent', 'customfield_11451', CF_PLAN, CF_REAL, CF_ENT].filter(Boolean));
      // 2) Bugs: recientes o aún abiertos (para reconstruir los abiertos al cierre de cada mes)
      const bugs = await fetchAllPages(auth, JIRA_CLOUD,
        `project = PTS AND issuetype = Error AND key not in (PTS-1398, PTS-1399) AND (created >= "${ini2Iso}" OR statusCategory != Done)`,
        ['status', 'priority', 'created', 'duedate', 'customfield_10015', 'statuscategorychangedate', 'parent', 'summary', 'assignee', 'customfield_11203', CF_CIERRE]);   // 11203 = Aplicación
      // 3) Subtareas cerradas en el rango (estimado vs registrado)
      const subC = await fetchAllPages(auth, JIRA_CLOUD,
        `project = PTS AND issuetype in subTaskIssueTypes() AND statusCategory = Done AND statusCategoryChangedDate >= "${iniIso}"`,
        ['customfield_11136', 'timespent', 'statuscategorychangedate']);
      // 4) Subtareas creadas en el rango (cobertura de estimación)
      const subN = await fetchAllPages(auth, JIRA_CLOUD,
        `project = PTS AND issuetype in subTaskIssueTypes() AND created >= "${iniIso}"`,
        ['customfield_11136', 'created']);

      // 5) Proyectos terminados: épicas que pasaron a Producción en el rango. Fechas de la épica:
      //    Inicio = Fecha de inicio de la épica · Fin = Fecha fin plan producción
      //    (o Fecha de vencimiento) · Producción = Fecha fin real producción (o pase a Producción).
      //    El historial de cambios de la fecha Fin indica si el proyecto fue replanificado.
      const CF_PROD_REAL = await cfPor(['Fecha fin real producción'], null);
      const CF_PROD_PLAN = await cfPor(['Fecha fin plan producción'], null);
      const epTerm = await fetchAllPages(auth, JIRA_CLOUD,
        `project = PTS AND issuetype = Epic AND status = "Producción" AND statusCategoryChangedDate >= "${iniIso}"`,
        ['summary', 'duedate', 'customfield_10934', 'statuscategorychangedate', 'customfield_10015',   // 10015 = Fecha de inicio
         CF_PROD_REAL, CF_PROD_PLAN].filter(Boolean));
      // Fechas de producción tomadas de las HISTORIAS entregables de cada épica:
      // Fin = la última "Fecha fin plan producción" de sus entregables;
      // Producción = la última "Fecha fin real producción" de sus entregables.
      // Si ningún entregable tiene la fecha, se usa la de la épica.
      const prodHist = {};
      if (epTerm.length && (CF_PROD_PLAN || CF_PROD_REAL)) {
        const keys = epTerm.map(e => e.key);
        for (let k = 0; k < keys.length; k += 80) {
          const hs = await fetchAllPages(auth, JIRA_CLOUD,
            `parent in (${keys.slice(k, k + 80).join(',')}) AND issuetype not in subTaskIssueTypes() AND issuetype != Error`
              + (CF_ENT ? ` AND cf[${n(CF_ENT)}] = "Sí"` : ''),
            ['parent', CF_PROD_PLAN, CF_PROD_REAL].filter(Boolean));
          hs.forEach(h => {
            const pk = f(h, 'parent')?.key; if (!pk) return;
            const r = prodHist[pk] || (prodHist[pk] = { plan: null, real: null });
            const pl = CF_PROD_PLAN ? f(h, CF_PROD_PLAN) : null, re = CF_PROD_REAL ? f(h, CF_PROD_REAL) : null;
            if (pl && (!r.plan || pl > r.plan)) r.plan = pl;
            if (re && (!r.real || re > r.real)) r.real = re;
          });
        }
      }
      const proyTerminados = [];
      for (let k = 0; k < epTerm.length; k += 8) {
        const lote = epTerm.slice(k, k + 8);
        const hist = await Promise.all(lote.map(e =>
          jiraGet(auth, JIRA_CLOUD, `/rest/api/3/issue/${e.key}/changelog?maxResults=100`).catch(() => null)));
        lote.forEach((e, idx) => {
          const finPlanEp = CF_PROD_PLAN ? f(e, CF_PROD_PLAN) : null;
          // "Fecha de vencimiento real" de la épica: si tiene valor, es la fecha final del proyecto
          const venceRealEp = f(e, CF_VENCE_REAL) || null;
          const finPlan = venceRealEp || prodHist[e.key]?.plan || finPlanEp;
          const finReal = prodHist[e.key]?.real || ((CF_PROD_REAL && f(e, CF_PROD_REAL)) || null);
          // Cambios de la fecha Fin (historial de la épica): "Fecha fin plan producción" si la épica la tiene; si no, la Fecha de vencimiento
          const campoFin = venceRealEp ? 'duedate' : (finPlanEp ? CF_PROD_PLAN : 'duedate');
          const cambios = (hist[idx]?.body?.values || []).flatMap(h => (h.items || [])
            .filter(it => (campoFin === 'duedate' ? (it.field === 'duedate' || it.fieldId === CF_VENCE_REAL) : it.fieldId === campoFin))
            .map(it => ({ fecha: (h.created || '').slice(0, 10), de: (it.from || '').slice(0, 10) || null, a: (it.to || '').slice(0, 10) || null })))
            .sort((a, b) => a.fecha.localeCompare(b.fecha));
          const fin = finPlan || f(e, 'duedate');
          const primero = cambios.find(c => c.a);
          const original = cambios.length ? (cambios[0].de || primero?.a || fin) : fin;
          proyTerminados.push({ key: e.key, codigo: (f(e, 'customfield_10934') || e.key).trim(), nombre: f(e, 'summary') || e.key,
            inicio: f(e, 'customfield_10015') || null,   // Fecha de inicio de la épica
            termino: fin, finCampo: venceRealEp ? 'vencimiento real' : finPlan ? 'plan producción' : (fin ? 'vencimiento' : null),
            original,
            produccion: finReal || (f(e, 'statuscategorychangedate') || '').slice(0, 10),
            // Fechas de las historias entregables (o de la épica si no las tienen), para el Desvío
            finPlanProd: finPlan || null,
            finRealProd: finReal || null,
            replanificaciones: cambios.filter(c => c.de && c.a && c.de !== c.a).length });
        });
      }

      // Épicas de entregables y bugs (código y nombre del proyecto para los detalles)
      const epKeys = [...new Set([...ent, ...bugs].map(i => f(i, 'parent')?.key).filter(Boolean))];
      const epInfo = {};
      for (let k = 0; k < epKeys.length; k += 80) {
        const lote = await fetchAllPages(auth, JIRA_CLOUD, `key in (${epKeys.slice(k, k + 80).join(',')})`, ['summary', 'customfield_10934']);
        lote.forEach(e => { epInfo[e.key] = { codigo: (f(e, 'customfield_10934') || e.key).trim(), nombre: f(e, 'summary') || e.key }; });
      }
      const proy = i => { const k = f(i, 'parent')?.key; return epInfo[k] || { codigo: k || '', nombre: f(i, 'parent')?.fields?.summary || 'Sin épica' }; };
      const nombres = v => (Array.isArray(v) ? v : (v ? [v] : [])).map(o => o?.value || o?.displayName || o?.name || '').filter(Boolean);

      return res.status(200).json({
        type: 'resumen', desde: iniIso, meses, terminados: proyTerminados,
        entregables: ent.map(i => ({ key: i.key, estado: f(i, 'status')?.name || '', cat: f(i, 'status')?.statusCategory?.key || '',
          inicio: f(i, 'customfield_10015'), plan: f(i, CF_PLAN), real: f(i, CF_REAL),
          resumen: f(i, 'summary') || i.key, codigo: proy(i).codigo, proyecto: proy(i).nombre,
          responsable: nombres(f(i, 'customfield_11451')) })),
        bugs: bugs.map(i => ({ key: i.key, prio: f(i, 'priority')?.name || '', cat: f(i, 'status')?.statusCategory?.key || '',
          creado: (f(i, 'created') || '').slice(0, 10), inicio: f(i, 'customfield_10015'), vence: f(i, 'duedate'),
          cambio: f(i, 'statuscategorychangedate'), cierreBug: f(i, CF_CIERRE), epica: f(i, 'parent')?.key || null,
          estado: f(i, 'status')?.name || '', resumen: f(i, 'summary') || i.key, codigo: proy(i).codigo, proyecto: proy(i).nombre,
          responsable: f(i, 'assignee')?.displayName || null, aplicacion: f(i, 'customfield_11203')?.value || null })),
        subCerradas: subC.map(i => ({ est: f(i, 'customfield_11136'), seg: f(i, 'timespent') || 0, cierre: (f(i, 'statuscategorychangedate') || '').slice(0, 10) })),
        subNuevas: subN.map(i => ({ est: f(i, 'customfield_11136'), creado: (f(i, 'created') || '').slice(0, 10) })),
      });

    } else if (type === 'resumenHistorico') {
      // Fotos mensuales del Resumen (indicadores de estado, como el plazo), guardadas
      // como propiedad del proyecto PTS en Jira. accion: 'leer' | 'guardar' {mes, foto}
      if (!(user.permisos || []).includes('tab.resumen'))
        return res.status(403).json({ error: 'No tienes permiso para ver el Resumen del portafolio.' });
      const PROP = '/rest/api/3/project/PTS/properties/pmo.resumen.historico';
      const leer = async () => {
        const r = await jiraGet(auth, JIRA_CLOUD, PROP);
        return r.status === 200 ? (r.body?.value || {}) : {};
      };
      const { accion, mes, foto } = req.body || {};
      if (accion === 'guardar') {
        if (!/^\d{4}-\d{2}$/.test(mes || '') || !foto) return res.status(400).json({ error: 'Mes o foto inválidos.' });
        const hist = await leer();
        hist[mes] = { ...foto, guardado: new Date().toISOString() };
        const r = await jiraPut(auth, JIRA_CLOUD, PROP, hist);
        if (r.status >= 300) return res.status(200).json({ ok: false, error: `Jira ${r.status}` });
        return res.status(200).json({ ok: true });
      }
      return res.status(200).json({ historico: await leer() });

    } else if (type === 'capacity') {
      // Subtareas + worklogs por fecha
      // 1. Traer todas las subtareas (mínimo de campos necesarios)
      const CAP_FIELDS = [
        'summary', 'assignee', 'parent', 'issuetype', 'customfield_10934',   // Código (para épicas)
        'customfield_10015', // Fecha inicio
        'duedate',
        'customfield_10930', // Área
        'customfield_11136', // Horas Estimadas
        'customfield_11137', // Horas Pendientes
        'customfield_11037', // Asignado (iniciales múltiples, ej: RP, AA, EN)
        'customfield_11070', // Asignado alternativo
      ];
      const subtareas = await fetchAllPages(
        auth, JIRA_CLOUD,
        'project = PTS AND timespent > 0 ORDER BY created ASC',   // toda incidencia con horas registradas (épicas, historias, tareas, subtareas, bugs)
        CAP_FIELDS
      );

      // 2. Obtener épica de cada subtarea/bug: issue → historia (parent) → épica (parent.parent)
      //    Recoger keys únicos de historias padre, buscarlas en batch
      const storyKeys = [...new Set(
        subtareas.map(s => s.fields?.parent?.key).filter(Boolean)
      )];

      // Mapa storyKey → epicSummary + epicCodigo
      const epicNameMap = {};
      const epicCodigoMap = {};
      if (storyKeys.length) {
        const STORY_BATCH = 50;
        // Nivel 1: buscar los parents directos (historias o épicas)
        const level1Map = {}; // key → {codigo, parentKey, summary}
        for (let i = 0; i < storyKeys.length; i += STORY_BATCH) {
          const batch = storyKeys.slice(i, i + STORY_BATCH);
          const issues = await fetchAllPages(auth, JIRA_CLOUD,
            `key in (${batch.join(',')})`,
            ['parent','summary','customfield_10934']);
          issues.forEach(iss => {
            level1Map[iss.key] = {
              codigo:    iss.fields?.customfield_10934 || '',
              summary:   iss.fields?.summary || iss.key,
              parentKey: iss.fields?.parent?.key || ''
            };
          });
        }

        // Nivel 2: buscar los parents de los parents
        const level2Keys = [...new Set(
          Object.values(level1Map).map(v => v.parentKey).filter(Boolean)
        )];
        const level2Map = {}; // key → {codigo, summary, parentKey}
        for (let i = 0; i < level2Keys.length; i += STORY_BATCH) {
          const batch = level2Keys.slice(i, i + STORY_BATCH);
          const issues = await fetchAllPages(auth, JIRA_CLOUD,
            `key in (${batch.join(',')})`,
            ['summary','customfield_10934','parent']);
          issues.forEach(iss => {
            level2Map[iss.key] = {
              codigo:    iss.fields?.customfield_10934 || '',
              summary:   iss.fields?.summary || iss.key,
              parentKey: iss.fields?.parent?.key || ''
            };
          });
        }

        // Nivel 3: buscar parents de nivel 2 (para cadenas Bug→Historia→Épica)
        const level3Keys = [...new Set(
          Object.values(level2Map).filter(v => !v.codigo && v.parentKey).map(v => v.parentKey)
        )];
        const level3Map = {}; // key → {codigo, summary}
        for (let i = 0; i < level3Keys.length; i += STORY_BATCH) {
          const batch = level3Keys.slice(i, i + STORY_BATCH);
          const issues = await fetchAllPages(auth, JIRA_CLOUD,
            `key in (${batch.join(',')})`,
            ['summary','customfield_10934']);
          issues.forEach(iss => {
            level3Map[iss.key] = {
              codigo:  iss.fields?.customfield_10934 || '',
              summary: iss.fields?.summary || iss.key
            };
          });
        }

        // Resolver para cada subtarea subiendo niveles hasta encontrar código de épica
        storyKeys.forEach(sk => {
          const l1 = level1Map[sk];
          if(!l1) return;
          if(l1.codigo) {
            epicCodigoMap[sk] = l1.codigo;
            epicNameMap[sk]   = l1.summary;
          } else if(l1.parentKey && level2Map[l1.parentKey]) {
            const l2 = level2Map[l1.parentKey];
            if(l2.codigo) {
              epicCodigoMap[sk] = l2.codigo;
              epicNameMap[sk]   = l2.summary;
            } else if(l2.parentKey && level3Map[l2.parentKey]) {
              const l3 = level3Map[l2.parentKey];
              epicCodigoMap[sk] = l3.codigo || l2.parentKey;
              epicNameMap[sk]   = l3.summary;
            } else {
              epicCodigoMap[sk] = '';
              epicNameMap[sk]   = l2.summary;
            }
          } else {
            epicCodigoMap[sk] = '';
            epicNameMap[sk]   = l1.summary;
          }
        });
      }

      // Inyectar epicName en cada subtarea
      subtareas.forEach(s => {
        // Horas registradas directamente en una épica: la épica es ella misma
        if (s.fields?.issuetype?.hierarchyLevel === 1 || s.fields?.issuetype?.name === 'Epic') {
          s.fields._epicName   = s.fields.summary || s.key;
          s.fields._epicCodigo = s.fields.customfield_10934 || '';
          return;
        }
        const storyKey = s.fields?.parent?.key;
        s.fields._epicName   = storyKey ? (epicNameMap[storyKey]   || '') : '';
        s.fields._epicCodigo = storyKey ? (epicCodigoMap[storyKey] || '') : '';
      });

      // 3. Por cada subtarea, traer su worklog via REST
      //    GET /rest/api/3/issue/{key}/worklog
      //    Limitamos a 100 entradas por issue (suficiente para registros de actividad)
      async function fetchWorklog(key) {
        // Todas las entradas del registro de actividad (paginado de 100 en 100)
        let todos = [], inicio = 0;
        for (let vuelta = 0; vuelta < 20; vuelta++) {
          const result = await jiraGet(auth, JIRA_CLOUD, `/rest/api/3/issue/${key}/worklog?startAt=${inicio}&maxResults=100`);
          if (result.status !== 200) break;
          const lote = result.body.worklogs || [];
          todos = todos.concat(lote);
          inicio += lote.length;
          if (!lote.length || inicio >= (result.body.total || 0)) break;
        }
        return todos;
      }

      // Fetch worklogs en lotes de 10 en paralelo para no saturar la API
      const BATCH = 10;
      for (let i = 0; i < subtareas.length; i += BATCH) {
        const batch = subtareas.slice(i, i + BATCH);
        const logs = await Promise.all(batch.map(s => fetchWorklog(s.key)));
        batch.forEach((s, idx) => {
          s.fields._worklogs = esSubtarea(s)
            ? logs[idx].map(w => ({ ...w, author: personaEquivalente(w.author) }))
            : logs[idx];
        });
      }

      // El analista solo ve su propio capacity: se descartan los registros de
      // otras personas y las subtareas que quedan sin ninguno propio.
      let capIssues = subtareas;
      if (soloPropio) {
        capIssues = subtareas.filter(s => {
          s.fields._worklogs = (s.fields._worklogs || [])
            .filter(w => esDelUsuario(w.author));
          return s.fields._worklogs.length > 0;
        });
      }

      return res.status(200).json({ issues: capIssues, total: capIssues.length, type: 'capacity' });

    } else {
      // Default: fetch Epics
      const jqlStr = 'project = PTS AND issuetype = Epic ORDER BY created ASC';
      const { fields } = req.body || {};
      const EPIC_FIELDS = fields || [
        'summary','status','assignee','reporter','labels','duedate','description',
        'customfield_10015','customfield_10592','customfield_10659',
        'customfield_10725','customfield_10726','customfield_10759',
        'customfield_10895','customfield_10928','customfield_10929',
        'customfield_10930','customfield_10931','customfield_10934',
        'customfield_10829','customfield_10862','customfield_10969',
        'customfield_10970','customfield_11003','customfield_11004',
        'customfield_11037','customfield_11070','customfield_11170','customfield_11269'
      ];
      const issues = await fetchAllPages(auth, JIRA_CLOUD, jqlStr, EPIC_FIELDS);
      return res.status(200).json({ issues, total: issues.length, isLast: true });
    }

  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
