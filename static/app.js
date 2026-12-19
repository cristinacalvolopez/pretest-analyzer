(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const root = $("root");
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (x, d = 1) => (x === null || x === undefined ? "—" : x.toLocaleString("es-ES", { maximumFractionDigits: d }));
  const pct = (n, total) => `${num(total ? (n / total) * 100 : 0, 0)}%`;
  const pText = (p) => (p === null ? "p no disponible" : p < 0.001 ? "p < 0,001" : `p = ${num(p, 3)}`);
  const people = (n) => `${num(n, 0)} ${n === 1 ? "persona" : "personas"}`;

  const MAX_STACK = 7;
  const state = {
    sid: null,
    data: null,
    page: "start",
    mode: "view", // view | edit | cuts | set
    id: null,
    by: null,
    question: null,
    error: null,
    search: "",
    showHidden: false,
    model: { dependent: null, independents: [], references: {} },
  };

  // ---------- Servidor ----------

  async function api(path, body, method) {
    const options = { method: method || (body === undefined ? "GET" : "POST") };
    if (body instanceof FormData) options.body = body;
    else if (body !== undefined) {
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(`/api/${path}`, options);
    } catch {
      throw new Error("La aplicación se ha cerrado. Vuelve a abrirla para seguir.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Algo ha fallado. Inténtalo de nuevo.");
    return data;
  }
  const call = (path, body, method) => api(`${state.sid}/${path}`, body, method);
  const query = (params) => `?${new URLSearchParams(Object.entries(params).filter(([, v]) => v))}`;

  // ---------- Preguntas ----------

  const variable = (name) => state.data.variables.find((v) => v.name === name);
  const labelOf = (name) => variable(name)?.label ?? name;

  /** Lista de la izquierda: un conjunto ocupa el lugar de su primera pregunta. */
  function listItems() {
    const { variables, mrsets } = state.data;
    const inSet = new Map();
    mrsets.forEach((m) => m.variables.forEach((v) => inSet.has(v) || inSet.set(v, m)));
    const shown = new Set();
    const items = [];
    variables.forEach((v) => {
      const set = inSet.get(v.name);
      if (set && !shown.has(set.id)) {
        shown.add(set.id);
        items.push({ id: `mr:${set.id}`, label: set.label, name: "" });
      }
      items.push({ id: v.name, label: v.label, name: v.name, hidden: v.hidden, member: Boolean(set) });
    });
    return items;
  }

  function visibleItems() {
    const q = state.search.trim().toLowerCase();
    return listItems().filter((i) => {
      if (Boolean(i.hidden) !== state.showHidden) return false;
      return q ? `${i.label} ${i.name}`.toLowerCase().includes(q) : !i.member || state.showHidden;
    });
  }

  const groupable = (except) =>
    state.data.variables.filter((v) => !v.hidden && v.role === "categorical" && v.n_unique > 1 && v.name !== except);

  // ---------- Gráficos ----------

  function shades(n) {
    const stops = [[255, 240, 201], [255, 198, 46], [217, 140, 0]];
    return Array.from({ length: n }, (_, i) => {
      const t = n === 1 ? 1 : (i / (n - 1)) * 2;
      const k = Math.min(1, Math.floor(t));
      return `rgb(${stops[k].map((c, j) => Math.round(c + (stops[k + 1][j] - c) * (t - k))).join(",")})`;
    });
  }

  const barRow = (label, width, value, detail) => `
    <div class="row"><div>${label}</div><div><div class="bar" style="width:${Math.max(0, width)}%"></div></div><b>${value}</b><span>${detail}</span></div>`;

  function bars(rows, total) {
    const max = Math.max(...rows.map((r) => r.count), 1);
    return rows.map((r) => barRow(esc(r.label), (r.count / max) * 100, pct(r.count, total), people(r.count))).join("");
  }

  const binLabel = (b) => (b.single ? num(b.from) : `${num(b.from, 2)}–${num(b.to, 2)}`);

  function histogram(bins) {
    const max = Math.max(...bins.map((b) => b.count));
    const w = 700 / bins.length;
    return `<svg class="hist" viewBox="0 0 700 250" role="img" aria-label="Cuántas personas hay en cada valor">${bins
      .map((b, i) => {
        const h = (b.count / max) * 180;
        const x = i * w + w / 2;
        return `<rect x="${i * w + 3}" y="${214 - h}" width="${w - 6}" height="${h}" rx="2"/>
          <text x="${x}" y="${206 - h}" text-anchor="middle">${b.count || ""}</text>
          <text class="axis" x="${x}" y="238" text-anchor="middle" ${w < 60 && binLabel(b).length > 6 ? 'style="font-size:11px"' : ""}>${binLabel(b)}</text>`;
      })
      .join("")}</svg>`;
  }

  function statsTable(s) {
    const cells = [["Media", s.mean], ["Desv. típica", s.sd], ["Mínimo", s.min], ["P25", s.p25], ["Mediana", s.median], ["P75", s.p75], ["Máximo", s.max]];
    return `<details><summary>Ver todos los estadísticos</summary><div class="scroll"><table>
      ${cells.map(([k, v]) => `<tr><td>${k}</td><td>${num(v, 2)}</td></tr>`).join("")}</table></div></details>`;
  }

  // ---------- Contenido de una pregunta ----------

  function viewAlone(q) {
    const s = q.stats;
    if (q.kind === "multi") {
      const single = q.type === "dichotomy" || q.n_responses > q.n_cases;
      return `${q.warning ? `<p class="error">${esc(q.warning)}</p>` : ""}${q.n_responses ? bars(q.categories, q.n_cases) : ""}
        ${single && q.n_responses ? '<p class="muted small">Cada persona podía dar varias respuestas, por eso pueden sumar más del 100%.</p>' : ""}`;
    }
    if (s.n === s.missing) return '<p class="say first">Nadie ha respondido a esta pregunta.</p>';
    if (q.kind === "numeric") {
      return `<p class="say first">De media, <b>${num(s.mean)}</b>. La mitad central está entre ${num(s.p25)} y ${num(s.p75)}.</p>
        ${histogram(q.bins)}${statsTable(s)}`;
    }
    if (q.kind === "open") {
      const total = s.n_unique;
      return `<ul class="answers">${q.frequencies.map((f) => `<li><span>${esc(f.label)}</span>${f.count > 1 ? `<span class="muted">${f.count} veces</span>` : ""}</li>`).join("")}</ul>
        ${total > q.frequencies.length ? `<p class="muted small">Se muestran ${q.frequencies.length} de ${num(total, 0)} respuestas distintas. Al descargar la tabla salen todas.</p>` : ""}`;
    }
    const scale = s.mean === undefined ? "" : `<p class="say">Si es una escala, la media es <b>${num(s.mean, 2)}</b>.</p>${statsTable(s)}`;
    return bars(q.frequencies, s.n - s.missing) + scale;
  }

  const strength = (v, limits) => ["muy débil", "débil", "moderada", "fuerte"][limits.filter((l) => v >= l).length];

  function conclusion(p, effect, limits, by) {
    if (p === null) return "";
    return p < 0.05
      ? `<p class="say"><b>Las respuestas cambian según «${esc(by)}».</b> La relación es ${strength(effect, limits)}.</p>`
      : `<p class="say"><b>No se aprecian diferencias claras según «${esc(by)}».</b></p>`;
  }

  function viewCompared(q) {
    const c = q.comparison;
    if (q.kind === "multi") {
      if (c.warning) return `<p class="error">${esc(c.warning)}</p>`;
      const max = Math.max(...c.groups.flatMap((g) => g.counts.map((n) => (g.n ? n / g.n : 0))), 0.01);
      return `${c.options.map((o, i) => `<div class="option"><div>${esc(o)}</div>${c.groups
          .map((g) => barRow(esc(g.label), g.n ? (g.counts[i] / g.n / max) * 100 : 0, pct(g.counts[i], g.n), people(g.counts[i]))).join("")}</div>`).join("")}
        <p class="muted small">Porcentaje de personas de cada grupo. Podían dar varias respuestas, por eso pueden sumar más del 100%.</p>`;
    }
    if (q.kind === "numeric") {
      const low = Math.min(0, ...c.groups.map((g) => g.mean));
      const max = Math.max(...c.groups.map((g) => g.mean - low)) || 1;
      const t = c.test;
      return `<p class="muted small">Media de cada grupo</p>
        ${c.groups.map((g) => barRow(esc(g.label), ((g.mean - low) / max) * 100, num(g.mean), people(g.n))).join("")}
        ${t ? conclusion(t.p_value, t.eta2, [0.01, 0.06, 0.14], q.by_label) : '<p class="muted">Hay grupos con muy pocas personas o sin variación: no se puede hacer la prueba estadística.</p>'}
        <details><summary>Ver la tabla${t ? " y la prueba estadística" : ""}</summary><div class="scroll"><table>
          <tr><th></th><th>Personas</th><th>Media</th><th>Desv. típica</th></tr>
          ${c.groups.map((g) => `<tr><td>${esc(g.label)}</td><td>${g.n}</td><td>${num(g.mean, 2)}</td><td>${num(g.sd, 2)}</td></tr>`).join("")}</table></div>
          ${t ? `<p class="muted">ANOVA de Welch: F = ${num(t.statistic, 2)}; gl = ${num(t.df1)} y ${num(t.df2)}; ${pText(t.p_value)}; eta² = ${num(t.eta2, 3)}</p>` : ""}</details>`;
    }
    const chi = c.chi2;
    const drawn = c.row_labels.length <= MAX_STACK;
    const colors = shades(c.row_labels.length);
    const chart = !drawn ? "" : `
      <div class="legend">${c.row_labels.map((l, i) => `<span><i style="background:${colors[i]}"></i>${esc(l)}</span>`).join("")}</div>
      ${c.col_labels.map((g, j) => `<div class="stack"><div>${esc(g)}<small>${people(c.col_totals[j])}</small></div><div class="stack-bar">${c.row_labels
          .map((l, i) => c.table[i][j] ? `<div style="width:${c.col_pct[i][j]}%;background:${colors[i]}" title="${esc(l)}: ${people(c.table[i][j])}">${c.col_pct[i][j] >= 7 ? `${num(c.col_pct[i][j], 0)}%` : ""}</div>` : "").join("")}</div></div>`).join("")}`;
    return `${chart}${conclusion(chi.p_value, c.cramers_v, [0.1, 0.3, 0.5], q.by_label)}
      ${c.low_expected_warning ? '<p class="muted">Hay grupos con muy pocas respuestas: tómalo con cautela.</p>' : ""}
      <details ${drawn ? "" : "open"}><summary>Ver la tabla y la prueba estadística</summary><div class="scroll"><table>
        <tr><th></th>${c.col_labels.map((l) => `<th>${esc(l)}</th>`).join("")}<th>Total</th></tr>
        ${c.row_labels.map((l, i) => `<tr><td>${esc(l)}</td>${c.table[i].map((n, j) => `<td>${n} (${num(c.col_pct[i][j], 0)}%)</td>`).join("")}<td>${c.row_totals[i]} (${pct(c.row_totals[i], c.total)})</td></tr>`).join("")}
        <tr><td>Total</td>${c.col_totals.map((n) => `<td>${n}</td>`).join("")}<td>${c.total}</td></tr></table></div>
        <p class="muted">Porcentajes de cada columna. Chi-cuadrado = ${num(chi.statistic, 2)}; gl = ${chi.dof}; ${pText(chi.p_value)}; V de Cramér = ${num(c.cramers_v, 3)}</p></details>`;
  }

  const heading = (text) => `<h1 class="${text.length > 90 ? "long" : ""}">${esc(text)}</h1>`;

  function viewQuestion() {
    const q = state.question;
    if (state.error && !q) return `<p class="error">${esc(state.error)}</p>`;
    if (!q) return "";
    const answered = q.kind === "multi" ? q.n_cases : q.stats.n - q.stats.missing;
    const missing = state.data.n_rows - answered;
    const buttons = [];
    if (q.kind === "multi") buttons.push('<button class="btn" data-do="removeSet">Separar preguntas</button>');
    else {
      if (variable(q.id).is_scale && answered) buttons.push('<button class="btn" data-do="cuts">Agrupar</button>');
      buttons.push('<button class="btn" data-do="edit">Editar</button>');
    }
    buttons.push('<button class="btn" data-do="download">Descargar</button>');
    const canCompare = q.kind !== "open" && answered;
    const hidden = q.kind !== "multi" && variable(q.id).hidden;
    return `<div class="top">${heading(q.label)}<div class="actions">${buttons.join("")}</div></div>
      <p class="sub">${q.name && q.name !== q.label ? `${esc(q.name)} · ` : ""}${num(answered, 0)} respuestas${missing ? ` · ${num(missing, 0)} sin responder` : ""}${hidden ? ' · <button class="link" data-do="unhide">Volver a mostrarla en la lista</button>' : ""}</p>
      ${canCompare ? `<div class="compare"><span>Comparar por</span>
        <button class="pick ${state.by ? "" : "empty"}" data-do="pickBy">${state.by ? esc(labelOf(state.by)) : "elige un grupo"}</button>
        ${state.by ? '<button class="link small" data-do="clearBy">Quitar</button>' : ""}
        ${state.by && q.kind === "categorical" ? '<button class="link small" data-do="swap">Intercambiar</button>' : ""}</div>` : ""}
      ${state.error ? `<p class="error">${esc(state.error)}</p>` : q.comparison ? viewCompared(q) : viewAlone(q)}`;
  }

  // ---------- Editar, agrupar, unir ----------

  function viewEdit() {
    const q = state.question;
    const categories = q.kind === "categorical" ? q.frequencies : [];
    return `<form data-form="edit"><label class="field"><span>Pregunta</span><input class="text" name="label" value="${esc(q.label)}"></label>
      <label class="field"><span>Nombre corto <em>(el de la columna en tu archivo)</em></span><input class="text short" name="name" value="${esc(q.name)}" required></label>
      ${categories.length ? `<div class="field"><span>Respuestas <em>(si pones el mismo nombre a dos, se unen)</em></span>
        ${categories.map((f) => `<div class="edit-row"><input class="text" data-value="${esc(f.label)}" value="${esc(f.label)}" aria-label="Nombre de ${esc(f.label)}"><span>${people(f.count)}</span><label class="check small"><input type="checkbox" data-missing="${esc(f.label)}"> No contar</label></div>`).join("")}</div>
        <label class="check"><input type="checkbox" name="as_new"> Guardar como pregunta nueva y dejar esta como está</label>` : ""}
      ${q.kind === "numeric" ? '<label class="field"><span>Valores que no deben contar <em>(por ejemplo: 98, 99)</em></span><input class="text short" name="codes" inputmode="numeric"></label>' : ""}
      <p class="error" data-error hidden></p>
      <div class="form-end"><button class="btn main">Guardar</button><button type="button" class="btn" data-do="cancel">Cancelar</button>
      ${variable(q.id).hidden ? "" : '<button type="button" class="link" data-do="hide" style="margin-left:auto">Ocultar de la lista</button>'}</div></form>`;
  }

  function freeName(base) {
    let name = base;
    for (let i = 2; variable(name); i++) name = `${base}${i}`;
    return name;
  }

  function viewCuts() {
    const q = state.question;
    const s = q.stats;
    return `${heading(`Agrupar «${q.label}»`)}<p class="sub">Va de ${num(s.min, 2)} a ${num(s.max, 2)}. Se creará una pregunta nueva; esta no cambia.</p>
      <form data-form="cuts"><label class="field"><span>¿Dónde empieza cada grupo nuevo? <em>(por ejemplo: 30; 45; 65)</em></span><input class="text short" name="cuts" autocomplete="off"></label>
      <div id="groups"></div>
      <label class="field"><span>Título</span><input class="text" name="label" value="${esc(`${q.label} (agrupada)`)}"></label>
      <label class="field"><span>Nombre corto</span><input class="text short" name="name" value="${esc(freeName(`${q.name}_grupos`))}" required></label>
      <p class="error" data-error hidden></p>
      <div class="form-end"><button class="btn main" disabled>Crear pregunta</button><button type="button" class="btn" data-do="cancel">Cancelar</button></div></form>`;
  }

  const parseNumbers = (text) => {
    // Con punto y coma o espacios, la coma es decimal ("2,5; 4"); si no, separa números ("30,45").
    const parts = /[;\s]/.test(text.trim().replace(/,\s+/g, ",")) ? text.replace(/,\s/g, " ").split(/[;\s]+/).map((p) => p.replace(",", ".")) : text.replace(/,\s+/g, ",").split(",");
    const filled = parts.map((p) => p.trim()).filter(Boolean);
    const numbers = filled.map(Number);
    return numbers.some(Number.isNaN) ? null : numbers;
  };

  let previewToken = 0;
  async function previewCuts(form) {
    const token = ++previewToken;
    const box = $("groups");
    const submit = form.querySelector(".main");
    const numbers = parseNumbers(form.elements.cuts.value);
    submit.disabled = true;
    if (!numbers || !numbers.length) {
      box.innerHTML = numbers ? "" : '<p class="error">Escribe solo números, separados por punto y coma.</p>';
      return;
    }
    try {
      const r = await call("cuts", { var: state.id, cuts: numbers, preview: true });
      if (token !== previewToken || !box.isConnected) return;
      const last = r.cuts.length;
      const name = (i) => {
        if (i === 0) return `Menos de ${num(r.cuts[0], 4)}`;
        if (i === last) return `${num(r.cuts[last - 1], 4)} o más`;
        const to = r.integers && Number.isInteger(r.cuts[i]) ? r.cuts[i] - 1 : null;
        if (to === r.cuts[i - 1]) return num(to, 4);
        return to === null ? `De ${num(r.cuts[i - 1], 4)} a menos de ${num(r.cuts[i], 4)}` : `De ${num(r.cuts[i - 1], 4)} a ${num(to, 4)}`;
      };
      box.innerHTML = `<div class="field"><span>Grupos</span>${r.counts.map((n, i) => `<div class="edit-row"><input class="text" data-group value="${esc(name(i))}" aria-label="Nombre del grupo ${i + 1}"><span>${people(n)}</span></div>`).join("")}</div>`;
      box.dataset.cuts = JSON.stringify(r.cuts);
      submit.disabled = false;
    } catch (err) {
      if (token === previewToken) box.innerHTML = `<p class="error">${esc(err.message)}</p>`;
    }
  }

  function viewSet() {
    return `${heading("Unir varias preguntas en una")}<p class="sub">Para preguntas de respuesta múltiple: cuando cada opción ocupa su propia columna, o cuando se pedía una primera, segunda y tercera respuesta.</p>
      <form data-form="set"><label class="field"><span>Título de la pregunta</span><input class="text" name="label" placeholder="¿Por qué medios se informó?" required></label>
      <div class="field"><span>Preguntas que la forman <em id="picked"></em></span><input class="search" type="search" data-filter placeholder="Buscar pregunta" aria-label="Buscar pregunta">
        <div class="choices">${state.data.variables.filter((v) => !v.hidden && v.n_unique).map((v) => `<label class="check top-align"><input type="checkbox" name="vars" value="${esc(v.name)}"><span>${esc(v.label)}${v.label !== v.name ? `<small>${esc(v.name)}</small>` : ""}</span></label>`).join("")}</div></div>
      <div id="setType"></div><p class="error" data-error hidden></p>
      <div class="form-end"><button class="btn main" disabled>Unir preguntas</button><button type="button" class="btn" data-do="cancel">Cancelar</button></div></form>`;
  }

  let setToken = 0;
  async function refreshSet(form) {
    const token = ++setToken;
    const vars = [...form.querySelectorAll('[name="vars"]:checked')].map((i) => i.value);
    $("picked").textContent = vars.length ? `(${vars.length} elegidas)` : "";
    form.querySelector(".main").disabled = true;
    if (vars.length < 2) { $("setType").innerHTML = ""; return; }
    try {
      const r = await call(`values${query({ vars: vars.join("\n") })}`);
      if (token !== setToken || !form.isConnected) return;
      const yes = r.values.find((v) => /^(1|s[ií]|yes|true|x|marcad[oa]|seleccionad[oa]|mencionad[oa])$/i.test(v)) ?? r.values[0];
      const boxes = r.max_per_var <= 2;
      $("setType").innerHTML = `<div class="field"><span>¿Cómo se respondía?</span>
        <label class="check"><input type="radio" name="type" value="dichotomy" ${boxes ? "checked" : ""}><span>Marcando casillas. La opción se eligió si pone <select name="value">${r.values.map((v) => `<option ${v === yes ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></span></label>
        <label class="check" style="margin-top:10px"><input type="radio" name="type" value="category" ${boxes ? "" : "checked"}> Con varias respuestas de una misma lista</label></div>`;
      form.querySelector(".main").disabled = false;
    } catch (err) {
      if (token === setToken) $("setType").innerHTML = `<p class="error">${esc(err.message)}</p>`;
    }
  }

  // ---------- Avisos ----------

  const plural = (n, one, many) => (n === 1 ? one : many.replace("#", num(n, 0)));
  const NOTICES = {
    nonresponse: (n) => [
      n.items.length === 1 ? `${people(n.items[0].n)} ${n.items[0].n === 1 ? "tiene" : "tienen"} «${n.items[0].values.join("», «")}» en «${n.items[0].label}»` : `En ${n.items.length} preguntas hay respuestas como «${n.items[0].values[0]}»`,
      "Parecen significar que la persona no contestó. Si las marcas como sin responder, no contarán en los porcentajes.", "Marcar como sin responder", "Marcadas como sin responder"],
    duplicates: (n) => [plural(n.n, "Hay un cuestionario repetido", "Hay # cuestionarios repetidos"), "Sus respuestas son idénticas a las de otra persona en todas las preguntas cerradas.", n.n === 1 ? "Quitar el repetido" : "Quitar los repetidos", "Repetidos quitados"],
    empty: (n) => [plural(n.items.length, `Nadie ha respondido a «${n.items[0].label}»`, "Nadie ha respondido a # preguntas"), plural(n.items.length, "Puedes ocultarla para que no estorbe en la lista.", "Puedes ocultarlas para que no estorben en la lista."), "Ocultar", "Ocultado de la lista"],
    constant: (n) => [plural(n.items.length, `Todo el mundo responde lo mismo en «${n.items[0].label}»`, "En # preguntas todo el mundo responde lo mismo"), plural(n.items.length, "No sirve para comparar. Puedes ocultarla para que no estorbe en la lista.", "No sirven para comparar. Puedes ocultarlas para que no estorben en la lista."), "Ocultar", "Ocultado de la lista"],
  };

  function viewNotices() {
    const list = state.data.notices;
    if (!list.length) return `<main><div class="page center">${heading("Todo en orden")}<p class="sub">No queda ningún aviso pendiente.</p></div></main>`;
    return `<main><div class="page center">${heading(list.length === 1 ? "Una cosa que conviene mirar" : `${list.length} cosas que conviene mirar`)}
      <p class="sub">Nada cambia hasta que tú lo decidas, y siempre puedes deshacerlo.</p>
      ${list.map((n) => {
        const [title, text, action] = NOTICES[n.kind](n);
        const choose = n.items.length > 1 ? `<details><summary>Ver y elegir cuáles</summary><div class="choices">${n.items.map((i) => `<label class="check top-align"><input type="checkbox" value="${esc(i.var)}" checked><span>${esc(i.label)}${i.values ? `<small>${i.values.map((v) => `«${esc(v)}»`).join(", ")}${i.n ? ` · ${people(i.n)}` : ""}</small>` : i.label !== i.var ? `<small>${esc(i.var)}</small>` : ""}</span></label>`).join("")}</div></details>` : "";
        return `<section class="notice" data-kind="${n.kind}"><h2>${esc(title)}</h2><p>${text}</p>${choose}<div class="actions"><button class="btn main" data-notice="apply">${action}</button><button class="btn" data-notice="dismiss">Dejarlo así</button></div></section>`;
      }).join("")}</div></main>`;
  }

  // ---------- Relaciones ----------

  function viewRelations() {
    const m = state.model;
    return `<main><div class="page center">${heading("¿Qué se relaciona con una respuesta?")}
      <p class="sub">Elige una pregunta numérica o con dos respuestas, y las que podrían estar relacionadas. Verás el peso de cada una descontando las demás.</p>
      <p class="model-label">Quiero entender</p><button class="pick ${m.dependent ? "" : "empty"}" data-do="pickDependent">${m.dependent ? esc(labelOf(m.dependent)) : "elige una pregunta"}</button>
      ${m.dependent ? `<p class="model-label" style="margin-top:28px">A partir de</p>
        ${m.independents.map((v) => `<div class="predictor" data-var="${esc(v)}"><div>${esc(labelOf(v))}</div>${variable(v).role === "categorical" ? `<label class="small muted">comparado con <select data-reference="${esc(v)}"><option>…</option></select></label>` : ""}<button class="link small" data-do="removePredictor">Quitar</button></div>`).join("")}
        <p><button class="btn" data-do="pickPredictor">Añadir pregunta</button></p>` : ""}
      <div id="model" aria-live="polite"></div></div></main>`;
  }

  async function fillReferences() {
    await Promise.all([...root.querySelectorAll("[data-reference]")].map(async (select) => {
      const name = select.dataset.reference;
      try {
        const q = await call(`question${query({ id: name })}`);
        select.innerHTML = q.frequencies.map((f) => `<option ${state.model.references[name] === f.label ? "selected" : ""}>${esc(f.label)}</option>`).join("");
      } catch { select.closest("label").remove(); }
    }));
  }

  let modelToken = 0;
  async function runModel() {
    const token = ++modelToken;
    const m = state.model;
    const box = $("model");
    if (!box) return;
    if (!m.dependent || !m.independents.length) { box.innerHTML = ""; return; }
    let r;
    try {
      r = await call("model", m);
    } catch (err) {
      if (token === modelToken && box.isConnected) box.innerHTML = `<p class="error">${esc(err.message)}</p>`;
      return;
    }
    if (token !== modelToken || !box.isConnected) return;
    const logistic = r.type === "logistic";
    const relevant = [...new Set(r.coefficients.filter((c) => c.variable && c.significant_at_05).map((c) => c.variable))];
    const fit = logistic ? r.pseudo_r_squared : r.r_squared;
    let previous = null;
    const rows = r.coefficients.filter((c) => c.variable).map((c) => {
      const title = c.category && c.variable !== previous ? `<tr class="group"><td colspan="${logistic ? 5 : 4}">${esc(labelOf(c.variable))}, comparado con «${esc(c.reference)}»</td></tr>` : "";
      previous = c.variable;
      return `${title}${row(c.category ?? labelOf(c.variable), c)}`;
    });
    function row(label, c) {
      return `<tr class="${c.significant_at_05 ? "strong" : ""}"><td>${esc(label)}</td><td>${num(c.coef, 3)}</td>${logistic ? `<td>${num(c.odds_ratio, 2)}</td>` : ""}<td>${num(c.std_err, 3)}</td><td>${c.p_value === null ? "—" : c.p_value < 0.001 ? "< 0,001" : num(c.p_value, 3)}</td></tr>`;
    }
    const constant = r.coefficients.find((c) => !c.variable);
    box.innerHTML = `<p class="say" style="margin-top:36px">${relevant.length ? `<b>Hay relación con ${relevant.map((v) => `«${esc(labelOf(v))}»`).join(", ").replace(/, (?=«[^»]*»$)/, " y ")}.</b>` : "<b>No se aprecia una relación clara con ninguna.</b>"}
      ${logistic || fit === null ? "" : `En conjunto explican el ${num(fit * 100, 0)}% de las diferencias.`}</p>
      <p class="muted">${logistic ? `Qué hace más o menos probable responder «${esc(r.dependent_event)}» en lugar de «${esc(r.dependent_reference)}». ` : ""}Que haya relación no significa que una cosa cause la otra.</p>
      <div class="scroll"><table><tr><th></th><th>Coeficiente</th>${logistic ? "<th>Odds ratio</th>" : ""}<th>Error típico</th><th>p</th></tr>${rows.join("")}<tr class="group"><td colspan="5"></td></tr>${constant ? row("Constante", constant) : ""}</table></div>
      <p class="muted small">Regresión ${logistic ? "logística" : "lineal"} con ${people(r.n)} que responden a todo. ${logistic ? `Pseudo R² de McFadden = ${num(fit, 3)}` : `R² = ${num(fit, 3)}; R² ajustado = ${num(r.r_squared_adj, 3)}; F = ${num(r.f_statistic, 2)} (${pText(r.f_p_value)})`}. En negrita, p < 0,05.</p>`;
  }

  // ---------- Pintar la pantalla ----------

  function renderList() {
    const list = $("list");
    if (!list) return;
    const items = visibleItems();
    const counts = new Map();
    items.forEach((i) => counts.set(i.label, (counts.get(i.label) || 0) + 1));
    list.innerHTML = items.length
      ? items.map((i) => `<button class="item ${i.id === state.id && state.mode !== "set" ? "on" : ""}" data-id="${esc(i.id)}" title="${esc(i.label)}"><span class="clamp">${esc(i.label)}</span>${counts.get(i.label) > 1 && i.name ? `<small>${esc(i.name)}</small>` : ""}</button>`).join("")
      : `<p class="muted small" style="padding:0 12px">${state.showHidden ? "No hay preguntas ocultas." : "Ninguna pregunta coincide."}</p>`;
  }

  function renderMain() {
    const main = $("content");
    if (!main) return;
    main.innerHTML = `<div class="page">${{ view: viewQuestion, edit: viewEdit, cuts: viewCuts, set: viewSet }[state.mode]()}</div>`;
    main.scrollTop = 0;
    main.querySelector("form input")?.focus();
  }

  function renderHeader() {
    const d = state.data;
    $("nav").hidden = $("otherBtn").hidden = !d;
    $("undoBtn").hidden = !d?.can_undo;
    $("fileInfo").textContent = d ? `${d.filename} · ${people(d.n_rows)}` : "";
    if (d) $("nav").querySelector('[data-go="notices"]').textContent = d.notices.length ? `Avisos (${d.notices.length})` : "Avisos";
    $("nav").querySelectorAll("button").forEach((b) => {
      b.classList.toggle("on", b.dataset.go === state.page);
      if (b.dataset.go === state.page) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
  }

  function render() {
    closePopover();
    renderHeader();
    if (state.page === "start") {
      root.innerHTML = `<div class="start"><h1>Mira qué dice tu encuesta</h1><p>Abre un archivo de Excel, SPSS o Stata, o arrástralo hasta aquí. Los datos no salen de tu ordenador.</p>
        <button class="btn main" data-do="open">Elegir archivo</button><p class="small" id="startMsg" role="status"></p></div>`;
    } else if (state.page === "questions") {
      const hidden = state.data.variables.filter((v) => v.hidden).length;
      if (!hidden) state.showHidden = false;
      root.innerHTML = `<div class="app"><aside><input class="search" id="search" type="search" placeholder="Buscar pregunta" aria-label="Buscar pregunta" value="${esc(state.search)}"><div id="list"></div>
        <div class="aside-foot"><button class="link" data-do="newSet">Unir varias preguntas en una</button>${hidden ? `<button class="link" data-do="toggleHidden">${state.showHidden ? "Volver a la lista" : `Ver ocultas (${hidden})`}</button>` : ""}</div></aside><main id="content"></main></div>`;
      renderList();
      renderMain();
      $("list").querySelector(".on")?.scrollIntoView({ block: "nearest" });
    } else if (state.page === "notices") {
      root.innerHTML = viewNotices();
    } else {
      root.innerHTML = viewRelations();
      fillReferences();
      runModel();
    }
  }

  let questionToken = 0;
  async function load() {
    const token = ++questionToken;
    state.error = null;
    if (state.id) {
      try {
        const q = await call(`question${query({ id: state.id, by: state.by })}`);
        if (token !== questionToken) return false;
        state.question = q;
      } catch (err) {
        if (token !== questionToken) return false;
        const message = err.message;
        // Si lo que falla es la comparación, la pregunta se sigue mostrando.
        const alone = state.by ? await call(`question${query({ id: state.id })}`).catch(() => null) : null;
        if (token !== questionToken) return false;
        state.question = alone;
        state.error = message;
      }
    }
    return true;
  }

  async function show(id, by = state.by) {
    state.id = id;
    state.by = by === id ? null : by;
    state.mode = "view";
    if (state.page !== "questions") {
      state.page = "questions";
      state.question = null;
    }
    if ((await load()) && state.page === "questions") {
      if ($("content")) { renderList(); renderMain(); } else render();
    }
  }

  /** Aplica el estado que devuelve el servidor tras un cambio y corrige lo que haya dejado de existir. */
  async function apply(data, id) {
    state.data = { ...data };
    const exists = (x) => x && (x.startsWith("mr:") ? data.mrsets.some((m) => `mr:${m.id}` === x) : Boolean(variable(x)));
    if (id) state.id = id;
    if (!exists(state.id)) state.id = visibleItems()[0]?.id ?? data.variables[0].name;
    if (state.by === state.id || !groupable().some((v) => v.name === state.by)) state.by = null;
    const m = state.model;
    if (!dependents().some((v) => v.name === m.dependent)) m.dependent = null;
    m.independents = m.independents.filter((v) => v !== m.dependent && predictors().some((x) => x.name === v));
    m.references = {};
    state.mode = "view";
    await load();
    render();
  }

  // ---------- Selector con buscador ----------

  let onPick = null;
  let popoverAnchor = null;
  function closePopover() {
    $("popover").hidden = true;
    onPick = null;
  }
  function placePopover(anchor) {
    const pop = $("popover");
    pop.hidden = false;
    popoverAnchor = anchor;
    const a = anchor.getBoundingClientRect();
    const p = pop.getBoundingClientRect();
    pop.style.left = `${Math.max(12, Math.min(a.left, innerWidth - p.width - 12))}px`;
    const below = a.bottom + 6;
    pop.style.top = `${below + p.height > innerHeight - 12 ? Math.max(12, Math.min(a.top - p.height - 6, innerHeight - p.height - 12)) : below}px`;
  }
  function openPicker(anchor, vars, callback) {
    const pop = $("popover");
    pop.className = "popover";
    const options = (q) => {
      const found = vars.filter((v) => `${v.label} ${v.name}`.toLowerCase().includes(q.toLowerCase()));
      return found.length ? found.map((v) => `<button class="item" data-pick="${esc(v.name)}"><span class="clamp">${esc(v.label)}</span>${v.label !== v.name ? `<small>${esc(v.name)}</small>` : ""}</button>`).join("") : '<p class="muted small" style="padding:0 12px">Ninguna pregunta coincide.</p>';
    };
    pop.innerHTML = `<input class="search" type="search" placeholder="Buscar pregunta" aria-label="Buscar pregunta"><div class="options">${options("")}</div>`;
    placePopover(anchor);
    const input = pop.querySelector("input");
    input.addEventListener("input", () => { pop.querySelector(".options").innerHTML = options(input.value.trim()); });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); pop.querySelector("[data-pick]")?.click(); } });
    input.focus();
    onPick = callback;
  }
  $("popover").addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const focusable = [...$("popover").querySelectorAll("input, button")];
    const next = focusable[focusable.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : -1)];
    if (next) { e.preventDefault(); next.focus(); }
  });

  const dependents = () => state.data.variables.filter((v) => !v.hidden && v.role !== "open" && (v.is_scale || v.n_unique === 2));
  const predictors = () => state.data.variables.filter((v) => !v.hidden && v.role !== "open" && v.n_unique > 1);

  // ---------- Mensajes y descargas ----------

  let toastTimer;
  function toast(message, undoable = true) {
    $("toast").firstChild.textContent = message;
    $("toast").querySelector("button").hidden = !undoable;
    $("toast").hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $("toast").hidden = true; }, 7000);
  }

  const fileName = () => state.question.label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "pregunta";
  function saveAs(url, name) {
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
  }

  /** Dibuja el gráfico que se ve en pantalla, con título, para pegarlo en un informe. */
  function drawImage() {
    const q = state.question;
    const c = q.comparison;
    const W = 1000, pad = 40, labelW = 250, ratio = 2;
    const canvas = document.createElement("canvas");
    const g = canvas.getContext("2d");
    const font = (size, weight = 400) => { g.font = `${weight} ${size}px system-ui, sans-serif`; };
    const wrap = (text, width, max) => {
      const lines = [""];
      String(text).split(/\s+/).forEach((word) => {
        const line = lines[lines.length - 1];
        if (line && g.measureText(`${line} ${word}`).width > width) lines.push(word);
        else lines[lines.length - 1] = line ? `${line} ${word}` : word;
      });
      if (lines.length > max) { lines.length = max; lines[max - 1] += "…"; }
      return lines.map((l) => { while (g.measureText(l).width > width) l = `${l.slice(0, -2)}…`; return l; });
    };
    const text = (t, x, y, align = "left", color = "#17181a") => { g.textAlign = align; g.fillStyle = color; g.fillText(t, x, y); };

    const paint = (draw) => {
      let y = pad + 24;
      font(26, 650);
      wrap(q.label, W - pad * 2, 4).forEach((l) => { if (draw) text(l, pad, y); y += 33; });
      font(16);
      const answered = q.kind === "multi" ? q.n_cases : q.stats.n - q.stats.missing;
      const base = c ? (q.kind === "multi" ? c.n_cases : q.kind === "numeric" ? c.groups.reduce((a, x) => a + x.n, 0) : c.total) : answered;
      wrap(`${c && q.kind === "numeric" ? "Media de cada grupo · " : ""}${c ? `Según «${q.by_label}» · ` : ""}${people(base)}`, W - pad * 2, 2).forEach((l) => { if (draw) text(l, pad, y, "left", "#63666b"); y += 24; });
      y += 18;
      const bar = (label, share, value, h = 26) => {
        font(16);
        const lines = wrap(label, labelW - 20, 2);
        const height = Math.max(h + 16, lines.length * 20 + 10);
        if (draw) {
          lines.forEach((l, i) => text(l, pad, y + height / 2 + 6 + (i - (lines.length - 1) / 2) * 20));
          g.fillStyle = "#ffc62e";
          const full = W - pad * 2 - labelW - 80;
          g.fillRect(pad + labelW, y + (height - h) / 2, Math.max(2, share * full), h);
          font(16, 650);
          text(value, W - pad, y + height / 2 + 6, "right");
        }
        y += height;
      };
      if (c && q.kind === "multi") {
        const max = Math.max(...c.groups.flatMap((x) => x.counts.map((n) => (x.n ? n / x.n : 0))), 0.01);
        c.options.forEach((o, i) => {
          font(16, 650);
          y += 22;
          if (draw) text(wrap(o, W - pad * 2, 1)[0], pad, y);
          y += 4;
          c.groups.forEach((x) => bar(x.label, x.n ? x.counts[i] / x.n / max : 0, pct(x.counts[i], x.n), 18));
        });
      } else if (c && q.kind === "numeric") {
        const low = Math.min(0, ...c.groups.map((x) => x.mean));
        const max = Math.max(...c.groups.map((x) => x.mean - low)) || 1;
        c.groups.forEach((x) => bar(x.label, (x.mean - low) / max, num(x.mean)));
      } else if (c) {
        const colors = shades(c.row_labels.length);
        let x = pad;
        font(15);
        c.row_labels.forEach((l, i) => {
          const name = wrap(l, 400, 1)[0];
          const w = g.measureText(name).width + 44;
          if (x + w > W - pad && x > pad) { x = pad; y += 26; }
          if (draw) { g.fillStyle = colors[i]; g.fillRect(x, y, 13, 13); text(name, x + 20, y + 12); }
          x += w;
        });
        y += 36;
        c.col_labels.forEach((l, j) => {
          font(16);
          if (draw) {
            wrap(l, labelW - 20, 2).forEach((line, i, all) => text(line, pad, y + 28 + (i - (all.length - 1) / 2) * 20));
            let left = pad + labelW;
            const full = W - pad * 2 - labelW;
            c.row_labels.forEach((_, i) => {
              const w = (c.col_pct[i][j] / 100) * full;
              g.fillStyle = colors[i];
              g.fillRect(left, y, Math.max(0, w - 2), 44);
              if (w > 44) text(`${num(c.col_pct[i][j], 0)}%`, left + w / 2, y + 28, "center");
              left += w;
            });
          }
          y += 56;
        });
      } else if (q.kind === "numeric") {
        const max = Math.max(...q.bins.map((b) => b.count));
        const w = (W - pad * 2) / q.bins.length;
        if (draw) q.bins.forEach((b, i) => {
          const h = (b.count / max) * 240;
          g.fillStyle = "#ffc62e";
          g.fillRect(pad + i * w + 4, y + 270 - h, w - 8, h);
          font(15);
          text(b.count || "", pad + i * w + w / 2, y + 262 - h, "center");
          font(binLabel(b).length > 9 ? 12 : 15);
          text(binLabel(b), pad + i * w + w / 2, y + 294, "center", "#63666b");
        });
        y += 305;
      } else {
        const rows = q.kind === "multi" ? q.categories : q.frequencies;
        const max = Math.max(...rows.map((r) => r.count), 1);
        rows.forEach((r) => bar(r.label, r.count / max, pct(r.count, answered)));
      }
      return y + pad;
    };
    const height = paint(false);
    canvas.width = W * ratio;
    canvas.height = height * ratio;
    g.scale(ratio, ratio);
    g.fillStyle = "#fff";
    g.fillRect(0, 0, W, height);
    paint(true);
    canvas.toBlob((blob) => {
      if (!blob) return toast("El gráfico es demasiado largo para guardarlo como imagen.", false);
      const url = URL.createObjectURL(blob);
      saveAs(url, `${fileName()}.png`);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    });
  }

  function canDraw() {
    const q = state.question;
    if (state.error || q.kind === "open") return false;
    if (q.comparison) return q.kind !== "categorical" || q.comparison.row_labels.length <= MAX_STACK;
    return q.kind === "multi" ? q.n_responses > 0 : q.stats.n > q.stats.missing;
  }

  // ---------- Archivo ----------

  async function openFile(file) {
    if (!file) return;
    const msg = $("startMsg");
    if (!/\.(xlsx|xls|dta|sav)$/i.test(file.name)) {
      msg.className = "small error";
      msg.textContent = "Ese tipo de archivo no se puede abrir. Usa Excel (.xlsx, .xls), SPSS (.sav) o Stata (.dta).";
      return;
    }
    msg.className = "small";
    msg.textContent = "Abriendo el archivo…";
    const body = new FormData();
    body.append("file", file);
    try {
      const data = await api("upload", body);
      Object.assign(state, { sid: data.session_id, page: "questions", id: null, by: null, question: null, search: "", showHidden: false, model: { dependent: null, independents: [], references: {} } });
      await apply(data);
    } catch (err) {
      msg.className = "small error";
      msg.textContent = err.message;
    }
    $("file").value = "";
  }

  $("file").addEventListener("change", (e) => openFile(e.target.files[0]));
  ["dragover", "drop", "dragleave"].forEach((type) => document.addEventListener(type, (e) => {
    e.preventDefault();
    const start = root.querySelector(".start");
    start?.classList.toggle("dragging", type === "dragover");
    if (type === "drop" && start) openFile(e.dataTransfer.files[0]);
  }));

  // ---------- Acciones ----------

  async function change(promise, message, id) {
    try {
      const data = await promise;
      await apply(data, id ?? data.id);
      toast(message);
      return true;
    } catch (err) {
      const box = root.querySelector("[data-error]");
      if (box) { box.hidden = false; box.textContent = err.message; } else toast(err.message, false);
      return false;
    }
  }

  const setMode = (mode) => { state.mode = mode; renderList(); renderMain(); };

  const actions = {
    open: () => $("file").click(),
    async other() {
      if (state.data.can_undo && !confirm("Se perderán los cambios que has hecho en estos datos. ¿Abrir otro archivo?")) return;
      call("", undefined, "DELETE").catch(() => {});
      Object.assign(state, { sid: null, data: null, page: "start" });
      $("toast").hidden = true;
      render();
    },
    theme() { setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark", true); },
    async undo() {
      try {
        await apply(await call("undo", {}));
        toast("Cambio deshecho", false);
      } catch (err) { toast(err.message, false); }
    },
    edit: () => setMode("edit"),
    cuts: () => setMode("cuts"),
    newSet: () => setMode("set"),
    cancel: () => setMode("view"),
    toggleHidden() { state.showHidden = !state.showHidden; state.search = ""; render(); },
    hide() {
      const items = visibleItems();
      const i = items.findIndex((x) => x.id === state.id);
      const next = items[i + 1] ?? items[i - 1];
      change(call("hide", { vars: [state.id] }), "Pregunta oculta", next?.id);
    },
    unhide() { state.showHidden = false; change(call("hide", { vars: [state.id], hidden: false }), "La pregunta vuelve a la lista"); },
    removeSet: () => change(call(`mrset${query({ id: state.id.slice(3) })}`, undefined, "DELETE"), "Preguntas separadas"),
    pickBy: (b) => openPicker(b, groupable(state.id), (v) => show(state.id, v)),
    clearBy: () => show(state.id, null),
    swap: () => show(state.by, state.id),
    download(b) {
      const pop = $("popover");
      pop.className = "popover menu";
      pop.innerHTML = `${canDraw() ? '<button class="item" data-do="png">Gráfico (imagen)</button>' : ""}<button class="item" data-do="excel">Tabla (Excel)</button>`;
      placePopover(b);
      pop.querySelector("button").focus();
    },
    png() { closePopover(); drawImage(); },
    excel() { closePopover(); saveAs(`/api/${state.sid}/excel${query({ id: state.id, by: state.error ? null : state.by })}`, `${fileName()}.xlsx`); },
    pickDependent: (b) => openPicker(b, dependents(), (v) => {
      state.model.dependent = v;
      state.model.independents = state.model.independents.filter((x) => x !== v);
      render();
    }),
    pickPredictor: (b) => openPicker(b, predictors().filter((v) => v.name !== state.model.dependent && !state.model.independents.includes(v.name)), (v) => {
      state.model.independents.push(v);
      render();
    }),
    removePredictor(b) {
      const name = b.closest(".predictor").dataset.var;
      state.model.independents = state.model.independents.filter((v) => v !== name);
      delete state.model.references[name];
      render();
    },
  };

  document.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    const pop = $("popover");
    if (!pop.hidden && !pop.contains(e.target)) {
      const same = b && b === popoverAnchor;
      closePopover();
      if (same) return;
    }
    if (!b) return;
    const d = b.dataset;
    if (d.do) actions[d.do](b);
    else if (d.go) { state.page = d.go; state.mode = "view"; render(); }
    else if (d.id) show(d.id);
    else if (d.pick) { const callback = onPick; closePopover(); callback(d.pick); }
    else if (d.notice) {
      const section = b.closest(".notice");
      const n = state.data.notices.find((x) => x.kind === section.dataset.kind);
      const boxes = [...section.querySelectorAll("input")];
      const vars = boxes.length ? boxes.filter((i) => i.checked).map((i) => i.value) : n.items.map((i) => i.var);
      if (n.kind !== "duplicates" && !vars.length) return toast("Elige al menos una pregunta.", false);
      change(call("notice", { kind: n.kind, vars, action: d.notice }), d.notice === "apply" ? NOTICES[n.kind](n)[3] : "Aviso descartado");
    }
  });

  document.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const f = form.elements;
    const button = form.querySelector(".main");
    const error = form.querySelector("[data-error]");
    error.hidden = true;
    let request, message;
    if (form.dataset.form === "edit") {
      const mapping = {};
      const missing = [...form.querySelectorAll("[data-missing]:checked")].map((i) => i.dataset.missing);
      form.querySelectorAll("[data-value]").forEach((i) => { if (!missing.includes(i.dataset.value)) mapping[i.dataset.value] = i.value; });
      if (f.codes?.value.trim()) {
        const codes = parseNumbers(f.codes.value);
        if (!codes) { error.hidden = false; error.textContent = "Escribe solo números, separados por punto y coma."; return; }
        missing.push(...codes.map(String));
      }
      const asNew = Boolean(f.as_new?.checked);
      const name = asNew && f.name.value.trim() === state.id ? freeName(`${state.id}_nueva`) : f.name.value;
      request = () => call("edit", { var: state.id, label: f.label.value, name, mapping, missing, as_new: asNew });
      message = asNew ? "Pregunta nueva creada" : "Cambios guardados";
    } else if (form.dataset.form === "cuts") {
      const labels = [...form.querySelectorAll("[data-group]")].map((i) => i.value);
      request = () => call("cuts", { var: state.id, cuts: JSON.parse($("groups").dataset.cuts), labels, name: f.name.value, label: f.label.value });
      message = "Pregunta nueva creada";
    } else {
      const variables = [...form.querySelectorAll('[name="vars"]:checked')].map((i) => i.value);
      request = () => call("mrset", { label: f.label.value, type: f.type.value, variables, dichotomy_value: f.value.value });
      message = "Preguntas unidas";
    }
    button.disabled = true;
    if (!(await change(request(), message))) button.disabled = false;
  });

  let cutsTimer;
  document.addEventListener("input", (e) => {
    const t = e.target;
    if (t.id === "search") { state.search = t.value; renderList(); }
    else if (t.name === "cuts") { clearTimeout(cutsTimer); t.form.querySelector(".main").disabled = true; cutsTimer = setTimeout(() => previewCuts(t.form), 250); }
    else if (t.dataset.filter !== undefined) {
      const q = t.value.trim().toLowerCase();
      t.parentElement.querySelectorAll(".choices label").forEach((l) => { l.hidden = !l.textContent.toLowerCase().includes(q); });
    }
  });
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.name === "vars") refreshSet(t.form);
    else if (t.dataset.missing !== undefined) t.closest(".edit-row").classList.toggle("off", t.checked);
    else if (t.dataset.reference !== undefined) { state.model.references[t.dataset.reference] = t.value; runModel(); }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("popover").hidden) { closePopover(); popoverAnchor?.focus(); }
    if (e.key === "Enter" && e.target.dataset.filter !== undefined) e.preventDefault();
  });
  addEventListener("resize", closePopover);

  // ---------- Tema ----------

  function setTheme(theme, save) {
    document.documentElement.dataset.theme = theme;
    $("themeBtn").textContent = theme === "dark" ? "Modo claro" : "Modo oscuro";
    if (save) localStorage.setItem("pretest-theme", theme);
  }
  setTheme(localStorage.getItem("pretest-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  render();
})();
