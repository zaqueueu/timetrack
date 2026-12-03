"use strict";

// ---------- utilitários ----------
const $ = (sel) => document.querySelector(sel);
const PALETTE = ["#76D305", "#252423", "#2E86DE", "#F39C12", "#8E44AD", "#16A085",
                 "#E74C3C", "#7F8C8D", "#D35400", "#1ABC9C", "#5D6D7E", "#C0392B"];
const IDLE_COLOR = "#c9c8c3";
const catColors = new Map();

function colorFor(cat) {
  if (cat === "Inatividade") return IDLE_COLOR;
  if (!catColors.has(cat)) catColors.set(cat, PALETTE[catColors.size % PALETTE.length]);
  return catColors.get(cat);
}

/** Cria elemento com atributos e filhos (textos entram como texto, nunca como HTML). */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid);
  return el;
}

function fmtDur(s) {
  s = Math.round(s || 0);
  if (s < 60) return s > 0 ? "<1min" : "0min";
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60);
  return hh ? `${hh}h ${String(mm).padStart(2, "0")}min` : `${mm}min`;
}
const fmtTime = (ts) => new Date(ts * 1000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

async function api(path, { method = "GET", body } = {}) {
  const opts = { method, headers: {} };
  if (method !== "GET") opts.headers["X-TimeTrack"] = "1";
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}

let toastTimer;
function toast(msg, isErr = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("err", isErr);
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3500);
}

// ---------- estado ----------
const state = {
  page: "painel",
  view: "day",
  date: isoDate(new Date()),
  summary: null,
  overview: null,
  detail: null,
  args: [],
  rules: [],
};
const PERIOD_PAGES = new Set(["painel", "atividades", "categorias", "janela"]);

// ---------- navegação ----------
/** Rotas: #pagina ou #categorias/<nome> ou #janela/<processo>/<título>. */
function route() {
  const parts = location.hash.slice(1).split("/");
  let args = [];
  try { args = parts.slice(1).map(decodeURIComponent); } catch { /* link malformado */ }
  setPage(parts[0] || "painel", args);
}

function setPage(page, args = []) {
  if (!document.getElementById(`page-${page}`)) page = "painel";
  state.page = page;
  state.args = args;
  for (const sec of document.querySelectorAll(".page")) sec.hidden = sec.id !== `page-${page}`;
  const navPage = page === "janela" ? "atividades" : page;
  for (const a of document.querySelectorAll("nav a")) {
    if (a.dataset.page === navPage) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  $("#periodBar").hidden = !PERIOD_PAGES.has(page);
  $("#exportBtn").hidden = !(page === "painel" || page === "atividades");
  if (page === "regras") loadRules();
  if (page === "config") { loadSettings(); loadStartup(); }
  if (page === "categorias") loadOverview();
  if (page === "janela") { window.scrollTo(0, 0); loadWindow(); }
}

/** Recarrega o resumo e a página aberta para o período escolhido. */
function refresh() {
  loadSummary();
  if (state.page === "categorias") loadOverview();
  if (state.page === "janela") loadWindow();
}

function shiftDate(dir) {
  const d = new Date(state.date + "T12:00:00");
  if (state.view === "day") d.setDate(d.getDate() + dir);
  else if (state.view === "week") d.setDate(d.getDate() + 7 * dir);
  else if (state.view === "month") d.setMonth(d.getMonth() + dir, 1);
  else d.setFullYear(d.getFullYear() + dir);
  state.date = isoDate(d);
  refresh();
}

// ---------- painel ----------
async function loadSummary() {
  $("#dateInput").value = state.date;
  for (const b of document.querySelectorAll(".segmented button"))
    b.setAttribute("aria-pressed", String(b.dataset.view === state.view));
  $("#exportBtn").href = `/api/export?view=${state.view}&date=${state.date}`;
  try {
    state.summary = await api(`/api/summary?view=${state.view}&date=${state.date}`);
  } catch (e) {
    toast(e.message, true);
    return;
  }
  renderSummary();
  renderActivities();
}

function renderSummary() {
  const s = state.summary, k = s.kpis;
  $("#periodLabel").textContent = s.label;

  const kpi = (label, value, sub, accent) =>
    h("div", { class: "kpi" + (accent ? " accent" : "") },
      h("div", { class: "label" }, label), h("div", { class: "value" }, value),
      sub ? h("div", { class: "sub" }, sub) : null);
  const lf = k.longest_focus;
  $("#kpis").replaceChildren(
    kpi("Tempo monitorado", fmtDur(k.monitored_s), "Computador ligado e monitorando"),
    kpi("Tempo ativo", fmtDur(k.active_s),
        k.monitored_s ? `${Math.round(100 * k.active_s / k.monitored_s)}% do monitorado` : "", true),
    kpi("Inatividade", fmtDur(k.idle_s), "Sem teclado/mouse (pode ser reunião ou leitura)"),
    kpi("Trocas de contexto", String(k.switches),
        k.switches_per_hour != null ? `${k.switches_per_hour} por hora ativa` : ""),
    kpi("Concentração", fmtDur(k.focus_s),
        `${k.focus_blocks} bloco(s) de 25min+ na mesma atividade`),
    kpi("Maior bloco contínuo", lf ? fmtDur(lf.seconds) : "—",
        lf ? `${lf.category} · desde ${fmtTime(lf.start)}` : ""),
  );

  // Tempo por aplicativo (top 7 + outros)
  const apps = s.by_app.slice(0, 7);
  const rest = s.by_app.slice(7).reduce((a, x) => a + x.seconds, 0);
  if (rest > 0) apps.push({ app_name: "Outros", seconds: rest });
  const maxApp = Math.max(1, ...apps.map((a) => a.seconds));
  $("#appBars").replaceChildren(...(apps.length ? apps.map((a) =>
    h("div", { class: "hbar" },
      h("div", { class: "hbar-top" }, h("span", { title: a.process || "" }, a.app_name), h("span", {}, fmtDur(a.seconds))),
      h("div", { class: "hbar-track" }, h("div", { class: "hbar-fill", style: `width:${(100 * a.seconds / maxApp).toFixed(1)}%` })),
    )) : [h("p", { class: "empty" }, "Nenhuma atividade registrada neste período.")]));

  renderDonut(s.by_category);
  renderTimeline(s);
  renderSeries(s);
}

function renderDonut(cats) {
  const total = cats.reduce((a, c) => a + c.seconds, 0);
  const wrap = $("#catDonut");
  if (!total) { wrap.replaceChildren(h("p", { class: "empty" }, "Sem dados no período.")); return; }
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 42 42");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Distribuição do tempo ativo por atividade");
  const R = 15.915; // circunferência = 100
  let offset = 25;
  const bg = document.createElementNS(NS, "circle");
  Object.entries({ cx: 21, cy: 21, r: R, fill: "none", stroke: "#efefea", "stroke-width": 6 }).forEach(([a, v]) => bg.setAttribute(a, v));
  svg.append(bg);
  for (const c of cats) {
    const pct = 100 * c.seconds / total;
    const seg = document.createElementNS(NS, "circle");
    Object.entries({ cx: 21, cy: 21, r: R, fill: "none", stroke: colorFor(c.category), "stroke-width": 6,
      "stroke-dasharray": `${pct} ${100 - pct}`, "stroke-dashoffset": offset }).forEach(([a, v]) => seg.setAttribute(a, v));
    const t = document.createElementNS(NS, "title");
    t.textContent = `${c.category}: ${fmtDur(c.seconds)} (${pct.toFixed(0)}%)`;
    seg.append(t);
    svg.append(seg);
    offset -= pct;
  }
  const txt = document.createElementNS(NS, "text");
  Object.entries({ x: 21, y: 22.5, "text-anchor": "middle", "font-size": 5, "font-weight": 600, fill: "#252423" }).forEach(([a, v]) => txt.setAttribute(a, v));
  txt.textContent = fmtDur(total);
  svg.append(txt);

  const legend = h("ul", { class: "legend" }, cats.map((c) =>
    h("li", {}, h("span", { class: "sw", style: `background:${colorFor(c.category)}` }),
      h("a", { href: catHref(c.category), style: "color:inherit" }, c.category),
      h("span", { class: "pct" }, `${Math.round(100 * c.seconds / total)}%`),
      h("span", { class: "tm" }, fmtDur(c.seconds)))));
  wrap.replaceChildren(svg, legend);
}

function renderTimeline(s) {
  const card = $("#timelineCard");
  card.hidden = s.granularity !== "hour";
  if (card.hidden) return;
  const box = $("#timeline");
  if (!s.timeline.length) { box.replaceChildren(h("p", { class: "empty" }, "Sem atividades neste dia.")); return; }
  // Janela visível: da primeira à última atividade, arredondada para horas cheias.
  const first = s.timeline[0].start, last = s.timeline.at(-1).end;
  const t0 = Math.max(s.start, Math.floor((first - s.start) / 3600) * 3600 + s.start);
  const t1 = Math.min(s.end, Math.ceil((last - s.start) / 3600) * 3600 + s.start);
  const span = Math.max(3600, t1 - t0);
  const pos = (t) => (100 * (t - t0) / span).toFixed(3);
  const track = h("div", { class: "tl-track" }, s.timeline.map((b) =>
    h("div", {
      class: "tl-seg" + (b.idle ? " idle" : ""),
      style: `left:${pos(b.start)}%;width:${(100 * (b.end - b.start) / span).toFixed(3)}%;background:${colorFor(b.category)}`,
      title: `${fmtTime(b.start)}–${fmtTime(b.end)} · ${fmtDur(b.end - b.start)}\n${b.idle ? "Inatividade" : b.category}` +
             (b.apps.length && !b.idle ? `\n${b.apps.join(", ")}` : ""),
    })));
  const hours = span / 3600, step = hours > 12 ? 2 : 1;
  const axis = h("div", { class: "tl-axis" });
  for (let t = t0; t <= t1; t += 3600 * step) axis.append(h("span", { style: `left:${pos(t)}%` }, fmtTime(t)));
  const cats = [...new Set(s.timeline.map((b) => (b.idle ? "Inatividade" : b.category)))];
  const legend = h("div", { class: "tl-legend" }, cats.map((c) =>
    h("span", {}, h("i", { style: `background:${colorFor(c)}` }), c)));
  box.replaceChildren(track, axis, legend);
}

function renderSeries(s) {
  const titles = { hour: "Tempo ativo por hora", day: "Tempo ativo por dia", month: "Tempo ativo por mês" };
  $("#seriesTitle").textContent = titles[s.granularity];
  let data = s.series;
  if (s.granularity === "hour") {
    // Mostra só o intervalo com atividade (mínimo 08h–18h).
    const idx = data.map((d, i) => (d.seconds ? i : -1)).filter((i) => i >= 0);
    const a = Math.min(8, ...idx), b = Math.max(18, ...idx);
    data = data.slice(a, b + 1);
  }
  const max = Math.max(1, ...data.map((d) => d.seconds));
  const box = $("#series");
  box.classList.toggle("dense", data.length > 16);
  box.replaceChildren(...data.map((d) =>
    h("div", { class: "vbar", title: `${d.label}: ${fmtDur(d.seconds)}` },
      h("div", { class: "col" + (d.seconds ? "" : " zero"), style: `height:${(100 * d.seconds / max).toFixed(1)}%` }),
      h("div", { class: "lbl" }, d.label))));
}

// ---------- atividades ----------
function renderActivities() {
  const s = state.summary;
  if (!s) return;
  const q = $("#actFilter").value.trim().toLocaleLowerCase("pt-BR");
  const rows = s.activities.filter((a) => !q ||
    `${a.app_name} ${a.title} ${a.category} ${a.process}`.toLocaleLowerCase("pt-BR").includes(q));
  const body = $("#actBody");
  if (!rows.length) {
    body.replaceChildren(h("tr", {}, h("td", { colspan: 5, class: "empty" }, "Nenhuma atividade encontrada.")));
    return;
  }
  body.replaceChildren(...rows.map((a) => h("tr", {},
    h("td", {}, a.app_name),
    h("td", { class: "win" }, h("a", { href: winHref(a.process, a.title) }, a.title || "(sem título)"),
      a.private ? h("span", { class: "tag" }, "privado") : null),
    h("td", {}, h("a", { class: "badge", href: catHref(a.category) }, h("i", { style: `background:${colorFor(a.category)}` }), a.category),
      a.manual ? h("span", { class: "tag" }, "manual") : null),
    h("td", { class: "num" }, fmtDur(a.seconds)),
    h("td", { class: "num" }, h("button", { type: "button", class: "btn ghost small", onclick: () => openReclass(a) }, "Reclassificar")),
  )));
}

let reclassTarget = null;
async function openReclass(a) {
  reclassTarget = a;
  await loadCategories();
  const f = $("#reclassForm");
  $("#reclassApp").textContent = `${a.app_name} · ${a.process}`;
  $("#reclassWindow").textContent = a.title || "(sem título)";
  f.category.value = a.category || "";
  f.scope.value = "period";
  f.create_rule.checked = !a.private;
  f.create_rule.disabled = a.private;
  $("#reclassDialog").showModal();
}

async function submitReclass(e) {
  const submitter = e.submitter;
  if (!submitter || submitter.value !== "save") return; // Cancelar fecha normalmente
  e.preventDefault();
  const f = e.target, a = reclassTarget, s = state.summary;
  try {
    const r = await api("/api/reclassify", { method: "POST", body: {
      process: a.process, title: a.title, category: f.category.value.trim(),
      scope: f.scope.value, start: s.start, end: s.end, create_rule: f.create_rule.checked,
    } });
    $("#reclassDialog").close();
    toast(`Atividade reclassificada${r.rule_id ? " e regra criada" : ""}.`);
    refresh();
  } catch (err) { toast(err.message, true); }
}

async function deleteActivity() {
  const a = reclassTarget;
  if (!a || !confirm(`Excluir TODO o histórico desta janela?\n\n${a.title || a.process}\n\nEsta ação não pode ser desfeita.`)) return;
  try {
    const r = await api("/api/activity/delete", { method: "POST", body: { process: a.process, title: a.title } });
    $("#reclassDialog").close();
    toast(`${r.deleted} registro(s) excluído(s).`);
    if (state.page === "janela") location.hash = "#atividades";
    else refresh();
  } catch (err) { toast(err.message, true); }
}

async function loadCategories() {
  try {
    const cats = await api("/api/categories");
    for (const c of cats) colorFor(c); // mesma cor para a mesma categoria em todas as telas
    $("#catList").replaceChildren(...cats.map((c) => h("option", { value: c })));
  } catch { /* lista de sugestões é opcional */ }
}

// ---------- gráficos e links reutilizáveis ----------
const enc = encodeURIComponent;
const catHref = (name) => `#categorias/${enc(name)}`;
const winHref = (process, title) => `#janela/${enc(process)}/${enc(title ?? "")}`;
const pctOf = (a, b) => (b ? Math.round(100 * a / b) : 0);
const fmtDay = (ts) => new Date(ts * 1000).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" });
const fmtDateTime = (ts) => new Date(ts * 1000).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const fmtIsoDay = (iso) => { const [y, m, d] = iso.split("-"); return new Date(+y, m - 1, +d).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" }); };
const SERIES_TITLE = { hour: "por hora", day: "por dia", month: "por mês" };
const LIGHT = new Set(["#76D305", "#F39C12", "#1ABC9C", "#7F8C8D"]);

/** Barras verticais genéricas. data = [{label, seconds}] */
function renderBars(box, data, { trimHours = false, color } = {}) {
  if (trimHours) {
    const idx = data.map((d, i) => (d.seconds ? i : -1)).filter((i) => i >= 0);
    data = data.slice(Math.min(8, ...idx), Math.max(18, ...idx) + 1);
  }
  const max = Math.max(1, ...data.map((d) => d.seconds));
  box.classList.toggle("dense", data.length > 16);
  box.replaceChildren(...data.map((d) =>
    h("div", { class: "vbar", title: `${d.label}: ${fmtDur(d.seconds)}` },
      h("div", { class: "col" + (d.seconds ? "" : " zero"),
                 style: `height:${(100 * d.seconds / max).toFixed(1)}%` + (color ? `;background:${color}` : "") }),
      h("div", { class: "lbl" }, d.label))));
}
const hoursData = (arr) => arr.map((s, i) => ({ label: `${String(i).padStart(2, "0")}h`, seconds: s }));

/** Algoritmo "squarified": blocos o mais quadrados possível, área proporcional ao valor. */
function squarify(values, x, y, w, ht) {
  const total = values.reduce((a, b) => a + b, 0);
  if (!total) return [];
  const scaled = values.map((v) => (v * w * ht) / total);
  const rects = [];
  const worst = (row, len) => {
    const s = row.reduce((a, b) => a + b, 0);
    return Math.max((len * len * Math.max(...row)) / (s * s), (s * s) / (len * len * Math.min(...row)));
  };
  const layout = (row) => {
    const s = row.reduce((a, b) => a + b, 0);
    if (w >= ht) {
      const cw = s / ht; let yy = y;
      for (const v of row) { rects.push({ x, y: yy, w: cw, h: v / cw }); yy += v / cw; }
      x += cw; w -= cw;
    } else {
      const rh = s / w; let xx = x;
      for (const v of row) { rects.push({ x: xx, y, w: v / rh, h: rh }); xx += v / rh; }
      y += rh; ht -= rh;
    }
  };
  let row = [];
  for (let i = 0; i < scaled.length;) {
    const len = Math.min(w, ht), v = scaled[i];
    if (!row.length || worst([...row, v], len) <= worst(row, len)) { row.push(v); i++; }
    else { layout(row); row = []; }
  }
  if (row.length) layout(row);
  return rects;
}

// ---------- categorias ----------
const slug = (s) => "cat-" + s.normalize("NFD").replace(/[^\w]/g, "").toLowerCase();

async function loadOverview() {
  let o;
  try { o = await api(`/api/overview?view=${state.view}&date=${state.date}`); }
  catch (e) { toast(e.message, true); return; }
  state.overview = o;
  const cats = o.categories, T = o.total_s;
  const kpi = (label, value, sub, accent) =>
    h("div", { class: "kpi" + (accent ? " accent" : "") },
      h("div", { class: "label" }, label), h("div", { class: "value" }, value),
      sub ? h("div", { class: "sub" }, sub) : null);
  const small = o.attention.small;
  $("#ovKpis").replaceChildren(
    kpi("Tempo ativo", fmtDur(T), "classificado em categorias", true),
    kpi("Categorias", String(cats.length), `${o.windows_n} janelas diferentes`),
    kpi("Categoria líder", cats[0] ? `${pctOf(cats[0].seconds, T)}%` : "—", cats[0] ? `${cats[0].category} · ${fmtDur(cats[0].seconds)}` : ""),
    kpi("Top 2 juntas", cats[1] ? `${pctOf(cats[0].seconds + cats[1].seconds, T)}%` : "—", cats[1] ? `${cats[0].category} + ${cats[1].category}` : ""),
    kpi("Categorias pequenas", String(small.length), `com menos de 2% cada · ${fmtDur(small.reduce((a, c) => a + c.seconds, 0))} no total`),
  );
  renderOverviewTree();
  const want = state.args[0];
  $("#ovAcc").replaceChildren(...(cats.length ? cats.map((c, i) => categoryCard(c, o, want ? c.category === want : i === 0)) :
    [h("p", { class: "empty" }, "Nenhuma atividade registrada neste período.")]));
  renderObservations(o);
  if (want) document.getElementById(slug(want))?.scrollIntoView({ block: "start" });
}

function renderOverviewTree() {
  const o = state.overview, box = $("#ovTree");
  if (!o) return;
  const cats = o.categories;
  if (!o.total_s) { box.replaceChildren(h("p", { class: "empty" }, "Sem tempo ativo no período.")); return; }
  const rects = squarify(cats.map((c) => c.seconds), 0, 0, box.clientWidth || 800, box.clientHeight || 340);
  box.replaceChildren(...cats.map((c, i) => {
    const r = rects[i], color = colorFor(c.category);
    const tiny = r.w < 70 || r.h < 44;
    return h("button", {
      type: "button", class: "tm-node" + (LIGHT.has(color) ? " light" : ""),
      style: `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;background:${color}`,
      title: `${c.category}\n${fmtDur(c.seconds)} · ${pctOf(c.seconds, o.total_s)}% do tempo ativo\n${c.windows_n} janela(s)`,
      onclick: () => openCategory(c.category),
    }, tiny ? [] : [h("b", {}, c.category), h("span", {}, `${fmtDur(c.seconds)} · ${pctOf(c.seconds, o.total_s)}%`)]);
  }));
}

function openCategory(name) {
  const d = document.getElementById(slug(name));
  if (!d) return;
  d.open = true;
  d.scrollIntoView({ behavior: "smooth", block: "start" });
}

function chevron() {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "chev"); svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(NS, "path"); p.setAttribute("d", "m9 6 6 6-6 6");
  svg.append(p);
  return svg;
}

function categoryCard(c, o, open) {
  const color = colorFor(c.category), T = o.total_s;
  const maxW = Math.max(1, ...c.windows.map((w) => w.seconds));
  const st = (v, l, extra = "") => h("div", { class: "st" + extra }, h("b", {}, v), h("small", {}, l));
  const summary = h("summary", {},
    h("div", { class: "sw", style: `background:${color}` }),
    h("div", { class: "nm" }, c.category),
    h("div", { class: "bar" }, h("div", { style: `width:${(100 * c.seconds / Math.max(1, T)).toFixed(1)}%;background:${color}` })),
    st(fmtDur(c.seconds), "tempo"),
    st(`${pctOf(c.seconds, T)}%`, "do total"),
    st(String(c.windows_n), "janelas", " x"),
    st(String(c.days_n), c.days_n === 1 ? "dia" : "dias", " x"),
    chevron());

  const rows = c.windows.map((w) => h("div", { class: "subj" },
    h("div", { class: "lb", title: w.title || "(sem título)" },
      h("a", { href: winHref(w.process, w.title) }, w.title || "(sem título)"),
      h("small", {}, `${w.app_name} · ${w.visits} visita(s)`)),
    h("div", { class: "tr" }, h("div", { style: `width:${(100 * w.seconds / maxW).toFixed(1)}%;background:${color}` })),
    h("div", { class: "h" }, fmtDur(w.seconds)),
    h("div", { class: "c" }, `${pctOf(w.seconds, c.seconds)}%`)));
  if (c.rest_s) rows.push(h("div", { class: "subj" },
    h("div", { class: "lb" }, `Outras ${c.windows_n - c.windows.length} janelas`), h("div"),
    h("div", { class: "h" }, fmtDur(c.rest_s)), h("div", { class: "c" }, `${pctOf(c.rest_s, c.seconds)}%`)));

  const fact = (l, v) => h("div", {}, h("small", {}, l), h("b", {}, v));
  const facts = h("div", { class: "facts-grid" },
    fact("Blocos contínuos", String(c.blocks_n)),
    fact("Dias com uso", String(c.days_n)),
    fact("Duração média do bloco", fmtDur(c.avg_block_s)),
    fact("Maior bloco", fmtDur(c.longest_block_s)),
    fact("Média por dia ativo", fmtDur(c.per_active_day_s)),
    fact("Concentração (25min+)", c.focus_n ? `${fmtDur(c.focus_s)}` : "—"));

  const whenBox = h("div");
  if (c.days.length) whenBox.append(calendar(c, o, color));
  else {
    const bars = h("div", { class: "vbars short" });
    renderBars(bars, c.series, { trimHours: o.granularity === "hour", color });
    whenBox.append(bars);
  }
  const amp = c.am_s + c.pm_s || 1;
  const split = h("div", { class: "split", title: `Manhã ${fmtDur(c.am_s)} · Tarde ${fmtDur(c.pm_s)}` },
    h("div", { style: `width:${100 * c.am_s / amp}%;background:${color};color:${LIGHT.has(color) ? "#252423" : "#fff"}` }, c.am_s / amp > 0.14 ? `Manhã ${pctOf(c.am_s, amp)}%` : ""),
    h("div", { style: `width:${100 * c.pm_s / amp}%;background:#d9d8d3;color:#252423` }, c.pm_s / amp > 0.14 ? `Tarde ${pctOf(c.pm_s, amp)}%` : ""));

  const whenTitle = o.granularity === "hour" ? "Ao longo do dia" : o.granularity === "day" ? "Dias" : "Meses";
  const body = h("div", { class: "cat-body" },
    h("div", {}, h("h3", {}, "Janelas e documentos"), h("div", { class: "inner" }, rows)),
    h("div", {}, h("h3", {}, "Números"), facts),
    h("div", { class: "cat-when" },
      h("div", {}, h("h3", {}, whenTitle), whenBox),
      h("div", {}, h("h3", {}, "Manhã e tarde"), split,
        h("p", { class: "muted", style: "margin:.5rem 0 0" }, `Antes das 12h: ${fmtDur(c.am_s)} · depois: ${fmtDur(c.pm_s)}`))),
    h("div", { class: "read" }, readout(c, o)));
  return h("details", { class: "cat", id: slug(c.category), open }, summary, body);
}

/** Calendário (semana ou mês) com a barra de tempo de cada dia. */
function calendar(c, o, color) {
  const max = Math.max(1, ...c.days.map((d) => d.seconds));
  const grid = h("div", { class: "cal" }, o.weekdays.map((w) => h("div", { class: "hd" }, w)));
  for (let i = 0; i < c.days[0].weekday; i++) grid.append(h("div", { class: "d out" }));
  for (const d of c.days) {
    grid.append(h("div", { class: "d", title: d.seconds ? `${fmtIsoDay(d.date)}: ${fmtDur(d.seconds)}` : fmtIsoDay(d.date) },
      h("span", { class: "t" }, String(+d.date.slice(8))),
      d.seconds ? h("div", { class: "f", style: `height:${Math.max(12, 100 * d.seconds / max)}%;background:${color}` }) : null));
  }
  return grid;
}

/** Frase de leitura automática da categoria. */
function readout(c, o) {
  const out = [];
  const w0 = c.windows[0];
  if (w0) out.push(h("b", {}, w0.title || "(sem título)"), ` responde por `, h("b", {}, `${pctOf(w0.seconds, c.seconds)}%`), ` da categoria. `);
  if (c.blocks_n) {
    out.push(`Os blocos contínuos duram em média `, h("b", {}, fmtDur(c.avg_block_s)));
    out.push(c.avg_block_s >= 25 * 60 ? ", tempo bom para trabalho concentrado. " : c.avg_block_s < 5 * 60 ? ", um uso bem picado. " : ". ");
  }
  if (c.focus_n) out.push(h("b", {}, String(c.focus_n)), ` bloco(s) de concentração somam ${fmtDur(c.focus_s)}. `);
  if (o.granularity === "hour" && c.peak_hour != null) out.push(`Horário de maior uso: `, h("b", {}, `${c.peak_hour}h`), ".");
  else if (c.peak_day) out.push(`Dia de maior carga: `, h("b", {}, fmtIsoDay(c.peak_day.date)), ` (${fmtDur(c.peak_day.seconds)}).`);
  return out;
}

function renderObservations(o) {
  const a = o.attention, items = [];
  for (const w of a.split_windows.slice(0, 4)) {
    items.push([h("a", { href: winHref(w.process, w.title) }, h("b", {}, w.title || "(sem título)")),
      ` aparece em ${w.categories.length} categorias (`,
      w.categories.map((c) => `${c.category}: ${fmtDur(c.seconds)}`).join("; "),
      `). Reclassificar a janela em “Todo o histórico” deixa a leitura por categoria mais fiel.`]);
  }
  if (a.unclassified && a.unclassified.seconds) {
    items.push([h("b", {}, fmtDur(a.unclassified.seconds)), ` (${a.unclassified.share}%) caíram em `,
      h("a", { href: catHref(o.default_category) }, h("b", {}, o.default_category)),
      `, sem nenhuma regra. As maiores: `,
      a.unclassified.windows.slice(0, 3).map((w) => w.title || w.app_name).join(", "),
      `. Criar regras para elas melhora a classificação.`]);
  }
  if (a.small.length) {
    items.push([h("b", {}, `${a.small.length} categoria(s)`), ` (${a.small.map((c) => c.category).join(", ")}) têm menos de 2% do tempo cada. `,
      `Vale avaliar se fazem sentido como categorias próprias ou se cabem dentro de outras.`]);
  }
  if (!items.length) items.push(["Nenhum ponto de atenção neste período: cada janela ficou numa categoria só e nada caiu na categoria padrão."]);
  $("#ovObs").replaceChildren(...items.map((it) => h("li", {}, it)));
}

// ---------- detalhe da janela ----------
async function loadWindow() {
  const [process, title = ""] = state.args;
  if (!process) { location.hash = "#atividades"; return; }
  let w;
  try { w = await api(`/api/window?view=${state.view}&date=${state.date}&process=${enc(process)}&title=${enc(title)}`); }
  catch (e) { toast(e.message, true); return; }
  state.detail = w;
  $("#winApp").textContent = `${w.app_name} · ${w.process}`;
  $("#winTitle").textContent = w.title || "(sem título)";
  const fact = (dt, ...dd) => h("div", {}, h("dt", {}, dt), h("dd", {}, ...dd));
  const origin = w.private ? "Privada: o título não é gravado" : w.manual ? "Correção manual" : "Pelas regras";
  $("#winFacts").replaceChildren(
    fact("Categoria", w.category ? h("a", { class: "badge", href: catHref(w.category) }, h("i", { style: `background:${colorFor(w.category)}` }), w.category) : "—",
      w.categories.length > 1 ? h("span", { class: "tag" }, `+${w.categories.length - 1} no período`) : null),
    fact("Classificação", origin),
    fact("Primeira vez", fmtDateTime(w.all_time.first)),
    fact("Última vez", fmtDateTime(w.all_time.last)),
    fact("Todo o histórico", `${fmtDur(w.all_time.seconds)} em ${w.all_time.days} dia(s)`),
  );
  const k = w.kpis;
  const kpi = (label, value, sub, accent) =>
    h("div", { class: "kpi" + (accent ? " accent" : "") },
      h("div", { class: "label" }, label), h("div", { class: "value" }, value), h("div", { class: "sub" }, sub));
  const prevTxt = k.previous_s ? `${k.seconds >= k.previous_s ? "↑" : "↓"} ${fmtDur(Math.abs(k.seconds - k.previous_s))} vs período anterior` : "Sem uso no período anterior";
  $("#winKpis").replaceChildren(
    kpi("Tempo no período", fmtDur(k.seconds), prevTxt, true),
    kpi("Visitas", String(k.visits), "vezes em primeiro plano"),
    kpi("Duração média", fmtDur(k.avg_visit_s), "por visita"),
    kpi("Maior visita", fmtDur(k.longest_visit_s), "sem trocar de janela"),
  );
  $("#winSeriesTitle").textContent = `Tempo ${SERIES_TITLE[w.granularity]}`;
  renderBars($("#winSeries"), w.series, { trimHours: w.granularity === "hour" });
  renderBars($("#winHours"), hoursData(w.hours), { trimHours: true });
  renderNeighbors($("#winBefore"), w.before);
  renderNeighbors($("#winAfter"), w.after);
  $("#winVisits").replaceChildren(...(w.visits.length ? w.visits.map((v) => h("tr", {},
    h("td", {}, fmtDay(v.start)), h("td", {}, fmtTime(v.start)), h("td", {}, fmtTime(v.end)),
    h("td", { class: "num" }, fmtDur(v.seconds)))) :
    [h("tr", {}, h("td", { colspan: 4, class: "empty" }, "Nenhuma visita neste período. Mude o período acima."))]));
}

function renderNeighbors(box, items) {
  if (!items.length) { box.replaceChildren(h("li", { class: "empty" }, "Sem trocas imediatas no período.")); return; }
  const max = Math.max(...items.map((f) => f.count));
  box.replaceChildren(...items.map((f) => h("li", {},
    h("span", { class: "path", title: f.title }, h("small", {}, `${f.app_name} · `),
      h("a", { href: winHref(f.process, f.title) }, f.title || "(sem título)")),
    h("span", { class: "n" }, `${f.count}×`),
    h("span", { class: "bar" }, h("i", { style: `width:${(100 * f.count / max).toFixed(1)}%` })))));
}

// ---------- regras ----------
const FIELD_LABEL = { title: "Título", process: "Processo", any: "Título ou processo" };
const MATCH_LABEL = { contains: "Contém", equals: "É igual a", regex: "Expressão regular" };

async function loadRules() {
  try { state.rules = await api("/api/rules"); } catch (e) { toast(e.message, true); return; }
  const body = $("#rulesBody");
  if (!state.rules.length) {
    body.replaceChildren(h("tr", {}, h("td", { colspan: 8, class: "empty" }, "Nenhuma regra cadastrada.")));
    return;
  }
  body.replaceChildren(...state.rules.map((r) => h("tr", {},
    h("td", { class: "num" }, String(r.priority)),
    h("td", {}, FIELD_LABEL[r.field]),
    h("td", {}, MATCH_LABEL[r.match_type]),
    h("td", { class: "win" }, h("code", {}, r.pattern)),
    h("td", {}, h("span", { class: "badge" }, h("i", { style: `background:${colorFor(r.category)}` }), r.category)),
    h("td", {}, r.hide_title ? "Sim" : ""),
    h("td", {}, h("input", { type: "checkbox", class: "switch", checked: !!r.active, "aria-label": `Regra ${r.pattern} ativa`,
      onchange: (e) => saveRule({ ...r, active: e.target.checked }, r.id, true).catch((err) => { toast(err.message, true); loadRules(); }) })),
    h("td", { class: "num" },
      h("button", { type: "button", class: "btn ghost small", onclick: () => openRule(r) }, "Editar"), " ",
      h("button", { type: "button", class: "btn link-danger small", onclick: () => deleteRule(r) }, "Excluir")),
  )));
}

let editingRuleId = null;
async function openRule(r) {
  editingRuleId = r ? r.id : null;
  await loadCategories();
  const f = $("#ruleForm");
  $("#ruleTitle").textContent = r ? "Editar regra" : "Nova regra";
  $("#ruleError").textContent = "";
  f.field.value = r?.field ?? "title";
  f.match_type.value = r?.match_type ?? "contains";
  f.pattern.value = r?.pattern ?? "";
  f.category.value = r?.category ?? "";
  f.priority.value = r?.priority ?? 10;
  f.hide_title.checked = !!r?.hide_title;
  f.active.checked = r ? !!r.active : true;
  $("#ruleDialog").showModal();
}

async function saveRule(data, id, quiet = false) {
  const path = id ? `/api/rules/${id}` : "/api/rules";
  await api(path, { method: id ? "PUT" : "POST", body: data });
  if (!quiet) toast("Regra salva. Use “Reaplicar ao histórico” para corrigir dias anteriores.");
  loadRules();
}

async function submitRule(e) {
  if (!e.submitter || e.submitter.value !== "save") return;
  e.preventDefault();
  const f = e.target;
  try {
    await saveRule({
      field: f.field.value, match_type: f.match_type.value, pattern: f.pattern.value,
      category: f.category.value, priority: Number(f.priority.value),
      hide_title: f.hide_title.checked, active: f.active.checked,
    }, editingRuleId);
    $("#ruleDialog").close();
  } catch (err) { $("#ruleError").textContent = err.message; }
}

async function deleteRule(r) {
  if (!confirm(`Excluir a regra “${r.pattern}” → ${r.category}?`)) return;
  try { await api(`/api/rules/${r.id}`, { method: "DELETE" }); toast("Regra excluída."); loadRules(); }
  catch (e) { toast(e.message, true); }
}

async function reapplyRules() {
  if (!confirm("Reaplicar as regras atuais a todo o histórico?\nCorreções manuais e janelas privadas são mantidas.")) return;
  try { const r = await api("/api/rules/reapply", { method: "POST" }); toast(`${r.changed} registro(s) reclassificado(s).`); }
  catch (e) { toast(e.message, true); }
}

// ---------- configurações e status ----------
async function loadSettings() {
  try {
    const s = await api("/api/settings");
    const f = $("#settingsForm");
    f.idle_min.value = Math.round(Number(s.idle_threshold_s) / 60);
    f.default_category.value = s.default_category;
  } catch (e) { toast(e.message, true); }
  refreshStatus();
}

async function saveSettings(e) {
  e.preventDefault();
  const f = e.target;
  try {
    await api("/api/settings", { method: "PUT", body: {
      idle_threshold_s: Number(f.idle_min.value) * 60, default_category: f.default_category.value } });
    $("#settingsMsg").textContent = "Configurações salvas.";
    setTimeout(() => ($("#settingsMsg").textContent = ""), 3000);
  } catch (err) { toast(err.message, true); }
}

async function loadStartup() {
  const t = $("#startupToggle");
  try { t.checked = (await api("/api/startup")).enabled; }
  catch (e) { toast(e.message, true); }
}

async function toggleStartup(e) {
  const t = e.target, want = t.checked;
  t.disabled = true;
  try {
    const r = await api("/api/startup", { method: "PUT", body: { enabled: want } });
    t.checked = r.enabled;
    toast(r.enabled ? "O TimeTrack vai iniciar junto com o Windows." : "Início automático desativado.");
  } catch (err) {
    t.checked = !want;
    toast(err.message, true);
  } finally { t.disabled = false; }
}

let paused = false;
async function refreshStatus() {
  const box = $("#status"), txt = box.querySelector(".status-text");
  try {
    const s = await api("/api/status");
    paused = s.paused;
    box.className = "status " + (s.paused ? "paused" : "on");
    if (s.paused) txt.textContent = "Monitoramento pausado";
    else if (s.current && !s.current.idle) txt.textContent = `Monitorando · ${s.current.app_name}`;
    else txt.textContent = "Monitorando · inativo";
    $("#dbPath").textContent = s.db_path;
    $("#pauseLabel").textContent = s.paused ? "Monitoramento pausado" : "Monitoramento ativo";
    $("#pauseBtn").textContent = s.paused ? "Retomar" : "Pausar";
  } catch {
    box.className = "status";
    txt.textContent = "TimeTrack não está em execução";
  }
}

async function togglePause() {
  try { await api("/api/pause", { method: "POST", body: { paused: !paused } }); refreshStatus(); }
  catch (e) { toast(e.message, true); }
}

async function shutdownApp() {
  if (!confirm("Encerrar o TimeTrack? O monitoramento para até você abrir novamente.")) return;
  try { await api("/api/shutdown", { method: "POST" }); } catch { /* servidor já caiu */ }
  document.body.replaceChildren(h("main", {}, h("div", { class: "card narrow" },
    h("h2", {}, "TimeTrack encerrado"), h("p", { class: "muted" }, "Pode fechar esta aba."))));
}

// ---------- inicialização ----------
document.addEventListener("DOMContentLoaded", () => {
  for (const b of document.querySelectorAll(".segmented button"))
    b.addEventListener("click", () => { state.view = b.dataset.view; refresh(); });
  $("#prevBtn").addEventListener("click", () => shiftDate(-1));
  $("#nextBtn").addEventListener("click", () => shiftDate(1));
  $("#todayBtn").addEventListener("click", () => { state.date = isoDate(new Date()); refresh(); });
  $("#dateInput").addEventListener("change", (e) => { if (e.target.value) { state.date = e.target.value; refresh(); } });
  $("#winReclassBtn").addEventListener("click", () => { if (state.detail) openReclass(state.detail); });
  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (state.page === "categorias") renderOverviewTree(); }, 150);
  });
  $("#actFilter").addEventListener("input", renderActivities);
  $("#reclassForm").addEventListener("submit", submitReclass);
  $("#deleteActBtn").addEventListener("click", deleteActivity);
  $("#ruleForm").addEventListener("submit", submitRule);
  $("#newRuleBtn").addEventListener("click", () => openRule(null));
  $("#reapplyBtn").addEventListener("click", reapplyRules);
  $("#settingsForm").addEventListener("submit", saveSettings);
  $("#pauseBtn").addEventListener("click", togglePause);
  $("#startupToggle").addEventListener("change", toggleStartup);
  $("#shutdownBtn").addEventListener("click", shutdownApp);
  window.addEventListener("hashchange", route);

  loadCategories().finally(() => { route(); loadSummary(); });
  refreshStatus();

  // Atualiza sozinho enquanto o período exibido inclui o momento atual.
  setInterval(() => {
    refreshStatus();
    const s = state.summary, now = Date.now() / 1000;
    const anyDialogOpen = document.querySelector("dialog[open]");
    if (s && now >= s.start && now < s.end && !anyDialogOpen && PERIOD_PAGES.has(state.page) && state.page !== "janela") refresh();
  }, 30000);
});
