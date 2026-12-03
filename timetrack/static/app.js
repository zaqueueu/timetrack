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
  rules: [],
};

// ---------- navegação ----------
function setPage(page) {
  if (!document.getElementById(`page-${page}`)) page = "painel";
  state.page = page;
  for (const sec of document.querySelectorAll(".page")) sec.hidden = sec.id !== `page-${page}`;
  for (const a of document.querySelectorAll("nav a")) {
    if (a.dataset.page === page) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  $("#periodBar").hidden = !(page === "painel" || page === "atividades");
  if (page === "regras") loadRules();
  if (page === "config") { loadSettings(); loadStartup(); }
}

function shiftDate(dir) {
  const d = new Date(state.date + "T12:00:00");
  if (state.view === "day") d.setDate(d.getDate() + dir);
  else if (state.view === "week") d.setDate(d.getDate() + 7 * dir);
  else if (state.view === "month") d.setMonth(d.getMonth() + dir, 1);
  else d.setFullYear(d.getFullYear() + dir);
  state.date = isoDate(d);
  loadSummary();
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
      h("span", {}, c.category),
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
    h("td", { class: "win" }, a.title || h("span", { class: "muted" }, "(sem título)"),
      a.private ? h("span", { class: "tag" }, "privado") : null),
    h("td", {}, h("span", { class: "badge" }, h("i", { style: `background:${colorFor(a.category)}` }), a.category),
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
  f.category.value = a.category;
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
    loadSummary();
  } catch (err) { toast(err.message, true); }
}

async function deleteActivity() {
  const a = reclassTarget;
  if (!a || !confirm(`Excluir TODO o histórico desta janela?\n\n${a.title || a.process}\n\nEsta ação não pode ser desfeita.`)) return;
  try {
    const r = await api("/api/activity/delete", { method: "POST", body: { process: a.process, title: a.title } });
    $("#reclassDialog").close();
    toast(`${r.deleted} registro(s) excluído(s).`);
    loadSummary();
  } catch (err) { toast(err.message, true); }
}

async function loadCategories() {
  try {
    const cats = await api("/api/categories");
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
    b.addEventListener("click", () => { state.view = b.dataset.view; loadSummary(); });
  $("#prevBtn").addEventListener("click", () => shiftDate(-1));
  $("#nextBtn").addEventListener("click", () => shiftDate(1));
  $("#todayBtn").addEventListener("click", () => { state.date = isoDate(new Date()); loadSummary(); });
  $("#dateInput").addEventListener("change", (e) => { if (e.target.value) { state.date = e.target.value; loadSummary(); } });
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
  window.addEventListener("hashchange", () => setPage(location.hash.slice(1)));

  setPage(location.hash.slice(1) || "painel");
  loadSummary();
  refreshStatus();

  // Atualiza sozinho enquanto o período exibido inclui o momento atual.
  setInterval(() => {
    refreshStatus();
    const s = state.summary, now = Date.now() / 1000;
    const anyDialogOpen = document.querySelector("dialog[open]");
    if (s && now >= s.start && now < s.end && !anyDialogOpen && state.page === "painel") loadSummary();
  }, 30000);
});
