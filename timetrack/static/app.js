"use strict";

// ---------- utilitários ----------
const $ = (sel) => document.querySelector(sel);
// Cores do design system: verde-escuro, verde-prestes e tons de apoio. Vermelho fica fora
// (no design system ele significa "desfavorável").
const PALETTE = ["#044d41", "#84e115", "#9fb3ae", "#2c5a00", "#f9cd3e", "#5f8f86",
                 "#323232", "#c3e88f", "#7a5600", "#0f7a66", "#b7c0c4", "#e0a94a"];
const LIGHT = new Set(["#84e115", "#9fb3ae", "#f9cd3e", "#c3e88f", "#b7c0c4", "#e0a94a", "#d9dedc"]);
const IDLE_COLOR = "#d9dedc";
const OTHER_COLOR = "#d9dedc";
const catColors = new Map();

function colorFor(cat) {
  if (cat === "Inatividade") return IDLE_COLOR;
  if (cat === "Outras") return OTHER_COLOR;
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
const fmtDay = (ts) => new Date(ts * 1000).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" });
const fmtDateTime = (ts) => new Date(ts * 1000).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const pct = (a, b) => (b ? Math.round(100 * a / b) : 0);
const enc = encodeURIComponent;
const catHref = (name) => `#categoria/${enc(name)}`;
const winHref = (process, title) => `#janela/${enc(process)}/${enc(title ?? "")}`;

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
const PERIOD_PAGES = new Set(["painel", "analise", "atividades", "categoria", "janela"]);
const PREV_NAME = { day: "dia anterior", week: "semana anterior", month: "mês anterior", year: "ano anterior" };
const SERIES_TITLE = { hour: "por hora", day: "por dia", month: "por mês" };
const state = {
  page: "painel",
  args: [],
  view: "day",
  date: isoDate(new Date()),
  range: null,          // {start, end} do período exibido
  summary: null,
  analysis: null,
  detail: null,
  anaCat: "",
  flowKind: "apps",
  tmCat: null,          // atividade aberta no mapa de blocos
  rules: [],
};

// ---------- navegação ----------
function parseHash() {
  const parts = location.hash.slice(1).split("/");
  let args = [];
  try { args = parts.slice(1).map(decodeURIComponent); } catch { /* link malformado */ }
  return { page: parts[0] || "painel", args };
}

function setHead(kick, title, em) {
  $("#pageKick").replaceChildren(...[kick].flat().filter(Boolean));
  $("#pageTitle").replaceChildren(title, em ? " · " : "", em ? h("em", {}, em) : "");
  document.title = `${typeof title === "string" ? title : "TimeTrack"} · TimeTrack`;
}

function route() {
  const { page: raw, args } = parseHash();
  const page = document.getElementById(`page-${raw}`) ? raw : "painel";
  state.page = page;
  state.args = args;
  for (const sec of document.querySelectorAll(".page[id^='page-']")) sec.hidden = sec.id !== `page-${page}`;
  const navPage = page === "categoria" || page === "janela" ? null : page;
  for (const a of document.querySelectorAll("nav a[data-page]")) {
    if (a.dataset.page === navPage) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  const detail = page === "categoria" || page === "janela";
  $("#navDetail").hidden = !detail;
  if (detail) {
    const link = $("#navDetailLink");
    link.href = location.hash;
    link.querySelector("span").textContent = page === "categoria" ? `Atividade: ${args[0] ?? ""}` : "Detalhe da janela";
  }
  $("#periodBar").hidden = !PERIOD_PAGES.has(page);
  $("#exportBtn").hidden = !(page === "painel" || page === "atividades");
  window.scrollTo(0, 0);
  if (page === "regras") { setHead("", "Regras de classificação"); loadRules(); }
  else if (page === "config") { setHead("", "Configurações"); loadSettings(); loadStartup(); }
  else refresh();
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

/** Recarrega a página atual para o período escolhido. */
function refresh() {
  $("#dateInput").value = state.date;
  for (const b of document.querySelectorAll("#viewSeg button"))
    b.setAttribute("aria-pressed", String(b.dataset.view === state.view));
  $("#exportBtn").href = `/api/export?view=${state.view}&date=${state.date}`;
  if (state.page === "painel" || state.page === "atividades") return loadSummary();
  if (state.page === "analise") return loadAnalysis();
  if (state.page === "categoria") return loadCategory();
  if (state.page === "janela") return loadWindow();
}

const periodQS = () => `view=${state.view}&date=${state.date}`;

// ---------- gráficos reutilizáveis ----------
function kpi(label, value, sub, opts = {}) {
  return h("div", { class: "kpi" + (opts.hl ? " hl" : "") },
    h("div", { class: "label" }, label), h("div", { class: "value" }, value),
    sub ? h("div", { class: "sub" }, sub) : null,
    opts.delta ? h("span", { class: "delta" }, opts.delta) : null);
}

/** Texto de comparação com o período anterior ("↑ 1h 20min vs semana anterior"). */
function deltaText(cur, prev, fmt = fmtDur) {
  if (prev == null || (!cur && !prev)) return null;
  const name = PREV_NAME[state.view];
  if (!prev) return `Sem registro no ${name}`;
  const d = cur - prev;
  if (Math.abs(d) < 60 && fmt === fmtDur) return `= ${name}`;
  if (d === 0) return `= ${name}`;
  return `${d > 0 ? "↑" : "↓"} ${fmt(Math.abs(d))} vs ${name}`;
}

/** Barras verticais. data = [{label, seconds}] */
function renderBars(box, data, { trimHours = false, color, unit = fmtDur, value = (d) => d.seconds } = {}) {
  if (trimHours) {
    const idx = data.map((d, i) => (value(d) ? i : -1)).filter((i) => i >= 0);
    const a = Math.min(8, ...idx), b = Math.max(18, ...idx);
    data = data.slice(a, b + 1);
  }
  const max = Math.max(1, ...data.map(value));
  box.classList.toggle("dense", data.length > 16);
  box.replaceChildren(...data.map((d) =>
    h("div", { class: "vbar", title: `${d.label}: ${unit(value(d))}` },
      h("div", { class: "col" + (value(d) ? "" : " zero"),
                 style: `height:${(100 * value(d) / max).toFixed(1)}%` + (color ? `;background:${typeof color === "function" ? color(d) : color}` : "") }),
      h("div", { class: "lbl" }, d.label))));
}

const hoursData = (arr) => arr.map((s, i) => ({ label: `${String(i).padStart(2, "0")}h`, seconds: s }));

function renderHBars(box, items, { href, color } = {}) {
  const max = Math.max(1, ...items.map((a) => a.seconds));
  box.replaceChildren(...(items.length ? items.map((a) =>
    h("div", { class: "hbar" },
      h("div", { class: "hbar-top" },
        href && href(a) ? h("a", { class: "lnk", href: href(a), title: a.title || a.name }, a.name) : h("span", { title: a.title || a.name }, a.name),
        h("span", {}, fmtDur(a.seconds))),
      h("div", { class: "hbar-track" }, h("div", { class: "hbar-fill", style: `width:${(100 * a.seconds / max).toFixed(1)}%` + (color ? `;background:${color(a)}` : "") })),
    )) : [h("p", { class: "empty" }, "Nenhuma atividade registrada neste período.")]));
}

function renderFlows(box, items, { href } = {}) {
  if (!items.length) { box.replaceChildren(h("li", { class: "empty" }, "Nenhuma troca registrada.")); return; }
  const max = Math.max(...items.map((f) => f.count));
  box.replaceChildren(...items.map((f) => h("li", {},
    h("span", { class: "path", title: `${f.from} → ${f.to}` }, f.from, h("span", { class: "arrow", "aria-hidden": "true" }, "→"), f.to),
    h("span", { class: "n" }, `${f.count}×`),
    h("span", { class: "bar" }, h("i", { style: `width:${(100 * f.count / max).toFixed(1)}%` })))));
}

/** Lista "de onde veio / para onde foi" com links para as janelas. */
function renderNeighbors(box, items) {
  if (!items.length) { box.replaceChildren(h("li", { class: "empty" }, "Sem trocas imediatas no período.")); return; }
  const max = Math.max(...items.map((f) => f.count));
  box.replaceChildren(...items.map((f) => h("li", {},
    h("span", { class: "path" }, h("span", { class: "sub", style: "margin:0" }, `${f.app_name} · `),
      f.process ? h("a", { class: "lnk", href: winHref(f.process, f.title), title: f.title }, f.title || "(sem título)") : (f.title || "(sem título)")),
    h("span", { class: "n" }, `${f.count}×`),
    h("span", { class: "bar" }, h("i", { style: `width:${(100 * f.count / max).toFixed(1)}%` })))));
}

const catBadge = (cat) => h("a", { class: "badge", href: catHref(cat) }, h("i", { style: `background:${colorFor(cat)}` }), cat);

// ---------- painel ----------
async function loadSummary() {
  try {
    state.summary = await api(`/api/summary?${periodQS()}`);
  } catch (e) { toast(e.message, true); return; }
  state.range = { start: state.summary.start, end: state.summary.end };
  const label = state.summary.label;
  if (state.page === "painel") setHead("Visão geral", "Painel", label);
  if (state.page === "atividades") setHead("Janelas e documentos", "Atividades", label);
  renderSummary();
  renderActivities();
}

function renderSummary() {
  const s = state.summary, k = s.kpis, p = s.previous;
  const lf = k.longest_focus;
  $("#kpis").replaceChildren(
    kpi("Tempo ativo", fmtDur(k.active_s),
        k.monitored_s ? `${pct(k.active_s, k.monitored_s)}% do tempo monitorado` : "Sem registro",
        { hl: true, delta: deltaText(k.active_s, p.active_s) }),
    kpi("Tempo monitorado", fmtDur(k.monitored_s), "Computador ligado e monitorando",
        { delta: deltaText(k.monitored_s, p.monitored_s) }),
    kpi("Inatividade", fmtDur(k.idle_s), "Sem teclado ou mouse (pode ser reunião ou leitura)"),
    kpi("Concentração", fmtDur(k.focus_s), `${k.focus_blocks} bloco(s) de 25min+ na mesma atividade`,
        { delta: deltaText(k.focus_s, p.focus_s) }),
    kpi("Trocas de contexto", String(k.switches),
        k.switches_per_hour != null ? `${k.switches_per_hour} por hora ativa` : "",
        { delta: deltaText(k.switches, p.switches, (n) => String(n)) }),
    kpi("Maior bloco contínuo", lf ? fmtDur(lf.seconds) : "—",
        lf ? `${lf.category} · desde ${fmtTime(lf.start)}` : ""),
  );

  const apps = s.by_app.slice(0, 7).map((a) => ({ name: a.app_name, title: a.process, seconds: a.seconds }));
  const rest = s.by_app.slice(7).reduce((a, x) => a + x.seconds, 0);
  if (rest > 0) apps.push({ name: "Outros", seconds: rest });
  renderHBars($("#appBars"), apps);

  renderDonut(s.by_category);
  renderTimeline(s);
  $("#seriesTitle").textContent = `Tempo ativo ${SERIES_TITLE[s.granularity]}`;
  renderBars($("#series"), s.series, { trimHours: s.granularity === "hour" });
}

function renderDonut(cats) {
  const total = cats.reduce((a, c) => a + c.seconds, 0);
  const wrap = $("#catDonut");
  if (!total) { wrap.replaceChildren(h("p", { class: "empty" }, "Sem dados no período.")); return; }
  const NS = "http://www.w3.org/2000/svg";
  const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [a, v] of Object.entries(attrs)) e.setAttribute(a, v); return e; };
  const svg = el("svg", { viewBox: "0 0 42 42", role: "img", "aria-label": "Distribuição do tempo ativo por atividade" });
  const R = 15.915; // circunferência = 100
  let offset = 25;
  svg.append(el("circle", { cx: 21, cy: 21, r: R, fill: "none", stroke: "#fff", "stroke-width": 6 }));
  for (const c of cats) {
    const p = 100 * c.seconds / total;
    const seg = el("circle", { cx: 21, cy: 21, r: R, fill: "none", stroke: colorFor(c.category), "stroke-width": 6,
      "stroke-dasharray": `${p} ${100 - p}`, "stroke-dashoffset": offset, style: "cursor:pointer" });
    const t = document.createElementNS(NS, "title");
    t.textContent = `${c.category}: ${fmtDur(c.seconds)} (${p.toFixed(0)}%)`;
    seg.append(t);
    seg.addEventListener("click", () => { location.hash = catHref(c.category); });
    svg.append(seg);
    offset -= p;
  }
  const txt = el("text", { x: 21, y: 22.6, "text-anchor": "middle", "font-size": 5, "font-weight": 800, fill: "#044d41" });
  txt.textContent = fmtDur(total);
  svg.append(txt);

  const legend = h("ul", { class: "legend" }, cats.map((c) =>
    h("li", {}, h("button", { type: "button", onclick: () => { location.hash = catHref(c.category); } },
      h("span", { class: "sw", style: `background:${colorFor(c.category)}` }),
      h("span", {}, c.category),
      h("span", { class: "pct" }, `${pct(c.seconds, total)}%`),
      h("span", { class: "tm" }, fmtDur(c.seconds))))));
  wrap.replaceChildren(svg, legend);
}

function renderTimeline(s) {
  const card = $("#timelineCard");
  card.hidden = s.granularity !== "hour";
  if (card.hidden) return;
  const box = $("#timeline");
  if (!s.timeline.length) { box.replaceChildren(h("p", { class: "empty" }, "Sem atividades neste dia.")); return; }
  const first = s.timeline[0].start, last = s.timeline.at(-1).end;
  const t0 = Math.max(s.start, Math.floor((first - s.start) / 3600) * 3600 + s.start);
  const t1 = Math.min(s.end, Math.ceil((last - s.start) / 3600) * 3600 + s.start);
  const span = Math.max(3600, t1 - t0);
  const pos = (t) => (100 * (t - t0) / span).toFixed(3);
  const track = h("div", { class: "tl-track" }, s.timeline.map((b) =>
    h("div", {
      class: "tl-seg" + (b.idle ? " idle" : ""),
      style: `left:${pos(b.start)}%;width:${(100 * (b.end - b.start) / span).toFixed(3)}%;background:${colorFor(b.category)}` + (b.idle ? "" : ";cursor:pointer"),
      title: `${fmtTime(b.start)}–${fmtTime(b.end)} · ${fmtDur(b.end - b.start)}\n${b.idle ? "Inatividade" : b.category}` +
             (b.apps.length && !b.idle ? `\n${b.apps.join(", ")}` : ""),
      onclick: b.idle ? null : () => { location.hash = catHref(b.category); },
    })));
  const hours = span / 3600, step = hours > 12 ? 2 : 1;
  const axis = h("div", { class: "tl-axis" });
  for (let t = t0; t <= t1; t += 3600 * step) axis.append(h("span", { style: `left:${pos(t)}%` }, fmtTime(t)));
  const cats = [...new Set(s.timeline.map((b) => (b.idle ? "Inatividade" : b.category)))];
  const legend = h("div", { class: "tl-legend" }, cats.map((c) =>
    h("span", {}, h("i", { style: `background:${colorFor(c)}` }), c)));
  box.replaceChildren(track, axis, legend);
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
    h("td", { class: "win" }, h("a", { class: "lnk", href: winHref(a.process, a.title) }, a.title || "(sem título)"),
      a.private ? h("span", { class: "tag" }, "privado") : null),
    h("td", {}, catBadge(a.category), a.manual ? h("span", { class: "tag" }, "manual") : null),
    h("td", { class: "num" }, fmtDur(a.seconds)),
    h("td", { class: "num" }, h("button", { type: "button", class: "btn sec small", onclick: () => openReclass(a) }, "Reclassificar")),
  )));
}

// ---------- análise ----------
async function loadAnalysis() {
  const qs = periodQS() + (state.anaCat ? `&category=${enc(state.anaCat)}` : "");
  let a;
  try { a = await api(`/api/analysis?${qs}`); } catch (e) { toast(e.message, true); return; }
  state.analysis = a;
  state.range = { start: a.start, end: a.end };
  setHead(state.anaCat ? ["Análise · ", h("a", { href: catHref(state.anaCat) }, state.anaCat)] : "Análise detalhada",
          "Análise", a.label);
  const sel = $("#anaCat");
  const cats = [...new Set([...a.categories, state.anaCat].filter(Boolean))];
  sel.replaceChildren(h("option", { value: "" }, "Todas"), ...cats.map((c) => h("option", { value: c }, c)));
  sel.value = state.anaCat;
  renderHeatmap(a);
  renderCalendar(a);
  renderStacked(a);
  if (state.tmCat && !a.treemap.some((t) => t.category === state.tmCat)) state.tmCat = null;
  renderTreemap();
  renderFragmentation(a.fragmentation);
  renderFlows($("#flows"), a.transitions[state.flowKind]);
}

const heatColor = (v, max) => (v ? `rgb(4 77 65 / ${(0.12 + 0.88 * v / max).toFixed(3)})` : "#fff");

function renderHeatmap(a) {
  const box = $("#heatmap");
  const max = Math.max(0, ...a.heatmap.flat());
  if (!max) { box.replaceChildren(h("p", { class: "empty" }, "Sem tempo ativo no período.")); return; }
  const used = [...Array(24).keys()].filter((hr) => a.heatmap.some((row) => row[hr]));
  const h0 = Math.min(7, ...used), h1 = Math.max(19, ...used);
  const hours = [...Array(h1 - h0 + 1).keys()].map((i) => i + h0);
  const grid = h("div", { class: "heat", style: `grid-template-columns:36px repeat(${hours.length}, minmax(0, 1fr))`,
                          role: "img", "aria-label": "Mapa de calor do tempo ativo por dia da semana e hora" });
  grid.append(h("span"), ...hours.map((hr) => h("span", { class: "h" }, `${hr}h`)));
  a.weekdays.forEach((wd, i) => {
    grid.append(h("span", {}, wd));
    for (const hr of hours) {
      const v = a.heatmap[i][hr];
      grid.append(h("div", { class: "c", style: `background:${heatColor(v, max)}`, title: `${wd} ${hr}h: ${fmtDur(v)}` }));
    }
  });
  const scale = h("div", { class: "heat-scale" }, "Menos",
    ...[0.12, 0.4, 0.7, 1].map((f) => h("i", { style: `background:${heatColor(f * max, max)}` })), "Mais",
    h("span", { style: "margin-left:auto" }, `Pico: ${fmtDur(max)} numa mesma hora`));
  box.replaceChildren(grid, scale);
}

function renderCalendar(a) {
  const card = $("#calendarBox");
  card.hidden = a.view === "day" || a.view === "week";
  if (card.hidden) return;
  const max = Math.max(1, ...a.days.map((d) => d.seconds));
  const cal = h("div", { class: "cal" });
  for (let i = 0; i < a.days[0].weekday; i++) cal.append(h("i", { class: "out" }));
  for (const d of a.days) {
    const [y, m, dd] = d.date.split("-");
    cal.append(h("i", {
      style: `background:${d.seconds ? `rgb(4 77 65 / ${(0.15 + 0.85 * d.seconds / max).toFixed(3)})` : "#fff"};cursor:pointer`,
      title: `${dd}/${m}/${y}: ${fmtDur(d.seconds)}`, role: "button", tabindex: "0", "aria-label": `${dd}/${m}: ${fmtDur(d.seconds)}`,
      onclick: () => { state.view = "day"; state.date = d.date; location.hash = "#painel"; },
      onkeydown: (e) => { if (e.key === "Enter") e.target.click(); },
    }));
  }
  const days = h("div", { class: "cal-days" }, a.weekdays.map((w, i) => h("span", {}, i % 2 ? "" : w)));
  card.querySelector("#calendar").replaceChildren(h("div", { class: "cal-wrap" }, days, cal));
}

function renderStacked(a) {
  $("#stackedTitle").textContent = `Atividades ${SERIES_TITLE[a.granularity]}`;
  const box = $("#stacked");
  let buckets = a.stacked.buckets;
  const total = (b) => Object.values(b.values).reduce((x, y) => x + y, 0);
  if (a.granularity === "hour") {
    const idx = buckets.map((b, i) => (total(b) ? i : -1)).filter((i) => i >= 0);
    buckets = buckets.slice(Math.min(8, ...idx), Math.max(18, ...idx) + 1);
  }
  const max = Math.max(1, ...buckets.map(total));
  if (max <= 1) { box.replaceChildren(h("p", { class: "empty" }, "Sem tempo ativo no período.")); return; }
  const bars = h("div", { class: "vbars" + (buckets.length > 16 ? " dense" : "") }, buckets.map((b) => {
    const t = total(b);
    const tip = [`${b.label}: ${fmtDur(t)}`, ...a.stacked.categories.filter((c) => b.values[c])
      .map((c) => `${c}: ${fmtDur(b.values[c])}`)].join("\n");
    return h("div", { class: "vbar", title: tip },
      h("div", { class: "col stack" + (t ? "" : " zero"), style: `height:${(100 * t / max).toFixed(1)}%` },
        a.stacked.categories.filter((c) => b.values[c]).map((c) =>
          h("i", { style: `height:${(100 * b.values[c] / t).toFixed(2)}%;background:${colorFor(c)}` }))),
      h("div", { class: "lbl" }, b.label));
  }));
  const legend = h("div", { class: "chart-legend" }, a.stacked.categories.map((c) =>
    h("span", {}, h("i", { style: `background:${colorFor(c)}` }), c)));
  box.replaceChildren(bars, legend);
}

/** Algoritmo "squarified": blocos o mais quadrados possível, área proporcional ao valor. */
function squarify(values, x, y, w, h) {
  const total = values.reduce((a, b) => a + b, 0);
  if (!total) return [];
  const scaled = values.map((v) => (v * w * h) / total);
  const rects = [];
  const worst = (row, len) => {
    const s = row.reduce((a, b) => a + b, 0);
    return Math.max((len * len * Math.max(...row)) / (s * s), (s * s) / (len * len * Math.min(...row)));
  };
  const layout = (row) => {
    const s = row.reduce((a, b) => a + b, 0);
    if (w >= h) {
      const cw = s / h; let yy = y;
      for (const v of row) { rects.push({ x, y: yy, w: cw, h: v / cw }); yy += v / cw; }
      x += cw; w -= cw;
    } else {
      const rh = s / w; let xx = x;
      for (const v of row) { rects.push({ x: xx, y, w: v / rh, h: rh }); xx += v / rh; }
      y += rh; h -= rh;
    }
  };
  let row = [];
  for (let i = 0; i < scaled.length;) {
    const len = Math.min(w, h), v = scaled[i];
    if (!row.length || worst([...row, v], len) <= worst(row, len)) { row.push(v); i++; }
    else { layout(row); row = []; }
  }
  if (row.length) layout(row);
  return rects;
}

function renderTreemap() {
  const a = state.analysis, box = $("#treemap"), crumbs = $("#tmCrumbs");
  if (!a) return;
  const all = a.treemap.reduce((s, t) => s + t.seconds, 0);
  if (!all) { crumbs.replaceChildren(); box.replaceChildren(h("p", { class: "empty" }, "Sem tempo ativo no período.")); return; }
  const W = box.clientWidth || 800, H = box.clientHeight || 360;
  let nodes;
  const cat = state.tmCat && a.treemap.find((t) => t.category === state.tmCat);
  if (cat) {
    crumbs.replaceChildren(
      h("button", { type: "button", class: "lnk", onclick: () => { state.tmCat = null; renderTreemap(); } }, "Todas as atividades"),
      "›", h("strong", {}, cat.category),
      h("a", { class: "btn sec small", href: catHref(cat.category), style: "margin-left:auto" }, "Detalhe da atividade"));
    const items = cat.windows.map((w) => ({ label: w.title || "(sem título)", sub: `${w.app_name} · ${fmtDur(w.seconds)}`,
      seconds: w.seconds, href: winHref(w.process, w.title) }));
    if (cat.rest_s) items.push({ label: `Outras ${cat.rest_n} janelas`, sub: fmtDur(cat.rest_s), seconds: cat.rest_s, href: catHref(cat.category) });
    const color = colorFor(cat.category);
    nodes = items.map((it, i) => ({ ...it, color, alpha: 1 - Math.min(0.55, i * 0.07) }));
  } else {
    crumbs.replaceChildren(h("strong", {}, "Todas as atividades"), h("span", { class: "sub", style: "margin:0 0 0 .5rem" }, fmtDur(all)));
    nodes = a.treemap.map((t) => ({ label: t.category, sub: `${fmtDur(t.seconds)} · ${pct(t.seconds, all)}%`,
      seconds: t.seconds, color: colorFor(t.category), alpha: 1, drill: t.category }));
  }
  const rects = squarify(nodes.map((n) => n.seconds), 0, 0, W, H);
  box.replaceChildren(...nodes.map((n, i) => {
    const r = rects[i];
    const small = r.w < 70 || r.h < 34;
    const attrs = {
      class: "tm-node" + (LIGHT.has(n.color) ? " light" : ""),
      style: `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;background:${n.color};opacity:${n.alpha}`,
      title: `${n.label}\n${n.sub}`,
    };
    const kids = small ? [] : [h("b", {}, n.label), h("span", {}, n.sub)];
    if (n.drill) return h("button", { ...attrs, type: "button", onclick: () => { state.tmCat = n.drill; renderTreemap(); } }, kids);
    return h("a", { ...attrs, href: n.href }, kids);
  }));
}

function renderFragmentation(f) {
  $("#fragSub").textContent = f.visits
    ? `Quanto tempo você fica numa janela antes de trocar. Metade das ${f.visits} visitas durou menos de ${fmtDur(f.median_s)}.`
    : "Quanto tempo você fica numa janela antes de trocar.";
  renderBars($("#frag"), f.buckets.map((b) => ({ ...b })), {
    value: (d) => d.count, unit: (n) => `${n} visita(s)`,
    color: (d) => (d.label === "< 1 min" || d.label === "1–5 min" ? "#9fb3ae" : "#044d41"),
  });
}

// ---------- detalhe da categoria ----------
async function loadCategory() {
  const name = state.args[0];
  if (!name) { location.hash = "#painel"; return; }
  let c;
  try { c = await api(`/api/category?${periodQS()}&name=${enc(name)}`); } catch (e) { toast(e.message, true); return; }
  state.detail = c;
  state.range = { start: c.start, end: c.end };
  setHead(["Atividade · ", h("a", { href: "#analise", onclick: () => { state.anaCat = name; } }, "ver na Análise")], name, c.label);
  const k = c.kpis;
  $("#catKpis").replaceChildren(
    kpi("Tempo na atividade", fmtDur(k.seconds), `${k.share}% do tempo ativo`, { hl: true, delta: deltaText(k.seconds, k.previous_s) }),
    kpi("Concentração", fmtDur(k.focus_s), `${k.focus_blocks} bloco(s) de 25min+`),
    kpi("Blocos contínuos", String(k.blocks), k.blocks ? `${fmtDur(k.avg_block_s)} em média` : ""),
    kpi("Janelas e documentos", String(k.windows), "diferentes no período"),
  );
  $("#catSeriesTitle").textContent = `Tempo ${SERIES_TITLE[c.granularity]}`;
  renderBars($("#catSeries"), c.series, { trimHours: c.granularity === "hour" });
  renderBars($("#catHours"), hoursData(c.hours), { trimHours: true });
  $("#catWeekBox").hidden = c.view === "day";
  renderBars($("#catWeek"), c.weekdays.map((s, i) => ({ label: c.weekday_names[i], seconds: s })));
  renderHBars($("#catApps"), c.apps.map((a) => ({ name: a.app_name, seconds: a.seconds })));

  const body = $("#catWindows");
  body.replaceChildren(...(c.windows.length ? c.windows.map((w) => h("tr", {},
    h("td", { class: "win" }, h("a", { class: "lnk", href: winHref(w.process, w.title) }, w.title || "(sem título)"),
      h("div", { class: "sub", style: "margin:2px 0 0" }, w.app_name)),
    h("td", { class: "num" }, String(w.visits)),
    h("td", { class: "num" }, fmtDur(w.seconds)),
    h("td", { class: "num" }, `${pct(w.seconds, k.seconds)}%`))) :
    [h("tr", {}, h("td", { colspan: 4, class: "empty" }, "Nenhuma janela nesta atividade no período."))]));

  $("#catBlocks").replaceChildren(...(c.blocks.length ? c.blocks.map((b) => h("tr", {},
    h("td", {}, `${c.view === "day" ? "" : fmtDay(b.start) + " · "}${fmtTime(b.start)}–${fmtTime(b.end)}`),
    h("td", { class: "num" }, String(b.windows)),
    h("td", { class: "num" }, fmtDur(b.seconds)),
    h("td", { class: "num" }, b.focus ? h("span", { class: "st ok" }, "concentração") : ""))) :
    [h("tr", {}, h("td", { colspan: 4, class: "empty" }, "Sem blocos no período."))]));

  $("#catRules").replaceChildren(...(c.rules.length ? c.rules.map((r) => h("li", {},
    `${FIELD_LABEL[r.field]} ${MATCH_LABEL[r.match_type].toLowerCase()} `, h("code", {}, r.pattern),
    r.active ? "" : h("span", { class: "tag" }, "inativa"), r.hide_title ? h("span", { class: "tag" }, "privado") : "")) :
    [h("li", {}, "Nenhuma regra. As janelas chegaram aqui por correção manual ou pela categoria padrão.")]),
    h("li", { style: "list-style:none;margin-top:6px" }, h("a", { class: "lnk", href: "#regras" }, "Editar regras")));
}

// ---------- detalhe da janela ----------
async function loadWindow() {
  const [process, title = ""] = state.args;
  if (!process) { location.hash = "#atividades"; return; }
  let w;
  try { w = await api(`/api/window?${periodQS()}&process=${enc(process)}&title=${enc(title)}`); }
  catch (e) { toast(e.message, true); return; }
  state.detail = w;
  state.range = { start: w.start, end: w.end };
  setHead(["Janela · ", w.app_name], w.title || "(sem título)", w.label);
  const fact = (dt, ...dd) => h("div", {}, h("dt", {}, dt), h("dd", {}, ...dd));
  const origin = w.private ? "Privada: o título não é gravado" : w.manual ? "Correção manual" : "Pelas regras";
  $("#winFacts").replaceChildren(
    fact("Aplicativo", `${w.app_name} · ${w.process}`),
    fact("Atividade", w.category ? catBadge(w.category) : "—",
      w.categories.length > 1 ? h("span", { class: "tag" }, `+${w.categories.length - 1} no período`) : null),
    fact("Classificação", origin),
    fact("Primeira vez", fmtDateTime(w.all_time.first)),
    fact("Última vez", fmtDateTime(w.all_time.last)),
    fact("Todo o histórico", `${fmtDur(w.all_time.seconds)} em ${w.all_time.days} dia(s)`),
  );
  const k = w.kpis;
  $("#winKpis").replaceChildren(
    kpi("Tempo no período", fmtDur(k.seconds), `${w.label}`, { hl: true, delta: deltaText(k.seconds, k.previous_s) }),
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

// ---------- reclassificar ----------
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
  const f = e.target, a = reclassTarget, r0 = state.range;
  try {
    const r = await api("/api/reclassify", { method: "POST", body: {
      process: a.process, title: a.title, category: f.category.value.trim(),
      scope: f.scope.value, start: r0.start, end: r0.end, create_rule: f.create_rule.checked,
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
    for (const c of cats) colorFor(c); // cores estáveis: mesma ordem em todas as telas
    $("#catList").replaceChildren(...cats.map((c) => h("option", { value: c })));
  } catch { /* lista de sugestões é opcional */ }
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
      h("button", { type: "button", class: "btn sec small", onclick: () => openRule(r) }, "Editar"), " ",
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
  document.body.replaceChildren(h("main", {}, h("div", { class: "box narrow" },
    h("h2", {}, "TimeTrack encerrado"), h("p", { class: "sub" }, "Pode fechar esta aba."))));
}


// ---------- inicialização ----------
document.addEventListener("DOMContentLoaded", async () => {
  for (const b of document.querySelectorAll("#viewSeg button"))
    b.addEventListener("click", () => { state.view = b.dataset.view; refresh(); });
  $("#prevBtn").addEventListener("click", () => shiftDate(-1));
  $("#nextBtn").addEventListener("click", () => shiftDate(1));
  $("#todayBtn").addEventListener("click", () => { state.date = isoDate(new Date()); refresh(); });
  $("#dateInput").addEventListener("change", (e) => { if (e.target.value) { state.date = e.target.value; refresh(); } });
  $("#actFilter").addEventListener("input", renderActivities);
  $("#anaCat").addEventListener("change", (e) => { state.anaCat = e.target.value; state.tmCat = null; loadAnalysis(); });
  for (const b of document.querySelectorAll("#flowKind button"))
    b.addEventListener("click", () => {
      state.flowKind = b.dataset.kind;
      for (const o of document.querySelectorAll("#flowKind button")) o.setAttribute("aria-pressed", String(o === b));
      if (state.analysis) renderFlows($("#flows"), state.analysis.transitions[state.flowKind]);
    });
  $("#winReclassBtn").addEventListener("click", () => {
    const w = state.detail;
    if (w && state.page === "janela") openReclass(w);
  });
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
  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (state.page === "analise") renderTreemap(); }, 150);
  });

  await loadCategories();
  route();
  refreshStatus();

  // Atualiza sozinho enquanto o período exibido inclui o momento atual.
  setInterval(() => {
    refreshStatus();
    const r = state.range, now = Date.now() / 1000;
    const anyDialogOpen = document.querySelector("dialog[open]");
    if (r && now >= r.start && now < r.end && !anyDialogOpen && PERIOD_PAGES.has(state.page)) refresh();
  }, 30000);
});
