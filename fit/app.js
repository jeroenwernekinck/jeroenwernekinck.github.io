/* Buikbende — app */
(() => {
"use strict";
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const parse = (s) => { const a = String(s).split("-").map(Number); return new Date(a[0], a[1] - 1, a[2]); };
const today = () => ymd(new Date());
const dBetween = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
const WD = ["zo", "ma", "di", "wo", "do", "vr", "za"];
const WEEK = ["ma", "di", "wo", "do", "vr", "za", "zo"];
const nlDate = (s, o) => parse(s).toLocaleDateString("nl-NL", o || { weekday: "short", day: "numeric", month: "short" });
const num = (v) => { const n = parseFloat(String(v ?? "").replace(",", ".")); return isFinite(n) ? n : null; };
const fmt1 = (n) => (n == null ? "–" : n.toLocaleString("nl-NL", { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const fmt0 = (n) => (n == null ? "–" : Math.round(n).toLocaleString("nl-NL"));
const SLOTS = ["jeroen", "partner"];
const ICON_CHECK = '<svg viewBox="0 0 24 24"><polyline points="5 12.5 10 17 19 7"/></svg>';

const cfg = window.FIT_CONFIG;
const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });

const S = { user: null, hh: null, slot: null, profiles: {}, latest: {}, w: [], t: [], c: {}, h: {}, chat: [], menu: null, tab: "vandaag", ready: false };
let tabFromStore = null; try { tabFromStore = localStorage.getItem("fit-tab"); } catch (e) {}
if (tabFromStore) S.tab = tabFromStore;
try { const qt = new URLSearchParams(location.search).get("tab"); if (qt) S.tab = qt; } catch (e) {}
if (navigator.serviceWorker) navigator.serviceWorker.addEventListener("message", (e) => { if (e.data && e.data.tab && S.ready) { S.tab = e.data.tab; draw(); } });

/* ---------------- toast / sheet ---------------- */
let toastT;
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
function undoToast(msg, undo) { const t = $("#toast"); t.innerHTML = `${esc(msg)} <button class="tundo">Ongedaan</button>`; t.classList.add("show", "act"); clearTimeout(toastT); const b = t.querySelector(".tundo"); b.onclick = () => { undo(); t.classList.remove("show", "act"); }; toastT = setTimeout(() => t.classList.remove("show", "act"), 4000); }
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2400); }
let sheetGen = 0;
function openSheet(html, onMount) {
  sheetGen++; lastFocus = document.activeElement;
  $("#sheetBody").innerHTML = html; $("#scrim").classList.add("open"); $("#sheet").classList.add("open");
  document.body.style.overflow = "hidden"; if (onMount) onMount($("#sheetBody"));
  $("#sheet").setAttribute("tabindex", "-1"); try { $("#sheet").focus({ preventScroll: true }); } catch (e) {}
}
let lastFocus = null;
const sheetLive = (g) => g === sheetGen && $("#sheet").classList.contains("open");
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("#sheet").classList.contains("open")) closeSheet(); });
let sheetCleanup = null;
function closeSheet() { if (sheetCleanup) { try { sheetCleanup(); } catch (e) {} sheetCleanup = null; } $("#scrim").classList.remove("open"); $("#sheet").classList.remove("open"); document.body.style.overflow = ""; setTimeout(() => { if (!$("#sheet").classList.contains("open")) $("#sheetBody").innerHTML = ""; }, 450); flushRender(); if (lastFocus && document.contains(lastFocus)) try { lastFocus.focus({ preventScroll: true }); } catch (e) {} }
$("#scrim").onclick = closeSheet;
{ // swipe down to close
  let y0 = null; const sh = $("#sheet");
  sh.addEventListener("touchstart", (e) => { if (sh.scrollTop <= 0) y0 = e.touches[0].clientY; }, { passive: true });
  sh.addEventListener("touchmove", (e) => { if (y0 == null) return; const dy = e.touches[0].clientY - y0; if (dy > 0) sh.style.transform = `translateY(${dy}px)`; }, { passive: true });
  sh.addEventListener("touchend", (e) => { if (y0 == null) return; const dy = e.changedTouches[0].clientY - y0; sh.style.transform = ""; y0 = null; if (dy > 110) closeSheet(); });
}

/* ---------------- data layer (Supabase docs + realtime) ---------------- */
const watchers = new Set();
const DB = {
  async set(path, data) {
    const i = path.lastIndexOf("/");
    const { error } = await sb.from("docs").upsert({ household_id: S.hh, path, parent: path.slice(0, i), id: path.slice(i + 1), data, updated_at: new Date().toISOString(), updated_by: S.user.id }, { onConflict: "household_id,path" });
    if (error) throw error;
  },
  async del(path) { const { error } = await sb.from("docs").delete().eq("household_id", S.hh).eq("path", path); if (error) throw error; },
  watch(type, key, cb, opts = {}) { const w = { type, key, cb, ...opts }; watchers.add(w); run(w); return () => watchers.delete(w); },
};
const busy = {}; // path -> writes in flight
function hasBusy(w) { return w.type === "doc" ? busy[w.key] > 0 : Object.keys(busy).some((k) => busy[k] > 0 && k.slice(0, k.lastIndexOf("/")) === w.key); }
async function run(w) {
  if (hasBusy(w)) return; // our own write is still in flight; we refresh after it lands
  try {
    if (w.type === "doc") {
      const { data, error } = await sb.from("docs").select("data").eq("household_id", S.hh).eq("path", w.key).maybeSingle();
      if (error) throw error; w.cb(data ? data.data : null);
    } else {
      let q = sb.from("docs").select("id,data").eq("household_id", S.hh).eq("parent", w.key);
      if (w.order) q = q.order("data->>" + w.order, { ascending: !w.desc });
      if (w.limit) q = q.limit(w.limit);
      const { data, error } = await q; if (error) throw error;
      w.cb(data.map((r) => Object.assign({ id: r.id }, r.data)));
    }
  } catch (e) { console.warn("load", w.key, e); }
}
function notify(path) {
  if (path === "*") { watchers.forEach((w) => { clearTimeout(w.t); w.t = setTimeout(() => run(w), 150); }); return; }
  const parent = path.slice(0, path.lastIndexOf("/"));
  watchers.forEach((w) => { if ((w.type === "doc" && w.key === path) || (w.type === "col" && w.key === parent)) { clearTimeout(w.t); w.t = setTimeout(() => run(w), 150); } });
}
const queues = {};
function enqueue(path, job, fail) {
  busy[path] = (busy[path] || 0) + 1;
  queues[path] = (queues[path] || Promise.resolve()).then(job).catch((e) => { console.warn(e); toast(fail); })
    .finally(() => { if (--busy[path] <= 0) { delete busy[path]; notify(path); } });
  return queues[path];
}
function save(path, data) { return enqueue(path, () => DB.set(path, data), "Opslaan lukte niet. Check je verbinding."); }
function remove(path) { return enqueue(path, () => DB.del(path), "Verwijderen lukte niet."); }
// Shared menu: apply a change to the freshest copy on the server, so two phones don't overwrite each other's ticks.
const itemKey = (x) => x.id || x.t;
const emptyMenu = () => ({ days: {}, shopping: [] });
function mutateMenu(fn) {
  const local = structuredClone(S.menu || emptyMenu()); local.shopping = local.shopping || []; fn(local); S.menu = local; menuChanged();
  return enqueue("shared/menu", async () => {
    const { data, error } = await sb.from("docs").select("data").eq("household_id", S.hh).eq("path", "shared/menu").maybeSingle(); if (error) throw error;
    const base = structuredClone((data && data.data) || emptyMenu()); base.shopping = base.shopping || []; fn(base); if (S.shopClear) base.shopping = base.shopping.filter((x) => (x.at || 0) > S.shopClear);
    await DB.set("shared/menu", base); S.menu = base;
  }, "Opslaan lukte niet. Check je verbinding.");
}
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)).replace(/-/g, "").slice(0, 14);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && S.ready) watchers.forEach(run); });
// keep typed text when a view is rebuilt by a data update
const KEEP = ["shopIn", "chatIn"]; let kept = {};

/* ---------------- render scheduling ---------------- */
let pending = false;
function render() {
  const a = document.activeElement;
  if (a && $("#root").contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) { pending = true; return; }
  if ($("#sheet").classList.contains("open") || $("#player").classList.contains("open")) { pending = true; renderLite(); return; }
  pending = false; draw();
}
function flushRender() { if (pending) { pending = false; draw(); } }
document.addEventListener("focusout", () => setTimeout(() => { const a = document.activeElement; if (!(a && /INPUT|TEXTAREA|SELECT/.test(a.tagName))) flushRender(); }, 50));
let rT; function soon() { clearTimeout(rT); rT = setTimeout(render, 30); }

/* ---------------- auth ---------------- */
let authMode = "signin";
function authView(msg) {
  $("#tabbar").classList.add("hide");
  $("#root").innerHTML = `<div class="pad auth view">
    <img class="logo" src="icons/icon-192.png" alt="" width="72" height="72">
    <div><h1>Buikbende</h1><p class="mute" style="margin-top:6px">Samen strakker, samen lichter. Log in met je eigen account.</p></div>
    <div class="seg" role="group"><button type="button" data-m="signin" aria-pressed="${authMode === "signin"}">Inloggen</button><button type="button" data-m="signup" aria-pressed="${authMode === "signup"}">Account maken</button></div>
    <form id="authForm" class="stack" style="gap:4px">
      <label class="f" for="a_email">E-mail</label><input id="a_email" type="email" autocomplete="email" required>
      <label class="f" for="a_pw">Wachtwoord</label><input id="a_pw" type="password" minlength="8" autocomplete="${authMode === "signup" ? "new-password" : "current-password"}" required>
      <p class="err" id="a_err">${esc(msg || "")}</p>
      <button class="btn block" id="a_btn">${authMode === "signup" ? "Account maken" : "Inloggen"}</button>
    </form>
    ${authMode === "signup" ? '<p class="tiny mute">Minstens 8 tekens. Je krijgt een mail om je account te bevestigen.</p>' : '<button type="button" class="link" id="a_forgot" style="justify-self:start">Wachtwoord vergeten?</button>'}
  </div>`;
  $(".seg").onclick = (e) => { const m = e.target.dataset.m; if (m) { authMode = m; authView(); } };
  $("#authForm").onsubmit = async (e) => {
    e.preventDefault(); const email = $("#a_email").value.trim(), password = $("#a_pw").value; $("#a_btn").disabled = true; $("#a_err").textContent = "";
    try {
      if (authMode === "signup") {
        const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
        if (error) throw error;
        if (!data.session) { authMode = "signin"; authView("Check je mail en bevestig je account. Log daarna hier in."); return; }
      } else {
        const { error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw error;
      }
    } catch (err) {
      const m = String(err.message || ""); $("#a_err").classList.remove("okmsg");
      $("#a_err").textContent = /Invalid login/i.test(m) ? "E-mail of wachtwoord klopt niet." : /not confirmed/i.test(m) ? "Bevestig eerst je account via de mail." : /already registered/i.test(m) ? "Dit e-mailadres heeft al een account. Log in." : "Dat lukte niet: " + m;
    } finally { const b = $("#a_btn"); if (b) b.disabled = false; }
  };
  const f = $("#a_forgot"); if (f) f.onclick = async () => {
    const email = $("#a_email").value.trim(); if (!email) { $("#a_err").textContent = "Vul eerst je e-mail in."; return; }
    await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }); $("#a_err").textContent = "Mail verstuurd, als dit adres bekend is."; $("#a_err").classList.add("okmsg");
  };
}
function joinView(msg) {
  let code = ""; try { code = new URLSearchParams(location.search).get("code") || localStorage.getItem("fit-code") || ""; } catch (e) {}
  let who = "";
  $("#root").innerHTML = `<div class="pad auth view">
    <div><h1>Welkom</h1><p class="mute" style="margin-top:6px">Koppel je account aan jullie gezin.</p></div>
    <form id="joinForm" class="stack" style="gap:4px">
      <label class="f" for="j_code">Gezinscode</label><input id="j_code" value="${esc(code)}" autocapitalize="characters" required>
      <label class="f">Wie ben jij?</label>
      <div class="who" role="group"><button type="button" data-s="jeroen" aria-pressed="false">Jeroen</button><button type="button" data-s="partner" aria-pressed="false">Florien</button></div>
      <p class="err" id="j_err">${esc(msg || "")}</p>
      <button class="btn block">Doorgaan</button>
    </form>
    <button type="button" class="link" id="j_out" style="justify-self:start">Uitloggen</button>
  </div>`;
  $(".who").onclick = (e) => { const s = e.target.dataset.s; if (!s) return; who = s; document.querySelectorAll(".who button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.s === s)); };
  $("#j_out").onclick = () => sb.auth.signOut();
  $("#joinForm").onsubmit = async (e) => {
    e.preventDefault(); if (!who) { $("#j_err").textContent = "Kies wie je bent."; return; }
    const { error } = await sb.rpc("join_household", { code: $("#j_code").value, p_slot: who });
    if (error) { $("#j_err").textContent = error.message.includes("Onbekende") ? "Die code klopt niet." : error.message.includes("al een account") ? "Voor deze persoon bestaat al een account." : "Dat lukte niet."; return; }
    try { localStorage.setItem("fit-code", $("#j_code").value); } catch (e) {}
    boot();
  };
}

/* ---------------- boot ---------------- */
let channel = null;
async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { S.ready = false; authView(); return; }
  S.user = session.user;
  const { data: m, error } = await sb.from("members").select("household_id,slot").eq("user_id", S.user.id).maybeSingle();
  if (error) { authView("Kan geen verbinding maken. Probeer het opnieuw."); return; }
  if (!m) { joinView(); return; }
  S.hh = m.household_id; S.slot = m.slot;
  watchers.clear();
  if (channel) sb.removeChannel(channel);
  channel = sb.channel("docs-" + S.hh).on("postgres_changes", { event: "*", schema: "public", table: "docs", filter: "household_id=eq." + S.hh }, (p) => { const path = (p.new && p.new.path) || (p.old && p.old.path); if (path) notify(path); })
    .on("postgres_changes", { event: "DELETE", schema: "public", table: "docs" }, () => notify("*")).subscribe();
  const s = S.slot;
  let loaded = 0; const need = 3; const mark = () => { if (++loaded >= need && !S.ready) { S.ready = true; render(); } };
  SLOTS.forEach((x) => DB.watch("doc", "p/" + x, (d) => { S.profiles[x] = d; if (x === s) mark(); else if (x !== s && loaded === 0) {} if (S.ready) soon(); }));
  SLOTS.forEach((x) => DB.watch("col", `p/${x}/w`, (rows) => { S.latest[x] = rows[0] ? rows[0].kg : null; if (S.ready) soon(); }, { order: "date", desc: true, limit: 1 }));
  DB.watch("col", `p/${s}/w`, (rows) => { S.w = rows.filter((r) => typeof r.kg === "number"); mark(); if (S.ready) soon(); }, { order: "date" });
  DB.watch("col", `p/${s}/t`, (rows) => { S.t = rows; if (S.ready) soon(); }, { order: "date", desc: true, limit: 200 });
  DB.watch("col", `p/${s}/c`, (rows) => { S.c = {}; rows.forEach((r) => (S.c[r.id] = r)); mark(); if (S.ready) soon(); }, { order: "date", desc: true, limit: 120 });
  SLOTS.filter((x) => x !== s).forEach((x) => DB.watch("col", `p/${x}/c`, (rows) => { S.pc = {}; rows.forEach((r) => (S.pc[r.id] = r)); if (S.ready && S.tab === "vandaag") soon(); }, { order: "date", desc: true, limit: 21 }));
  DB.watch("col", `p/${s}/h`, (rows) => { S.h = {}; rows.forEach((r) => (S.h[r.id] = r)); if (S.ready) soon(); }, { order: "date", desc: true, limit: 60 });
  DB.watch("doc", "chat/" + s, (d) => { if (!coachBusy) { S.chat = (d && d.turns) || []; if (S.ready && S.tab === "coach") soon(); } });
  DB.watch("doc", "shared/menu", (d) => { S.menu = d; if (S.ready) soon(); });
  DB.watch("doc", "shared/picnic", (d) => { S.picnic = d; });
  DB.watch("doc", "shared/bd", (d) => { if (d) { S.bd = d; bdIndex(); if (S.ready) soon(); } });
  DB.watch("doc", "shared/bdkey", (d) => { if (d && d.k && !S.bd) loadBd(d); });
  DB.watch("doc", "shared/shopmeta", (d) => { S.shopClear = (d && d.clearedAt) || 0; if (S.ready) soon(); });
}
sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_IN" && !S.ready) boot(); if (ev === "SIGNED_OUT") { S.ready = false; watchers.clear(); if (channel) { sb.removeChannel(channel); channel = null; } Object.assign(S, { user: null, hh: null, slot: null, profiles: {}, latest: {}, w: [], t: [], c: {}, h: {}, chat: [], menu: null, picnic: null }); closeSheet(); authView(); } if (ev === "PASSWORD_RECOVERY") passwordReset(); });
function passwordReset() {
  openSheet(`<h2>Nieuw wachtwoord</h2><form id="pwf"><label class="f" for="np">Wachtwoord (min. 8)</label><input id="np" type="password" minlength="8" required><p style="margin-top:14px"><button class="btn block">Opslaan</button></p></form>`, (el) => {
    $("#pwf", el).onsubmit = async (e) => { e.preventDefault(); const { error } = await sb.auth.updateUser({ password: $("#np", el).value }); toast(error ? "Dat lukte niet." : "Wachtwoord opgeslagen"); if (!error) closeSheet(); };
  });
}

/* ---------------- helpers on state ---------------- */
const P = () => S.profiles[S.slot] || null;
const nameOf = (s) => (S.profiles[s] && S.profiles[s].name) || (s === "jeroen" ? "Jeroen" : "Florien");
const lastW = () => (S.w.length ? S.w[S.w.length - 1] : null);
const WK = () => { const sd = (P() && P().startDate) || today(); const m = new Date(sd + "T12:00:00"); m.setDate(m.getDate() - ((m.getDay() + 6) % 7)); return Math.max(1, Math.floor(dBetween(ymd(m), today()) / 7) + 1); };
const plankSecs = () => Math.min(90, 30 + 10 * (WK() - 1));
const stepsToday = () => { const h = S.h[today()], c = S.c[today()] || {}; return Math.max((h && h.steps) || 0, c.steps || 0) || null; };
function checkItems(d) {
  const p = P(); const wd = WD[(d ? new Date(d + "T12:00:00") : new Date()).getDay()]; const pl = ((p.plan && p.plan[wd]) || "").toLowerCase();
  const it = [{ k: "weigh", t: "Gewogen", s: "'s Ochtends, nuchter" }, { k: "prot", t: "Eiwit gehaald", s: `${p.protein || "–"} gram` }, { k: "kcal", t: "Binnen je calorieën", s: `${fmt0(p.kcal)} kcal` }, { k: "move", t: "Getraind of flink bewogen" }];
  if (p.goal === "sixpack") it.push({ k: "plankAM", t: "Plank ochtend", s: `${plankSecs()} sec` }, { k: "plankPM", t: "Plank avond", s: `${plankSecs()} sec` });
  if (pl.includes("core")) it.push({ k: "core", t: "Core 12 minuten" });
  if (pl.includes("opdruk")) it.push({ k: "push", t: "Opdrukschool" });
  it.push({ k: "nosnack", t: "Geen avondsnack" });
  return it;
}
function dayScore(d) {
  const c = S.c[d] || {}; const ks = checkItems(d).map((i) => i.k); let done = ks.filter((k) => c[k]).length, tot = ks.length + 1;
  const steps = d === today() ? stepsToday() : Math.max((S.h[d] && S.h[d].steps) || 0, c.steps || 0);
  if (steps && steps >= ((P() && P().steps) || 8000)) done++;
  return { done, tot, pct: done / tot };
}
function saveCheck(k, v) {
  const d = today(), path = `p/${S.slot}/c/${d}`; const body = Object.assign({}, S.c[d] || {}, { date: d, [k]: v });
  S.c[d] = body; save(path, body); renderLite();
}
function logWorkout(type, min, note) { const id = newId(); const row = { date: today(), type, min, note: note || "via app", at: Date.now() }; S.t.unshift(Object.assign({ id }, row)); save(`p/${S.slot}/t/${id}`, row); }

/* ---------------- shell ---------------- */
const TABS = [
  ["vandaag", "Vandaag", '<path d="M3 12h4l3-7 4 14 3-7h4"/>'],
  ["train", "Training", '<path d="M4 9v6M7 6v12M17 6v12M20 9v6M7 12h10"/>'],
  ["voortgang", "Voortgang", '<path d="M4 19V5M4 19h16M8 15l4-4 3 3 5-6"/>'],
  ["menu", "Menu", '<path d="M7 3v18M5 3v5a2 2 0 0 0 4 0V3M17 3c-2 0-3 3-3 6s1 4 3 4v8"/>'],
  ["coach", "Coach", '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>'],
];
function drawTabbar() {
  const tb = $("#tabbar"); tb.classList.remove("hide");
  tb.innerHTML = TABS.map(([k, l, i]) => `<button type="button" data-t="${k}" ${S.tab === k ? 'aria-current="page"' : ""}><svg viewBox="0 0 24 24">${i}</svg>${l}</button>`).join("");
}
$("#tabbar").onclick = (e) => { const t = e.target.closest("button") && e.target.closest("button").dataset.t; if (!t || t === S.tab) { if (t) window.scrollTo({ top: 0, behavior: "smooth" }); return; } S.tab = t; try { localStorage.setItem("fit-tab", t); } catch (er) {} draw(); window.scrollTo({ top: 0 }); };
function header(title, sub) {
  const p = P(); const ini = ((p && p.name) || "?").slice(0, 1).toUpperCase();
  return `<header class="top pad"><div><div class="date">${esc(sub)}</div><h1>${esc(title)}</h1></div><button class="avatar" id="avatarBtn" aria-label="Profiel en instellingen">${esc(ini)}</button></header>`;
}
function draw() {
  if (!S.ready) return;
  if (!P()) { if (!$("#inf")) intakeView(); return; }
  KEEP.forEach((id) => { const el = document.getElementById(id); if (el) kept[id] = el.value; });
  drawTabbar();
  $("#root").onclick = null;
  const v = { vandaag: viewToday, train: viewTrain, voortgang: viewProgress, menu: viewMenu, coach: viewCoach }[S.tab] || viewToday;
  v();
  const a = $("#avatarBtn"); if (a) a.onclick = profileSheet;
  KEEP.forEach((id) => { const el = document.getElementById(id); if (el && kept[id]) el.value = kept[id]; });
}
function renderLite() { // in-place refresh of small parts without rebuilding the view
  if (S.tab === "vandaag" && $("#tl")) paintToday();
}

/* ---------------- Vandaag ---------------- */
function checksHTML() {
  const c = S.c[today()] || {}; const p = P();
  const rows = checkItems().map((i) => `<div class="check${c[i.k] ? " on" : ""}" role="checkbox" tabindex="0" aria-checked="${!!c[i.k]}" data-k="${i.k}"><span class="tick">${ICON_CHECK}</span><div class="label"><div>${esc(i.t)}</div>${i.s ? `<div class="sub">${esc(i.s)}</div>` : ""}</div></div>`);
  const st = stepsToday(); const hs = S.h[today()] && S.h[today()].steps;
  rows.push(`<div class="check${st && st >= (p.steps || 8000) ? " on" : ""}"><span class="tick">${ICON_CHECK}</span><div class="label"><div>Stappen</div><div class="sub">Doel ${fmt0(p.steps || 8000)}${hs ? ' · <span class="badge">Apple Gezondheid</span>' : ""}</div></div><input class="val num" id="stepsIn" type="number" inputmode="numeric" placeholder="0" value="${esc(st || "")}" aria-label="Stappen vandaag"></div>`);
  const h = S.h[today()];
  if (h && (h.restingHR || h.activeKcal || h.sleepHours || h.avgHR)) rows.push(`<div class="hstrip small mute">${[h.restingHR ? `<span><b class="num">${fmt0(h.restingHR)}</b> rusthartslag</span>` : "", h.sleepHours ? `<span><b class="num">${fmt1(h.sleepHours)}</b> u slaap</span>` : "", h.activeKcal ? `<span><b class="num">${fmt0(h.activeKcal)}</b> actieve kcal</span>` : ""].join("")}<span class="tiny">via Gezondheid ${h.at ? new Date(h.at).toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" }) : ""}</span></div>`);
  return rows.join("");
}
function ringSVG() { return `<svg viewBox="0 0 120 120"><circle class="track" cx="60" cy="60" r="52" stroke-width="12" fill="none"/><circle class="bar" id="ringBar" cx="60" cy="60" r="52" stroke-width="12" fill="none" stroke-dasharray="326.7" stroke-dashoffset="326.7"/></svg>`; }
function paintRing() { const sc = dayScore(today()); const b = $("#ringBar"); if (b) requestAnimationFrame(() => (b.style.strokeDashoffset = String(326.7 * (1 - sc.pct)))); const t = $("#ringTxt"); if (t) t.textContent = `${sc.done}/${sc.tot}`; }
/* ---------------- Vandaag: dagschema, eiwit-meter, trek ---------------- */
// Meal ideas: p = grams protein, k = kcal (estimates per portion). Dutch, everyday, kid-compatible.
// Small fixed set of staples, reused all week: quick mornings (max ±5 min), few products to buy.
/* ================= Weekplan eten: één bron voor Vandaag, Menu, Boodschappen, AH en Coach =================
   Per dag: ontbijt, tussendoor (ochtend), lunch, tussendoor (middag), avondeten.
   Elke maaltijd: wat (uit een kleine vaste catalogus of een Allerhande-recept), wie eet mee, of "niet thuis".
   Boodschappen worden uit het plan berekend, in hele verpakkingen. */
// Products for breakfast/lunch/snacks with typical AH pack sizes (approximate).
const PROD = {
  skyr: { n: "Skyr naturel", u: "g", pack: 1000, ps: "1 kg" }, kwark: { n: "Magere kwark", u: "g", pack: 1000, ps: "1 kg" },
  hut: { n: "Hüttenkäse", u: "g", pack: 200, ps: "200 g" }, ei: { n: "Eieren", u: "st", pack: 10, ps: "10 stuks" },
  brood: { n: "Volkoren brood", u: "snee", pack: 20, ps: "heel", bakker: true }, wrap: { n: "Volkoren wraps", u: "st", pack: 8, ps: "8 stuks" }, sla: { n: "Gemengde sla", u: "zak", pack: 1, ps: "zak" },
  kip: { n: "Kipfilet beleg", u: "plak", pack: 10, ps: "pak" }, kaas: { n: "30+ kaas plakken", u: "plak", pack: 10, ps: "pak" },
  tomaat: { n: "Cherrytomaatjes", u: "g", pack: 250, ps: "250 g" }, komk: { n: "Komkommer", u: "st", pack: 1 },
  banaan: { n: "Bananen", u: "st", pack: 1 }, appel: { n: "Appels", u: "st", pack: 1 },
  tonijn: { n: "Tonijn in water", u: "blik", pack: 1, ps: "blik", stock: true }, haver: { n: "Havermout", u: "g", pack: 500, ps: "500 g", stock: true },
  fruit: { n: "Diepvries rood fruit", u: "g", pack: 750, ps: "750 g", stock: true },
  noten: { n: "Ongezouten noten", u: "g", pack: 200, ps: "200 g", stock: true }, skyrdr: { n: "Skyr drinkyoghurt", u: "st", pack: 1 },
  reep: { n: "Proteïnerepen", u: "st", pack: 4, ps: "4 stuks" },
};
const PANTRY = ["Cacaopoeder ongezoet", "Kaneel", "Pure chocolade 85%", "Popcornmais", "Rijstwafels", "Bruiswater / cola zero", "Zwarte en groene thee", "Zoetjes"];
const STAPLES = Object.values(PROD).map((x) => x.n);
// Catalog: everything here is made from PROD, max ±5 min on weekdays.
const MEALS = {
  ontbijt: [
    { id: "o1", e: "🥣", t: "Skyr-bowl met havermout en rood fruit", p: 33, k: 380, prep: "2 min", how: "Skyr in een kom, havermout erdoor, bevroren fruit erop. Het fruit ontdooit in 2 minuten.", ing: { skyr: 250, haver: 40, fruit: 75 } },
    { id: "o2", e: "🍞", t: "2 volkoren boterhammen met kaas + 2 eieren", p: 32, k: 430, prep: "3 min", how: "Kook op zondag 10 eieren 8 minuten en bewaar ze in de koelkast. 's Ochtends alleen pellen.", ing: { brood: 2, kaas: 2, ei: 2 } },
    { id: "o3", e: "🫙", t: "Overnight oats met skyr en banaan", p: 30, k: 400, prep: "0 min", how: "Avond ervoor: skyr, havermout en een geprakte banaan in een bakje, koelkast in. 's Ochtends meteen eten, ook in de trein.", ing: { skyr: 200, haver: 50, banaan: 1 } },
    { id: "o4", e: "🍳", t: "Omelet met tomaatjes + 1 boterham", p: 27, k: 340, prep: "8 min", how: "3 eieren loskloppen, tomaatjes halveren, alles 4 minuten in de pan. Weekend-ontbijt.", ing: { ei: 3, tomaat: 100, brood: 1 } },
  ],
  snack1: [
    { id: "s1", e: "🍌", t: "Banaan + gekookt ei", p: 7, k: 170, prep: "0 min", go: true, how: "Gepeld ei in een zakje, banaan in je tas. Tussen twee meetings op te eten.", ing: { banaan: 1, ei: 1 } },
    { id: "s7", e: "🥜", t: "Handje noten + appel", p: 6, k: 250, prep: "0 min", go: true, how: "Een handje (25 g) in een bakje of zakje.", ing: { noten: 25, appel: 1 } },
    { id: "s8", e: "🥛", t: "Flesje skyr drinkyoghurt", p: 20, k: 160, prep: "0 min", go: true, how: "Uit de koelkast in je tas; drink je in een minuut.", ing: { skyrdr: 1 } },
    { id: "s3", e: "🍎", t: "Appel + 2 plakjes kaas", p: 10, k: 190, prep: "0 min", go: true, how: "Kaas opgerold in een bakje, appel heel mee.", ing: { appel: 1, kaas: 2 } },
    { id: "s2", e: "🫐", t: "Magere kwark met rood fruit", p: 18, k: 150, prep: "1 min", how: "Thuis: kwark in een kommetje, handje bevroren fruit erdoor, lepel.", ing: { kwark: 200, fruit: 50 } },
  ],
  lunch: [
    { id: "l1", e: "🌯", t: "Kipwraps met hüttenkäse en komkommer", p: 35, k: 450, prep: "4 min", go: true, how: "Wrap besmeren met hüttenkäse, kipfilet en komkommerreepjes erop, oprollen, in folie. Blijft tot de lunch goed.", ing: { wrap: 2, kip: 4, hut: 75, komk: 0.25 } },
    { id: "l2", e: "🥪", t: "3 boterhammen: kipfilet, kaas, hüttenkäse + tomaatjes", p: 34, k: 480, prep: "4 min", go: true, how: "Boterhammen beleggen, tomaatjes los in een bakje mee.", ing: { brood: 3, kip: 2, kaas: 1, hut: 50, tomaat: 100 } },
    { id: "l3", e: "🐟", t: "Tonijnwrap met hüttenkäse, tomaat en komkommer", p: 38, k: 430, prep: "4 min", go: true, how: "Uitgelekte tonijn door de hüttenkäse roeren, op de wrap met tomaat en komkommer, oprollen.", ing: { wrap: 2, tonijn: 1, hut: 50, tomaat: 75, komk: 0.25 } },
    { id: "l5", e: "🥗", t: "Lunchsalade met kip, ei en hüttenkäse", p: 38, k: 360, prep: "5 min", go: true, how: "Sla in een bakje, kipfilet in reepjes, 2 gekookte eieren gehalveerd, tomaatjes en komkommer erbij. Hüttenkäse is je dressing. Kan de avond ervoor.", ing: { sla: 0.5, kip: 3, ei: 2, hut: 75, tomaat: 75, komk: 0.25 } },
    { id: "l6", e: "🥣", t: "Kwarkbowl met rood fruit en noten", p: 30, k: 340, prep: "1 min", go: true, how: "Kwark in een afsluitbaar bakje, bevroren fruit erop (ontdooit onderweg), handje noten in een apart zakje zodat ze knapperig blijven.", ing: { kwark: 250, fruit: 100, noten: 20 } },
    { id: "l7", e: "🍳", t: "Omelet met kaas, tomaat en komkommersalade", p: 28, k: 330, prep: "6 min", how: "3 eieren met een plak kaas in reepjes, 4 minuten in de pan. Komkommer en tomaatjes ernaast. Lekker op een thuiswerkdag.", ing: { ei: 3, kaas: 1, tomaat: 100, komk: 0.25 } },
    { id: "l4", e: "♻️", t: "Restje avondeten van gisteren", p: 30, k: 500, prep: "0 min", go: true, how: "De avond ervoor wordt automatisch een portie extra gekookt. In een bakje mee, op kantoor opwarmen.", ing: {}, leftover: true },
  ],
  snack2: [
    { id: "s6", e: "🥚", t: "2 gekookte eieren + komkommer", p: 13, k: 160, prep: "0 min", go: true, how: "Eieren gepeld, komkommer in reepjes, samen in een bakje.", ing: { ei: 2, komk: 0.25 } },
    { id: "s9", e: "🍫", t: "Proteïnereep", p: 20, k: 200, prep: "0 min", go: true, how: "Ligt in je tas of la voor als het druk is.", ing: { reep: 1 } },
    { id: "s10", e: "🥛", t: "Flesje skyr drinkyoghurt", p: 20, k: 160, prep: "0 min", go: true, how: "Uit de koelkast in je tas.", ing: { skyrdr: 1 } },
    { id: "s4", e: "🍅", t: "Hüttenkäse met cherrytomaatjes", p: 17, k: 140, prep: "1 min", how: "Thuis: hüttenkäse in een kommetje, gehalveerde tomaatjes erdoor, peper en zout. Eten met een lepel, als een frisse salade.", ing: { hut: 150, tomaat: 100 } },
    { id: "s5", e: "🥄", t: "Magere kwark met kaneel", p: 18, k: 140, prep: "1 min", how: "Thuis: kwark met een flinke snuf kaneel en eventueel een zoetje. Smaakt als toetje.", ing: { kwark: 200 } },
  ],
  koffie: [
    { t: "Kop zwarte thee (Engelse melange): cafeïne zonder koffiesmaak", p: 0, k: 2 },
    { t: "Groene thee of jasmijnthee", p: 0, k: 2 },
    { t: "Cola zero met ijs", p: 0, k: 1 },
    { t: "10 minuten naar buiten lopen + groot glas koud water", p: 0, k: 0 },
  ],
  avond: [
    { t: "Thee of bruiswater, niets erbij", p: 0, k: 0 },
    { t: "Magere kwark (150 g) met kaneel", p: 14, k: 100 },
  ],
};
const PLAN_SLOTS = ["ontbijt", "snack1", "lunch", "snack2", "diner"];
const SLOTNAME = { extra: "Iets extra's", koffie: "Energiedip", ontbijt: "Ontbijt", snack1: "Tussendoor", lunch: "Lunch", snack2: "Middagsnack", diner: "Avondeten", avond: "Avond" };
const PLAN_NAME = { ontbijt: "Ontbijt", snack1: "Tussendoor ochtend", lunch: "Lunch", snack2: "Tussendoor middag", diner: "Avondeten" };
const PLAN_ICON = { ontbijt: "☀️", snack1: "🍌", lunch: "🥪", snack2: "🥚", diner: "🍽" };
// Default weekly rhythm (ma..zo): repeats on purpose, few products.
const ROT = { ontbijt: ["o1", "o2", "o1", "o2", "o3", "o4", "o4"], snack1: ["s2", "s2", "s2", "s2", "s2", "s3", "s1"], lunch: ["l1", "l2", "l3", "l1", "l2", "l4", "l3"], snack2: ["s4", "s5", "s4", "s5", "s4", "s5", "s4"] };
// on office days: grab-and-go only (no time between meetings)
const ROT_GO = { snack1: ["s1", "s8", "s7", "s1", "s3", "s1", "s1"], snack2: ["s6", "s9", "s10", "s6", "s9", "s6", "s6"] };
// Who is at the office which day (default: Jeroen home on Tuesday, Florien on Wednesday, weekend home)
const HOME_DEFAULT = { jeroen: ["di"], partner: ["wo"] };
const homeDays = (x) => { const p = S.profiles[x]; return (p && Array.isArray(p.homeDays) ? p.homeDays : HOME_DEFAULT[x] || []).concat(["za", "zo"]); };
const atOffice = (x, k) => !homeDays(x).includes(k);
/* ================= Broodje Dunner (Florien's e-books) =================
   Recipes live privately in Supabase (shared/bd), never in this public file. Rule from e-book 6:
   per day at most two "vettere" meals (ontbijt/lunch/avond), at least one "mager"; max two eggs a day. */
let BDI = {}; const bdCache = {};
// The e-book recipes are copyrighted, so the public site only carries an encrypted file; the key sits in the household's private data.
async function loadBd(kd) {
  try { const buf = new Uint8Array(await (await fetch(`bd.enc?v=${kd.v || 1}`, { cache: "no-cache" })).arrayBuffer());
    const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(kd.k), (c) => c.charCodeAt(0)), "AES-GCM", false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf.slice(0, 12) }, key, buf.slice(12));
    S.bd = JSON.parse(new TextDecoder().decode(plain)); bdIndex(); if (S.ready) soon();
  } catch (e) { console.warn("Broodje Dunner laden mislukt", e); }
}
function bdIndex() { BDI = {}; Object.keys(bdCache).forEach((k) => delete bdCache[k]); if (!S.bd) return; (S.bd.recipes || []).concat(S.bd.snacks || []).forEach((r) => (BDI[r.id] = r)); }
const bdOn = (x) => !!(S.bd && S.bd.recipes && S.bd.recipes.length) && (S.profiles[x] && typeof S.profiles[x].bd === "boolean" ? S.profiles[x].bd : x === "partner");
const anyBd = () => SLOTS.some(bdOn);
const BD_E = { ontbijt: "🥣", lunch: "🥪", diner: "🍽", snack: "🍏" };
const BD_U = { g: "gram", ml: "ml", st: "", tl: "tl", el: "el", plak: "plakjes", teen: "teentje", hand: "handje", snuf: "snufje", ns: "", druppel: "druppels", blad: "blaadjes", spriet: "sprietjes", takje: "takje", zakje: "zakje", vel: "vellen", blik: "blikje" };
const fatLabel = (f) => (f === "vet" ? "vetter" : f === "mager" ? "mager" : "");
function bdIngText(i, f = 1) { const [n, q, u] = i; if (q == null) return `${n}${u === "ns" ? " (naar smaak)" : u === "snuf" ? " (snufje)" : ""}`; const v = q * f; return `${fmtQ(v)}${BD_U[u] ? " " + BD_U[u] : "×"} ${n.charAt(0).toLowerCase() + n.slice(1)}`; }
function bdMeal(r) {
  if (bdCache[r.id]) return bdCache[r.id];
  const snack = r.slot === "snack";
  const m = { id: r.id, e: BD_E[r.slot] || "🍽", t: r.t, p: r.p, k: r.k, prep: snack ? "0 min" : `${r.min} min`, go: snack ? true : !!r.go, how: snack ? r.how || "" : "", ing: {}, bd: r, fat: r.fat, book: r.b };
  return (bdCache[r.id] = m);
}
const mealById = (id) => { if (BDI[id]) return bdMeal(BDI[id]); for (const k of ["ontbijt", "snack1", "lunch", "snack2"]) { const m = MEALS[k].find((x) => x.id === id); if (m) return m; } return null; };
// What someone can choose for a slot: Broodje Dunner first for people who follow it
function bdList(slot) { if (!S.bd) return []; if (slot === "snack1" || slot === "snack2") return (S.bd.snacks || []).concat((S.bd.recipes || []).filter((r) => r.slot === "snack")).map(bdMeal); return (S.bd.recipes || []).filter((r) => r.slot === slot).map(bdMeal); }
function mealOptions(slot, person) {
  const own = MEALS[slot] || []; if (!["ontbijt", "snack1", "lunch", "snack2"].includes(slot)) return own;
  const bd = bdList(slot); const mix = (a) => { const m = a.filter((x) => x.fat === "mager"), v = a.filter((x) => x.fat !== "mager"); const o = []; while (m.length || v.length) { if (m.length) o.push(m.shift()); if (m.length) o.push(m.shift()); if (v.length) o.push(v.shift()); } return o; };
  if (person && bdOn(person)) return mix(bd);
  if (!person && anyBd()) return mix(bd).concat(own);
  return own.concat(bd);
}
// Default plan for someone on Broodje Dunner: lean breakfast, lunch alternates (portable on office days), lean snacks
function bdDefault(key, k, slot, person) {
  const i = WEEK.indexOf(k); const s = seeded(key + person); const office = atOffice(person, k);
  const wp = bdWeekPlan(key, person);
  if (wp) { if (slot === "ontbijt") return i < 4 ? wp.b[0] : wp.b[1];
    if (slot === "lunch") { const l = i % 2 ? wp.l[1] : wp.l[0]; return !office || l.go ? l : wp.l.find((x) => x.go) || l; }
    if (slot === "snack1") return wp.s[0]; if (slot === "snack2") return wp.s[1] || wp.s[0]; }
  const pick = (arr) => (arr.length ? arr[(s + i * 3) % arr.length] : null);
  if (slot === "ontbijt") return pick(bdList("ontbijt").filter((x) => x.fat === "mager" && (!office || x.go || x.bd.min <= 5)));
  if (slot === "lunch") { const all = bdList("lunch").filter((x) => !office || x.go); const want = i % 2 ? "vet" : "mager"; return pick(all.filter((x) => x.fat === want)) || pick(all); }
  const sn = (S.bd.snacks || []).filter((x) => x.fat === "mager").map(bdMeal); return sn.length ? sn[(s + i * 2 + (slot === "snack2" ? 5 : 0)) % sn.length] : null;
}
// Fat balance and eggs for one person on one day
function bdDay(key, k, person) {
  const out = []; let eggs = 0;
  const eggsOf = (r, f) => (r.ing || []).filter((x) => /^(ei|eieren)$/i.test(x[0])).reduce((a, x) => a + (x[1] || 0) * f, 0);
  ["ontbijt", "lunch"].forEach((sl) => { const pm = planMeal(key, k, sl, person); if (pm.off || !pm.who.includes(person) || !pm.item) return; const it = pm.item; out.push([sl, it.fat || null, it.t]); if (it.bd) eggs += eggsOf(it.bd, 1 / (it.bd.n || 1)); });
  const dn = planMeal(key, k, "diner"); const d = !dn.off && dn.recipe; const br = d && BDI[d.recipeId];
  if (d) { out.push(["diner", br ? br.fat : null, d.meal]); if (br) eggs += eggsOf(br, 1 / (br.n || 2)); }
  const vet = out.filter((x) => x[1] === "vet").length, mager = out.filter((x) => x[1] === "mager").length, unknown = out.filter((x) => !x[1]).length;
  return { parts: out, vet, mager, unknown, eggs: Math.round(eggs * 10) / 10, ok: vet <= 2, cheat: k === "zo" };
}
function bdDayLine(key, k, person) {
  const b = bdDay(key, k, person); if (!b.parts.length) return "";
  if (b.cheat) return `🎉 Zondag: cheatmeal-avond mag (Broodje Dunner)`;
  const bits = b.parts.map(([sl, f]) => `${PLAN_NAME[sl].toLowerCase()} ${f ? fatLabel(f) : "?"}`).join(" · ");
  return `${b.ok ? "✓" : "⚠️"} ${bits}${b.ok ? "" : " — max 2 vetter"}${b.eggs > 2 ? ` · ⚠️ ${fmt1(b.eggs)} eieren (max 2)` : ""}`;
}
// Swap lunches so nobody on Broodje Dunner gets three "vettere" meals in a day
function bdFixWeek(key) {
  let n = 0;
  SLOTS.filter(bdOn).forEach((person) => WEEK.forEach((k, i) => {
    const b = bdDay(key, k, person); if (b.ok || b.cheat) return;
    const office = atOffice(person, k); const alt = bdList("lunch").filter((x) => x.fat === "mager" && (!office || x.go)); if (!alt.length) return;
    const it = alt[(seeded(key + person) + i) % alt.length];
    setWeekDays(key, (w) => { const d = (w.days[k] = w.days[k] || {}); d.meals = d.meals || {}; d.meals["lunch@" + person] = { id: it.id }; }); n++;
  }));
  return n;
}
function bdRecipe(r) {
  return { id: r.id, title: r.t, description: `Broodje Dunner e-book ${r.b} · ${fatLabel(r.fat)}`, cookTime: r.min, servings: r.n, servingsType: "personen", image: null, url: null,
    ingredients: (r.ing || []).map(([n, q, u]) => ({ quantity: q, unit: q == null ? null : BD_U[u] || null, name: n })), steps: r.steps || [], tips: r.tip ? [r.tip] : [], bd: r };
}
const bdIdea = (r) => ({ id: r.id, title: r.t, image: null, url: null, nutrition: { kcal: r.k, protein: r.p }, bd: true, fat: r.fat });
function bdHowHTML(r, f) {
  f = f == null ? 1 / (r.n || 1) : f;
  return `<div class="bdhow"><span class="badge ${r.fat}">${fatLabel(r.fat)}</span>${r.min ? `<span class="badge">${r.min} min</span>` : ""}<span class="tiny mute"> Broodje Dunner ${r.b ? "e-book " + r.b : ""}</span>
    ${r.ing && r.ing.length ? `<ul class="bding">${r.ing.map((i) => `<li>${esc(bdIngText(i, f))}</li>`).join("")}</ul>` : ""}
    ${r.steps && r.steps.length ? `<ol class="steps rsteps">${r.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : r.how ? `<p class="small">${esc(r.how)}</p>` : ""}${r.tip ? `<p class="tiny mute" style="margin-top:6px">💡 ${esc(r.tip)}</p>` : ""}</div>`;
}
const seeded = (str) => { let h = 0; for (const c of str) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const mondayOf = (d) => { const x = new Date(d + "T12:00:00"); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return ymd(x); };
const dayKeyOf = (d) => WEEK[(new Date(d + "T12:00:00").getDay() + 6) % 7];
const dateOf = (key, k) => { const x = new Date(key + "T12:00:00"); x.setDate(x.getDate() + WEEK.indexOf(k)); return ymd(x); };
// The plan for one meal (stored choice, or the default rhythm)
function planMeal(key, k, slot, person) {
  const day = daysOf(key)[k] || {};
  if (person && slot !== "diner") { const base = planMeal(key, k, slot); const ov = day.meals && day.meals[slot + "@" + person]; if (ov && ov.id && mealById(ov.id)) return Object.assign({}, base, { id: ov.id, item: mealById(ov.id), custom: true });
    const st0 = (day.meals && day.meals[slot]) || {}; if (bdOn(person) && !st0.id) { const it = bdDefault(key, k, slot, person); if (it) return Object.assign({}, base, { id: it.id, item: it, custom: false, bdAuto: true }); }
    return base; }
  if (slot === "diner") return { off: !!day.dinnerOff, recipe: day.meal ? day : null, who: SLOTS };
  const st = (day.meals && day.meals[slot]) || {}; const who = st.who || SLOTS;
  const office = who.some((x) => atOffice(x, k)); const rot = office && ROT_GO[slot] ? ROT_GO[slot] : ROT[slot];
  const id = st.id || rot[WEEK.indexOf(k)];
  return { id, item: mealById(id), who, off: !!st.off, custom: !!st.id, office, where: who.map((x) => [x, atOffice(x, k) ? "kantoor" : "thuis"]) };
}
function setMeal(key, k, slot, patch) {
  setWeekDays(key, (w) => { const d = (w.days[k] = w.days[k] || {});
    if (slot === "diner") { if ("off" in patch) d.dinnerOff = !!patch.off; return; }
    d.meals = d.meals || {}; d.meals[slot] = Object.assign({}, d.meals[slot] || {}, patch);
    if (patch.id) SLOTS.forEach((x) => delete d.meals[slot + "@" + x]); });
}
// what the current user eats at a slot today (for Vandaag)
function myPlan(slot, d = today()) {
  if (!PLAN_SLOTS.includes(slot)) { const a = MEALS[slot]; if (!a || !a.length) return {}; return { item: a[seeded(d + slot) % a.length] }; }
  const pm = planMeal(mondayOf(d), dayKeyOf(d), slot, slot === "diner" ? undefined : S.slot);
  if (slot === "diner") return pm;
  return Object.assign({}, pm, { mine: !pm.off && pm.who.includes(S.slot) });
}
// Shopping from the plan: whole packs, leftovers add a portion to the previous dinner.
const KIDS_N = 1; // two toddlers at breakfast/lunch ≈ one adult portion
const kidsOn = (key) => !!((S.menu && S.menu.weeks && S.menu.weeks[key]) || {}).kids;
function planShopping(key) {
  const kids = kidsOn(key);
  const need = {}; const extra = {}; const srcs = {}; const add = (p, q) => (need[p] = (need[p] || 0) + q); const bdNeed = new Map();
  const bdAdd = (r, person, day) => { const f = 1 / (r.n || 1); (r.ing || []).forEach(([n, q, u]) => { if (/^(peper|zout|peper (en|&) zout|water)$/i.test(n)) return; const kk = n.toLowerCase() + "|" + u; const x = bdNeed.get(kk) || { name: n, q: 0, unit: q == null ? "" : BD_U[u] || "", src: new Set(), days: new Set(), loose: q == null }; if (q != null) x.q += q * f; if (day) x.days.add(day); x.src.add(`${nameOf(person).slice(0, 1)}: ${shortTitle(r.t)}`); bdNeed.set(kk, x); }); };
  WEEK.forEach((k, i) => { ["ontbijt", "snack1", "lunch", "snack2"].forEach((slot) => { const pm = planMeal(key, k, slot); if (pm.off) return;
    pm.who.forEach((person) => { const it = planMeal(key, k, slot, person).item; if (!it) return; if (it.bd) { bdAdd(it.bd, person, k); return; } Object.entries(it.ing).forEach(([p, q]) => { add(p, q); (srcs[p] = srcs[p] || new Set()).add(`${nameOf(person).slice(0, 1)}: ${shortTitle(it.t)}`); });
      if (it.leftover && i > 0) extra[WEEK[i - 1]] = (extra[WEEK[i - 1]] || 0) + 1; });
    if (kids && (slot === "ontbijt" || slot === "lunch")) { const it = pm.item; if (it && !it.bd && it.ing) Object.entries(it.ing).forEach(([p, q]) => { add(p, q * KIDS_N); (srcs[p] = srcs[p] || new Set()).add(`kids: ${shortTitle(it.t)}`); }); } }); });
  const basics = Object.entries(need).map(([p, q]) => { const pr = PROD[p]; const packs = Math.max(1, Math.ceil(q / pr.pack - 0.05));
    return { p, need: q, bakker: !!pr.bakker, t: pr.pack > 1 ? `${pr.n} ${pr.ps}${packs > 1 ? ` × ${packs}` : ""}` : `${pr.n} × ${Math.ceil(q)}`, q: pr.n, stock: !!pr.stock, src: srcs[p] ? [...srcs[p]].slice(0, 3).join(", ") + (srcs[p].size > 3 ? ` +${srcs[p].size - 3}` : "") : "" }; });
  const bd = [...bdNeed.values()].map((x) => ({ name: x.name, q: x.loose ? null : Math.round(x.q * 10) / 10, unit: x.unit, src: [...x.src].slice(0, 3).join(", ") + (x.src.size > 3 ? ` +${x.src.size - 3}` : ""), days: [...x.days] }));
  return { basics, extra, bd };
}
function mealCounts(key) { let home = 0, off = 0; WEEK.forEach((k) => PLAN_SLOTS.forEach((s) => { const pm = planMeal(key, k, s); if (s === "diner" && !pm.recipe && !pm.off) return; pm.off ? off++ : home++; })); return { home, off }; }
function foodOf(d) { return ((S.c[d] || {}).food || []); }
function totals(d) { return foodOf(d).reduce((a, f) => ({ p: a.p + (f.p || 0), k: a.k + (f.k || 0) }), { p: 0, k: 0 }); }
function saveFood(list) {
  const d = today(), path = `p/${S.slot}/c/${d}`; const p = P(); const t = list.reduce((a, f) => ({ p: a.p + (f.p || 0), k: a.k + (f.k || 0) }), { p: 0, k: 0 });
  const body = Object.assign({}, S.c[d] || {}, { date: d, food: list }); if (p.protein && t.p >= p.protein) body.prot = true;
  S.c[d] = body; save(path, body); renderLite();
}
const hm = (s) => { const [a, b] = s.split(":").map(Number); return a * 60 + b; };
const nowMin = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); };
function dayPlan(d = today()) {
  const p = P(); const dt = new Date(d + "T12:00:00"); const wd = WD[dt.getDay()]; const we = wd === "za" || wd === "zo";
  const plan = ((p.plan && p.plan[wd]) || "").trim(); const pl = plan.toLowerCase(); const six = p.goal === "sixpack";
  const meal = daysOf(weekKey(0))[wd]; const it = [];
  const wake = we ? "08:00" : "07:00";
  it.push({ t: wake, k: "weigh", title: "Wegen", sub: "Na het plassen, vóór het ontbijt" });
  if (six) it.push({ t: we ? "08:05" : "07:05", k: "plankAM", title: `Plank ${plankSecs()} sec`, sub: "Even wakker worden, 2 minuten", start: "plank" });
  it.push({ t: we ? "08:30" : "07:30", slot: "ontbijt" });
  it.push({ t: "10:30", slot: "snack1" });
  it.push({ t: "12:30", slot: "lunch" });
  const sport = plan && !/^(rust|-|niets)$/i.test(plan) && !/^(core|opdruk|core \+ opdruk)/i.test(pl);
  if (sport) { const m = plan.match(/(\d{1,2})[:.](\d{2})/); it.push({ t: m ? `${m[1].padStart(2, "0")}:${m[2]}` : we ? "10:00" : "20:00", k: "move", title: plan, sub: "Training van vandaag" }); }
  else it.push({ t: "13:00", k: "move", title: "15 minuten wandelen", sub: wd === "di" ? "Met de kinderen naar buiten telt ook" : "Na de lunch, trap in plaats van lift" });
  it.push({ t: "13:30", slot: "koffie", note: "Laatste cafeïne van de dag" });
  it.push({ t: "15:30", slot: "snack2" });
  it.push({ t: "17:45", slot: "diner", meal });
  if (pl.includes("core")) it.push({ t: "19:30", k: "core", title: "Core 12 minuten", sub: "Als de kinderen slapen", start: "core" });
  if (pl.includes("opdruk")) it.push({ t: "19:45", k: "push", title: "Opdrukschool", sub: "Ellebogen op 45°", start: "push" });
  if (six) it.push({ t: "21:00", k: "plankPM", title: `Plank ${plankSecs()} sec`, sub: "Laatste van de dag", start: "plank" });
  it.push({ t: "21:30", slot: "avond" });
  it.push({ t: "22:00", close: true, title: "Dag afsluiten", sub: "Binnen je calorieën? Geen avondsnack?" });
  return it.sort((a, b) => hm(a.t) - hm(b.t));
}
function itemDone(x, d = today()) {
  const c = S.c[d] || {};
  if (x.slot) { if (foodOf(d).some((f) => f.slot === x.slot)) return true; if (PLAN_SLOTS.includes(x.slot)) { const pm = myPlan(x.slot, d); if (pm.off || pm.mine === false) return "skip"; } return false; }
  if (x.close) return c.kcal !== undefined && c.nosnack !== undefined;
  if (x.k === "move") return !!c.move || S.t.some((t) => t.date === d);
  return !!c[x.k];
}
function itemText(x) {
  const d = today();
  if (x.slot) { const got = foodOf(d).filter((f) => f.slot === x.slot); if (got.length) return { title: SLOTNAME[x.slot], sub: got.map((f) => f.t).join(" + ") + ` · ${fmt0(got.reduce((a, f) => a + (f.p || 0), 0))} g eiwit` };
    const pm = myPlan(x.slot, d);
    if (x.slot === "diner" && bdOn(S.slot) && dayKeyOf(d) === "zo" && !pm.off) return { title: "Avondeten · cheatmeal 🎉", sub: `${pm.recipe ? pm.recipe.meal + ". " : ""}Zondag mag het (Broodje Dunner), met 2 à 3 glazen wijn.` };
    if (x.slot === "diner") return { title: "Avondeten", sub: pm.off ? "Niet thuis gepland" : pm.recipe ? `${pm.recipe.meal}${pm.recipe.protein ? ` · ±${fmt0(pm.recipe.protein)} g eiwit` : ""}` : "Nog niets gekozen. Tik om te kiezen." };
    if (x.slot === "koffie") return { title: "Energiedip?", sub: `${pm.item.t}. ${x.note}` };
    if (x.slot === "avond") return { title: "Avond", sub: pm.item.t };
    if (pm.off || pm.mine === false) return { title: SLOTNAME[x.slot], sub: "Niet thuis gepland · tik om te loggen wat je at" };
    return { title: SLOTNAME[x.slot], sub: `${pm.item.t}${pm.item.fat ? " (" + fatLabel(pm.item.fat) + ")" : ""} · ${pm.item.p} g eiwit${pm.item.prep === "0 min" ? "" : " · " + pm.item.prep}` }; }
  return { title: x.title, sub: x.sub };
}
function nextIdx(items) { const n = nowMin(); let i = items.findIndex((x) => !itemDone(x) && hm(x.t) + 90 >= n); return i; }
function meterHTML() {
  const p = P(), t = totals(today()); const pp = Math.min(100, Math.round((t.p / (p.protein || 1)) * 100)), kp = Math.min(100, Math.round((t.k / (p.kcal || 1)) * 100));
  const left = Math.max(0, (p.protein || 0) - t.p);
  return `<div class="meter"><div class="mrow"><span>Eiwit</span><b class="num">${fmt0(t.p)} <small>/ ${fmt0(p.protein)} g</small></b></div><div class="bar"><i style="width:${pp}%"></i></div></div>
  <div class="meter"><div class="mrow"><span>Calorieën</span><b class="num">${fmt0(t.k)} <small>/ ${fmt0(p.kcal)} kcal</small></b></div><div class="bar k${t.k > p.kcal ? " over" : ""}"><i style="width:${kp}%"></i></div></div>
  <p class="tiny mute" style="margin-top:8px">${t.p >= (p.protein || 0) ? "✓ Eiwitdoel gehaald." : t.p ? `Nog ${fmt0(left)} g eiwit. ${left > 40 ? "Neem eiwit bij elke maaltijd die nog komt." : "Een kwark of shake maakt het af."}` : "Tik op een maaltijd in je dagschema om hem te loggen. Zo zie je of je je eiwit haalt."}</p>
  <div class="chips" style="margin-top:6px"><button type="button" data-add="10">+10 g eiwit</button><button type="button" data-add="25">+ shake 25 g</button><button type="button" data-add="photo">📷 Foto</button><button type="button" data-add="custom">Iets anders…</button></div>`;
}
function openMeals(items) { const n = nowMin(); return items.filter((x) => x.slot && PLAN_SLOTS.includes(x.slot) && hm(x.t) + 60 < n && itemDone(x) === false && (() => { const pm = myPlan(x.slot); return x.slot === "diner" ? pm.recipe && !pm.off : pm.item; })()); }
function catchUp() { const items = dayPlan(); const open = openMeals(items); if (!open.length) return; const add = open.map((x) => { const pm = myPlan(x.slot); const it = x.slot === "diner" ? { t: pm.recipe.meal, p: Math.round(pm.recipe.protein || 30), k: Math.round(pm.recipe.kcal || 600) } : pm.item; return { slot: x.slot, t: it.t, p: it.p, k: it.k, at: Date.now() }; });
  saveFood(foodOf(today()).concat(add)); undoToast(`${add.length} maaltijden gelogd volgens plan`, () => saveFood(foodOf(today()).filter((f) => !add.includes(f)))); }
function nowHTML(items) {
  const om = openMeals(items);
  if (om.length >= 2) return `<div class="nowcard"><span class="tiny">Open gebleven</span><div class="row" style="justify-content:space-between;gap:12px;align-items:center"><div style="min-width:0"><h3>${om.length} maaltijden nog niet gelogd</h3><p class="small">${esc(om.map((x) => SLOTNAME[x.slot].toLowerCase()).join(", "))}. Ging het volgens plan?</p></div><button class="btn sm lime" id="catchUp">Ja, log alles</button></div></div>`;
  if (new Date().getHours() < 10) { const c = S.c[today()] || {}; const w = S.w.find((x) => x.date === today()); const bf = foodOf(today()).some((f) => f.slot === "ontbijt"); const pm = myPlan("ontbijt"); const six = P().goal === "sixpack";
    if (!(w && (!six || c.plankAM) && bf)) return `<div class="nowcard"><span class="tiny">Goedemorgen · 3 dingen</span><div class="morning">
      <button data-morning="weigh" class="${w ? "ok" : ""}"><b>${w ? fmt1(w.kg) + " kg" : "Wegen"}</b><small>${w ? "✓ gewogen" : "nuchter"}</small></button>
      ${six ? `<button ${c.plankAM ? 'class="ok"' : 'data-start="plank"'}><b>Plank</b><small>${c.plankAM ? "✓ gedaan" : plankSecs() + " sec"}</small></button>` : ""}
      <button data-morning="bf" class="${bf ? "ok" : ""}"><b>Ontbijt</b><small>${bf ? "✓ gelogd" : pm.item && !pm.off ? pm.item.p + " g eiwit" : "loggen"}</small></button></div></div>`; }
  const i = nextIdx(items); if (i < 0) return `<div class="nowcard"><span class="tiny">Klaar voor vandaag</span><h3>Alles gedaan of voorbij. Lekker slapen.</h3></div>`;
  const x = items[i], tx = itemText(x); const late = hm(x.t) < nowMin();
  const btn = x.start ? `<button class="btn sm lime" data-start="${x.start}">Start</button>` : x.slot ? `<button class="btn sm lime" data-tl="${i}">${x.slot === "diner" && x.meal && x.meal.recipeId && !x.meal.dinnerOff ? "Recept" : "Log"}</button>` : `<button class="btn sm lime" data-tl="${i}">${x.close ? "Afsluiten" : "Gedaan"}</button>`;
  return `<div class="nowcard"><span class="tiny">${late ? "Nu" : "Straks om " + x.t}</span><div class="row" style="justify-content:space-between;gap:12px;align-items:center"><div style="min-width:0"><h3>${esc(tx.title)}</h3><p class="small">${esc(tx.sub)}</p></div>${btn}</div></div>`;
}
let showDone = false;
function tlHTML(items) {
  const ni = nextIdx(items); const n = nowMin();
  const hidden = items.map((x, i) => !showDone && itemDone(x) && (i < ni || ni < 0 || hm(x.t) < n)).map(Boolean); const nh = hidden.filter(Boolean).length;
  const bdt = bdOn(S.slot) ? bdDayLine(mondayOf(today()), dayKeyOf(today()), S.slot) : "";
  return (bdt ? `<div class="bdline today${bdt.startsWith("⚠") ? " warn" : ""}"><b>📗</b><span>${esc(bdt)}</span></div>` : "") + (nh ? `<button class="tlmore" id="tlMore">✓ ${nh} ${nh === 1 ? "ding" : "dingen"} gedaan of overgeslagen · ${showDone ? "verbergen" : "toon"}</button>` : "") + items.map((x, i) => { if (hidden[i]) return ""; const tx = itemText(x), done = itemDone(x);
    return `<button class="tlrow${done === "skip" ? " skip" : done ? " done" : ""}${i === ni ? " now" : ""}" data-tl="${i}"><span class="tl-t num">${x.t}</span><span class="tl-dot">${done === true ? ICON_CHECK : done === "skip" ? "–" : ""}</span><span class="tl-b"><b>${esc(tx.title)}</b><small>${esc(tx.sub)}</small></span>${x.start && !done ? `<span class="tl-go" data-start="${x.start}">Start</span>` : ""}</button>`; }).join("");
}
function paintToday() {
  const items = dayPlan(); const a = $("#nowBox"), b = $("#tl"), m = $("#meter");
  if (a) a.innerHTML = nowHTML(items); if (b) b.innerHTML = tlHTML(items); if (m) m.innerHTML = meterHTML(); paintRing();
  const hp = $("#heroProt"); if (hp) hp.textContent = fmt0(totals(today()).p);
}
function onTimeline(i) {
  const items = dayPlan(), x = items[i]; if (!x) return;
  if (x.slot === "diner" && !itemDone(x)) { const pm = myPlan("diner"); if (!pm.off && !pm.recipe) { recipeSearchSheet(WD[new Date().getDay()], "", weekKey(0)); return; } }
  if (x.slot) { mealSheet(x); return; }
  if (x.close) { closeDaySheet(); return; }
  if (x.k === "weigh") { weighSheet(); return; }
  if (x.k === "move" && x.title && !itemDone(x)) { workoutSheet(x.title.replace(/\s*\d{1,2}[:.]\d{2}/, "")); return; }
  const was = !!(S.c[today()] || {})[x.k]; if (navigator.vibrate) navigator.vibrate(8); saveCheck(x.k, !was);
  undoToast(was ? "Teruggezet" : `${x.title} ✓`, () => saveCheck(x.k, was));
}
function mealSheet(x) {
  const d = today(); const pm = myPlan(x.slot, d); const isPlan = PLAN_SLOTS.includes(x.slot);
  const planned = x.slot === "diner" ? (pm.recipe && !pm.off ? { t: pm.recipe.meal, p: Math.round(pm.recipe.protein || 30), k: Math.round(pm.recipe.kcal || 600) } : null) : isPlan && pm.item && !pm.off && pm.mine !== false ? pm.item : null;
  const others = mealOptions(x.slot, S.slot).filter((o) => !planned || o.t !== planned.t).slice(0, 14);
  const got = x.slot === "extra" ? [] : foodOf(d).filter((f) => f.slot === x.slot);
  openSheet(`<h2>${esc(SLOTNAME[x.slot])}</h2>
    ${got.length ? `<div class="card flat small" style="margin-top:10px">✓ Gelogd: ${got.map((f) => esc(f.t)).join(" + ")} <button class="link small" id="mUndo">Weghalen</button></div>` : ""}
    ${planned ? `<div class="planned"><small>Gepland</small><b>${esc(planned.t)}</b><span class="tiny mute">${planned.p} g eiwit · ${planned.k} kcal</span>${planned.bd ? bdHowHTML(planned.bd) : planned.how ? `<p class="small" style="margin-top:6px">${esc(planned.how)}</p>` : ""}<button class="btn block" id="mAte" style="margin-top:10px">${got.length ? "Vervang door gepland" : "Gegeten zoals gepland"}</button>${x.slot === "diner" && pm.recipe && pm.recipe.recipeId ? `<button class="btn ghost block" id="mRecipe" style="margin-top:8px">Bekijk recept</button>` : ""}</div>` : isPlan ? `<p class="small mute" style="margin-top:8px">${pm.off || pm.mine === false ? "Niet thuis gepland. Wat at je?" : "Niets gepland."}</p>` : ""}
    ${others.length ? `<div class="section-title" style="margin-top:14px"><h3>${planned ? "Toch iets anders" : x.slot === "avond" || x.slot === "koffie" ? "Wat neem je?" : "Wat at je?"}</h3></div><div class="stack" style="gap:8px" id="mOpts">${others.map((o, n) => `<button class="mopt" data-o="${n}"><span><b>${esc(o.t)}</b>${o.fat ? `<small>${fatLabel(o.fat)}</small>` : ""}</span><span class="num">${o.p} g · ${o.k} kcal</span></button>`).join("")}</div>` : ""}
    <button class="btn ghost block" id="mPhoto" style="margin-top:14px">📷 Iets anders gegeten? Maak een foto</button>
    <details style="margin-top:10px"${!planned && !others.length ? " open" : ""}><summary class="link">Zelf invullen</summary>
    <form id="mF" class="stack" style="gap:6px;margin-top:8px"><input id="mT" placeholder="Wat at je?" required><div class="grid2"><input id="mP" type="number" inputmode="numeric" placeholder="Eiwit (g)"><input id="mK" type="number" inputmode="numeric" placeholder="kcal"></div><button class="btn block">Loggen</button></form></details>
    ${isPlan ? `<button class="link small" id="mPlan" style="margin-top:14px">Plan voor vandaag aanpassen</button>` : ""}`, (el) => {
    const add = (f) => { saveFood(foodOf(today()).filter((y) => y.slot !== x.slot || x.slot === "avond" || x.slot === "extra").concat([Object.assign({ slot: x.slot, at: Date.now() }, f)])); closeSheet(); toast(`${SLOTNAME[x.slot]} gelogd · ${f.p || 0} g eiwit`); };
    const ate = $("#mAte", el); if (ate) ate.onclick = () => add({ t: planned.t, p: planned.p, k: planned.k });
    const mo = $("#mOpts", el); if (mo) mo.onclick = (e) => { const b = e.target.closest("[data-o]"); if (!b) return; const o = others[+b.dataset.o]; add({ t: o.t, p: o.p, k: o.k }); };
    const rb = $("#mRecipe", el); if (rb) rb.onclick = () => recipeSheet(dayKeyOf(d), pm.recipe.recipeId, mondayOf(d));
    const u = $("#mUndo", el); if (u) u.onclick = () => { saveFood(foodOf(today()).filter((y) => y.slot !== x.slot)); closeSheet(); };
    $("#mPhoto", el).onclick = () => { closeSheet(); photoFlow(x.slot); };
    const mp = $("#mPlan", el); if (mp) mp.onclick = () => slotSheet(mondayOf(d), dayKeyOf(d), x.slot);
    $("#mF", el).onsubmit = (e) => { e.preventDefault(); add({ t: $("#mT", el).value.trim(), p: num($("#mP", el).value) || 0, k: num($("#mK", el).value) || 0 }); };
  });
}
// Photo logging: shrink the photo in the browser, let the coach function estimate kcal/protein, then confirm before logging.
function shortTitle(t) { const s0 = String(t || "").replace(/\s*\(.*?\)/g, "").trim(); if (s0.length <= 30) return s0; const w = s0.split(/\s+/); let o = ""; for (const x of w) { if ((o + " " + x).trim().length > 27) break; o = (o + " " + x).trim(); } return (o || s0.slice(0, 27)) + "…"; }
function forText(list) { const m = new Map(); list.forEach(([sk, a]) => { if (!m.has(sk)) m.set(sk, a); });
  const DAYS = /^(ma|di|wo|do|vr|za|zo) (.+)$/; const grp = new Map(); // same recipe on several days -> "ma, di: Recept (300 g per keer)"
  [...m].forEach(([sk, a]) => { const d = String(sk).match(DAYS); const key = d ? d[2] + "|" + (a || "") : sk + "|" + (a || ""); const x = grp.get(key) || { days: [], t: d ? d[2] : sk, a }; if (d) x.days.push(d[1]); grp.set(key, x); });
  const parts = [...grp.values()].map((x) => `${x.days.length ? x.days.join(", ") + " " : ""}${x.t}${x.a ? ` (${x.a}${x.days.length > 1 ? " per keer" : ""})` : ""}`);
  return parts.length ? "voor " + parts.join(", ") : ""; }
function photoSlot() { const h = new Date().getHours(); const f = foodOf(today()); const has = (s) => f.some((y) => y.slot === s); return h < 10 && !has("ontbijt") ? "ontbijt" : h >= 11 && h < 14 && !has("lunch") ? "lunch" : h >= 17 && h < 20 && !has("diner") ? "diner" : "extra"; }
function pickPhoto() { return new Promise((res) => { const i = document.createElement("input"); i.type = "file"; i.accept = "image/*"; i.style.display = "none"; document.body.appendChild(i); i.onchange = () => { res(i.files && i.files[0]); i.remove(); }; i.click(); }); }
async function shrinkPhoto(file, max = 1024) {
  const url = URL.createObjectURL(file);
  try { const img = await new Promise((ok, bad) => { const im = new Image(); im.onload = () => ok(im); im.onerror = bad; im.src = url; });
    const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)); const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); return c.toDataURL("image/jpeg", 0.72); } finally { URL.revokeObjectURL(url); }
}
async function photoFlow(slot) {
  const file = await pickPhoto(); if (!file) return;
  let img; try { img = await shrinkPhoto(file); } catch (e) { toast("Deze foto kon ik niet openen. Probeer een andere."); return; }
  const SL = SLOTNAME[slot] || "Eten";
  const ask = () => openSheet(`<h2>📷 ${esc(SL)}</h2><img class="phprev" src="${img}" alt="Jouw foto">
    <label class="f">Wat zit erin? <span class="mute">(optioneel, maakt het nauwkeuriger)</span></label><input id="phH" placeholder="Bijv. 2 sneetjes, volle yoghurt, saus apart">
    <button class="btn block" id="phGo" style="margin-top:12px">Schat calorieën en eiwit</button>
    <p class="tiny mute" style="margin-top:8px">De foto gaat alleen voor deze inschatting naar het AI-model (Groq) en wordt niet bewaard.</p>`, (el) => { $("#phGo", el).onclick = () => run($("#phH", el).value.trim()); });
  const run = async (hint) => {
    openSheet(`<h2>📷 ${esc(SL)}</h2><img class="phprev" src="${img}" alt=""><div class="skeleton" style="height:120px;margin-top:12px"></div><p class="small mute" style="margin-top:8px">Even kijken wat er op je bord ligt…</p>`);
    let d; try { const r = await sb.functions.invoke("coach", { body: { action: "photo", image: img, hint } }); if (r.error) { let c = {}; try { c = await r.error.context.json(); } catch (e) {} throw new Error(c.error || "fail"); } d = r.data; }
    catch (e) { openSheet(`<h2>Dat lukte niet</h2><p class="small mute">${e.message === "rate_limited" ? "Even te veel verzoeken. Probeer het over een minuut opnieuw." : "De inschatting lukte nu niet. Vul het zelf in of probeer opnieuw."}</p><div class="grid2" style="margin-top:12px"><button class="btn ghost" id="phM">Zelf invullen</button><button class="btn" id="phR">Opnieuw</button></div>`, (el) => { $("#phR", el).onclick = () => run(hint); $("#phM", el).onclick = () => mealSheet({ slot }); }); return; }
    if (!d.items.length && !d.kcal) { openSheet(`<h2>Geen eten herkend</h2><p class="small mute">Probeer een foto van bovenaf, met het hele bord in beeld.</p><button class="btn block" id="phA" style="margin-top:12px">Andere foto</button>`, (el) => { $("#phA", el).onclick = () => { closeSheet(); photoFlow(slot); }; }); return; }
    openSheet(`<h2>📷 ${esc(SL)}</h2><img class="phprev sm" src="${img}" alt="">
      <label class="f">Gerecht</label><input id="phT" value="${esc(d.gerecht || "Maaltijd")}">
      <div class="grid2" style="margin-top:8px"><label class="phn"><span>kcal</span><input id="phK" type="number" inputmode="numeric" value="${d.kcal}"></label><label class="phn"><span>Eiwit (g)</span><input id="phP" type="number" inputmode="numeric" value="${d.p}"></label></div>
      ${d.items.length ? `<div class="phitems">${d.items.map((x) => `<div><span>${esc(x.t)}${x.gram ? ` <em>±${x.gram} g</em>` : ""}</span><span class="num">${x.kcal} kcal · ${x.p} g</span></div>`).join("")}</div>` : ""}
      <p class="tiny mute" style="margin-top:6px">Inschatting, ${d.zeker === "hoog" ? "vrij zeker" : d.zeker === "laag" ? "onzeker: pas gerust aan" : "redelijk zeker"}. Portiegroottes zijn op een foto lastig; pas de getallen aan als je het beter weet.</p>
      ${d.tip ? `<div class="card flat small" style="margin-top:10px">💡 ${esc(d.tip)}</div>` : ""}
      <button class="btn block" id="phLog" style="margin-top:12px">Loggen als ${esc(SL.toLowerCase())}</button><button class="link small" id="phAgain" style="margin-top:10px">Opnieuw met extra info</button>`, (el) => {
      $("#phAgain", el).onclick = ask;
      $("#phLog", el).onclick = () => { const f = { slot, at: Date.now(), t: $("#phT", el).value.trim() || "Maaltijd (foto)", p: num($("#phP", el).value) || 0, k: num($("#phK", el).value) || 0, photo: true };
        saveFood(foodOf(today()).filter((y) => y.slot !== slot || slot === "avond" || slot === "extra").concat([f])); closeSheet(); toast(`${SL} gelogd · ${f.p} g eiwit · ${f.k} kcal`); }; });
  };
  ask();
}
function closeDaySheet() {
  const c = S.c[today()] || {}; const t = totals(today()), p = P();
  openSheet(`<h2>Dag afsluiten</h2><p class="small mute">${t.k ? `Gelogd: ${fmt0(t.k)} van ${fmt0(p.kcal)} kcal, ${fmt0(t.p)} g eiwit.` : "Eerlijk antwoorden helpt de coach het meest."}</p>
    <label class="f">Binnen je calorieën gebleven?</label><div class="seg" id="cK"><button type="button" data-v="1" class="${c.kcal === true ? "on" : ""}">Ja</button><button type="button" data-v="0" class="${c.kcal === false ? "on" : ""}">Nee</button></div>
    <label class="f">Geen avondsnack gehad?</label><div class="seg" id="cS"><button type="button" data-v="1" class="${c.nosnack === true ? "on" : ""}">Klopt</button><button type="button" data-v="0" class="${c.nosnack === false ? "on" : ""}">Toch gesnackt</button></div>
    <p style="margin-top:16px"><button class="btn block" id="cDone">Klaar</button></p>`, (el) => {
    let k = c.kcal, s = c.nosnack;
    const seg = (id, set) => { $(id, el).onclick = (e) => { const b = e.target.closest("[data-v]"); if (!b) return; set(b.dataset.v === "1"); $(id, el).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); }; };
    seg("#cK", (v) => (k = v)); seg("#cS", (v) => (s = v));
    if (k === undefined && t.k) { k = t.k <= p.kcal; $("#cK", el).querySelectorAll("button").forEach((x) => x.classList.toggle("on", (x.dataset.v === "1") === k)); }
    $("#cDone", el).onclick = () => { if (k === undefined || s === undefined) { toast("Beantwoord beide vragen even"); return; } const d = today(); const body = Object.assign({}, S.c[d] || {}, { date: d, kcal: !!k, nosnack: !!s }); S.c[d] = body; save(`p/${S.slot}/c/${d}`, body); closeSheet(); toast(k && s ? "Sterke dag. Tot morgen." : "Genoteerd. Morgen weer een kans."); renderLite(); };
  });
}
// Craving help: different every time, based on time of day, what is left today and the person's own patterns
const SWAPS = [
  { t: "Magere kwark met cacao en kaneel", k: 150, p: 18, when: "any" },
  { t: "Popcorn uit de pan (30 g mais, beetje zout)", k: 150, p: 4, when: "eve" },
  { t: "Wrap-pizza: volkoren wrap, tomaatjes, 30+ kaas en kipfilet, 6 min in de oven", k: 380, p: 30, when: "eve", tag: "pizza" },
  { t: "Warme tonijnwrap met kaas uit de koekenpan", k: 400, p: 35, when: "eve", tag: "pizza" },
  { t: "Twee blokjes pure chocolade (85%) bij thee", k: 60, p: 1, when: "any" },
  { t: "Bevroren rood fruit met een schep skyr", k: 120, p: 10, when: "any" },
  { t: "Cola zero of bruiswater met ijs", k: 2, p: 0, when: "any", tag: "cola" },
  { t: "Eiwitijs: bevroren banaan + skyr door de blender", k: 200, p: 15, when: "eve" },
  { t: "Rijstwafels met hüttenkäse en tomaatjes", k: 150, p: 12, when: "day" },
  { t: "Komkommer, tomaatjes en een plak 30+ kaas", k: 110, p: 8, when: "any" },
  { t: "Gekookt ei met een snuf zout en peper", k: 80, p: 7, when: "day" },
];
const STALL = [
  "Zet een timer van 10 minuten en drink een groot glas water. Trek komt in golven.",
  "Poets je tanden. Daarna smaakt bijna niets meer lekker.",
  "Is het honger of verveling? Honger: elk eten is goed. Trek: het moet iets specifieks zijn.",
  "Ga 5 minuten naar buiten of loop de trap op en neer.",
  "Stuur je partner een berichtje: ‘ik heb trek’. Hardop zeggen helpt.",
  "Ga even ergens anders zitten dan in de keuken of op de bank.",
  "Kijk naar je dag: heb je genoeg eiwit gehad? Te weinig eiwit geeft trek in de avond.",
  "Moe? Na 21:30 is trek vaak slaap in vermomming. Vroeg naar bed wint.",
];
function sosSheet() {
  const h = new Date().getHours(), wd = WD[new Date().getDay()], eve = h >= 18, alone = eve && h >= 20;
  const t = totals(today()), p = P(); const kLeft = (p.kcal || 2000) - t.k, pLeft = (p.protein || 0) - t.p;
  const hist = Object.values(S.c).filter((x) => x.date >= ymd(new Date(Date.now() - 7 * 864e5))).flatMap((x) => x.cravings || []);
  const res = hist.filter((x) => x.res === "weerstaan").length;
  let shown = [];
  const ideas = () => {
    let pool = SWAPS.filter((x) => x.when === "any" || (eve ? x.when === "eve" : x.when === "day"));
    if (kLeft < 200) pool = pool.filter((x) => x.k <= 120);
    pool = pool.filter((x) => !shown.includes(x.t)); if (pool.length < 3) { shown = []; pool = SWAPS.slice(); }
    const pri = pool.filter((x) => (alone && x.tag === "pizza") || (wd === "di" && x.tag === "cola") || (pLeft > 30 && x.p >= 15));
    const pick = pri.sort(() => Math.random() - 0.5).slice(0, 1).concat(pool.filter((x) => !pri.includes(x)).sort(() => Math.random() - 0.5)).slice(0, 3);
    shown = shown.concat(pick.map((x) => x.t)); return pick;
  };
  const tip = STALL[Math.floor(Math.random() * STALL.length)];
  const context = [eve ? (alone ? "Late avond: dit is vaak het lastigste moment." : "Avond: de meeste trek komt nu.") : h < 12 ? "Ochtend: trek nu is vaak een te klein ontbijt." : "Middag: dip-moment, vaak is het moeheid of dorst.",
    kLeft > 0 ? `Je hebt nog ±${fmt0(kLeft)} kcal over vandaag.` : "Je zit al aan je calorieën voor vandaag.", pLeft > 20 ? `Nog ${fmt0(pLeft)} g eiwit te gaan: kies iets met eiwit.` : ""].filter(Boolean).join(" ");
  const list = (arr) => arr.map((x) => `<li><span>${esc(x.t)}</span><span class="tiny mute num" style="flex:none">${x.k} kcal${x.p >= 10 ? ` · ${x.p} g eiwit` : ""}</span></li>`).join("");
  openSheet(`<h2>Trek? Even pauze.</h2><p class="small" style="margin-top:6px">${esc(context)}</p>
    <div class="card flat small" style="margin-top:10px"><b>Eerst dit:</b> ${esc(tip)}</div>
    <div class="section-title" style="margin-top:12px"><h3>Als je toch iets neemt</h3><button type="button" class="link small" id="sMore">Andere ideeën</button></div>
    <ul class="list" id="sList" style="margin:4px 0 10px">${list(ideas())}</ul>
    <div class="grid2"><button class="btn" data-r="weerstaan">Weerstaan</button><button class="btn ghost" data-r="genomen">Toch genomen</button></div>
    <button class="btn ghost block" style="margin-top:8px" id="sCoach">Praat met de coach</button>
    <p class="tiny mute" style="margin-top:10px">${hist.length ? `Afgelopen week ${hist.length}× trek, ${res}× weerstaan.` : "Allebei is prima. De coach ziet zo je patroon."}</p>`, (el) => {
    $("#sMore", el).onclick = () => { $("#sList", el).innerHTML = list(ideas()); };
    $("#sCoach", el).onclick = () => { closeSheet(); S.tab = "coach"; draw(); ask(`Ik heb nu trek (${new Date().toTimeString().slice(0, 5)}). ${context} Help me er even doorheen.`); };
    el.addEventListener("click", (e) => { const r = e.target.dataset.r; if (!r) return; const c = S.c[today()] || {}; saveCheck("cravings", (c.cravings || []).concat([{ at: new Date().toTimeString().slice(0, 5), res: r }])); closeSheet(); toast(r === "weerstaan" ? "Sterk. Genoteerd." : "Genoteerd. Morgen weer verder."); });
  });
}

function viewToday() {
  const p = P(), h = new Date().getHours();
  const lw = lastW(), start = num(p.startWeight), left = dBetween(today(), p.goalDate || "2027-04-30");
  const standalone = window.navigator.standalone || matchMedia("(display-mode: standalone)").matches;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const st = stepsToday(); const hs = S.h[today()] && S.h[today()].steps;
  $("#root").innerHTML = header((h < 12 ? "Goedemorgen " : h < 18 ? "Goedemiddag " : "Goedenavond ") + p.name, new Date().toLocaleDateString("nl-NL", { weekday: "long", day: "numeric", month: "long" })) + `
  <main class="pad view">
    ${ios && !standalone && !lsGet("bb-tipA2HS") ? `<div class="card flat small row" style="margin-bottom:12px;justify-content:space-between;flex-wrap:nowrap"><span>Tik op <b>Deel</b> → <b>Zet op beginscherm</b>. Dan werkt Buikbende als een echte app.</span><button class="x" id="tipX" aria-label="Sluiten">×</button></div>` : ""}
    <section class="hero">
      <div class="hero-grid">
        <div class="ring">${ringSVG()}<div class="center"><div><b id="ringTxt" class="num">0/0</b><span>gewoontes</span></div></div></div>
        <div class="stack" style="gap:12px">
          <span class="chip" style="justify-self:start">${p.goal === "sixpack" ? "Sixpack" : p.goal === "afvallen" ? "Afvallen" : "Fitter"} · nog ${Math.max(0, left)} dagen</span>
          <div class="kpis">
            <div class="kpi"><b class="num">${lw ? fmt1(lw.kg) : "–"}</b><span>${lw && lw.date === today() ? "kg" : "kg (laatst)"}</span></div>
            <div class="kpi"><b class="num">${lw && start ? (lw.kg - start > 0 ? "+" : "−") + fmt1(Math.abs(lw.kg - start)) : "–"}</b><span>vs start</span></div>
            <div class="kpi"><b class="num">${st ? (st / 1000).toFixed(1).replace(".", ",") + "k" : "–"}</b><span>stappen</span></div>
          </div>
        </div>
      </div>
      <div id="nowBox" style="margin-top:14px"></div>
    </section>
    ${["vr", "za", "zo", "ma"].includes(WD[new Date().getDay()]) && S.menu && !weekPlanned(ritualKey()) ? `<button class="planbanner" id="planWeek2" style="margin-top:14px"><span>🗓</span><span><b>Plan ${ritualKey() === weekKey(1) ? "volgende week" : "deze week"}</b><small>2 minuten: avondeten, lunch, boodschappen naar AH.</small></span>${CHEV}</button>` : ""}
    <div class="section-title"><h2>Rest van je dag</h2><span class="tiny mute">Tik om af te vinken</span></div>
    <div class="card tl" id="tl" style="padding:4px 0"></div>
    <div class="section-title"><h2>Eiwit en calorieën</h2></div>
    <div class="card" id="meter"></div>
    <div class="card row" style="margin-top:12px;justify-content:space-between"><div><b>Stappen</b><div class="tiny mute">Doel ${fmt0(p.steps || 8000)}${hs ? ' · <span class="badge">Apple Gezondheid</span>' : ""}</div></div><input class="val num" id="stepsIn" type="number" inputmode="numeric" placeholder="0" value="${esc(st || "")}" aria-label="Stappen vandaag" style="max-width:110px"></div>
    <button class="btn lime block" id="sosBtn" style="margin-top:14px">Ik heb trek in iets lekkers</button>
    <div class="section-title"><h2>Samen</h2></div>
    ${samenCard()}
  </main>`;
  paintToday();
  $("#root").onclick = (e) => {
    const ad = e.target.closest("[data-add]"); if (ad) { const v = ad.dataset.add; if (v === "custom") { mealSheet({ slot: "extra" }); return; } if (v === "photo") { photoFlow(photoSlot()); return; } saveFood(foodOf(today()).concat([{ slot: "extra", t: v === "25" ? "Eiwitshake" : "Extra eiwit", p: +v, k: v === "25" ? 200 : 60, at: Date.now() }])); toast(`+${v} g eiwit`); return; }
    if (e.target.closest("[data-start]")) return;
    if (e.target.closest("#tlMore")) { showDone = !showDone; paintToday(); return; }
    const r = e.target.closest("[data-tl]"); if (r) onTimeline(+r.dataset.tl);
  };
  $("#stepsIn").addEventListener("change", (e) => saveCheck("steps", num(e.target.value)));
  $("#sosBtn").onclick = sosSheet;
  const pw2 = $("#planWeek2"); if (pw2) pw2.onclick = () => planWeekFlow(1);
  const ib = $("#inviteBtn"); if (ib) ib.onclick = pgFamily;
  $("#nowBox").addEventListener("click", (e) => { if (e.target.closest("#catchUp")) catchUp(); });
  $("#nowBox").addEventListener("click", (e) => { const mw = e.target.closest("[data-morning]"); if (!mw) return; const a = mw.dataset.morning;
    if (a === "weigh") weighSheet(); else if (a === "bf") { const pm = myPlan("ontbijt"); if (pm.item) { saveFood(foodOf(today()).filter((y) => y.slot !== "ontbijt").concat([{ slot: "ontbijt", t: pm.item.t, p: pm.item.p, k: pm.item.k, at: Date.now() }])); toast("Ontbijt gelogd · " + pm.item.p + " g eiwit"); } } });
  const tx = $("#tipX"); if (tx) tx.onclick = () => { lsSet("bb-tipA2HS", "1"); tx.parentElement.remove(); };
}
const HABIT_KEYS = ["weigh", "prot", "kcal", "move", "nosnack", "plankAM", "plankPM", "core", "push"];
function partnerPct(d) { const c = (S.pc || {})[d]; if (!c) return 0; const n = HABIT_KEYS.filter((k) => c[k] === true).length; return Math.min(1, n / 6); }
function samenCard() {
  const other = SLOTS.find((x) => x !== S.slot); const op = S.profiles[other];
  if (!op) return `<div class="card"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><div><b>${esc(nameOf(other))} doet nog niet mee</b><p class="small mute" style="margin-top:2px">Samen houd je het langer vol. Deel de gezinscode.</p></div><button class="btn sm" id="inviteBtn">Code</button></div></div>`;
  let streak = 0; for (let i = 0; i < 60; i++) { const d = new Date(); d.setDate(d.getDate() - i); const k = ymd(d); const ok = dayScore(k).pct >= 0.6 && partnerPct(k) >= 0.6; if (ok) streak++; else if (i > 0) break; }
  const me = dayScore(today()).pct, them = partnerPct(today());
  const ring = (v, n) => `<div class="mini"><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="16" class="t"/><circle cx="20" cy="20" r="16" class="b" style="stroke-dashoffset:${(100.5 * (1 - v)).toFixed(1)}"/></svg><span>${esc(n)}</span></div>`;
  return `<div class="card samen"><div class="row" style="justify-content:space-between;align-items:center;flex-wrap:nowrap"><div class="row" style="gap:14px">${ring(me, nameOf(S.slot))}${ring(them, op.name || nameOf(other))}</div><div style="text-align:right"><b class="num" style="font:800 24px Archivo,sans-serif">${streak ? "🔥 " + streak : "–"}</b><div class="tiny mute">${streak ? "dagen samen op koers" : "Reeks start als jullie allebei 60% halen"}</div></div></div>
    <div class="grid2" style="margin-top:12px">${SLOTS.map(duoCard).join("")}</div></div>`;
}
function duoCard(s) {
  const p = S.profiles[s]; if (!p) return `<div class="card"><h3>${esc(nameOf(s))}</h3><p class="small mute">Nog geen intake</p></div>`;
  const lk = S.latest[s], sw = num(p.startWeight), gw = num(p.goalWeight);
  const pct = lk && sw && gw && sw !== gw ? Math.max(0, Math.min(100, Math.round(((sw - lk) / (sw - gw)) * 100))) : 0;
  const showKg = s === S.slot || p.share === "all";
  return `<div class="card"><h3>${esc(p.name)}</h3><p class="small mute num" style="margin-top:2px">${pct}% van de route${showKg && lk ? " · " + fmt1(lk) + " kg" : ""}</p><div class="prog ok"><i style="width:${pct}%"></i></div></div>`;
}
function weighSheet() {
  openSheet(`<h2>Wegen</h2><p class="small mute">Na het plassen, vóór ontbijt, zonder kleren.</p>
  <form id="wf"><div class="grid2"><div><label class="f" for="w_kg">Gewicht (kg)</label><div class="kgstep"><button type="button" data-d="-0.1">−</button><input id="w_kg" type="number" step="0.1" inputmode="decimal" required><button type="button" data-d="0.1">+</button></div></div><div><label class="f" for="w_waist">Buikomvang (cm)</label><input id="w_waist" type="number" step="0.5" inputmode="decimal" placeholder="optioneel"></div></div>
  <label class="f" for="w_date">Datum</label><input id="w_date" type="date" value="${today()}">
  <p style="margin-top:16px"><button class="btn block">Opslaan</button></p></form>`, (el) => {
    const tw = S.w.find((x) => x.date === today()), lw0 = tw || lastW(); if (lw0) { $("#w_kg", el).value = Number(lw0.kg).toFixed(1); if (tw && tw.waist) $("#w_waist", el).value = tw.waist; }
    el.querySelector(".kgstep").onclick = (e) => { const b = e.target.closest("[data-d]"); if (!b) return; const i = $("#w_kg", el); i.value = (Math.round(((num(i.value) || 80) + +b.dataset.d) * 10) / 10).toFixed(1); };
    setTimeout(() => $("#w_kg", el).focus(), 350);
    $("#wf", el).onsubmit = (e) => { e.preventDefault(); const d = $("#w_date", el).value || today(), kg = num($("#w_kg", el).value); if (kg == null) return; const body = { date: d, kg, at: Date.now() }; const wa = num($("#w_waist", el).value); if (wa) body.waist = wa;
      S.w = S.w.filter((x) => x.date !== d).concat([body]).sort((a, b) => (a.date < b.date ? -1 : 1)); save(`p/${S.slot}/w/${d}`, body); if (d === today()) saveCheck("weigh", true); closeSheet(); toast("Gewicht opgeslagen"); };
  });
}

/* ---------------- Voortgang ---------------- */
function viewProgress() {
  const p = P(); const lw = lastW(); const waist = [...S.w].reverse().find((x) => x.waist);
  const wk = S.w.filter((x) => dBetween(x.date, today()) < 7); const avg = wk.length ? wk.reduce((a, b) => a + b.kg, 0) / wk.length : null;
  const days = []; for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); days.push(ymd(d)); }
  const steps = days.map((d) => Math.max((S.h[d] && S.h[d].steps) || 0, (S.c[d] && S.c[d].steps) || 0));
  const maxS = Math.max(p.steps || 8000, ...steps);
  const sleep = days.map((d) => S.h[d] && S.h[d].sleepHours).filter(Boolean); const avgSleep = sleep.length ? sleep.reduce((a, b) => a + b, 0) / sleep.length : null;
  const wkDays = []; for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); wkDays.push(ymd(d)); }
  const protDays = wkDays.filter((d) => (S.c[d] && S.c[d].prot) || (((S.c[d] || {}).food || []).reduce((a, f) => a + (f.p || 0), 0) >= (p.protein || 999))).length;
  const trainDays = wkDays.filter((d) => trainedOn(d)).length;
  const prev = S.w.filter((x) => { const n = dBetween(x.date, today()); return n >= 7 && n < 14; }); const prevAvg = prev.length ? prev.reduce((a, b) => a + b.kg, 0) / prev.length : null;
  let streak = 0; for (let i = 0; i < 120; i++) { const d = new Date(); d.setDate(d.getDate() - i); const k = ymd(d); if (k < (p.startDate || "2000")) break; const sc = dayScore(k).pct; if (sc >= 0.6) streak++; else if (i > 0) break; }
  $("#root").innerHTML = header("Voortgang", "Week " + WK() + " van je schema") + `
  <main class="pad view">
    <div class="card recap"><div class="row" style="justify-content:space-between"><h3>Afgelopen 7 dagen</h3>${streak > 1 ? `<span class="chip">🔥 ${streak} dagen op rij</span>` : ""}</div>
      <div class="recapgrid">
        <div><b class="num">${avg ? fmt1(avg) : "–"}</b><span>gem. kg${avg && prevAvg ? ` <em class="${avg <= prevAvg ? "good" : "bad"}">${avg - prevAvg > 0 ? "+" : ""}${fmt1(avg - prevAvg)}</em>` : ""}</span></div>
        <div><b class="num">${protDays}/7</b><span>eiwitdagen</span></div>
        <div><b class="num">${trainDays}</b><span>trainingen</span></div>
        <div><b class="num">${steps.filter(Boolean).length ? fmt0(steps.reduce((a, b) => a + b, 0) / Math.max(1, steps.filter(Boolean).length)) : "–"}</b><span>stappen gem.</span></div>
        <div><b class="num">${waist ? fmt1(waist.waist) : "–"}</b><span>buikomvang cm</span></div>
        <div><b class="num">${avgSleep ? fmt1(avgSleep) : "–"}</b><span>uur slaap</span></div>
      </div></div>
    <div class="card"><div class="row" style="justify-content:space-between"><div><div class="tiny mute">Gewicht</div><h2 class="num">${lw ? fmt1(lw.kg) + " kg" : "Nog niet gewogen"}</h2></div><button class="btn sm" id="weighBtn">Wegen</button></div>
      <div class="fig" id="fig" style="margin-top:10px"></div><p class="tiny mute" id="figNote" style="margin-top:8px"></p></div>
    <div class="section-title"><h2>Stappen</h2><span class="tiny mute">Doel ${fmt0(p.steps || 8000)}</span></div>
    <div class="card"><div class="bars">${days.map((d, i) => `<div class="${d === today() ? "today" : ""}"><span class="num tiny">${steps[i] ? (steps[i] / 1000).toFixed(1).replace(".", ",") + "k" : ""}</span><i style="height:${Math.max(3, (steps[i] / maxS) * 100)}%"></i><span>${WD[parse(d).getDay()]}</span></div>`).join("")}</div></div>
    ${dBetween((p.startDate || today()), today()) >= 14 ? `<div class="section-title"><h2>Laatste 8 weken</h2></div>
    <div class="card"><div class="heatlab">${["ma", "di", "wo", "do", "vr", "za", "zo"].map((x) => `<span>${x}</span>`).join("")}</div><div class="heat" id="heat"></div><p class="tiny mute" style="margin-top:10px">Elk vakje is een dag sinds je start. Hoe voller, hoe meer gewoontes gelukt.</p></div>` : ""}
    <div class="section-title"><h2>Metingen</h2></div>
    <div class="card" style="padding:4px 16px"><ul class="list">${S.w.slice().reverse().slice(0, 20).map((x) => `<li><span>${esc(nlDate(x.date))}</span><span class="num"><b>${fmt1(x.kg)}</b> kg${x.waist ? " · " + fmt1(x.waist) + " cm" : ""}</span><button class="x" data-delw="${esc(x.date)}" aria-label="Verwijder">×</button></li>`).join("") || '<li class="mute small">Nog geen metingen.</li>'}</ul></div>
  </main>`;
  drawChart(); drawHeat();
  $("#weighBtn").onclick = weighSheet;
  $("#root").onclick = (e) => {
    const id = e.target.dataset.del; if (id) { S.t = S.t.filter((x) => x.id !== id); remove(`p/${S.slot}/t/${id}`); draw(); }
    const dw = e.target.dataset.delw; if (dw) { S.w = S.w.filter((x) => x.date !== dw); remove(`p/${S.slot}/w/${dw}`); draw(); }
  };
}
function workoutSheet(pre) { if (typeof pre !== "string") pre = "";
  openSheet(`<h2>${pre ? "Training loggen" : "Training toevoegen"}</h2>${pre ? `<p class="small mute">${esc(pre)}</p>` : ""}<form id="tf"><label class="f" for="t_type">Soort</label><select id="t_type"><option>HYROX (Volt)</option><option>HIIT (Volt)</option><option>Strength &amp; Endurance (Volt)</option><option>Hardlopen</option><option>Core thuis</option><option>Wandelen</option><option>Les of training</option><option>Anders</option></select>
  <div class="grid2"><div><label class="f" for="t_date">Datum</label><input id="t_date" type="date" value="${today()}"></div><div><label class="f" for="t_min">Minuten</label><input id="t_min" type="number" inputmode="numeric" value="45"></div></div>
  <label class="f" for="t_note">Notitie</label><input id="t_note" placeholder="bijv. 4,5 km, zwaar, lekker"><p style="margin-top:16px"><button class="btn block">Gedaan</button></p></form>`, (el) => {
    if (pre) { const sel = $("#t_type", el); const o = [...sel.options].find((x) => x.text.toLowerCase().includes(pre.toLowerCase().split(" ")[0])); if (o) sel.value = o.text; else { sel.add(new Option(pre, pre), 0); sel.value = pre; } $("#t_min", el).value = /volt|hyrox|hiit/i.test(pre) ? 45 : /hardlo/i.test(pre) ? 30 : 30; }
    $("#tf", el).onsubmit = (e) => { e.preventDefault(); const id = newId(), d = $("#t_date", el).value || today(); const row = { date: d, type: $("#t_type", el).value, min: num($("#t_min", el).value), note: $("#t_note", el).value, at: Date.now() };
      S.t.unshift(Object.assign({ id }, row)); save(`p/${S.slot}/t/${id}`, row); if (d === today()) saveCheck("move", true); closeSheet(); toast("Training toegevoegd"); };
  });
}
function drawChart() {
  const fig = $("#fig"); if (!fig) return; const p = P(); const W = fig.clientWidth, H = fig.clientHeight; if (!W) return;
  const m = { l: 34, r: 40, t: 12, b: 24 };
  const s0 = p.startDate || (S.w[0] && S.w[0].date) || today(), s1 = p.goalDate || "2027-04-30"; const span = Math.max(1, dBetween(s0, s1));
  const kgs = S.w.map((x) => x.kg).concat([num(p.startWeight), num(p.goalWeight)]).filter((x) => x != null);
  if (!kgs.length) { fig.innerHTML = ""; return; }
  const lo = Math.floor(Math.min(...kgs) - 1), hi = Math.ceil(Math.max(...kgs) + 1);
  const X = (d) => m.l + (W - m.l - m.r) * Math.min(1, Math.max(0, dBetween(s0, d) / span)); const Y = (k) => m.t + ((H - m.t - m.b) * (hi - k)) / (hi - lo);
  let g = ""; const step = hi - lo > 8 ? 2 : 1;
  for (let k = lo; k <= hi; k += step) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(k)}" y2="${Y(k)}" stroke="var(--line)"/><text x="${m.l - 8}" y="${Y(k) + 4}" text-anchor="end" fill="var(--mute)">${k}</text>`;
  const d = parse(s0); d.setDate(1); d.setMonth(d.getMonth() + 1); let i = 0;
  while (ymd(d) <= s1) { if (!(W < 420 && i % 2)) g += `<text x="${X(ymd(d))}" y="${H - 4}" text-anchor="middle" fill="var(--mute)">${d.toLocaleDateString("nl-NL", { month: "short" })}</text>`; d.setMonth(d.getMonth() + 1); i++; }
  const sw = num(p.startWeight), gw = num(p.goalWeight);
  if (sw && gw) g += `<line x1="${X(s0)}" y1="${Y(sw)}" x2="${X(s1)}" y2="${Y(gw)}" stroke="var(--ok)" stroke-width="2" stroke-dasharray="5 6"/><circle cx="${X(s1)}" cy="${Y(gw)}" r="5" fill="var(--ok)"/><text x="${X(s1) + 8}" y="${Y(gw) + 4}" fill="var(--ok)" font-weight="600">${gw}</text>`;
  const pts = S.w.filter((x) => x.date >= s0);
  if (pts.length) {
    const line = pts.map((x, j) => (j ? "L" : "M") + X(x.date).toFixed(1) + " " + Y(x.kg).toFixed(1)).join(" ");
    g += `<defs><linearGradient id="gf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff4d2e" stop-opacity=".25"/><stop offset="1" stop-color="#ff4d2e" stop-opacity="0"/></linearGradient></defs>`;
    g += `<path d="${line} L${X(pts[pts.length - 1].date)} ${H - m.b} L${X(pts[0].date)} ${H - m.b} Z" fill="url(#gf)"/><path d="${line}" fill="none" stroke="var(--hot)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`;
    const L = pts[pts.length - 1]; g += `<circle cx="${X(L.date)}" cy="${Y(L.kg)}" r="6" fill="var(--hot)" stroke="var(--surface)" stroke-width="3"/>`;
  }
  fig.innerHTML = `<svg role="img" aria-label="Gewicht van start tot doeldatum">${g}</svg>`;
  let note = "Groene stippellijn: je route naar het doel.";
  if (pts.length >= 2 && sw && gw) { const L = pts[pts.length - 1], ideal = sw + ((gw - sw) * dBetween(s0, L.date)) / span, diff = L.kg - ideal; note += Math.abs(diff) < 0.5 ? " Je ligt op schema." : diff > 0 ? ` Je zit ${fmt1(diff)} kg boven de route.` : ` Je loopt ${fmt1(-diff)} kg voor.`; } else note += " Weeg een paar ochtenden om je lijn te zien.";
  const fn = $("#figNote"); if (fn) fn.textContent = note;
}
new ResizeObserver(() => drawChart()).observe(document.documentElement);
function drawHeat() {
  const el = $("#heat"); if (!el) return; const t = new Date(), dow = (t.getDay() + 6) % 7; const start = new Date(t); start.setDate(t.getDate() - dow - 49); let h = "";
  const sd = (P() && P().startDate) || "2000-01-01";
  for (let i = 0; i < 56; i++) { const d = new Date(start); d.setDate(start.getDate() + i); const k = ymd(d); const fut = k > today() || k < sd; const s = fut ? 0 : dayScore(k).pct;
    h += `<i title="${esc(nlDate(k))}" style="${fut ? "opacity:.25" : s > 0 ? "background:color-mix(in srgb,var(--hot) " + Math.round(15 + s * 85) + "%,var(--surface-2))" : ""}"></i>`; }
  el.innerHTML = h;
}

/* ---------------- Menu ---------------- */
const recipeCache = {}, searchCache = {};
async function ahCall(body) { const { data, error } = await sb.functions.invoke("ah", { body }); if (error) throw error; if (data && data.error) throw new Error(data.error); return data; }
function getRecipe(id) { if (BDI[id]) return Promise.resolve(bdRecipe(BDI[id])); if (!recipeCache[id]) recipeCache[id] = ahCall({ action: "recipe", id }).catch((e) => { delete recipeCache[id]; throw e; }); return recipeCache[id]; }
const fmtQ = (q) => (q == null ? "" : Number(q).toLocaleString("nl-NL", { maximumFractionDigits: 2 }));
const euro = (n) => (n == null ? "" : "€" + Number(n).toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const CHEV = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>';
/* weeks: shared/menu.weeks["<monday yyyy-mm-dd>"].days; m.days stays as the current week for older clients */
function weekKey(off = 0) { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + 7 * off); return ymd(d); }
function weekLabel(off) { const a = new Date(weekKey(off) + "T12:00:00"), b = new Date(a); b.setDate(a.getDate() + 6); const f = (d) => d.toLocaleDateString("nl-NL", { day: "numeric", month: "short" }); return (off === 0 ? "Deze week" : off === 1 ? "Volgende week" : off === -1 ? "Vorige week" : "Over " + off + " weken") + " · " + f(a) + " – " + f(b); }
function daysOf(key, m = S.menu) { if (!m) return {}; if (m.weeks && m.weeks[key]) return m.weeks[key].days || {}; return key === weekKey(0) && m.days && !m.weeks && (!m.daysKey || m.daysKey === key) && (!m.updated || mondayOf(m.updated) === key) ? m.days : {}; }
function setWeekDays(key, fn) { mutateMenu((m) => { m.weeks = m.weeks || {}; if (!m.weeks[weekKey(0)] && m.days && Object.keys(m.days).length && (m.daysKey ? m.daysKey === weekKey(0) : !Object.keys(m.weeks).length)) m.weeks[weekKey(0)] = { days: m.days };
  const w = (m.weeks[key] = m.weeks[key] || { days: {} }); w.days = w.days || {}; fn(w, m);
  if (key === weekKey(0)) { m.days = w.days; m.daysKey = key; }
  const old = weekKey(-3); Object.keys(m.weeks).forEach((k) => { if (k < old) delete m.weeks[k]; }); }); }
const dayFrom = (r, tip = "") => ({ meal: r.title, recipeId: r.id, image: r.image, url: r.url, kcal: r.nutrition && r.nutrition.kcal, protein: r.nutrition && r.nutrition.protein, tip });
// day themes: varied week, kid-friendly, protein-rich; Tuesday is papadag (quick), Friday wrap-pizza night
const THEMES = { ma: ["kip groenten oven", "kip traybake", "kipfilet rijst groente"], di: ["snelle pasta groente", "pasta kip spinazie", "gnocchi groente"], wo: ["zalm oven", "vis groente", "kabeljauw"], do: ["linzen curry", "bonen chili vegetarisch", "kikkererwten"], vr: ["wrap pizza", "wraps kip", "tortilla"], za: ["ovenschotel gehakt", "stamppot", "aardappel ovenschotel"], zo: ["kip curry", "nasi kip groente", "kip pita"] };
function avoidWords() { return SLOTS.flatMap((x) => String((S.profiles[x] && S.profiles[x].noEat) || "").toLowerCase().split(/[,;\n]+/).map((w) => w.trim()).filter((w) => w.length > 2)); }
async function suggestFor(k, n, exclude) {
  const bad = avoidWords(); const out = []; const seen = new Set(exclude || []);
  const qs = THEMES[k].slice().sort(() => Math.random() - 0.5);
  for (const q of qs) {
    let d; try { d = searchCache[q] || (searchCache[q] = await ahCall({ action: "recipes", q, size: 16 })); } catch (e) { continue; }
    const ok = d.recipes.filter((r) => !seen.has(r.id) && !bad.some((w) => r.title.toLowerCase().includes(w)));
    const fit = ok.filter((r) => r.nutrition && r.nutrition.kcal && r.nutrition.kcal <= 700 && (r.nutrition.protein || 0) >= 20);
    const pool = (fit.length ? fit : ok).slice(0, 8).sort(() => Math.random() - 0.5);
    for (const r of pool) { if (out.length >= n) break; out.push(r); seen.add(r.id); }
    if (out.length >= n) break;
  }
  return out;
}
let proposing = {}; const autoTried = {};
async function proposeWeek(key, force, quiet) {
  if (proposing[key]) return; proposing[key] = true;
  try { menuChanged();
    const used = new Set(); [-1, 0, 1, 2].forEach((o) => Object.values(daysOf(weekKey(o))).forEach((x) => x && x.recipeId && used.add(x.recipeId)));
    const curDays = daysOf(key);
    const days = {};
    for (const k of WEEK) { if (curDays[k] && curDays[k].picked) continue; if (!force && curDays[k] && curDays[k].dinnerOff) continue; const [r] = await suggestFor(k, 1, [...used]); if (r) { days[k] = dayFrom(r); used.add(r.id); } }
    if (!Object.keys(days).length) { if (!quiet) toast("Allerhande reageert even niet. Probeer het zo opnieuw."); return; }
    setWeekDays(key, (w) => { if (force || !WEEK.some((k) => w.days[k] && w.days[k].meal)) { WEEK.forEach((k) => { if (days[k] && !(w.days[k] || {}).picked) w.days[k] = Object.assign({}, w.days[k] || {}, days[k]); }); w.auto = true; } });
    if (!quiet) toast("Voorstel klaar");
  } finally { proposing[key] = false; menuChanged(); }
}
// Shopping names: cheapest plain version (no "biologische", "premium" etc.), fresh vegetables instead of frozen,
// except where frozen is just as good or better.
const FROZEN_OK = /rode kool|doperwt|erwtjes|erwten|spinazie|mais|edamame|tuinbonen|bosvruchten|rood fruit|mango|frambozen|blauwe bessen/i;
function plainName(n) {
  let t = String(n || "").trim();
  t = t.replace(/\b(biologische|biologisch|bio|premium|ambachtelijke?|huisgemaakte|duurzame|scharrel|milde|extra vierge)\b\s*/gi, "");
  if (/diepvries|bevroren/i.test(t) && !FROZEN_OK.test(t)) t = t.replace(/\b(diepvries|bevroren)\b\s*/gi, "");
  t = t.replace(/\s{2,}/g, " ").trim();
  return t ? t.charAt(0).toLowerCase() === t.charAt(0) ? t : t : String(n || "");
}
/* ================= Slim samenvoegen: zelfde soort product → één (groot)verpakking =================
   Per groep: basiseenheid, omrekening van receptheden, en AH-verpakkingen (bij benadering). */
const CANON = [
  // Broodje Dunner and breakfast/lunch staples. life = days it stays fresh after shopping; pantry = keeps for weeks; freeze = can go in the freezer
  { k: "kwark", q: "magere franse kwark", re: /magere (franse )?kwark|^kwark$/i, n: "Magere Franse kwark", base: "g", per: { el: 15, kg: 1000 }, packs: [[1000, "Magere Franse kwark 1 kg (emmer)"], [500, "Magere Franse kwark 500 g"]], life: 8 },
  { k: "grieks", q: "optimel griekse stijl vanille", re: /optimel griekse|griekse (stijl )?yoghurt/i, n: "Optimel Griekse stijl vanille", base: "g", per: { ml: 1 }, packs: [[500, "Optimel Griekse stijl vanille 500 g"]], life: 8 },
  { k: "optimel", q: "optimel bosvruchten", re: /^optimel( bosvruchten)?( yoghurt)?$|optimel bosvruchten/i, n: "Optimel bosvruchten", base: "ml", per: { g: 1, l: 1000 }, packs: [[1000, "Optimel bosvruchten 1 L"], [500, "Optimel bosvruchten 500 ml"]], life: 8 },
  { k: "hut", re: /h[üu]ttenk[äa]se|cottage cheese/i, n: "Hüttenkäse", base: "g", per: { el: 15 }, packs: [[200, "Hüttenkäse 200 g"]], life: 6 },
  { k: "zspread", re: /zuivelspread/i, n: "Zuivelspread light", base: "g", per: { el: 15, tl: 5 }, packs: [[150, "Zuivelspread light 150 g"]], life: 10 },
  { k: "feta", re: /feta/i, n: "Feta light", base: "g", per: {}, packs: [[200, "Feta light 200 g"]], life: 6 },
  { k: "mozz", re: /mozzarella/i, n: "Mozzarella light", base: "g", per: {}, packs: [[125, "Mozzarella light 125 g"]], life: 4 },
  { k: "parm", re: /parmezaan|parmigiano/i, n: "Parmezaanse kaas", base: "g", per: { el: 6 }, packs: [[200, "Parmezaanse kaas (stuk) 200 g"], [100, "Parmezaanse kaas 100 g"]], life: 28 },
  { k: "gkip", q: "gerookte kipfilet", re: /gerookte kip/i, n: "Gerookte kipfilet", base: "g", per: { plak: 10, plakjes: 10, plakken: 10 }, packs: [[150, "Gerookte kipfilet 150 g"]], life: 5 },
  { k: "spin", q: "verse spinazie", re: /^(verse )?spinazie$/i, n: "Verse spinazie", base: "g", per: { handje: 30 }, packs: [[400, "Verse spinazie 400 g"], [200, "Verse spinazie 200 g"]], life: 3 },
  { k: "rucola", q: "rucola", re: /rucola|sla ?melange|slamelange/i, n: "Rucola / slamelange", base: "g", per: { handje: 20 }, packs: [[150, "Rucola 150 g"], [75, "Rucola 75 g"]], life: 4 },
  { k: "ijsberg", re: /ijsbergsla/i, n: "IJsbergsla", base: "st", per: { handje: 1 / 8 }, packs: [[1, "IJsbergsla (krop)"]], life: 6 },
  { k: "komk", re: /^komkommer$/i, n: "Komkommer", base: "st", per: { plakjes: 1 / 30, plakken: 1 / 30, plak: 1 / 30 }, packs: [[1, "Komkommer"]], life: 6 },
  { k: "cherry", q: "cherrytomaten", re: /cherry ?toma(at|ten)|cherrytomaatjes/i, n: "Cherrytomaatjes", base: "g", per: { st: 12, stuks: 12, "": 12, bakje: 250 }, packs: [[250, "Cherrytomaatjes 250 g"]], life: 7 },
  { k: "tomaat", q: "trostomaten", re: /^(tros)?tomaat$|^(tros)?tomaten$/i, n: "Trostomaten", base: "st", per: { plakjes: 1 / 6, plakken: 1 / 6, plak: 1 / 6, g: 1 / 100 }, packs: [[5, "Trostomaten 500 g"], [1, "Tomaat (los)"]], life: 7 },
  { k: "champ", re: /champignon/i, n: "Champignons", base: "g", per: {}, packs: [[400, "Champignons 400 g"], [250, "Champignons 250 g"]], life: 4 },
  { k: "bessen", re: /^blauwe bessen$/i, n: "Blauwe bessen", base: "g", per: { handje: 40 }, packs: [[300, "Blauwe bessen 300 g"], [125, "Blauwe bessen 125 g"]], life: 5, tip: "bevroren blauwe bessen houden weken" },
  { k: "baard", q: "diepvries aardbeien", re: /bevroren aardbeien|diepvries aardbeien/i, n: "Diepvries aardbeien", base: "g", per: { st: 15, stuks: 15 }, packs: [[450, "Diepvries aardbeien 450 g"]], pantry: true },
  { k: "rfruit", q: "diepvries rood fruit", re: /bevroren (rood ?fruit|frambozen|kersen)|diepvries rood fruit/i, n: "Diepvries rood fruit", base: "g", per: {}, packs: [[750, "Diepvries rood fruit 750 g"], [300, "Diepvries rood fruit 300 g"]], pantry: true },
  { k: "banaan", re: /^banaan$|^bananen$/i, n: "Bananen", base: "st", per: { g: 1 / 120 }, packs: [[5, "Bananen (tros)"], [1, "Banaan (los)"]], life: 6 },
  { k: "avo", q: "avocado", re: /avocado/i, n: "Avocado's", base: "st", per: { g: 1 / 170 }, packs: [[2, "Avocado's 2 stuks"], [1, "Avocado (los)"]], life: 4 },
  { k: "appel", re: /^appel(s)?$/i, n: "Appels", base: "st", per: { g: 1 / 150 }, packs: [[6, "Appels 1 kg"], [1, "Appel (los)"]], life: 14 },
  { k: "mmelk", q: "magere melk", re: /^magere melk$/i, n: "Magere melk", base: "ml", per: { l: 1000, el: 15 }, packs: [[1000, "Magere melk 1 L"]], life: 7 },
  { k: "haver", q: "havervlokken", re: /havervlokken|havermout/i, n: "Grof volkoren havervlokken", base: "g", per: { el: 10, kg: 1000 }, packs: [[500, "Grof volkoren havervlokken 500 g"]], pantry: true },
  { k: "cornfl", re: /cornflakes/i, n: "Cornflakes", base: "g", per: { handje: 10 }, packs: [[375, "Cornflakes 375 g"]], pantry: true },
  { k: "rozijn", re: /rozijnen/i, n: "Rozijnen", base: "g", per: {}, packs: [[250, "Rozijnen 250 g"]], pantry: true },
  { k: "noten", q: "ongezouten notenmix", re: /pecannoten|cashewnoten|pistache|onbehandelde noten|ongezouten noten/i, n: "Ongezouten noten", base: "g", per: { handje: 15 }, packs: [[200, "Ongezouten noten 200 g"]], pantry: true },
  { k: "pita", re: /pita ?broodje|pitabroodjes/i, n: "Volkoren pitabroodjes", base: "st", per: {}, packs: [[6, "Volkoren pitabroodjes 6 stuks"]], life: 30, freeze: true },
  { k: "ui", q: "uien", re: /^(gele |grote |middelgrote |kleine )?(ui|uien)$/i, n: "Uien", base: "st", per: { g: 1 / 150, kg: 1000 / 150 }, packs: [[7, "Uien 1 kg"], [3, "Uien 500 g"], [1, "Ui (los)"]] },
  { k: "rui", q: "rode uien", re: /^rode (ui|uien)$/i, n: "Rode uien", base: "st", per: { g: 1 / 120 }, packs: [[4, "Rode uien 500 g"], [1, "Rode ui (los)"]] },
  { k: "knof", q: "knoflook", re: /knoflook/i, n: "Knoflook", base: "teen", per: { st: 1, teentje: 1, teentjes: 1, teen: 1, tenen: 1, bol: 10 }, packs: [[10, "Knoflook (bol)"]] },
  { k: "kip", q: "kipfilet", re: /^(scharrel)?kip(filet|filets)?( ?(reepjes|blokjes|stukjes|stukken))?$/i, n: "Kipfilet", base: "g", per: { kg: 1000, st: 150, stuks: 150 }, life: 3, freeze: true, packs: [[1000, "Kipfilet 1 kg"], [500, "Kipfilet 500 g"], [300, "Kipfilet 300 g"]] },
  { k: "gehakt", q: "rundergehakt mager", re: /^(mager |magere )?(runder|rund)?gehakt( \(mager\)| mager)?$/i, n: "Rundergehakt mager", base: "g", per: { kg: 1000 }, life: 2, freeze: true, packs: [[1000, "Rundergehakt 1 kg"], [500, "Rundergehakt 500 g"], [300, "Rundergehakt 300 g"]] },
  { k: "zalm", re: /^(verse )?zalm(filet|filets|moot|moten)?$/i, n: "Zalmfilet", base: "g", per: { st: 125, stuks: 125 }, life: 2, freeze: true, packs: [[500, "Zalmfilet 4 stuks"], [250, "Zalmfilet 2 stuks"]] },
  { k: "rijst", q: "zilvervliesrijst", re: /^(zilvervlies|basmati|pandan|witte |volkoren )?rijst$/i, n: "Zilvervliesrijst", base: "g", per: { kg: 1000 }, packs: [[1000, "Zilvervliesrijst 1 kg"], [500, "Zilvervliesrijst 500 g"]] },
  { k: "pasta", q: "volkoren pasta", re: /^(volkoren )?(spaghetti|penne|fusilli|macaroni|tagliatelle|pasta|farfalle|rigatoni)$/i, n: "Volkoren pasta", base: "g", per: { kg: 1000 }, packs: [[500, "Volkoren pasta 500 g"]] },
  { k: "paprika", q: "paprika", re: /^(rode |gele |groene )?paprika'?s?$/i, n: "Paprika's", base: "st", per: { g: 1 / 160 }, life: 7, packs: [[3, "Paprika's 3 stuks"], [1, "Paprika (los)"]] },
  { k: "wortel", re: /^(winter)?(wortel|wortels|peen|penen|waspeen)$/i, n: "Winterpeen", base: "g", per: { st: 150, kg: 1000 }, packs: [[1000, "Winterpeen 1 kg"], [500, "Winterpeen 500 g"]] },
  { k: "broc", re: /broccoli/i, n: "Broccoli", base: "g", per: { st: 500, kg: 1000 }, life: 5, packs: [[500, "Broccoli (1 stuk)"]] },
  { k: "courg", re: /courgette/i, n: "Courgette", base: "st", per: { g: 1 / 300 }, life: 6, packs: [[1, "Courgette"]] },
  { k: "prei", re: /^prei$/i, n: "Prei", base: "st", per: { g: 1 / 250, stengel: 1, stengels: 1 }, packs: [[3, "Prei 3 stuks"], [1, "Prei (los)"]] },
  { k: "citroen", re: /^citroen(en)?$/i, n: "Citroenen", base: "st", per: {}, packs: [[3, "Citroenen 3 stuks"], [1, "Citroen (los)"]] },
  { k: "kokos", re: /kokosmelk/i, n: "Kokosmelk light", base: "ml", per: { l: 1000, blik: 400, el: 15 }, packs: [[400, "Kokosmelk 400 ml"]] },
  { k: "kipdij", q: "kipdijfilet", re: /^(kip(pen)?dij(filet|filets|en|tjes)?|kipdijen)( ?(reepjes|blokjes|stukjes))?$/i, n: "Kipdijfilet", base: "g", per: { kg: 1000, st: 110, stuks: 110, "": 110 }, life: 3, freeze: true, packs: [[600, "Kipdijfilet 600 g"], [300, "Kipdijfilet 300 g"]] },
  { k: "room", re: /^(light |lichte )?kookroom( light)?$/i, n: "Kookroom light", base: "ml", per: { l: 1000, el: 15 }, life: 4, packs: [[250, "Kookroom light 250 ml"]] },
  { k: "passata", re: /passata|tomatenpassata/i, n: "Passata", base: "g", per: { ml: 1, kg: 1000 }, packs: [[500, "Passata 500 g"]] },
  { k: "tblik", re: /(tomatenblokjes|polpa|gepelde tomaten|tomaten in blik)/i, n: "Tomatenblokjes", base: "g", per: { blik: 400, kg: 1000 }, packs: [[400, "Tomatenblokjes 400 g"]] },
  { k: "kaas", q: "geraspte kaas 30+", re: /geraspte (kaas|belegen kaas|oude kaas)|^(geraspte )?(mozzarella|parmezaanse kaas|parmigiano reggiano)$/i, n: "Geraspte kaas 30+", base: "g", per: { kg: 1000 }, packs: [[175, "Geraspte kaas 175 g"]] },
  { k: "ei", q: "eieren", re: /^(ei|eieren|middelgrote eieren|grote eieren|ei \(alleen (het )?eiwit\)|eiwit van een ei)$/i, n: "Eieren", base: "st", per: {}, life: 21, packs: [[10, "Eieren 10 stuks"], [6, "Eieren 6 stuks"]] },
  { k: "wrap", q: "volkoren wraps", re: /^(?!.*mini).*(wraps?|tortilla'?s?)$/i, n: "Volkoren wraps", base: "st", per: {}, packs: [[8, "Volkoren wraps 8 stuks"]] },
  { k: "melk", q: "halfvolle melk", re: /^(halfvolle |volle )?melk$/i, n: "Halfvolle melk", base: "ml", per: { l: 1000, el: 15 }, packs: [[1000, "Halfvolle melk 1 L"]] },
];
// Which AH shelf (subCategory) a product must come from, so "kipfilet" never becomes sandwich slices and "komkommer" never snack cucumbers or deodorant.
const SHELF = {
  kwark: { q: "magere kwark", cat: /^Magere kwark$/ }, grieks: { q: "griekse yoghurt", cat: /Griekse yoghurt|Kwark met smaak|Magere yoghurt/ }, optimel: { q: "optimel bosvruchten", cat: /yoghurt/i, not: /drinkpakje|knijp/i },
  hut: { q: "huttenkase", cat: /^Cottage cheese$/ }, zspread: { q: "zuivelspread light", cat: /^Zuivelspread$/, not: /hamsterchef|komkommer|aardbei/i }, feta: { q: "feta", cat: /^Feta$/ }, mozz: { q: "mozzarella light", cat: /^Mozzarella$/ },
  parm: { q: "parmigiano reggiano", cat: /Parmezaanse kaas/ }, gkip: { q: "gerookte kipfilet", cat: /Gerookte kip|Kipfilet en kalkoenfilet \(voorverpakt\)/, must: /gerookt|kipreepjes/i },
  spin: { q: "verse spinazie", cat: /^Spinazie \(vers\)$/ }, rucola: { q: "rucola", cat: /^Sla$/, must: /rucola|melange/i }, ijsberg: { q: "ijsbergsla", cat: /^Sla$/, must: /ijsberg/i, not: /melange/i },
  komk: { q: "komkommer", cat: /^Komkommer$/, not: /midi/i }, cherry: { q: "cherrytomaten", cat: /^Tomaten$/, must: /cherry/i }, tomaat: { q: "trostomaten", cat: /^Tomaten$/, not: /cherry|honing|snoep/i },
  champ: { q: "champignons", cat: /^Champignons$/ }, bessen: { q: "blauwe bessen", cat: /^Blauwe bessen( \(diepvries\))?$/ }, baard: { q: "diepvries aardbeien", cat: /^Aardbeien \(diepvries\)$/ },
  rfruit: { q: "diepvries rood fruit", cat: /Fruitmix \(diepvries\)|Frambozen \(diepvries\)|Kersen \(diepvries\)/ }, banaan: { q: "bananen", cat: /^Bananen$/ }, avo: { q: "avocado", cat: /^Avocado$/ },
  appel: { q: "appels", cat: /^(Zakken|Appels los|Schaal)$/, must: /appel|jonagold|elstar|goudrenet|pink lady|kanzi/i }, mmelk: { q: "magere melk", cat: /^Magere melk$/ }, melk: { q: "halfvolle melk", cat: /^Halfvolle melk$/ },
  haver: { q: "havermout", cat: /^Havermout$/ }, cornfl: { q: "cornflakes", cat: /^\(Corn\)flakes$/, must: /cornflakes/i }, rozijn: { q: "rozijnen", cat: /^Rozijnen$/ }, noten: { q: "ongezouten noten", cat: /Notenmix|Cashewnoten|Pecannoten|Hazelnoten|Walnoten|Amandelen/ },
  pita: { q: "volkoren pitabroodjes", cat: /Pitabroodjes/ }, ui: { q: "gele uien", cat: /^Ui$/, not: /rode|gesneden|snipper/i }, rui: { q: "rode uien", cat: /^Ui$/, must: /rode/i, not: /gesneden|snipper/i },
  knof: { q: "knoflook", cat: /^Knoflook$/ }, kip: { q: "kipfilet", cat: /^Kipfilet$|^Kipfiletblokjes en kipfiletreepjes$/, not: /krokant|kipdij|thais|paprika|italiaans|gemarineerd|gekruid|shoarma|roerbak|haasjes|van de haas/i },
  gehakt: { q: "rundergehakt mager", cat: /^Rundergehakt$/ }, zalm: { q: "zalmfilet", cat: /^Zalm \((vers|diepvries)\)$/, not: /gerookt|a\s+la minute|op huid/i },
  rijst: { q: "zilvervliesrijst", cat: /^Zilvervliesrijst$/, not: /kant-en-klaar|builtje|minuutje|panklaar|pandan|parboiled/i }, pasta: { q: "volkoren pasta", cat: /^(Spaghetti|Penne|Fusilli, casarecce|Macaroni|Tagliatelle, pappardelle|Rigatoni)$/ },
  paprika: { q: "paprika", cat: /^Paprika$/, not: /blokjes|puntpaprika|buitenbeentjes/i }, wortel: { q: "winterpeen", cat: /^Wortel en peen$/ }, broc: { q: "broccoli", cat: /^Broccoli$/, not: /bimi/i }, courg: { q: "courgette", cat: /^Courgette$/ },
  prei: { q: "prei", cat: /^Prei$/ }, citroen: { q: "citroen", cat: /^Citroenen$/ }, kokos: { q: "kokosmelk light", cat: /^Kokosmelk$/ }, room: { q: "kookroom light", cat: /^Kookroom$/ },
  passata: { q: "passata", cat: /Gezeefde tomaten, frito, passata/, must: /passata|gezeefd/i }, tblik: { q: "tomatenblokjes", cat: /^Tomatenblokjes$|^Gepelde tomaten$/ }, kaas: { q: "geraspte kaas 30+", cat: /^Geraspte kaas$/ },
  ei: { q: "eieren", cat: /eieren$/i }, wrap: { q: "volkoren wraps", cat: /Taco, tortilla, wrap, burrito/, must: /volkoren/i },
};
CANON.forEach((g) => Object.assign(g, SHELF[g.k] || {}));
const NOT_PLAIN = /biologisch|\bbio\b|excellent|finest|grootverpakking voordeel|hamsterchef/i;
function shelfFor(g, prods) {
  if (!g.cat) return [];
  const ok = prods.filter((p) => !p.vb && g.cat.test(p.sub || "") && (!g.must || g.must.test(p.title)) && !(g.not && g.not.test(p.title)));
  const plain = ok.filter((p) => !NOT_PLAIN.test(p.title)); return plain.length ? plain : ok;
}

const PROD_CANON = { ei: "ei", wrap: "wrap", kwark: "kwark", hut: "hut", tomaat: "cherry", komk: "komk", banaan: "banaan", appel: "appel", haver: "haver", fruit: "rfruit", noten: "noten", kip: ["gkip", 10] };
const pcan = (pk) => { const v = PROD_CANON[pk]; return v ? (Array.isArray(v) ? { k: v[0], f: v[1] } : { k: v, f: 1 }) : null; };
function canonOf(name, q, unit) {
  const nm = String(name || "").toLowerCase().trim(); const g = CANON.find((c) => c.re.test(nm)); if (!g) return null;
  const u = String(unit || "").toLowerCase().trim().replace(/\.$/, ""); let amt = Number(q);
  if (!isFinite(amt) || q == null) amt = g.base === "st" ? 1 : NaN;
  else if (!u && g.base !== "st") { const pc = g.per[""] != null ? g.per[""] : g.per.st; if (pc == null) return null; amt = amt * pc; }
  else if (!u || u === g.base || ((u === "stuk" || u === "stuks") && g.base === "st") || (u === "gram" && g.base === "g")) amt = amt;
  else if (g.per[u] != null) amt = amt * g.per[u];
  else return null; // unknown unit: keep separate
  return isFinite(amt) ? { g, amt } : null;
}
/* ================= Zuinig plannen =================
   Ingredients are grouped through CANON (with shelf life). The week planner prefers combinations that share ingredients,
   so one big pack covers several meals while it is still fresh; the shopping summary says what is left over and where it fits. */
function ingGroups(r, f) { // recipe (BD format) -> Map(groupKey -> amount in base unit)
  const m = new Map(); (r.ing || []).forEach(([n, q, u]) => { if (q == null) return; const c = canonOf(n, q * f, BD_U[u] || u); if (c && c.g) m.set(c.g.k, (m.get(c.g.k) || 0) + c.amt); else if (!/^(water|stevia|peper|zout)$/i.test(n)) m.set("~" + n.toLowerCase(), (m.get("~" + n.toLowerCase()) || 0) + 1); });
  return m;
}
const gByK = (k) => CANON.find((g) => g.k === k);
function basketCost(need) { // lower = fewer things to buy and less thrown away
  let c = 0; need.forEach((amt, k) => { if (k[0] === "~") { c += /kruiden|poeder|kaneel|honing|bakpoeder|mosterd|saus|olie|zaad|pitten|aroma/.test(k) ? 0.25 : 1; return; }
    const g = gByK(k); if (!g) { c += 1; return; } if (g.pantry) { c += 0.35; return; }
    const packs = packFor(g, amt); const tot = packs.reduce((a, p) => a + ((g.packs.find((s) => s[1] === p.label) || [0])[0]) * p.n, 0); const waste = Math.max(0, tot - amt);
    c += 0.6 + 0.4 * packs.reduce((a, p) => a + p.n, 0) + 1.4 * (tot ? waste / tot : 0); });
  return c;
}
function addNeed(a, b, times = 1) { b.forEach((v, k) => a.set(k, (a.get(k) || 0) + v * times)); return a; }
// Best week of breakfasts, lunches and snacks for someone on Broodje Dunner: two breakfasts, a lean and a richer lunch, two snacks,
// chosen together with the dinners so they share as many ingredients (and packs) as possible.
const bdPlanCache = new Map();
function bdWeekPlan(key, person) {
  if (!S.bd) return null; const days = daysOf(key);
  const sig = [key, person, (S.bd.v || 1), WEEK.map((k) => (days[k] && !days[k].dinnerOff && days[k].recipeId) || "-").join(","), WEEK.map((k) => (atOffice(person, k) ? 1 : 0)).join("")].join("|");
  if (bdPlanCache.has(sig)) return bdPlanCache.get(sig);
  const base = new Map(); WEEK.forEach((k) => { const d = days[k]; const r = d && !d.dinnerOff && BDI[d.recipeId]; if (r) addNeed(base, ingGroups(r, persOf(d) / (r.n || 2))); });
  const anyOffice = WEEK.some((k) => atOffice(person, k));
  const B = bdList("ontbijt").filter((x) => x.fat === "mager" && (!anyOffice || x.go || x.bd.min <= 5));
  const LA = bdList("lunch").filter((x) => !anyOffice || x.go); const LM = LA.filter((x) => x.fat === "mager"), LV = LA.filter((x) => x.fat !== "mager");
  const SN = (S.bd.snacks || []).filter((x) => x.fat === "mager").map(bdMeal);
  const per = (x) => ingGroups(x.bd || x, 1 / ((x.bd || x).n || 1));
  const G = new Map(); B.concat(LA, SN).forEach((x) => G.set(x.id, per(x)));
  const rot = seeded(key + person); let best = null;
  for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) for (const lm of LM) for (const lv of LV) {
    const n = new Map(base); addNeed(n, G.get(B[i].id), 4); addNeed(n, G.get(B[j].id), 3); addNeed(n, G.get(lm.id), 4); addNeed(n, G.get(lv.id), 3);
    const c = basketCost(n) + ((i + j + LM.indexOf(lm) + rot) % 7) * 0.01; // tiny tie-breaker so weeks differ
    if (!best || c < best.c) best = { c, b: [B[i], B[j]], l: [lm, lv], need: n };
  }
  if (!best) return null;
  let sb = null; for (let i = 0; i < SN.length; i++) for (let j = i + 1; j < SN.length; j++) { const n = addNeed(addNeed(new Map(best.need), G.get(SN[i].id), 7), G.get(SN[j].id), 7); const c = basketCost(n) + ((i + j + rot) % 5) * 0.01; if (!sb || c < sb.c) sb = { c, s: [SN[i], SN[j]] }; }
  const plan = { b: best.b, l: best.l, s: sb ? sb.s : SN.slice(0, 2) };
  bdPlanCache.set(sig, plan); if (bdPlanCache.size > 40) bdPlanCache.delete(bdPlanCache.keys().next().value);
  return plan;
}
// Which ingredient groups does an option share with what is already planned this week?
function weekGroups(key, skipSlot, person) {
  const s = new Set(); const days = daysOf(key);
  WEEK.forEach((k) => { const d = days[k]; const r = d && !d.dinnerOff && BDI[d.recipeId]; if (r) ingGroups(r, 1).forEach((v, g) => g[0] !== "~" && s.add(g));
    ["ontbijt", "lunch", "snack1", "snack2"].forEach((sl) => { if (sl === skipSlot) return; SLOTS.forEach((p) => { const it = planMeal(key, k, sl, p).item; if (!it) return; if (it.bd) ingGroups(it.bd, 1).forEach((v, g) => g[0] !== "~" && s.add(g)); else Object.keys(it.ing || {}).forEach((pk) => { const c = pcan(pk); if (c) s.add(c.k); }); }); }); });
  return s;
}
function sharedWith(opt, groups) { const out = []; const m = opt.bd ? ingGroups(opt.bd, 1) : new Map(Object.keys(opt.ing || {}).map((pk) => { const c = pcan(pk); return c ? [c.k, 1] : null; }).filter(Boolean));
  m.forEach((v, k) => { if (k[0] !== "~" && groups.has(k)) { const g = gByK(k); if (g && !g.pantry) out.push(g.n.replace(/^Magere Franse /, "").replace(/^Verse /, "").replace(/ light$/, "")); } }); return [...new Set(out)]; }
function packAdvice(x, packs, totOverride) {
  const g = x.g, out = []; const tot = totOverride != null ? totOverride : packs.reduce((a, p) => a + ((g.packs.find((s) => s[1] === p.label) || [0])[0]) * p.n, 0);
  if (x.from.size >= 3) out.push({ kind: "good", t: `♻️ ${packs.reduce((a, p) => a + p.n, 0) === 1 ? "1 verpakking" : "Deze verpakkingen"} voor ${x.from.size} maaltijden` });
  const idx = [...(x.days || [])].map((d) => WEEK.indexOf(d)).filter((i) => i >= 0); const last = idx.length ? Math.max(...idx) : 6;
  const late = idx.filter((i) => i + 1 > g.life).length;
  if (g.life && !g.pantry && last + 1 > g.life && late / Math.max(1, idx.length) >= 0.25) {
    const until = DAYNAME[WEEK[Math.min(6, g.life - 1)]].toLowerCase();
    out.push({ kind: "warn", t: g.freeze ? `❄️ Vers tot ±${until}: vries wat je later in de week gebruikt meteen in` : `⏳ Vers tot ±${until}; je gebruikt het t/m ${DAYNAME[WEEK[last]].toLowerCase()}. Haal de rest halverwege de week${g.tip ? " of neem " + g.tip.split(" houden")[0] : ""}` });
  }
  const waste = tot - x.amt;
  if (!g.pantry && g.life && g.life <= 10 && tot > 0 && waste / tot >= 0.3 && waste > (g.base === "st" ? 0.9 : g.base === "teen" ? 99 : 40)) {
    const used = [...x.from.keys()].join(" ");
    const fits = ((S.bd && S.bd.recipes) || []).filter((r) => ["ontbijt", "lunch"].includes(r.slot) && !used.includes(shortTitle(r.t)) && ingGroups(r, 1).has(g.k)).slice(0, 2).map((r) => r.t);
    out.push({ kind: "left", t: `Je houdt ±${fmtNeed(g, waste)} over${fits.length ? " · past in " + fits.join(" of ") : ""}` });
  }
  return out;
}
/* ================= AH-prijzen vergelijken =================
   For every merged ingredient the summary asks AH for the real products, reads each pack size and picks the cheapest way
   to buy what the week needs (one big pack is often cheaper per kilo than two small ones). */
function parseSize(str, g, title) {
  if (g.k === "wrap") { const t = String(title || ""); const m0 = t.match(/(\d+)\s*x\b/i) || t.match(/(\d+)\s*(stuks|wraps)/i); if (m0) return +m0[1]; const gr = parseFloat(String(str || "").replace(",", ".")); return gr >= 350 ? 6 : gr >= 300 ? 8 : gr > 0 ? 8 : null; }
  const s = String(str || "").toLowerCase().replace(/,/g, ".").replace(/ca\.?\s*/g, ""); let amt = null, unit = null, m;
  if ((m = s.match(/(\d+)\s*x\s*(\d+(?:\.\d+)?)\s*(kg|g|gram|ml|cl|l|liter|stuks?|st)\b/))) { amt = +m[1] * +m[2]; unit = m[3]; }
  else if ((m = s.match(/(\d+(?:\.\d+)?)\s*(kg|g|gram|ml|cl|l|liter)\b/))) { amt = +m[1]; unit = m[2]; }
  else if ((m = s.match(/(\d+)\s*(stuks?|st|eieren|plakken|sneetjes|tros|bollen)\b/))) { amt = +m[1]; unit = "st"; }
  else if (/per stuk|^stuk$|^1 stuk/.test(s)) { amt = 1; unit = "st"; }
  else if (/^tros$/.test(s.trim())) { amt = 6; unit = "st"; }
  if (amt == null) return null;
  const toG = { kg: 1000, g: 1, gram: 1, ml: 1, cl: 10, l: 1000, liter: 1000 };
  if (g.base === "g" || g.base === "ml") { if (toG[unit]) return amt * toG[unit]; if (/^st/.test(unit) && g.per.st) return amt * g.per.st; return null; }
  if (g.base === "st") { if (/^st/.test(unit)) return amt; if (toG[unit] && g.per.g) return amt * toG[unit] * g.per.g; return null; }
  if (g.base === "teen") { if (/^st|bollen/.test(unit)) return amt * 10; return null; }
  if (g.base === "blik") return /^st/.test(unit) ? amt : 1;
  return null;
}
function bestBuy(g, need, products) {
  const c = shelfFor(g, products).map((p) => ({ p, a: parseSize(p.size || p.title, g, p.title) })).filter((x) => x.a && x.a > 0 && x.p.now > 0).slice(0, 10);
  if (!c.length) return null; let best = null;
  const life = g.pantry ? 999 : g.life || 30; const tol = g.freeze ? 0.99 : 0.95; const minTot = g.base === "st" ? Math.max(need * tol, need - 0.6) : need * tol; // never short on whole items like eggs
  for (let i = 0; i < c.length; i++) for (let j = i; j < c.length; j++) {
    const A = c[i], B = c[j]; if (i !== j && (A.p.sub || "") !== (B.p.sub || "")) continue; // never mix whole fillets with blokjes etc.
    for (let na = 0; na <= 8; na++) for (let nb = 0; nb <= (i === j ? 0 : 8); nb++) { if (!na && !nb) continue;
      const tot = A.a * na + B.a * nb; if (tot < minTot) continue; const cost = A.p.now * na + B.p.now * nb;
      if (life <= 5 && tot > need * 3 && tot - need > Math.min(A.a, B.a)) continue; // don't buy a mountain of something that spoils in days
      const score = cost + (tot - need) / Math.max(need, 1) * 0.01;
      if (!best || score < best.score) best = { score, cost, tot, items: [[A.p, na], [B.p, nb]].filter((x) => x[1] > 0) };
      if (tot >= minTot) break; } }
  return best;
}
const priceCache = new Map();
async function ahProducts(q) { if (!priceCache.has(q)) priceCache.set(q, ahCall({ action: "products", q, size: 24, sort: "price" }).then((d) => d.products || []).catch(() => { priceCache.delete(q); return null; })); return priceCache.get(q); }
// pick the packs with least waste, then fewest packs (pantry goods: rather one big pack, it keeps)
const packMemo = new Map();
function packFor(g, need) { const mk = g.k + "|" + Math.round(need * 10); const hit = packMemo.get(mk); if (hit) return hit; const res = packFor0(g, need); if (packMemo.size > 5000) packMemo.clear(); packMemo.set(mk, res); return res; }
function packFor0(g, need) {
  const sizes = g.packs; let best = null;
  const tryCombo = (combo) => { const tot = combo.reduce((a, [sz, , n]) => a + sz * n, 0); if (tot < need * 0.95) return; const waste = tot - need, cnt = combo.reduce((a, x) => a + x[2], 0); const ww = g.pantry ? 0.15 : g.life && g.life <= 4 ? 1.2 : 0.8; const score = ww * waste / Math.max(need, 1) + 0.25 * (cnt - 1); if (!best || score < best.score - 1e-9) best = { score, waste, cnt, combo }; };
  for (let a = 0; a <= 6; a++) for (let b = 0; b <= (sizes[1] ? 6 : 0); b++) for (let c = 0; c <= (sizes[2] ? 6 : 0); c++) { const combo = [[sizes[0][0], sizes[0][1], a]].concat(sizes[1] ? [[sizes[1][0], sizes[1][1], b]] : [], sizes[2] ? [[sizes[2][0], sizes[2][1], c]] : []).filter((x) => x[2] > 0); if (combo.length) tryCombo(combo); }
  return best ? best.combo.map(([, label, n]) => ({ label, n })) : [{ label: g.n, n: 1 }];
}
const fmtNeed = (g, amt) => g.base === "g" ? (amt >= 1000 ? fmtQ(Math.round(amt / 100) / 10) + " kg" : fmtQ(Math.round(amt / 10) * 10) + " g") : g.base === "ml" ? fmtQ(Math.round(amt / 10) * 10) + " ml" : fmtQ(Math.round(amt * 10) / 10) + (g.base === "teen" ? " teentjes" : " stuks");
/* ================= Boodschappen per recept doorlopen (swipe) =================
   Per kaart: kopen of al in huis, en per ingrediënt een ander AH-product kiezen (groter, kleiner, diepvries, goedkoper). */
async function shopReview(key, off, onDone) {
  const days = daysOf(key); const plan = planShopping(key); const lab = off === 1 ? "volgende week" : "deze week";
  openSheet(`<h2>Boodschappen ${lab}</h2><p class="small mute">Recepten ophalen…</p><div class="skeleton" style="height:260px;margin-top:12px"></div>`);
  const g = sheetGen; const dins = WEEK.filter((k) => days[k] && days[k].recipeId && !days[k].dinnerOff);
  const res = await Promise.allSettled(dins.map((k) => getRecipe(days[k].recipeId))); if (!sheetLive(g)) return;
  const cards = [];
  res.forEach((r, i) => { if (r.status !== "fulfilled") return; const k = dins[i]; const rc = r.value; const f = (persOf(days[k]) + (plan.extra[k] || 0)) / (rc.servings || 4);
    cards.push({ kind: "recipe", title: rc.title, sub: `${DAYNAME[k]} · ${persOf(days[k]) + (plan.extra[k] || 0)} porties`, image: rc.image || days[k].image,
      items: (rc.ingredients || []).filter((x) => x.name && !/^(kraanwater|water)$/i.test(x.name)).map((x) => ({ name: plainName(x.name), q: x.quantity != null ? scaleQ(x.quantity, x.unit, f) : null, unit: x.unit || "", state: PANTRY_ING.test(x.name) ? "have" : "buy", prod: null, src: `${k} ${shortTitle(rc.title)}`, day: k })) }); });
  cards.push({ kind: "basis", title: "Ontbijt, lunch en tussendoor", sub: "Uit jullie weekplan, in hele verpakkingen", emoji: "🥣", items: plan.basics.filter((b) => !b.stock && !b.bakker).map((b) => ({ name: b.t, q: null, unit: "", state: "buy", prod: null, raw: b.q, pk: b.p, need: b.need, src: b.src || "ontbijt/lunch" })) });
  if (plan.bd && plan.bd.length) cards.push({ kind: "bd", title: "Broodje Dunner", sub: `Ontbijt, lunch en tussendoor van ${SLOTS.filter((x) => plan.bd.some((b0) => String(b0.src).includes(nameOf(x).slice(0, 1) + ":"))).map(nameOf).join(" en ")}`, emoji: "📗",
    items: plan.bd.map((b) => ({ name: /volkoren boterham/i.test(b.name) && b.q ? `${b.name} (${fmtQ(b.q)} sneetjes extra)` : b.name, q: b.q, unit: b.unit, bakker: /volkoren boterham|volkoren bol|^brood/i.test(b.name) || undefined, state: /kaneel|kruiden|stevia|bakpoeder|aroma|poeder|nootmuskaat|mosterd|sojasaus|honing|bouillon/i.test(b.name) ? "have" : "buy", prod: null, src: b.src, raw: b.name, days: b.days })) });
  const bk = plan.basics.filter((b) => b.bakker); if (bk.length) cards.push({ kind: "bakker", title: "Bij de bakker", sub: "Niet via AH · komt apart op je lijst", emoji: "🥖", items: bk.map((b) => ({ name: b.t, q: null, unit: "", state: "buy", prod: null, raw: b.q, bakker: true })) });
  cards.push({ kind: "stock", title: "Voorraadkast", sub: "Alleen aanzetten wat op is", emoji: "🗄", items: plan.basics.filter((b) => b.stock).map((b) => ({ name: b.t, q: null, unit: "", state: "have", prod: null, raw: b.q, pk: b.p, need: b.need })).concat(PANTRY.map((t) => ({ name: t, q: null, unit: "", state: "have", prod: null }))) });
  let i = 0;
  // Progress is kept per week: stopping halfway (or closing the sheet) and coming back resumes with every toggle and swap intact.
  const RK = "bb-review-" + key; const sig = cards.map((c) => c.title + ":" + c.items.map((x) => x.name).join("|")).join("#");
  const saveRev = () => { try { localStorage.setItem(RK, JSON.stringify({ sig, i, at: Date.now(), st: cards.map((c) => c.items.map((x) => [x.state, x.prod || null])) })); } catch (e) {} };
  try { const sv = JSON.parse(localStorage.getItem(RK) || "null"); if (sv && sv.sig === sig && Date.now() - sv.at < 7 * 864e5) { cards.forEach((c, ci) => c.items.forEach((x, xi) => { const v = sv.st[ci] && sv.st[ci][xi]; if (v) { x.state = v[0]; x.prod = v[1]; } })); i = Math.min(sv.i || 0, cards.length - 1); if (i || sv.st.some((a) => a.length)) toast("Verder waar je gebleven was"); } } catch (e) {}
  const qtxt = (it) => it.q != null ? `${fmtQ(it.q)} ${it.unit}`.trim() : "";
  const render = () => { saveRev(); const c = cards[i]; const nBuy = cards.reduce((a, x) => a + x.items.filter((y) => y.state === "buy").length, 0);
    $("#sheetBody").innerHTML = `<div class="rdots">${cards.map((_, j) => `<i class="${j <= i ? "on" : ""}"></i>`).join("")}</div>
      <div class="scard" id="scard">${c.image ? `<img class="scimg" src="${esc(c.image)}" alt="">` : `<div class="scimg ph">${c.emoji || "🍽"}</div>`}
        <div class="schead"><small>${esc(c.sub)}</small><h2>${esc(c.title)}</h2></div>
        <div class="slist">${c.items.map((it, n) => `<div class="srow ${it.state}" data-n="${n}"><button class="sname" data-edit="${n}"><b>${esc(it.prod ? it.prod.title : it.name)}</b><small>${esc(it.prod ? [it.prod.size, it.prod.now != null ? euro(it.prod.now) : ""].filter(Boolean).join(" · ") + " · tik om te wisselen" : [qtxt(it), "tik voor ander product"].filter(Boolean).join(" · "))}</small></button><button class="stog" data-t="${n}">${it.state === "buy" ? "Kopen" : "In huis"}</button></div><div class="spick" id="pick${n}"></div>`).join("") || '<p class="small mute">Niets nodig.</p>'}</div></div>
      <p class="tiny mute" style="text-align:center;margin-top:8px">Swipe of gebruik de knoppen · ${i + 1} van ${cards.length}</p>
      <div class="grid2 wsbar"><button class="btn ghost" id="sPrev">${i ? "Vorige" : "Later verder"}</button><button class="btn" id="sNext">${i < cards.length - 1 ? "Volgende" : "Samenvoegen"}</button></div>`;
    const el = $("#sheetBody");
    el.querySelector(".slist").onclick = async (e) => { const t = e.target.closest("[data-t]"); if (t) { const it = c.items[+t.dataset.t]; it.state = it.state === "buy" ? "have" : "buy"; render(); return; }
      const ed = e.target.closest("[data-edit]"); if (!ed) return; const n = +ed.dataset.edit, it = c.items[n]; const box = $("#pick" + n); if (box.innerHTML) { box.innerHTML = ""; return; }
      const q0 = (it.raw || it.name).replace(/\(.*?\)/g, "").replace(/×.*$/, "").replace(/\b\d+([.,]\d+)?\s*(kg|g|ml|l|stuks?)\b/gi, "").trim();
      const run = async (q) => { box.innerHTML = '<div class="skeleton" style="height:56px"></div>'; try { const d = await ahCall({ action: "products", q, size: 20, sort: "price" }); if (!sheetLive(g)) return;
        box.innerHTML = `<form class="row spq"><input class="grow" value="${esc(q)}" aria-label="Zoek product"><button class="btn sm">Zoek</button></form><div class="chips"><button type="button" data-q="${esc(q)} diepvries">Diepvries</button><button type="button" data-q="${esc(q)} groot">Groter</button><button type="button" data-q="${esc(q)} klein">Kleiner</button><button type="button" data-q="AH ${esc(q)}">Huismerk</button></div>` +
          d.products.slice(0, 6).map((p, j) => `<button class="prow" data-p="${j}">${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy">` : "<span></span>"}<span class="mtxt"><span class="mt">${esc(p.title)}</span><span class="tiny mute">${esc(p.size || "")}${p.perUnit ? " · " + euro(p.perUnit) + "/" + esc(p.perUnitLabel || "") : ""}</span>${p.bonus ? `<span class="bonus">${esc(p.bonusText || "Bonus")}</span>` : ""}</span><span class="pprice num">${euro(p.now)}</span></button>`).join("");
        box.querySelector("form").onsubmit = (ev) => { ev.preventDefault(); run(box.querySelector("input").value.trim()); };
        box.querySelector(".chips").onclick = (ev) => { const qq = ev.target.dataset.q; if (qq) run(qq); };
        box.onclick = (ev) => { const pb = ev.target.closest("[data-p]"); if (!pb) return; it.prod = d.products[+pb.dataset.p]; it.state = "buy"; render(); };
      } catch (er) { box.innerHTML = '<p class="small err">AH reageert even niet.</p>'; } };
      run(q0); };
    $("#sPrev").onclick = () => { if (i) { i--; render(); } else { saveRev(); closeSheet(); toast("Bewaard · je gaat later verder waar je was"); } };
    $("#sNext").onclick = () => { if (i < cards.length - 1) { i++; render(); } else summary(); };
    const sc = $("#scard"); let x0 = null; sc.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    sc.addEventListener("touchend", (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (dx < -70 && i < cards.length - 1) { i++; render(); } else if (dx > 70 && i) { i--; render(); } }, { passive: true });
  };
  // Summary: merge everything that is the same kind of product into whole packs; every line says what it is for
  let lines = null;
  const buildLines = () => { const groups = new Map(), loose = new Map();
    cards.forEach((c) => c.items.forEach((it) => { if (it.state !== "buy") return;
      if (it.bakker) { loose.set("bk" + it.name, { t: "🥖 Bakker: " + it.name, q: it.raw || it.name, n: 1, from: [], bakker: true }); return; }
      if (it.prod) { const k = "p" + it.prod.id; const x = loose.get(k) || { t: `${it.prod.title} ${it.prod.size || ""}`.trim(), q: it.name, prod: it.prod, n: 0, from: [] }; x.n++; if (it.src) x.from.push([it.src, 0]); loose.set(k, x); return; }
      const pc = it.pk && pcan(it.pk); let cg = pc ? { g: CANON.find((g) => g.k === pc.k), amt: (it.need || 0) * pc.f } : canonOf(it.name, it.q, it.unit);
      if (cg && cg.g) { const x = groups.get(cg.g.k) || { g: cg.g, amt: 0, from: new Map(), days: new Set() }; x.amt += cg.amt; const sk = it.src || it.name; x.from.set(sk, (x.from.get(sk) || 0) + cg.amt); (it.days || (it.day ? [it.day] : WEEK)).forEach((d) => x.days.add(d)); groups.set(cg.g.k, x); return; }
      const k = it.name.toLowerCase() + "|" + it.unit; const x = loose.get(k) || { t: it.name, unit: it.unit, q: 0, raw: it.raw || it.name, n: 0, from: [] }; x.q += Number(it.q) || 0; x.n++; if (it.src) x.from.push([it.src, Number(it.q) || 0]); loose.set(k, x); }));
    const out = [];
    groups.forEach((x) => { const packs = packFor(x.g, x.amt); const adv = packAdvice(x, packs); packs.forEach((pk, j) => out.push({ gk: x.g.k, sk: x.g.n, j, grp: j === 0 ? x : null, on: true, t: pk.n > 1 ? `${pk.label} × ${pk.n}` : pk.label, q: x.g.n, merged: j === 0 ? `${fmtNeed(x.g, x.amt)} nodig` : `samen met de regel hierboven`, advice: j === 0 ? adv : null, forWhat: j === 0 ? forText([...x.from].map(([sk, a]) => [sk, x.from.size > 1 ? fmtNeed(x.g, a) : ""])) : "", prod: null })); });
    loose.forEach((x) => out.push(x.prod ? { on: true, t: x.t + (x.n > 1 ? ` × ${x.n}` : ""), q: x.q, prod: x.prod, forWhat0: forText(x.from) } : { on: true, t: x.bakker ? x.t : x.q ? `${x.t} (${fmtQ(x.q)} ${x.unit})`.replace(/\s+\)/, ")") : x.t, q: x.bakker ? x.q : x.raw, merged: x.bakker ? "niet via AH" : "", forWhat: x.bakker ? "" : forText(x.from.map(([sk, q]) => [sk, x.from.length > 1 && q ? `${fmtQ(q)} ${x.unit}`.trim() : ""])), prod: null, bakker: !!x.bakker }));
    return out.sort((a, b) => (a.gk ? 0 : 1) - (b.gk ? 0 : 1) || String(a.sk || a.t).localeCompare(String(b.sk || b.t), "nl") || (a.j || 0) - (b.j || 0)); };
  const summary = () => { if (!lines) lines = buildLines(); const n = lines.filter((l) => l.on).length;
    $("#sheetBody").innerHTML = `<div class="rdots">${cards.map(() => '<i class="on"></i>').join("")}<i class="on"></i></div>
      <h2>Samengevoegd</h2><p class="small mute">Zelfde soort product uit verschillende recepten is samengevoegd tot hele verpakkingen. Tik op een regel om een ander product te kiezen.</p>
      <div class="pricebar" id="priceBar">${priceState.busy ? `<span class="spin"></span> AH-prijzen vergelijken… ${priceState.done}/${priceState.total}` : priceState.total ? `<b>Geschat ${euro(lines.filter((l) => l.on && l.prod && l.prod.now != null).reduce((a, l) => a + l.prod.now * (l.mult || 1), 0))}</b> voor ${lines.filter((l) => l.on && l.prod).length} producten met AH-prijs${priceState.saved > 0.05 ? ` · ±${euro(priceState.saved)} goedkoper door slimme verpakkingen` : ""}` : ""}</div>
      <div class="slist" style="padding:8px 0">${lines.map((l, j) => `<div class="srow ${l.on ? "buy" : "have"}"><button class="sname" data-ed="${j}"><b>${esc(l.prod ? `${l.prod.title} ${l.prod.size || ""}`.trim() + (l.mult > 1 ? ` × ${l.mult}` : "") : l.t)}</b>${l.prod && l.prod.now != null ? `<span class="sprice">${euro(l.prod.now * (l.mult || 1))}${l.prod.perUnit ? ` · ${euro(l.prod.perUnit)}/${l.prod.perUnitLabel || "kg"}` : ""}${l.prod.bonus ? " · bonus" : ""}</span>` : ""}${l.merged || l.forWhat ? `<small>${esc([l.merged, l.forWhat].filter(Boolean).join(" · "))}</small>` : l.prod && l.prod.now != null ? `<small>${euro(l.prod.now)}</small>` : ""}${l.prod && l.forWhat0 && !l.forWhat ? `<small>${esc(l.forWhat0)}</small>` : ""}${l.advice ? l.advice.map((a) => `<em class="sadv ${a.kind}">${esc(a.t)}</em>`).join("") : ""}</button><button class="stog" data-on="${j}">${l.on ? "Kopen" : "Niet"}</button></div><div class="spick" id="lp${j}"></div>`).join("")}</div>
      <div class="grid2 wsbar"><button class="btn ghost" id="sPrev">Vorige</button><button class="btn" id="sDone">Zet ${n} op de lijst</button></div>`;
    const el = $("#sheetBody");
    el.querySelector(".slist").onclick = async (e) => { const t = e.target.closest("[data-on]"); if (t) { lines[+t.dataset.on].on = !lines[+t.dataset.on].on; summary(); return; }
      const ed = e.target.closest("[data-ed]"); if (!ed) return; const j = +ed.dataset.ed, l = lines[j]; const box = $("#lp" + j); if (box.innerHTML) { box.innerHTML = ""; return; }
      const q0 = (l.q || l.t).replace(/\(.*?\)/g, "").replace(/×.*$/, "").trim();
      const run = async (q) => { box.innerHTML = '<div class="skeleton" style="height:56px"></div>'; try { const d = await ahCall({ action: "products", q, size: 20, sort: "price" }); if (!sheetLive(g)) return;
        box.innerHTML = `<form class="row spq"><input class="grow" value="${esc(q)}" aria-label="Zoek product"><button class="btn sm">Zoek</button></form><div class="chips"><button type="button" data-q="${esc(q)} groot">Grootverpakking</button><button type="button" data-q="${esc(q)} diepvries">Diepvries</button><button type="button" data-q="AH ${esc(q)}">Huismerk</button></div>` + d.products.slice(0, 6).map((p, k) => `<button class="prow" data-p="${k}">${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy">` : "<span></span>"}<span class="mtxt"><span class="mt">${esc(p.title)}</span><span class="tiny mute">${esc(p.size || "")}${p.perUnit ? " · " + euro(p.perUnit) + (p.perUnitLabel ? "/" + esc(p.perUnitLabel) : "") : ""}</span>${p.bonus ? `<span class="bonus">${esc(p.bonusText || "Bonus")}</span>` : ""}</span><span class="pprice num">${euro(p.now)}</span></button>`).join("");
        box.querySelector("form").onsubmit = (ev) => { ev.preventDefault(); run(box.querySelector("input").value.trim()); };
        box.querySelector(".chips").onclick = (ev) => { const qq = ev.target.dataset.q; if (qq) run(qq); };
        box.onclick = (ev) => { const pb = ev.target.closest("[data-p]"); if (!pb) return; const n = (l.t.match(/× (\d+)$/) || [])[1]; l.prod = d.products[+pb.dataset.p]; l.mult = n ? +n : 1; l.on = true; l.forWhat0 = l.forWhat0 || l.forWhat; summary(); };
      } catch (er) { box.innerHTML = '<p class="small err">AH reageert even niet.</p>'; } };
      run(q0); };
    $("#sPrev").onclick = () => { lines = null; priceState = { busy: false, done: 0, total: 0, saved: 0 }; i = cards.length - 1; render(); };
    $("#sDone").onclick = finish; if (!priceState.total && !priceState.busy) priceLines(); };
  let priceState = { busy: false, done: 0, total: 0, saved: 0 };
  const priceLines = async () => {
    const gen = g; const jobs = [];
    const seen = new Set(); lines.forEach((l) => { if (l.bakker || l.prod || !l.on) return; if (l.gk && gByK(l.gk) && gByK(l.gk).cat && !seen.has(l.gk) && l.grp) { seen.add(l.gk); jobs.push({ gk: l.gk, x: l.grp }); } });
    if (!jobs.length) return; priceState = { busy: true, done: 0, total: jobs.length, saved: 0 }; summary();
    const work = async (job) => {
      try {
        if (job.gk) { const x = job.x, gg = x.g; const prods = await ahProducts(gg.q || gg.n); if (!prods || !sheetLive(gen)) return; const bb = bestBuy(gg, x.amt, prods); if (!bb) return;
          if (lines.some((l) => l.gk === job.gk && l.prod)) return; // the user picked something meanwhile
          const first = lines.find((l) => l.gk === job.gk && l.grp); const at = lines.indexOf(first);
          // what the simple "fixed pack" plan would have cost, to show the saving
          const sh = shelfFor(gg, prods).filter((p) => parseSize(p.size, gg, p.title)); const naive = sh.length ? bestBuy(gg, x.amt, sh.sort((a, b2) => parseSize(a.size, gg, a.title) - parseSize(b2.size, gg, b2.title)).slice(0, 1)) : null; if (naive && naive.cost > bb.cost) priceState.saved += naive.cost - bb.cost;
          const nl = bb.items.map(([p, n], j2) => ({ gk: job.gk, grp: j2 === 0 ? x : null, on: true, t: `${p.title} ${p.size || ""}`.trim(), q: gg.n, prod: p, mult: n, auto: true, merged: j2 === 0 ? `${fmtNeed(gg, x.amt)} nodig · je koopt ${gg.base === "st" ? `±${Math.round(bb.tot)} stuks` : fmtNeed(gg, bb.tot)}` : "samen met de regel hierboven", advice: j2 === 0 ? packAdvice(x, bb.items.map(([, n]) => ({ label: "", n })), bb.tot) : null, forWhat: j2 === 0 ? first.forWhat : "", forWhat0: j2 === 0 ? first.forWhat : "" }));
          lines = lines.filter((l) => l.gk !== job.gk); lines.splice(Math.max(0, at), 0, ...nl);
        } else { const l = job.line; const q = String(l.q || l.t).replace(/\(.*?\)/g, "").replace(/×.*$/, "").trim(); if (!q || q.length < 3) return; const prods = await ahProducts(q); if (!prods || !prods.length || !sheetLive(gen) || l.prod) return;
          l.prod = prods[0]; l.mult = 1; l.auto = true; l.forWhat0 = l.forWhat0 || l.forWhat; }
      } finally { priceState.done++; if (sheetLive(gen) && $("#priceBar")) summary(); }
    };
    const queue = jobs.slice(); await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await work(queue.shift()); }));
    priceState.busy = false; if (sheetLive(gen) && $("#priceBar")) summary(); };
  const finish = () => { const t = Date.now();
    const items = lines.filter((l) => l.on).map((l) => l.prod ? { id: newId(), t: `${l.prod.title} ${l.prod.size || ""}`.trim() + (l.mult > 1 ? ` × ${l.mult}` : ""), q: l.q, productId: l.prod.id, price: l.prod.now != null ? Math.round(l.prod.now * (l.mult || 1) * 100) / 100 : l.prod.now, qty: l.mult > 1 ? l.mult : undefined, bonus: l.prod.bonus, done: false, at: t + 1, for: [l.merged, l.forWhat0 || l.forWhat].filter(Boolean).join(" · ") || undefined } : { id: newId(), t: l.t, q: l.q, done: false, at: t + 1, bakker: !!l.bakker || undefined, for: [l.merged, l.forWhat].filter(Boolean).join(" · ") || undefined });
    try { localStorage.removeItem("bb-review-" + key); } catch (e) {} S.shopClear = t; save("shared/shopmeta", { clearedAt: t }); mutateMenu((m) => { m.shopping = items; }); closeSheet(); toast(`Lijst klaar: ${items.length} items`); if (onDone) setTimeout(() => onDone(items.length), 450); else { S.tab = "menu"; draw(); } };
  render();
}
async function weekShopSheet(key, off, onDone) {
  const days = daysOf(key); const plan = planShopping(key);
  const dins = WEEK.filter((k) => days[k] && days[k].recipeId && !days[k].dinnerOff); const ids = dins.map((k) => days[k].recipeId);
  openSheet(`<h2>Boodschappen ${off === 1 ? "volgende week" : "deze week"}</h2><p class="small mute">Ingrediënten ophalen uit ${ids.length} recepten…</p><div class="skeleton" style="height:160px;margin-top:12px"></div>`);
  const g = sheetGen; const agg = new Map();
  const results = await Promise.allSettled(ids.map((id) => getRecipe(id)));
  results.forEach((r, ri) => { if (r.status !== "fulfilled") return; const f = (persOf(days[dins[ri]]) + (plan.extra[dins[ri]] || 0)) / (r.value.servings || 4); (r.value.ingredients || []).forEach((i) => { if (i.quantity != null) i = { ...i, quantity: scaleQ(i.quantity, i.unit, f) }; if (!i.name || /kraanwater|^water$|zout en peper|^zout$|^peper$/i.test(i.name)) return; const nm = plainName(i.name); const k = nm.toLowerCase() + "|" + (i.unit || ""); const x = agg.get(k) || { name: nm, unit: i.unit || "", q: 0, n: 0 }; x.q += Number(i.quantity) || 0; x.n++; agg.set(k, x); }); });
  if (!sheetLive(g)) return;
  const failed = results.filter((r) => r.status !== "fulfilled").length;
  const ing = [...agg.values()].sort((a, b) => a.name.localeCompare(b.name, "nl")).map((x) => ({ t: `${x.name}${x.q ? ` (${fmtQ(x.q)} ${x.unit})`.replace(/\s+\)/, ")") : ""}`, q: x.name }));
  const have = new Set(shopList().map((x) => x.t.toLowerCase()));
  const row = (t, n, on, extra = "") => `<label class="wsrow"><input type="checkbox" data-n="${n}" ${on ? "checked" : ""}><span>${esc(t)}${extra}</span></label>`;
  const VR = "Voorraad (alleen als het op is)";
  const all = ing.map((x) => ({ ...x, grp: `Avondeten (${dins.length} dagen)` })).concat(plan.basics.filter((b) => !b.stock).map((b) => ({ t: b.t, q: b.q, grp: "Ontbijt, lunch en tussendoor" })), plan.basics.filter((b) => b.stock).map((b) => ({ t: b.t, q: b.q, grp: VR })), PANTRY.map((t) => ({ t, q: t, grp: VR })));
  let html = "", last = "";
  all.forEach((x, n) => { if (x.grp !== last) { html += `<div class="pgt" style="padding:12px 0 4px">${esc(x.grp)}</div>`; last = x.grp; } html += row(x.t, n, x.grp !== VR); });
  $("#sheetBody").innerHTML = `<h2>Boodschappen ${off === 1 ? "volgende week" : "deze week"}</h2><p class="small mute">Uit jullie weekplan${Object.keys(plan.extra).length ? ", inclusief een extra portie voor restjes-lunch" : ""}. Vink uit wat je nog in huis hebt. ${failed ? `${failed} recept(en) konden niet geladen worden.` : ""}</p>
    <div class="wslist">${html}</div>
    <div class="grid2 wsbar"><button class="btn ghost" id="wsAdd">Aanvullen</button><button class="btn" id="wsReplace">Nieuwe lijst</button></div>`;
  const pickd = (at) => [...$("#sheetBody").querySelectorAll("input[data-n]:checked")].map((c) => all[+c.dataset.n]).map((x) => ({ id: newId(), t: x.t, q: x.q, done: false, at }));
  $("#wsAdd").onclick = () => { const items = pickd(Math.max(Date.now(), (S.shopClear || 0) + 1)); const h = new Set(shopList().map((x) => x.t.toLowerCase())); mutateMenu((m) => { items.forEach((i) => { if (!h.has(i.t.toLowerCase())) m.shopping.push(i); }); }); closeSheet(); toast(`${items.length} items op je lijst`); if (onDone) setTimeout(() => onDone(items.length), 450); };
  $("#wsReplace").onclick = () => { const t = Date.now(); const items = pickd(t + 1); S.shopClear = t; save("shared/shopmeta", { clearedAt: t }); mutateMenu((m) => { m.shopping = items; }); closeSheet(); toast(`Nieuwe lijst met ${items.length} items`); if (onDone) setTimeout(() => onDone(items.length), 450); };
}
function dayCard(key, k) {
  const dd = dateOf(key, k); const dlabel = new Date(dd + "T12:00:00").toLocaleDateString("nl-NL", { weekday: "long", day: "numeric", month: "long" });
  const who = (w) => w.length === SLOTS.length ? "" : `<span class="whochip">${esc(w.map((x) => nameOf(x)).join(" + ") || "niemand")}</span>`;
  const rows = PLAN_SLOTS.map((sl) => { const pm = planMeal(key, k, sl);
    if (sl === "diner") { const r = pm.recipe;
      return `<button class="slot diner${pm.off ? " off" : ""}" data-slot="diner">${r && r.image && !pm.off ? `<img src="${esc(r.image)}" alt="" loading="lazy">` : `<span class="si">${PLAN_ICON[sl]}</span>`}<span class="st"><small>${PLAN_NAME[sl]}${pm.off ? "" : ` · ${PERS()} pers.`}</small><b>${pm.off ? "Niet thuis" : esc(r ? r.meal : "Nog niets gekozen")}</b>${!pm.off && r && r.kcal ? `<em>${fmt0(r.kcal)} kcal · ${fmt0(r.protein)} g eiwit p.p.</em>` : ""}</span>${CHEV}</button>`; }
    const per = pm.who.map((x) => [x, planMeal(key, k, sl, x).item]); const diff = !pm.off && per.length > 1 && new Set(per.map((x) => x[1] && x[1].id)).size > 1;
    if (diff) return `<button class="slot" data-slot="${sl}"><span class="si">${(per[0][1] && per[0][1].e) || PLAN_ICON[sl]}</span><span class="st"><small>${PLAN_NAME[sl]}</small>${per.map(([x, it]) => `<b class="pp"><span>${esc(nameOf(x).slice(0, 1))}</span>${esc(it ? it.t : "–")}</b>`).join("")}</span>${CHEV}</button>`;
    return `<button class="slot${pm.off ? " off" : ""}" data-slot="${sl}"><span class="si">${pm.off ? "🚪" : pm.item && pm.item.e || PLAN_ICON[sl]}</span><span class="st"><small>${PLAN_NAME[sl]}</small><b>${pm.off ? "Niet thuis" : esc(pm.item ? pm.item.t : "–")}</b>${!pm.off && pm.item ? `<em>${pm.item.p} g eiwit · ${pm.item.k} kcal${pm.item.prep === "0 min" ? "" : " · " + pm.item.prep}</em>` : ""}${pm.off ? "" : who(pm.who)}${!pm.off && sl !== "ontbijt" && pm.office ? `<span class="wherechip">${pm.where.every((w) => w[1] === "kantoor") ? "💼 mee naar kantoor" : esc(pm.where.map((w) => `${nameOf(w[0])} ${w[1]}`).join(" · "))}</span>` : ""}</span>${CHEV}</button>`; }).join("");
  const bdl = SLOTS.filter(bdOn).map((x) => { const t = bdDayLine(key, k, x); return t ? `<div class="bdline${t.startsWith("⚠") ? " warn" : ""}"><b>${esc(nameOf(x).slice(0, 1))}</b><span>${esc(t)}</span></div>` : ""; }).join("");
  return `<div class="card daycard"><div class="dch"><b>${esc(dlabel.charAt(0).toUpperCase() + dlabel.slice(1))}</b></div>${rows}${bdl}</div>`;
}
function slotSheet(key, k, slot) {
  const pm = planMeal(key, k, slot); const dd = dateOf(key, k); const dname = new Date(dd + "T12:00:00").toLocaleDateString("nl-NL", { weekday: "long", day: "numeric", month: "short" });
  const seg = `<div class="seg" id="ssOff" style="margin-top:12px"><button type="button" data-v="0" class="${pm.off ? "" : "on"}">Thuis</button><button type="button" data-v="1" class="${pm.off ? "on" : ""}">Niet thuis</button></div>`;
  if (slot === "diner") {
    const r = pm.recipe;
    openSheet(`<h2>Avondeten</h2><p class="small mute">${esc(dname.charAt(0).toUpperCase() + dname.slice(1))}</p>${seg}
      <div id="ssBody" style="${pm.off ? "display:none" : ""}">
        ${r ? `<div class="slot diner" style="margin-top:12px;border-radius:14px;background:var(--surface-2)">${r.image ? `<img src="${esc(r.image)}" alt="">` : `<span class="si">🍽</span>`}<span class="st"><b>${esc(r.meal)}</b>${r.kcal ? `<em>${fmt0(r.kcal)} kcal · ${fmt0(r.protein)} g eiwit p.p.</em>` : ""}</span></div>` : `<p class="small" style="margin-top:12px">Nog geen recept gekozen.</p>`}
        <div class="grid2" style="margin-top:12px">${r && r.recipeId ? `<button class="btn ghost" id="ssRecipe">Recept en ingrediënten</button>` : ""}<button class="btn" id="ssOther">${r ? "Ander recept" : "Kies recept"}</button></div>
      </div><p class="tiny mute" style="margin-top:12px">Niet thuis (uit eten, verjaardag, oppas) telt niet mee in de boodschappen.</p>`, (el) => {
      $("#ssOff", el).onclick = (e) => { const b = e.target.closest("[data-v]"); if (!b) return; const v = b.dataset.v === "1"; setMeal(key, k, "diner", { off: v }); $("#ssOff", el).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); $("#ssBody", el).style.display = v ? "none" : ""; };
      const rb = $("#ssRecipe", el); if (rb) rb.onclick = () => recipeSheet(k, r.recipeId, key);
      $("#ssOther", el).onclick = () => recipeSearchSheet(k, "", key, r && r.recipeId);
    }); return;
  }
  const differs = SLOTS.map((x) => planMeal(key, k, slot, x).id); let forP = new Set(differs).size > 1 || bdOn(S.slot) ? S.slot : "samen";
  const optsHTML = () => { const pmx = planMeal(key, k, slot, forP === "samen" ? undefined : forP); let opts = mealOptions(slot, forP === "samen" ? null : forP); const offi = forP === "samen" ? pm.office : atOffice(forP, k);
    if (offi && slot !== "ontbijt") opts = opts.filter((o) => o.go).concat(opts.filter((o) => !o.go));
    return opts.map((o) => `<button class="mopt${o.id === pmx.id ? " sel" : ""}" data-id="${o.id}"><span><b>${esc(o.t)}</b><small>${o.fat ? fatLabel(o.fat) + " · " : ""}${o.go ? "💼 mee te nemen · " : pm.office && slot !== "ontbijt" ? "🏠 alleen thuis · " : ""}${o.prep === "0 min" ? "geen bereiding" : o.prep + " bereiden"}</small>${o.how ? `<i class="how">${esc(o.how)}</i>` : o.bd && o.bd.ing ? `<i class="how">${esc(o.bd.ing.filter((i) => i[1] != null).map((i) => i[0]).slice(0, 6).join(" · "))}</i>` : ""}</span><span class="num">${o.p} g · ${o.k} kcal</span></button>`).join(""); };
  openSheet(`<h2>${PLAN_NAME[slot]}</h2><p class="small mute">${esc(dname.charAt(0).toUpperCase() + dname.slice(1))}</p>${seg}
    <div id="ssBody" style="${pm.off ? "display:none" : ""}">
      ${pm.office && slot !== "ontbijt" ? `<div class="card flat small" style="margin-top:12px">💼 ${esc(pm.where.filter((w) => w[1] === "kantoor").map((w) => nameOf(w[0])).join(" en "))} ${pm.where.filter((w) => w[1] === "kantoor").length > 1 ? "zijn" : "is"} op kantoor: kies iets wat je meeneemt en tussen meetings kunt eten.</div>` : ""}
      <label class="f">Wie eet mee</label><div class="whosel" id="ssWho">${SLOTS.map((x) => `<button type="button" data-w="${x}" class="${pm.who.includes(x) ? "on" : ""}">${esc(nameOf(x))}</button>`).join("")}</div>
      <label class="f">Kies voor</label><div class="forsel" id="ssFor">${[["samen", "Samen hetzelfde"], ...SLOTS.map((x) => [x, nameOf(x)])].map(([v, t]) => `<button type="button" data-f="${v}" class="${forP === v ? "on" : ""}">${esc(t)}${v !== "samen" && bdOn(v) ? " 📗" : ""}</button>`).join("")}</div>
      <div class="stack" style="gap:8px;margin-top:10px" id="ssOpts">${optsHTML()}</div>
      <button class="link small" id="ssAll" style="margin-top:12px">Deze keuze voor de hele week</button>
    </div>`, (el) => {
    let cur = null, who = pm.who.slice();
    const setFor = (id, days) => setWeekDays(key, (w) => { days.forEach((d) => { const day = (w.days[d] = w.days[d] || {}); day.meals = day.meals || {};
      if (forP === "samen") { day.meals[slot] = Object.assign({}, day.meals[slot] || {}, { id }); SLOTS.forEach((x) => delete day.meals[slot + "@" + x]); } else day.meals[slot + "@" + forP] = { id }; }); });
    $("#ssOff", el).onclick = (e) => { const b = e.target.closest("[data-v]"); if (!b) return; const v = b.dataset.v === "1"; setMeal(key, k, slot, { off: v }); $("#ssOff", el).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); $("#ssBody", el).style.display = v ? "none" : ""; };
    $("#ssWho", el).onclick = (e) => { const b = e.target.closest("[data-w]"); if (!b) return; const w = b.dataset.w; who = who.includes(w) ? who.filter((x) => x !== w) : who.concat([w]); if (!who.length) { setMeal(key, k, slot, { off: true, who: SLOTS }); closeSheet(); toast("Niemand eet mee: op niet thuis gezet"); return; } b.classList.toggle("on"); setMeal(key, k, slot, { who }); };
    $("#ssFor", el).onclick = (e) => { const b = e.target.closest("[data-f]"); if (!b) return; forP = b.dataset.f; cur = null; $("#ssFor", el).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); $("#ssOpts", el).innerHTML = optsHTML(); };
    $("#ssOpts", el).onclick = (e) => { const b = e.target.closest("[data-id]"); if (!b) return; cur = b.dataset.id; setFor(cur, [k]); el.querySelectorAll("#ssOpts .mopt").forEach((x) => x.classList.toggle("sel", x === b)); toast(forP === "samen" ? "Aangepast" : `Aangepast voor ${nameOf(forP)}`); };
    $("#ssAll", el).onclick = () => { const id = cur || planMeal(key, k, slot, forP === "samen" ? undefined : forP).id; setFor(id, WEEK); closeSheet(); toast(`${PLAN_NAME[slot]}: hele week hetzelfde${forP === "samen" ? "" : " voor " + nameOf(forP)}`); };
  });
}
/* ================= Zondag-ritueel: plan je week in 4 stappen ================= */
function ritualKey() { const wd = WD[new Date().getDay()]; return ["vr", "za", "zo"].includes(wd) ? weekKey(1) : weekKey(0); }
function weekPlanned(key) { const w = S.menu && S.menu.weeks && S.menu.weeks[key]; return !!(w && w.planned); }
function weekStats(endDate = today()) {
  const p = P(); const days = []; for (let i = 6; i >= 0; i--) { const d = new Date(endDate + "T12:00:00"); d.setDate(d.getDate() - i); days.push(ymd(d)); }
  const kg = (lo, hi) => { const a = S.w.filter((x) => { const n = dBetween(x.date, endDate); return n >= lo && n < hi; }); return a.length ? a.reduce((s, x) => s + x.kg, 0) / a.length : null; };
  const prot = days.filter((d) => ((S.c[d] || {}).food || []).reduce((a, f) => a + (f.p || 0), 0) >= (p.protein || 999) || (S.c[d] && S.c[d].prot)).length;
  const train = days.filter((d) => trainedOn(d)).length; const scores = days.map((d) => dayScore(d).pct);
  const best = days[scores.indexOf(Math.max(...scores))];
  return { now: kg(0, 7), prev: kg(7, 14), prot, train, avgScore: Math.round((scores.reduce((a, b) => a + b, 0) / 7) * 100), best };
}
// Recipe categories for a varied week
const CATS = [["pasta", /pasta|spaghetti|penne|lasagne|macaroni|gnocchi|tagliatelle|fusilli|orzo|ravioli/i, "Pasta", "🍝"], ["vis", /vis|zalm|kabeljauw|tonijn|garnal|pangasius|koolvis|makreel|forel|scampi/i, "Vis", "🐟"], ["wrap", /wrap|tortilla|taco|burrito|quesadilla|pizza|fajita|pita/i, "Wraps & pizza", "🌯"], ["soep", /soep/i, "Soep", "🍲"], ["aardappel", /stamppot|aardappel|krieltjes|ovenschotel|puree|zoete aardappel/i, "Aardappel & oven", "🥔"], ["rijst", /rijst|nasi|risotto|bami|noedel|wok|curry|poké|poke/i, "Rijst, wok & curry", "🍛"], ["vega", /vega|linzen|bonen|kikkererwt|tofu|tempeh|falafel|halloumi|chili sin/i, "Vegetarisch", "🥦"], ["vlees", /gehakt|rund|burger|varken|lams|biefstuk|worst|shoarma|kebab/i, "Vlees", "🍖"], ["kip", /kip/i, "Kip", "🍗"]];
const catOf = (t) => { const c = CATS.find((x) => x[1].test(String(t || ""))); return c ? c[0] : "overig"; };
const catLabel = (c) => (CATS.find((x) => x[0] === c) || [0, 0, "Overig"])[2];
const catIcon = (c) => (CATS.find((x) => x[0] === c) || [0, 0, 0, "🍽"])[3];
const VARIETY_Q = ["kip groenten oven", "zalm uit de oven", "vegetarische curry", "pasta groente", "wraps kip", "ovenschotel", "nasi", "linzen", "vis traybake", "chili", "stamppot", "wokgerecht kip", "kikkererwten", "gnocchi", "mexicaanse ovenschotel"];
async function varietyIdeas(k, n, exclude, block) {
  const bad = avoidWords(); const out = []; const seen = new Set(exclude || []);
  const qs = THEMES[k].concat(VARIETY_Q.slice().sort(() => Math.random() - 0.5)).slice(0, 9);
  for (const q of qs) { if (out.length >= n) break;
    let d; try { d = searchCache[q] || (searchCache[q] = await ahCall({ action: "recipes", q, size: 16 })); } catch (e) { continue; }
    const ok = d.recipes.filter((r) => !seen.has(r.id) && !block.has(catOf(r.title)) && !bad.some((w) => r.title.toLowerCase().includes(w)));
    const fit = ok.filter((r) => r.nutrition && r.nutrition.kcal && r.nutrition.kcal <= 700 && (r.nutrition.protein || 0) >= 20);
    const pool = (fit.length ? fit : ok).slice(0, 6).sort(() => Math.random() - 0.5);
    for (const r of pool) { if (out.length >= n) break; if (out.some((o) => catOf(o.title) === catOf(r.title)) && out.length < n - 1) continue; out.push(r); seen.add(r.id); } }
  return out;
}
// Swipe through breakfast/lunch ideas per person; liking one asks "how many days?" until each person's week is full. Undo restores the last choice.
function pickMealsStep(slot, key, label, dots, next, back) {
  const daysN = 7; let oi = 0; let cnt = slot === "lunch" ? 3 : 4;
  const filled = { jeroen: Array(7).fill(null), partner: Array(7).fill(null) }; const hist = []; /* index = weekday; null = still to choose */ let who = anyBd() ? S.slot : "samen";
  // what was chosen earlier (also when you come back with "Terug") stays chosen
  const OFF = "__off";
  { const dd = daysOf(key); SLOTS.forEach((p) => { WEEK.forEach((k, j) => { const m = (dd[k] && dd[k].meals) || {}; const st = m[slot] || {}; if (st.off || (st.who && !st.who.includes(p))) { filled[p][j] = OFF; return; } const id = (m[slot + "@" + p] && m[slot + "@" + p].id) || st.id; if (id && mealById(id)) filled[p][j] = id; }); }); }
  const nFill = (p) => filled[p].filter(Boolean).length; const anyFill = () => SLOTS.some((p) => nFill(p));
  const setCells = (ch) => { ch.forEach(([p, j, v]) => { filled[p][j] = v; }); }; // ch: [person, day, newValue]; hist keeps the old values
  const fillNext = (ps, m, v) => { const ch = []; ps.forEach((p) => { let n = 0; for (let j = 0; j < 7 && n < m; j++) if (!filled[p][j]) { ch.push([p, j, filled[p][j]]); filled[p][j] = v; n++; } }); return ch; };
  const wg0 = weekGroups(key, slot);
  const reuse = (o) => { const g = new Set(wg0); SLOTS.forEach((p) => filled[p].forEach((id) => { if (!id) return; const m = mealById(id); if (m && m.bd) ingGroups(m.bd, 1).forEach((v, k) => g.add(k)); })); return sharedWith(o, g); };
  const sortOpts = (a) => { const bdP = who !== "samen" && bdOn(who); const sc = new Map(a.map((o, i) => [o.id, Math.min(3, reuse(o).length) * 1.2 + (o.fat === "mager" ? (slot === "ontbijt" ? 3 : 0.8) : 0) - i * 0.05 - (o.bd && !bdP ? 8 : 0)])); return a.slice().sort((x, y) => sc.get(y.id) - sc.get(x.id)); };
  let opts = sortOpts(mealOptions(slot, who === "samen" ? null : who));
  const ppl = () => (who === "samen" ? SLOTS.slice() : [who]);
  const left = () => Math.min(...ppl().map((p) => daysN - nFill(p)));
  const allFull = () => SLOTS.every((p) => nFill(p) >= daysN);
  const sum = (p) => { const f = filled[p].filter(Boolean); return f.length ? [...new Set(f)].map((id) => { const m = mealById(id); return `${id === OFF ? "🚪" : m ? m.e : "·"} ${f.filter((x) => x === id).length}×`; }).join(" ") : "nog niets"; };
  const paint = () => { const el = $("#sheetBody"); if (!el) return; const o = opts[oi]; const L = left();
    el.innerHTML = `${dots}<h2>${slot === "ontbijt" ? "Ontbijt" : "Lunch"} ${label}</h2>
      <div class="forsel">${[["samen", "Samen"], ...SLOTS.map((p) => [p, nameOf(p)])].map(([v, t]) => `<button class="${who === v ? "on" : ""}" data-who="${v}">${esc(t)}</button>`).join("")}</div>
      <div class="dgrid">${SLOTS.map((p) => `<div class="dgrow${ppl().includes(p) ? "" : " dim"}"><b>${esc(nameOf(p).slice(0, 1))}</b>${WEEK.map((k, j) => { const v = filled[p][j]; const m = v && v !== OFF ? mealById(v) : null; return `<button class="dgc${v === OFF ? " off" : m ? " set" : ""}" data-p="${p}" data-j="${j}" title="${esc(m ? m.t : v === OFF ? "niet thuis" : "nog kiezen")}"><small>${k}</small><span>${v === OFF ? "🚪" : m ? m.e : "·"}</span></button>`; }).join("")}</div>`).join("")}<p class="tiny mute dghint">Tik een dag: niet thuis of leeg. ✓ vult de eerste lege dagen.</p></div>
      ${L > 0 && o ? `<div class="daysel"><span>Hoeveel dagen${who === "samen" ? " samen" : " voor " + esc(nameOf(who))}?</span><div class="stepper"><button type="button" id="cMin">−</button><b class="num" id="cN">${Math.min(cnt, L)}</b><button type="button" id="cPlus">+</button></div></div><div class="tcard mcard" id="tcard"><div class="tph">${o.e || "🍽"}</div><div class="tcb"><span class="tcat">${o.fat ? `<i class="fat ${o.fat}">${fatLabel(o.fat)}</i> ` : ""}${o.prep === "0 min" ? "geen bereiding" : o.prep}${o.go ? " · mee te nemen" : ""}${/boterham|brood/i.test(o.t) ? " · bakkersbrood" : ""}${o.book ? " · e-book " + o.book : ""}</span><h3>${esc(o.t)}</h3><span class="tiny">${o.p} g eiwit · ${o.k} kcal</span>${o.how ? `<p class="small" style="color:#cfe3de;margin-top:8px">${esc(o.how)}</p>` : o.bd && o.bd.ing ? `<p class="small" style="color:#cfe3de;margin-top:8px">${esc(o.bd.ing.filter((i) => i[1] != null).map((i) => i[0]).slice(0, 6).join(" · "))}</p>` : ""}${(() => { const r = reuse(o); return r.length ? `<p class="reuse">♻️ Deelt ${esc(r.slice(0, 3).join(", ").toLowerCase())} met de rest van je week</p>` : ""; })()}</div><div class="tstamp yes">JA</div><div class="tstamp no">NEE</div></div>
      <div class="tbtns"><button class="tb undo" id="tUndo" aria-label="Ongedaan maken" ${hist.length ? "" : "disabled"}>↶</button><button class="tb no" id="tNo" aria-label="Nee">✕</button><button class="tb off" id="tAway">Niet thuis</button><button class="tb yes" id="tYes" aria-label="Ja">✓</button></div>${ppl().some(bdOn) ? `<button class="link small smartfill" id="pSmart">♻️ Slim vullen: zo min mogelijk boodschappen</button>` : ""}`
      : L > 0 ? `<div class="card flat small">Alle ideeën gezien. <button class="link small" id="tAgain">Opnieuw bekijken</button></div>${hist.length ? `<button class="link small" id="tUndo" style="margin-top:8px">↶ Laatste keuze ongedaan maken</button>` : ""}`
      : `<div class="card flat" style="text-align:center"><div style="font-size:34px">✅</div><b>${allFull() ? "Week gevuld" : esc(ppl().map(nameOf).join(" en ")) + " zit vol"}</b>${allFull() ? "" : `<p class="small mute">Tik hierboven op ${esc(SLOTS.filter((p) => nFill(p) < daysN).map(nameOf).join(" of "))} om verder te kiezen.</p>`}</div>${hist.length ? `<button class="link small" id="tUndo" style="margin-top:8px">↶ Laatste keuze ongedaan maken</button>` : ""}`}
      ${ppl().some((p) => nFill(p)) ? `<button class="link small" id="tReset" style="display:block;margin:10px auto 0">Opnieuw kiezen voor ${esc(ppl().filter((p) => nFill(p)).map(nameOf).join(" en "))}</button>` : ""}
      ${!allFull() && anyFill() ? `<button class="link small" id="pBack" style="display:block;margin:10px auto 0">← Terug</button>
      <div class="grid2 wsbar"><button class="btn ghost" id="pRestOff">Rest niet thuis</button><button class="btn" id="pNext">Rest: voorstel</button></div>` : `<div class="grid2 wsbar"><button class="btn ghost" id="pBack">Terug</button><button class="btn" id="pNext">Volgende</button></div>`}`;
    el.querySelector(".dgrid").onclick = (e) => { const b = e.target.closest("[data-j]"); if (!b) return; const p = b.dataset.p, j = +b.dataset.j; const v = filled[p][j]; const nv = v ? null : OFF; hist.push({ oi, ch: [[p, j, v]] }); filled[p][j] = nv; paint(); if (v && v !== OFF) toast(`${WEEK[j]} weer leeg · ↶ om terug te zetten`); };
    el.querySelector(".forsel").onclick = (e) => { const b = e.target.closest("[data-who]"); if (b && b.dataset.who !== who) { who = b.dataset.who; opts = sortOpts(mealOptions(slot, who === "samen" ? null : who)); oi = 0; paint(); } };
    const n = () => Math.min(cnt, left());
    const cm = $("#cMin"); if (cm) { cm.onclick = () => { cnt = Math.max(1, n() - 1); $("#cN").textContent = n(); }; $("#cPlus").onclick = () => { cnt = Math.min(left(), n() + 1); $("#cN").textContent = n(); }; }
    const go = (yes) => { const c = $("#tcard"); if (c) { c.style.transition = "transform .25s, opacity .25s"; c.style.transform = `translateX(${yes ? 120 : -120}%) rotate(${yes ? 12 : -12}deg)`; c.style.opacity = 0; }
      const m = n(); const ps = ppl(); setTimeout(() => { hist.push({ oi, ch: yes ? fillNext(ps, m, o.id) : [] }); oi++; paint(); }, 220); };
    const rs = $("#tReset"); if (rs) rs.onclick = () => { const ch = []; ppl().forEach((p) => filled[p].forEach((v, j) => { if (v) { ch.push([p, j, v]); filled[p][j] = null; } })); if (ch.length) hist.push({ oi, ch, restore: true }); oi = 0; paint(); };
    const un = $("#tUndo"); if (un) un.onclick = () => { const h = hist.pop(); if (!h) return; setCells(h.ch); oi = h.oi; paint(); toast(h.restore ? "Keuzes terug" : h.ch.length ? "Keuze teruggezet" : "Idee terug"); };
    const ta2 = $("#tAway"); if (ta2) ta2.onclick = () => { const m = n(); const ps = ppl(); hist.push({ oi: oi, ch: fillNext(ps, m, OFF) }); paint(); toast(`${m} ${m === 1 ? "dag" : "dagen"} niet thuis`); };
    const tn = $("#tNo"); if (tn) { tn.onclick = () => go(false); $("#tYes").onclick = () => go(true);
      const c = $("#tcard"); let x0 = null, dx = 0; c.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; c.style.transition = "none"; }, { passive: true });
      c.addEventListener("touchmove", (e) => { if (x0 == null) return; dx = e.touches[0].clientX - x0; c.style.transform = `translateX(${dx}px) rotate(${dx / 18}deg)`; c.classList.toggle("lyes", dx > 40); c.classList.toggle("lno", dx < -40); }, { passive: true });
      c.addEventListener("touchend", () => { if (x0 == null) return; x0 = null; if (dx > 90) go(true); else if (dx < -90) go(false); else { c.style.transition = "transform .2s"; c.style.transform = ""; c.classList.remove("lyes", "lno"); } dx = 0; }, { passive: true }); }
    const ta = $("#tAgain"); if (ta) ta.onclick = () => { oi = 0; paint(); };
    const sm = $("#pSmart"); if (sm) sm.onclick = () => { let added = 0; ppl().filter(bdOn).forEach((p) => { const wp = bdWeekPlan(key, p); if (!wp) return; const ch = [];
        filled[p].forEach((v, j) => { if (v) return; ch.push([p, j, v]); filled[p][j] = (slot === "ontbijt" ? (j < 4 ? wp.b[0] : wp.b[1]) : j % 2 ? wp.l[1] : wp.l[0]).id; });
        if (ch.length) { hist.push({ oi, ch }); added += ch.length; } });
      paint(); if (added) toast("Gekozen op gedeelde ingrediënten: minder verpakkingen, minder weggooien"); };
    $("#pBack").onclick = back;
    const ro = $("#pRestOff"); if (ro) ro.onclick = () => { SLOTS.forEach((p) => { if (!nFill(p)) return; filled[p].forEach((v, j) => { if (!v) filled[p][j] = OFF; }); }); $("#pNext").onclick(); };
    $("#pNext").onclick = () => {
      if (anyFill()) { const F = {}; SLOTS.forEach((p) => { F[p] = filled[p].slice(); });
        setWeekDays(key, (w) => { WEEK.forEach((k, j) => { const ids = {}, away = []; SLOTS.forEach((p) => { if (F[p][j] === OFF) away.push(p); else if (F[p][j]) ids[p] = F[p][j]; }); if (!Object.keys(ids).length && !away.length) return;
          const d = (w.days[k] = w.days[k] || {}); d.meals = d.meals || {};
          { const st = (d.meals[slot] = d.meals[slot] || {}); const touched = SLOTS.filter((p) => F[p][j]); const who = SLOTS.filter((p) => (touched.includes(p) ? !away.includes(p) : !(st.who && !st.who.includes(p)) && !st.off));
            if (!who.length) { st.off = true; st.who = SLOTS.slice(); } else { st.off = false; st.who = who; } away.forEach((p) => delete d.meals[slot + "@" + p]); }
          if (!Object.keys(ids).length) return;
          if (SLOTS.every((p) => ids[p])) { const base = ids[SLOTS[0]]; d.meals[slot] = Object.assign({}, d.meals[slot] || {}, { id: base });
            SLOTS.forEach((p) => { if (ids[p] !== base) d.meals[slot + "@" + p] = { id: ids[p] }; else delete d.meals[slot + "@" + p]; }); }
          else SLOTS.forEach((p) => { if (ids[p]) d.meals[slot + "@" + p] = { id: ids[p] }; }); }); }); }
      if (slot === "lunch" && anyBd()) { const n = bdFixWeek(key); if (n) toast(`${n}× lunch op mager gezet: max 2 vettere maaltijden per dag`); }
      next(); };
  };
  openSheet(`<div class="skeleton" style="height:300px"></div>`, () => paint());
}
function planWeekFlow(step = 1, key0, at) {
  const key = key0 || ritualKey(); const off = Math.round(dBetween(weekKey(0), key) / 7); const label = off === 1 ? "volgende week" : off === 0 ? "deze week" : weekLabel(off).split(" · ")[1]; const days = daysOf(key);
  if (step === 1) step = 2;
  const dots = `<div class="rdots">${[2, 3, 4, 5].map((i) => `<i class="${i <= step ? "on" : ""}"></i>`).join("")}</div>`;
  const nav = (next, txt = "Volgende") => `<div class="grid2 wsbar">${step > 2 ? `<button class="btn ghost" id="rBack">Terug</button>` : `<button class="btn ghost" id="rClose">Later</button>`}<button class="btn" id="rNext">${txt}</button></div>`;
  const bind = (el, next) => { const b = $("#rBack", el); if (b) b.onclick = () => planWeekFlow(step - 1, key); const c = $("#rClose", el); if (c) c.onclick = closeSheet; $("#rNext", el).onclick = next; };
  if (step === 1) { const st = weekStats();
    openSheet(`${dots}<h2>Terugblik</h2><p class="small mute">Zo ging de afgelopen week. Daarna plannen we ${label}.</p>
      <div class="recapgrid" style="margin-top:14px"><div><b class="num">${st.now ? fmt1(st.now) : "–"}</b><span>gem. kg${st.now && st.prev ? ` <em class="${st.now <= st.prev ? "good" : "bad"}">${st.now - st.prev > 0 ? "+" : ""}${fmt1(st.now - st.prev)}</em>` : ""}</span></div><div><b class="num">${st.prot}/7</b><span>eiwitdagen</span></div><div><b class="num">${st.train}</b><span>trainingen</span></div></div>
      <div class="card flat small" style="margin-top:14px">${st.avgScore >= 70 ? "Sterke week. Houd dit ritme vast." : st.avgScore >= 40 ? `Prima basis. Beste dag: ${esc(nlDate(st.best))}. Wat maakte die dag makkelijk?` : "Lastige week, dat mag. Kies voor komende week één ding om op te focussen."}</div>
      <button class="link small" id="rCoach" style="margin-top:12px">Vraag de coach om een terugblik</button>${nav()}`, (el) => {
      $("#rCoach", el).onclick = () => { closeSheet(); S.tab = "coach"; draw(); ask("Geef me een korte terugblik op mijn afgelopen week (gewicht, eiwit, trainingen, trek) en één concreet focuspunt voor komende week."); };
      bind(el, () => planWeekFlow(2, key)); }); return; }
  if (step === 2) {
    // Tinder-style: per day one recipe card. Right/✓ = choose, left/✕ = next idea. Earlier choices steer variety.
    // A day you already chose stays chosen (also when you go back), until you tap "Toch iets anders".
    const isSet = (x) => x && (x.dinnerOff || (x.picked && x.meal));
    let di = at === "end" ? 6 : Math.max(0, WEEK.findIndex((k) => !isSet(daysOf(key)[k]))); if (di < 0) di = 0; const redo = new Set(); const queue = {}; const seen = new Set(); let busy = false; const hist = [];
    const snap = (k) => { const d = daysOf(key)[k]; return d ? JSON.parse(JSON.stringify(d)) : null; };
    const undo = () => { const h = hist.pop(); if (!h) return; if (h.changed) setWeekDays(key, (w) => { if (h.prev) w.days[h.k] = h.prev; else delete w.days[h.k]; });
      if (h.r) { queue[h.k] = queue[h.k] || []; queue[h.k].unshift(h.r); queue[h.k].started = true; } di = h.di; paint(); toast(h.changed ? "Keuze teruggedraaid" : "Vorige idee is terug"); };
    const chosen = () => { const d = daysOf(key); return WEEK.map((k) => d[k] && !d[k].dinnerOff && d[k].meal ? { k, cat: catOf(d[k].meal), id: d[k].recipeId } : null).filter(Boolean); };
    const fill = async (k) => { const q = queue[k] = queue[k] || []; if (q.length >= 2) return; const cur = daysOf(key)[k];
      if (!q.length && !q.started && cur && cur.recipeId && !cur.dinnerOff) { q.push({ id: cur.recipeId, title: cur.meal, image: cur.image, url: cur.url, nutrition: { kcal: cur.kcal, protein: cur.protein }, current: true }); seen.add(cur.recipeId); }
      q.started = true; const others = chosen().filter((c) => c.k !== k); const idx = WEEK.indexOf(k);
      const near = others.filter((c) => Math.abs(WEEK.indexOf(c.k) - idx) === 1).map((c) => c.cat); const cnt = {}; others.forEach((c) => (cnt[c.cat] = (cnt[c.cat] || 0) + 1));
      const block = new Set(near.concat(Object.keys(cnt).filter((c) => cnt[c] >= 2)));
      let more = await varietyIdeas(k, 4, [...seen].concat(others.map((c) => c.id)), block);
      if (anyBd()) { const used = new Set(others.map((c) => String(c.id))); const pool = (S.bd.recipes || []).filter((r) => r.slot === "diner" && !seen.has(r.id) && !used.has(r.id) && !block.has(catOf(r.t)) && !avoidWords().some((w) => r.t.toLowerCase().includes(w))).map((r) => [r, sharedWith({ bd: r }, weekGroups(key)).length + Math.random()]).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([r]) => bdIdea(r));
        const mixd = []; while (more.length || pool.length) { if (pool.length) mixd.push(pool.shift()); if (more.length) mixd.push(more.shift()); if (more.length) mixd.push(more.shift()); } more = mixd; }
      more.forEach((r) => { seen.add(r.id); q.push(r); }); };
    const card = (r, k) => `<div class="tcard" id="tcard">${r.image ? `<img src="${esc(r.image)}" alt="">` : `<div class="tph">🍽</div>`}<div class="tcb"><span class="tcat">${r.bd || BDI[r.id] ? `📗 Broodje Dunner · ${fatLabel(r.fat || (BDI[r.id] || {}).fat)}${(() => { const sh = sharedWith({ bd: BDI[r.id] }, weekGroups(key)); return sh.length ? " · ♻️ deelt " + sh.slice(0, 2).join(", ").toLowerCase() : ""; })()} · ` : ""}${esc(catLabel(catOf(r.title)))}${r.current ? " · huidig voorstel" : ""}</span><h3>${esc(r.title)}</h3><span class="tiny">${r.nutrition && r.nutrition.kcal ? `${fmt0(r.nutrition.kcal)} kcal · ${fmt0(r.nutrition.protein)} g eiwit p.p.` : "Allerhande"}</span></div><div class="tstamp yes">KIES</div><div class="tstamp no">VOLGENDE</div></div>`;
    const strip = () => `<div class="tstrip">${WEEK.map((k, j) => { const x = daysOf(key)[k] || {}; return `<button class="tsd${j === di ? " on" : ""}${x.dinnerOff ? " off" : x.meal ? " has" : ""}" data-go="${j}"><span>${k}</span><i>${x.dinnerOff ? "🚪" : x.meal ? catIcon(catOf(x.meal)) : "·"}</i></button>`; }).join("")}</div>`;
    const paint = async () => { const k = WEEK[di]; const el = $("#sheetBody"); if (!el) return;
      const x0 = daysOf(key)[k] || {}; const locked = isSet(x0) && !redo.has(k);
      const ov = `<div class="weekov">${WEEK.map((d, j) => { const x = daysOf(key)[d] || {}; return `<button data-go="${j}" class="${j === di ? "on" : ""}${isSet(x) ? " set" : ""}"><b>${d}</b><span>${x.dinnerOff ? "niet thuis" : isSet(x) ? esc(x.meal) : x.meal ? `<i>${esc(shortTitle(x.meal))}?</i>` : "<i>nog kiezen</i>"}</span></button>`; }).join("")}</div>`;
      if (locked) { el.innerHTML = `${dots}<h2>Avondeten ${label}</h2>${ov}
        <div class="tcard lockcard">${x0.dinnerOff ? `<div class="tph">🚪</div>` : x0.image ? `<img src="${esc(x0.image)}" alt="">` : `<div class="tph">🍽</div>`}<div class="tcb"><span class="tcat">✓ Vastgelegd voor ${DAYNAME[k]}</span><h3>${x0.dinnerOff ? "Niet thuis" : esc(x0.meal)}</h3>${!x0.dinnerOff && x0.kcal ? `<span class="tiny">${fmt0(x0.kcal)} kcal · ${fmt0(x0.protein)} g eiwit p.p.</span>` : ""}</div></div>
        <button class="link small" id="tBack" style="display:block;margin:12px auto 0">${di ? "← Vorige dag" : "Later verder"}</button>
        <div class="grid2 wsbar"><button class="btn ghost" id="tRedo">${x0.dinnerOff ? "Toch thuis eten" : "Toch iets anders"}</button><button class="btn" id="tKeep">${di < 6 ? "Houden →" : "Houden, naar ontbijt"}</button></div>`;
        el.querySelector(".weekov").onclick = (e) => { const b = e.target.closest("[data-go]"); if (b) { di = +b.dataset.go; paint(); } };
        $("#tBack").onclick = () => { if (di) { di--; paint(); } else closeSheet(); };
        $("#tKeep").onclick = () => advance();
        $("#tRedo").onclick = () => { redo.add(k); if (x0.dinnerOff) { hist.push({ k, di, prev: snap(k), changed: true }); setWeekDays(key, (w) => { w.days[k] = Object.assign({}, w.days[k] || {}, { dinnerOff: false }); }); } paint(); };
        return; }
      el.innerHTML = `${dots}<h2>Avondeten ${label}</h2>${ov}<p class="small" style="margin:8px 0 8px"><b style="text-transform:capitalize">${DAYNAME[k]}</b> · ✓ kiezen, ✕ ander idee</p><div class="tdeck" id="tdeck"><div class="skeleton" style="height:300px;border-radius:22px"></div></div>
        <div class="tbtns"><button class="tb undo" id="tUndo" aria-label="Ongedaan maken" ${hist.length ? "" : "disabled"}>↶</button><button class="tb no" id="tNo" aria-label="Ander idee">✕</button><button class="tb off" id="tOff">Niet thuis</button><button class="tb yes" id="tYes" aria-label="Kiezen">✓</button></div>
        <div class="grid2 wsbar"><button class="btn ghost" id="tBack">${di ? "Vorige dag" : "Later"}</button><button class="btn ghost" id="tSkip">${di < 6 ? "Overslaan →" : "Naar ontbijt"}</button></div>`;
      el.querySelector(".weekov").onclick = (e) => { const b = e.target.closest("[data-go]"); if (b) { di = +b.dataset.go; paint(); } };
      $("#tBack").onclick = () => { if (di) { di--; paint(); } else closeSheet(); };
      $("#tSkip").onclick = () => { if (di < 6) { di++; paint(); } else planWeekFlow(3, key); };
      $("#tOff").onclick = () => { hist.push({ k, di, prev: snap(k), changed: true }); setMeal(key, k, "diner", { off: true }); redo.delete(k); advance(); };
      $("#tUndo").onclick = undo;
      await fill(k); if (WEEK[di] !== k || !$("#tdeck")) return; const q = queue[k];
      if (!q.length) { $("#tdeck").innerHTML = `<div class="card flat small">Geen nieuwe ideeën gevonden. <button class="link small" id="tSearch">Zelf zoeken</button></div>`; $("#tSearch").onclick = () => recipeSearchSheet(k, "", key); return; }
      $("#tdeck").innerHTML = card(q[0], k); bindSwipe(k);
      $("#tNo").onclick = () => decide(k, false); $("#tYes").onclick = () => decide(k, true); };
    const advance = () => { if (di < 6) { di++; paint(); } else planWeekFlow(3, key); };
    const decide = async (k, yes) => { if (busy) return; busy = true; const q = queue[k]; const r = q && q[0]; const c = $("#tcard");
      if (c) { c.style.transition = "transform .28s ease, opacity .28s"; c.style.transform = `translateX(${yes ? 120 : -120}%) rotate(${yes ? 14 : -14}deg)`; c.style.opacity = "0"; }
      await new Promise((res) => setTimeout(res, 230)); busy = false;
      if (!r) return; q.shift(); hist.push({ k, di, r, prev: snap(k), changed: yes });
      if (yes) { setWeekDays(key, (w) => { w.days[k] = Object.assign({}, w.days[k] || {}, dayFrom(r), { dinnerOff: false, picked: true }); }); redo.delete(k); if (navigator.vibrate) navigator.vibrate(10); WEEK.forEach((d) => { if (d !== k && queue[d]) queue[d].length = 0, (queue[d].started = true); }); advance(); }
      else paint(); };
    const bindSwipe = (k) => { const c = $("#tcard"); let x0 = null, dx = 0;
      c.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; c.style.transition = "none"; }, { passive: true });
      c.addEventListener("touchmove", (e) => { if (x0 == null) return; dx = e.touches[0].clientX - x0; c.style.transform = `translateX(${dx}px) rotate(${dx / 18}deg)`; c.classList.toggle("lyes", dx > 40); c.classList.toggle("lno", dx < -40); }, { passive: true });
      c.addEventListener("touchend", () => { if (x0 == null) return; x0 = null; if (dx > 90) decide(k, true); else if (dx < -90) decide(k, false); else { c.style.transition = "transform .2s"; c.style.transform = ""; c.classList.remove("lyes", "lno"); } dx = 0; }, { passive: true }); };
    openSheet(`<div class="skeleton" style="height:300px"></div>`, () => paint()); return; }
  if (step === 3 || step === 4) { pickMealsStep(step === 3 ? "ontbijt" : "lunch", key, label, dots, () => planWeekFlow(step + 1, key), () => planWeekFlow(step - 1, key, "end")); return; }
  if (step === 5) {
    const row = (k) => { const pm = planMeal(key, k, "lunch"); const inn = SLOTS.filter((x) => !pm.off && pm.who.includes(x)); const per = inn.map((x) => [x, planMeal(key, k, "lunch", x).item]).filter((z) => z[1]); const split = per.length === 2 && per[0][1].id !== per[1][1].id;
      return `<div class="rrow"><b class="rday">${k}</b><span class="st">${pm.off || !per.length ? "<b>Niemand thuis</b>" : split || inn.length === 1 ? per.map(([x, it]) => `<b class="pp"><span>${esc(nameOf(x).slice(0, 1))}</span>${esc(it.t)}</b>`).join("") : `<b>${esc(per[0][1].t)}</b>`}</span><span class="racts">${SLOTS.map((x) => `<button class="whomini${!pm.off && pm.who.includes(x) ? " on" : ""}" data-d="${k}" data-w="${x}">${esc(nameOf(x).slice(0, 1))}</button>`).join("")}</span></div>`; };
    const SN = { snack1: "Tussendoor ochtend", snack2: "Tussendoor middag" };
    const snackHTML = () => Object.keys(SN).map((sl) => { const cnt = new Map();
        const rows = SLOTS.map((x) => `<div class="dgrow"><b>${esc(nameOf(x).slice(0, 1))}</b>${WEEK.map((k, j) => { const pm = planMeal(key, k, sl); const on = !pm.off && pm.who.includes(x); const it = on ? planMeal(key, k, sl, x).item : null; if (it) cnt.set(it.t, (cnt.get(it.t) || 0) + 1); return `<button class="dgc${it ? " set" : " off"}" data-sd="${k}" data-sl="${sl}" data-sw="${x}" title="${esc(it ? it.t : "geen")}"><small>${k}</small><span>${it ? it.e : "–"}</span></button>`; }).join("")}</div>`).join("");
        return `<div class="snackblk"><b class="small">${SN[sl]}</b>${rows}<p class="tiny mute">${cnt.size ? "Je koopt voor: " + esc([...cnt].map(([t, n]) => `${t} ${n}×`).join(", ")) : "Geen tussendoortjes"}</p></div>`; }).join("");
    const kidsHTML = () => `<label class="kidsw"><input type="checkbox" id="rKids" ${kidsOn(key) ? "checked" : ""}><span><b>Kinderen eten mee</b><small>bij ontbijt en lunch thuis: samen ±1 volwassen portie extra op de lijst. Avondeten telt ze al mee.</small></span></label>`;
    openSheet(`${dots}<h2>Wie eet wat mee?</h2><p class="small mute">Tik op een letter om iemand aan of uit te zetten, bijvoorbeeld als je die dag ergens anders luncht.</p><div id="rLun" class="stack" style="gap:8px;margin-top:12px">${WEEK.map(row).join("")}</div>
      <div id="rKidsBox" style="margin-top:14px">${kidsHTML()}</div>
      <h3 style="margin-top:16px">Tussendoortjes</h3><p class="tiny mute">Tik een dag om een tussendoortje weg te halen of terug te zetten. Alleen wat hier staat komt op de lijst.</p><div id="rSnack">${snackHTML()}</div><button class="link small" id="rLock" style="margin-top:14px">Alleen vastzetten, boodschappen later</button>${nav(null, "Vastzetten + boodschappen")}`, (el) => {
      bind(el, () => { setWeekDays(key, (w) => { w.planned = true; w.plannedAt = today(); w.auto = false; }); shopReview(key, off, (n) => ritualDone(n)); });
      const lo = $("#rLock", el); if (lo) lo.onclick = () => { setWeekDays(key, (w) => { w.planned = true; w.plannedAt = today(); w.auto = false; }); closeSheet(); toast("Week vastgezet ✓"); };
      $("#rLun", el).onclick = (e) => { const b = e.target.closest("[data-w]"); if (!b) return; const k = b.dataset.d, w = b.dataset.w; const pm = planMeal(key, k, "lunch"); let who = pm.off ? [] : pm.who.slice(); who = who.includes(w) ? who.filter((x) => x !== w) : who.concat([w]);
        setMeal(key, k, "lunch", who.length ? { who, off: false } : { off: true, who: SLOTS }); setTimeout(() => { const r = $("#rLun", el); if (r) r.innerHTML = WEEK.map(row).join(""); }, 30); };
      $("#rSnack", el).onclick = (e) => { const b = e.target.closest("[data-sl]"); if (!b) return; const k = b.dataset.sd, sl = b.dataset.sl, x = b.dataset.sw; const pm = planMeal(key, k, sl); let who = pm.off ? [] : pm.who.slice(); who = who.includes(x) ? who.filter((y) => y !== x) : who.concat([x]);
        setMeal(key, k, sl, who.length ? { who, off: false } : { off: true, who: SLOTS }); setTimeout(() => { const r = $("#rSnack", el); if (r) r.innerHTML = snackHTML(); }, 30); };
      $("#rKidsBox", el).onchange = (e) => { const on = e.target.checked; setWeekDays(key, (w) => { w.kids = on; }); toast(on ? "Kinderen eten mee: extra porties op de lijst" : "Alleen voor jullie tweeën"); };
    }); return; }
}
function ritualDone(n) {
  openSheet(`<div style="text-align:center;padding:10px 0"><div style="font-size:44px">✅</div><h2 style="margin-top:6px">Week staat</h2><p class="small mute" style="margin-top:4px">${n} items op je boodschappenlijst.</p></div>
    <div id="rdCur" class="card flat small" style="margin-top:12px"><div class="skeleton" style="height:18px"></div><span class="tiny mute">Je huidige AH-lijstje bekijken…</span></div>
    <button class="btn block" id="rdAH" style="margin-top:12px">Vervang mijn AH-lijstje</button><button class="btn ghost block" id="rdAdd" style="margin-top:8px">Toevoegen, laat de rest staan</button><button class="btn ghost block" id="rdLater" style="margin-top:8px">Later</button><div id="rdMsg"></div>`, (el) => {
    sb.functions.invoke("ah-account", { body: { action: "status", items: true } }).then(({ data }) => { const c = $("#rdCur", el); if (!c) return;
      if (!data || !data.connected) { c.innerHTML = `<span class="tiny mute">AH-account niet gekoppeld of verlopen. Koppel het in Profiel.</span>`; return; }
      const it = data.listItems || []; const n = data.listCount != null ? data.listCount : it.length;
      c.innerHTML = !n ? `<b>Je AH-lijstje is nu leeg</b><div class="tiny mute">Er gaat niets verloren.</div>` : `<details${n <= 8 ? " open" : ""}><summary><b>Nu op je AH-lijstje: ${n} ${n === 1 ? "item" : "items"}</b> <span class="tiny mute">· bij "Vervang" gaan deze eraf</span></summary><ul class="ahcur">${it.map((x) => `<li${x.done ? ' class="done"' : ""}>${esc(x.t)}${x.q > 1 ? ` × ${x.q}` : ""}</li>`).join("")}</ul></details>`;
      if (!n) { const a = $("#rdAdd", el); if (a) a.remove(); const b = $("#rdAH", el); if (b) b.textContent = "Zet op mijn AH-lijstje"; } }).catch(() => { const c = $("#rdCur", el); if (c) c.innerHTML = `<span class="tiny mute">Kon je AH-lijstje niet bekijken.</span>`; });
    window.__ahDone = (msg) => { const m = $("#rdMsg", el); if (m) m.innerHTML = `<p class="small" style="margin-top:10px;text-align:center">✓ Staat in je AH-app</p>`; const b = $("#rdAH", el); if (b) { b.textContent = "Klaar"; b.onclick = () => { closeSheet(); S.tab = "menu"; draw(); }; } const l = $("#rdLater", el); if (l) l.remove(); const a = $("#rdAdd", el); if (a) a.remove(); const c = $("#rdCur", el); if (c) c.remove(); window.__ahDone = null; };
    $("#rdAH", el).onclick = (e) => toAH("tolist", e.currentTarget);
    $("#rdAdd", el).onclick = (e) => toAH("tolist", e.currentTarget, true);
    $("#rdLater", el).onclick = () => { closeSheet(); S.tab = "menu"; draw(); };
  });
}
function viewMenu() {
  const wd = WD[new Date().getDay()], m = S.menu || {}, list = shopList(m);
  if (S.mw === undefined) { S.mw = ritualKey() === weekKey(1) ? 1 : 0; if (S.mw) S.md = "ma"; }
  const off = S.mw || 0, key = weekKey(off), days = daysOf(key), empty = !WEEK.some((k) => days[k] && days[k].meal), wk = m.weeks && m.weeks[key];
  const sel = S.md || (off === 0 ? wd : "ma");
  const total = list.filter((x) => !x.done && x.price).reduce((a, b) => a + b.price, 0);
  $("#root").innerHTML = header("Menu", "Recepten uit Allerhande") + `
  <main class="pad view">
    <div class="weeknav"><button class="iconbtn" id="wPrev" aria-label="Vorige week" ${off <= -1 ? "disabled" : ""}>‹</button><div><b>${esc(weekLabel(off).split(" · ")[0])}</b><div class="tiny mute">${esc(weekLabel(off).split(" · ")[1])}</div></div><button class="iconbtn" id="wNext" aria-label="Volgende week" ${off >= 2 ? "disabled" : ""}>›</button></div>
    ${proposing[key] ? `<div class="card flat small" style="margin-bottom:10px">Voorstel maken uit Allerhande…</div>` : empty ? `<div class="card flat small" style="margin-bottom:10px">Nog geen menu voor deze week.<div class="row" style="margin-top:8px"><button class="btn sm" id="wPropose">Maak een voorstel</button></div></div>` : wk && wk.auto ? `<p class="tiny mute" style="margin:0 2px 8px">Avondeten is een voorstel: eiwitrijk, 500–700 kcal p.p., kindvriendelijk, elke dag anders.</p>` : ""}
    ${off >= 0 ? (weekPlanned(key) ? `<div class="lockbar"><span>✓ Week vastgezet${wk && wk.plannedAt ? ` op ${esc(nlDate(wk.plannedAt, { day: "numeric", month: "short" }))}` : ""}</span><button class="link small" id="planWeek">Opnieuw doorlopen</button></div>` : `<button class="planbanner" id="planWeek"><span>🗓</span><span><b>Week doorlopen en vastzetten</b><small>Alle avondmaaltijden en lunches in één keer langs, samen. Daarna de boodschappen.</small></span>${CHEV}</button>`) : ""}
    <div class="daystrip" role="tablist">${WEEK.map((k) => { const dd = dateOf(key, k); const x = days[k] || {}; const offs = PLAN_SLOTS.filter((sl) => planMeal(key, k, sl).off).length;
      return `<button role="tab" class="dpill${k === sel ? " on" : ""}${dd === today() ? " today" : ""}" data-sel="${k}" aria-selected="${k === sel}"><span>${k}</span><b class="num">${new Date(dd + "T12:00:00").getDate()}</b><i class="${x.meal ? "has" : ""}${offs ? " off" : ""}"></i></button>`; }).join("")}</div>
    ${dayCard(key, sel)}
    <p class="tiny mute" style="margin:8px 2px 0">${(() => { const c = mealCounts(key); return `Deze week: ${c.home} maaltijden thuis${c.off ? `, ${c.off} niet thuis` : ""}. Tik op een maaltijd om te wisselen, iemand niet mee te laten eten of "niet thuis" te kiezen.`; })()}</p>
    <div class="grid2" style="margin-top:12px">${empty ? "" : `<button class="btn ghost" id="wRedo">Nieuw menu</button>`}<button class="btn ghost" data-ask="${off >= 1 ? "Stel een weekmenu voor volgende week voor" : "Stel een weekmenu voor"}">Vraag de coach</button></div>
    <div class="section-title"><h2>Boodschappen</h2><span class="tiny mute num">${list.filter((x) => !x.done).length} ${list.filter((x) => !x.done).length === 1 ? "item" : "items"}${total ? " · ± " + euro(total) : ""}</span></div>
    <div class="card">
      ${list.length ? `<p class="tiny mute" style="margin-bottom:8px">Tik op wat je al hebt of gekocht hebt. Alleen open items gaan naar AH.</p>` : `<p class="small" style="margin-bottom:10px">Nog leeg. Maak hem in één keer uit het weekplan: avondeten, ontbijt, lunch en tussendoor, in hele verpakkingen.</p>`}
      <form class="row" id="shopForm"><input class="grow" id="shopIn" placeholder="Zelf iets toevoegen"><button class="btn sm" aria-label="Toevoegen">+</button></form>
      <ul class="list shop" id="shopList" style="margin-top:6px">${list.map((x, i) => `<li class="${x.done ? "done" : ""}"><div class="check${x.done ? " on" : ""}" style="padding:0;border:0;flex:1" data-id="${esc(itemKey(x))}" role="checkbox" aria-checked="${!!x.done}" tabindex="0"><span class="tick">${ICON_CHECK}</span><span class="sit">${esc(x.t)}${x.for ? `<small>${esc(x.for)}</small>` : ""}</span></div>${x.bakker || /^🥖/.test(x.t) ? `<span class="pbtn set" style="opacity:.6">Bakker</span>` : `<button class="pbtn${x.price ? " set" : ""}" data-p="${esc(itemKey(x))}" aria-label="Goedkoopste bij AH zoeken">${x.price ? euro(x.price) : "Prijs?"}</button>`}</li>`).join("") || '<li class="mute small">Lijst is leeg.</li>'}</ul>
      ${list.length ? `<button class="btn block" id="ahList" style="margin-top:14px">Naar AH-app (${list.filter((x) => !x.done).length})</button>
      <div class="grid2" style="margin-top:8px"><button class="btn ghost" id="weekShop">Uit plan</button><button class="btn ghost" id="moreShop" aria-expanded="false">Meer…</button></div>
      <div id="moreBox" class="stack" style="gap:8px;margin-top:8px;display:none">
        ${list.some((x) => !x.done && !x.productId) ? `<button class="btn ghost block" id="cheapAll">Goedkoopste AH-producten kiezen</button>` : ""}
        <button class="btn ghost block" id="ahCart">In AH-mandje (${list.filter((x) => !x.done && x.productId).length})</button>
        <button class="btn ghost block" id="copyShop">Kopieer als tekst</button>
        <div class="grid2"><button class="btn ghost" id="clearDone">Afgevinkte weg</button><button class="btn ghost" id="clearAll">Lijst leegmaken</button></div>
        <p class="tiny mute">AH-app: je AH-lijstje wordt vervangen door deze lijst. Mandje: alleen items met een gekozen AH-product, en alleen als je bij AH al een bezorgmoment hebt.</p>
      </div>` : `<button class="btn block" id="weekShop" style="margin-top:12px">Maak lijst uit weekplan</button>`}
      <div id="ahDone"></div>
    </div>
  </main>`;
  $("#root").querySelectorAll("[data-sel]").forEach((b) => (b.onclick = () => { S.md = b.dataset.sel; draw(); }));
  $("#root").querySelectorAll("[data-slot]").forEach((b) => (b.onclick = () => slotSheet(key, sel, b.dataset.slot)));
  $("#wPrev").onclick = () => { S.mw = Math.max(-1, off - 1); S.md = S.mw === 0 ? wd : "ma"; draw(); };
  $("#wNext").onclick = () => { S.mw = Math.min(2, off + 1); S.md = S.mw === 0 ? wd : "ma"; draw(); };
  const wp = $("#wPropose"); if (wp) wp.onclick = () => proposeWeek(key);
  const pw = $("#planWeek"); if (pw) pw.onclick = () => planWeekFlow(1, key);
  const wr = $("#wRedo"); if (wr) { let t; wr.onclick = () => { if (!wr.dataset.sure) { wr.dataset.sure = "1"; wr.textContent = "Hele week vervangen?"; wr.classList.add("warn"); t = setTimeout(() => { delete wr.dataset.sure; wr.textContent = "Nieuw menu"; wr.classList.remove("warn"); }, 3000); return; } clearTimeout(t); proposeWeek(key, true); }; }
  // next week: have a proposal ready without asking
  const nk = weekKey(1); if (S.menu && !autoTried[nk] && !proposing[nk] && !Object.keys(daysOf(nk)).length) { autoTried[nk] = true; proposeWeek(nk, false, true); }
  $("#shopList").onclick = (e) => { const pb = e.target.closest("[data-p]"); if (pb) { productSheet(pb.dataset.p); return; } const r = e.target.closest("[data-id]"); if (!r) return; const k = r.dataset.id; const cur = shopList().find((x) => itemKey(x) === k); if (!cur) return; const on = !cur.done; if (navigator.vibrate) navigator.vibrate(8); mutateMenu((m) => { const x = m.shopping.find((y) => itemKey(y) === k); if (x) x.done = on; }); };
  $("#shopList").onkeydown = (e) => { if ((e.key === " " || e.key === "Enter") && e.target.matches("[data-id]")) { e.preventDefault(); e.target.click(); } };
  $("#shopForm").onsubmit = (e) => { e.preventDefault(); const v = $("#shopIn").value.trim(); if (!v) return; const item = { id: newId(), t: v, done: false, at: stamp() }; $("#shopIn").value = ""; kept.shopIn = ""; $("#shopIn").blur(); mutateMenu((m) => { m.shopping.push(item); }); };
  const mb = $("#moreShop"); if (mb) mb.onclick = () => { const bx = $("#moreBox"); const o = bx.style.display === "none"; bx.style.display = o ? "" : "none"; mb.setAttribute("aria-expanded", o); mb.textContent = o ? "Minder" : "Meer…"; };
  const cdn = $("#clearDone"); if (cdn) cdn.onclick = () => { if (!S.menu) return; const gone = new Set(shopList().filter((x) => x.done).map(itemKey)); mutateMenu((m) => { m.shopping = m.shopping.filter((x) => !gone.has(itemKey(x))); }); toast("Opgeruimd"); };
  $("#weekShop").onclick = () => shopReview(key, off);
  if (list.some((x) => !x.productId && plainName(x.t) !== x.t)) setTimeout(() => mutateMenu((m) => { m.shopping.forEach((x) => { if (!x.productId) { x.t = plainName(x.t); if (x.q) x.q = plainName(x.q); } }); }), 0);
  const cb = $("#cheapAll"); if (cb) cb.onclick = async () => {
    const todo = list.filter((x) => !x.done && !x.productId).slice(0, 40); if (!todo.length) { toast("Alles heeft al een product"); return; }
    cb.disabled = true; let n = 0, i = 0; const found = {};
    const worker = async () => { while (i < todo.length) { const it = todo[i++]; const q = plainName(it.q || it.t).replace(/\(.*?\)/g, "").replace(/\b\d+([.,]\d+)?\s*(kg|g|gram|l|liter|ml|el|tl|stuks?|x)\b/gi, "").trim();
      try { const d = await ahCall({ action: "products", q, size: 12, sort: "price" }); const p = d.products[0]; if (p) { found[itemKey(it)] = { t: `${p.title} ${p.size || ""}`.trim(), productId: p.id, price: p.now, bonus: p.bonus }; n++; } } catch (e) {} cb.textContent = `Zoeken… ${i}/${todo.length}`; } };
    await Promise.all([worker(), worker(), worker(), worker()]);
    mutateMenu((m) => { m.shopping.forEach((x) => { const f = found[itemKey(x)]; if (f) Object.assign(x, { q: x.q || x.t }, f); }); });
    toast(`${n} van ${todo.length} items gekoppeld aan de goedkoopste AH-variant. Tik op een prijs om te wisselen.`);
  };
  const ca = $("#clearAll"); let caT; if (ca) ca.onclick = () => { if (!list.length) return; if (ca.dataset.sure) { clearTimeout(caT); clearShopping(); return; } ca.dataset.sure = "1"; ca.textContent = "Zeker? Tik nog eens"; ca.classList.add("warn"); caT = setTimeout(() => { delete ca.dataset.sure; ca.textContent = "Lijst leegmaken"; ca.classList.remove("warn"); }, 3000); };
  const al = $("#ahList"), ac = $("#ahCart"), cs = $("#copyShop");
  if (al) { let t; al.onclick = (e) => { const b = e.currentTarget; if (!b.dataset.sure) { b.dataset.sure = "1"; const lab = b.textContent; b.textContent = "Vervangt je AH-lijstje. Tik nog eens"; t = setTimeout(() => { delete b.dataset.sure; b.textContent = lab; }, 3500); return; } clearTimeout(t); toAH("tolist", b); }; }
  if (ac) ac.onclick = (e) => toAH("tocart", e.currentTarget);
  if (cs) cs.onclick = async () => { const txt = list.filter((x) => !x.done).map((x) => "- " + x.t).join("\n"); try { await navigator.clipboard.writeText(txt); toast("Lijst gekopieerd"); } catch (e) { toast("Kopiëren lukte niet"); } };
}
async function toAH(action, btn, keep) {
    const open = shopList().filter((x) => !x.done && !x.bakker && !/^🥖/.test(x.t)); if (!open.length) { toast("Geen open boodschappen"); return; }
    btn.disabled = true; const label = btn.textContent; btn.textContent = "Bezig…";
    try { const { data, error } = await sb.functions.invoke("ah-account", { body: { action, replace: action === "tolist" && !keep, items: (() => { const m = new Map(); open.forEach((x) => { const it = { productId: x.productId || null, name: (x.productId ? x.q || x.t : x.t).replace(/\(.*?\)/g, "").replace(/\s*×\s*\d+$/, "").trim(), qty: x.qty || 1 }; const k = it.productId ? "p" + it.productId : "n" + it.name.toLowerCase(); const y = m.get(k); if (y) y.qty += it.qty; else m.set(k, it); }); return [...m.values()]; })() } });
      if (error) { let c = {}; try { c = await error.context.json(); } catch (e) {} throw new Error(c.error || "fail"); }
      const msg = action === "tocart" ? `${data.added} producten liggen in je AH-mandje${data.skipped ? ` (${data.skipped} zonder gekozen product niet meegestuurd)` : ""}.` : `${keep ? "Toegevoegd aan je AH-lijstje" : "Je AH-lijstje is vervangen"}: ${data.added ?? open.length} items${data.onList != null ? `, er staan nu ${data.onList} regels op` : ""}.${data.failed && data.failed.length ? ` Niet gelukt: ${data.failed.slice(0, 4).join(", ")}${data.failed.length > 4 ? "…" : ""}.` : ""}${data.notRemoved ? ` Let op: ${data.notRemoved} oude items kon AH niet weghalen.` : ""}`;
      toast("✓ " + msg); if (window.__ahDone) window.__ahDone(msg); const dn = $("#ahDone"); if (dn) { dn.innerHTML = `<div class="card flat small" style="margin-top:10px">✓ ${esc(msg)} Open de AH-app om te controleren.<div class="row" style="margin-top:8px"><button class="btn sm ghost" id="doneClear">Buikbende-lijst leegmaken</button></div></div>`; const dc = $("#doneClear"); if (dc) dc.onclick = clearShopping; }
    } catch (e) { const m = String(e.message); toast(m === "not_connected" ? "Koppel eerst je AH-account (Profiel → Koppelingen)" : m === "no_products" ? "Geen gekozen producten: tik eerst op \"AH €\" bij een item" : m === "order_active" ? "Je hebt een lopende AH-bestelling. Dan zet AH alles in die bestelling; daarom heeft Buikbende niets gestuurd. Probeer het na de bezorging, of zet de boodschappen zelf in de bestelling." : m === "no_order" ? "Je hebt nog geen online bestelling bij AH. Kies eerst een bezorgmoment in de AH-app, of gebruik het lijstje." : "AH gaf een fout. Probeer het zo nog eens."); }
    finally { btn.disabled = false; btn.textContent = label; }
  }
const shopList = (m = S.menu) => ((m && m.shopping) || []).filter((x) => !S.shopClear || (x.at || 0) > S.shopClear);
const stamp = () => Math.max(Date.now(), (S.shopClear || 0) + 1);
function clearShopping() { const t = Date.now(); S.shopClear = t; save("shared/shopmeta", { clearedAt: t }); mutateMenu((m) => { m.shopping = []; }); toast("Lijst leeggemaakt"); }
function menuChanged() { if (S.tab === "menu" && !$("#sheet").classList.contains("open")) draw(); else pending = true; }
function saveMenu(mm) { S.menu = mm; save("shared/menu", mm); menuChanged(); }
function dayMenuSheet(k, key = weekKey(0)) { const x = daysOf(key)[k] || {}; if (x.recipeId) recipeSheet(k, x.recipeId, key); else recipeSearchSheet(k, x.meal || "", key); }
const DAYNAME = { ma: "maandag", di: "dinsdag", wo: "woensdag", do: "donderdag", vr: "vrijdag", za: "zaterdag", zo: "zondag" };
// Portions: the family eats 4 adult portions; recipes from Allerhande are scaled to that.
const PERS = () => { try { return +localStorage.getItem("fit-pers") || 4; } catch (e) { return 4; } };
const persOf = (d) => (d && +d.pers) || PERS();
function scaleQ(q, unit, f) {
  if (q == null || !isFinite(q)) return q; const v = q * f; const u = String(unit || "").toLowerCase();
  if (/^(g|gram|ml|milliliter)$/.test(u)) return v < 100 ? Math.round(v / 5) * 5 : Math.round(v / 10) * 10;
  if (/^(kg|l|liter)$/.test(u)) return Math.round(v * 10) / 10;
  if (!u || /stuk|teen|blik|pak|zak|bos|bakje|krop|struik|plak|snuf|takje|blaadje/.test(u)) return Math.max(0.5, Math.ceil(v * 2) / 2);
  return Math.round(v * 2) / 2;
}
const PANTRY_ING = /^((snufje |mespunt |grof |grove )?(zee)?zout|(zwarte |witte |versgemalen |grove |gemalen )?peper( en zout| uit de molen)?|(zout|peper) (en|&) (peper|zout)|olie|olijfolie|zonnebloemolie|bakolie|(roomboter|bak- en braadboter|boter)( om in te bakken)?|water|kraanwater|azijn|suiker|bloem|maizena|bakpoeder|honing|mosterd|sojasaus|ketjap( manis)?|sambal( oelek)?|bouillon(blokje|tablet|poeder)?|(groente|kippen|runder)bouillon(blokje|tablet)?|(kerrie|komijn|kaneel|kurkuma|nootmuskaat|knoflook|uien|chili|cayenne|paprika|currie?)poeder|(gemalen |gedroogde )\S+( \S+)?|kerrie|komijn|kaneel|kurkuma|nootmuskaat|italiaanse kruiden|oregano|tijm|laurierblad(eren)?|chilivlokken)$/i;
async function recipeSheet(k, id, key = weekKey(0)) {
  openSheet(`<div class="skeleton" style="height:180px"></div><div class="skeleton" style="height:22px;margin-top:14px;width:70%"></div><div class="skeleton" style="height:140px;margin-top:14px"></div>`);
  const g = sheetGen;
  let r; try { r = await getRecipe(id); } catch (e) { if (!sheetLive(g)) return; $("#sheetBody").innerHTML = `<h2>Recept laden lukte niet</h2><p class="mute small">Albert Heijn reageert even niet. Probeer het zo opnieuw.</p>`; return; }
  if (!sheetLive(g)) return;
  const x = daysOf(key)[k] || {}; const base = r.servings || 4; let pers = persOf(x);
  const ings = (r.ingredients || []).filter((i) => i.name && !/^(kraanwater|water)$/i.test(i.name));
  const ingRows = () => { const f = pers / base; return ings.map((i, n) => `<label class="wsrow"><input type="checkbox" data-n="${n}" ${PANTRY_ING.test(i.name) ? "" : "checked"}><span class="grow">${esc(plainName(i.name))}</span><span class="num mute" style="flex:none">${i.quantity != null ? esc(fmtQ(scaleQ(i.quantity, i.unit, f))) : ""} ${esc(i.unit || "")}</span></label>`).join(""); };
  $("#sheetBody").innerHTML = `${r.image ? `<img class="rhero" src="${esc(r.image)}" alt="">` : ""}
    <div class="tiny mute" style="margin-top:12px;text-transform:capitalize">${esc(DAYNAME[k] || "")}</div><h2 style="margin-top:2px">${esc(r.title)}</h2>
    <div class="row tiny" style="margin:8px 0 4px;gap:8px;flex-wrap:wrap">${r.cookTime ? `<span class="badge">${esc(r.cookTime)} min</span>` : ""}${x.kcal ? `<span class="badge">${fmt0(x.kcal)} kcal p.p.</span>` : ""}${x.protein ? `<span class="badge">${fmt0(x.protein)} g eiwit p.p.</span>` : ""}</div>
    <div class="persbar"><div><b>Personen</b><div class="tiny mute">Alleen voor ${esc(DAYNAME[k] || "deze dag")} · recept is voor ${base}${r.servings ? "" : " (geschat)"}</div></div><div class="stepper"><button type="button" id="pMin" aria-label="Minder">−</button><b class="num" id="pN">${pers}</b><button type="button" id="pPlus" aria-label="Meer">+</button></div></div>
    <div class="section-title" style="margin-top:14px"><h3>Ingrediënten</h3><button type="button" class="link small" id="ingAll">Alles aan/uit</button></div>
    <p class="tiny mute" style="margin:-4px 0 4px">Vink uit wat je al in huis hebt.</p>
    <div id="ingList">${ingRows()}</div>
    <details class="card flat" style="margin-top:14px"><summary class="link">Bereiding (${r.steps.length} stappen)</summary><ol class="steps rsteps" style="margin-top:8px">${r.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>${r.tips.length ? `<p class="small" style="margin-top:8px"><b>Tip</b> ${r.tips.map(esc).join("<br>")}</p>` : ""}</details>
    ${r.url ? `<p style="margin-top:12px"><a class="link small" href="${esc(r.url)}" target="_blank" rel="noopener">Bekijk op Allerhande</a></p>` : r.bd ? `<p class="tiny mute" style="margin-top:12px">📗 ${esc(r.description)} · voedingswaarde is een schatting op basis van de ingrediënten</p>` : ""}
    <div class="grid2 wsbar"><button class="btn ghost" id="other">Ander recept</button><button class="btn" id="toList">Op lijst</button></div>`;
  const el = $("#sheetBody"); const cnt = () => { $("#toList").textContent = `Op lijst (${el.querySelectorAll("#ingList input:checked").length})`; }; cnt();
  el.querySelector("#ingList").onchange = cnt;
  const setP = (v) => { const keep = [...el.querySelectorAll("#ingList input")].map((c) => c.checked); pers = Math.max(1, Math.min(10, v)); const pv = pers; setWeekDays(key, (w) => { w.days[k] = Object.assign({}, w.days[k] || {}, { pers: pv === PERS() ? undefined : pv }); }); $("#pN").textContent = pers; $("#ingList").innerHTML = ingRows(); el.querySelectorAll("#ingList input").forEach((c, i) => (c.checked = keep[i])); cnt(); };
  $("#pMin").onclick = () => setP(pers - 1); $("#pPlus").onclick = () => setP(pers + 1);
  $("#ingAll").onclick = () => { const cs = [...el.querySelectorAll("#ingList input")]; const on = cs.some((c) => !c.checked); cs.forEach((c) => (c.checked = on)); cnt(); };
  let dupOk = false;
  $("#toList").onclick = () => {
    const st = shortTitle(r.title); if (!dupOk && shopList().some((s) => s.for && s.for.includes(st))) { dupOk = true; $("#toList").textContent = "Toch nog eens toevoegen"; toast("Dit recept zit al in je weekboodschappen"); return; }
    const f = pers / base; const have = new Set(shopList().map((s) => s.t.toLowerCase())); const add = [];
    el.querySelectorAll("#ingList input:checked").forEach((c) => { const i = ings[+c.dataset.n]; const nm = plainName(i.name); const q = i.quantity != null ? scaleQ(i.quantity, i.unit, f) : null; const t = q != null ? `${nm} (${fmtQ(q)} ${i.unit || ""})`.replace(/\s+\)/, ")") : nm; if (!have.has(t.toLowerCase())) { have.add(t.toLowerCase()); add.push({ id: newId(), t, q: nm, done: false, at: stamp() }); } });
    if (add.length) mutateMenu((m) => { const h = new Set(m.shopping.map((s) => s.t.toLowerCase())); add.forEach((a) => { if (!h.has(a.t.toLowerCase())) m.shopping.push(a); }); });
    toast(add.length ? `${add.length} ingrediënten op je lijst` : "Staat al op de lijst");
  };
  $("#other").onclick = () => recipeSearchSheet(k, "", key, r.id);
}
function recipeSearchSheet(k, q, key = weekKey(0), curId) {
  openSheet(`<h2>Recept voor ${esc(DAYNAME[k] || "")}</h2><p class="small mute">Drie voorstellen die passen bij jullie doelen. Of zoek zelf.</p>
  <div id="rsS" class="stack" style="gap:10px;margin-top:10px"><div class="skeleton" style="height:72px"></div><div class="skeleton" style="height:72px"></div><div class="skeleton" style="height:72px"></div></div>
  <button type="button" class="link small" id="rsMore" style="margin-top:8px">Andere voorstellen</button>
  <div class="section-title" style="margin-top:14px"><h3>Zelf zoeken</h3></div>
  <form class="row" id="rsF" style="margin-top:4px"><input class="grow" id="rsQ" value="${esc(q)}" placeholder="bijv. kipcurry, wraps, ovenschotel"><button class="btn sm">Zoek</button></form>
  <div class="chips" style="margin-top:8px">${S.bd ? `<button type="button" data-q="📗 Broodje Dunner">📗 Broodje Dunner</button>` : ""}${["kip eiwitrijk", "snel 20 minuten", "ovenschotel kinderen", "pasta mager", "vis airfryer"].map((c) => `<button type="button" data-q="${esc(c)}">${esc(c)}</button>`).join("")}</div>
  <div id="rsR" class="stack" style="gap:10px;margin-top:6px"></div>`, (el) => {
    const row = (r, i, attr) => `<button class="rres" ${attr}="${i}">${r.image ? `<img class="thumb" src="${esc(r.image)}" alt="" loading="lazy">` : '<span class="thumb ph"></span>'}<span class="mtxt"><span class="mt">${esc(r.title)}</span><span class="tiny mute">${r.bd ? `📗 ${fatLabel(r.fat)} · ` : ""}${r.nutrition && r.nutrition.kcal ? `${fmt0(r.nutrition.kcal)} kcal · ${fmt0(r.nutrition.protein)} g eiwit p.p.` : "Allerhande"}</span></span>${CHEV}</button>`;
    const pick = (r) => { const day = dayFrom(r); setWeekDays(key, (w) => { w.days[k] = Object.assign({}, w.days[k] || {}, day, { dinnerOff: false, picked: true }); }); toast("Recept gekozen"); recipeSheet(k, r.id, key); };
    let shown = [];
    const sugg = async () => { const g = sheetGen; const box = $("#rsS", el); box.innerHTML = '<div class="skeleton" style="height:72px"></div><div class="skeleton" style="height:72px"></div><div class="skeleton" style="height:72px"></div>';
      const used = Object.values(daysOf(key)).map((x) => x && x.recipeId).filter(Boolean); if (curId) used.push(curId);
      const list = await suggestFor(k, 3, used.concat(shown.map((r) => r.id))); if (!sheetLive(g)) return; shown = shown.concat(list);
      box.innerHTML = list.map((r, i) => row(r, i, "data-s")).join("") || '<p class="mute small">Geen voorstellen gevonden. Zoek hieronder zelf.</p>';
      box.onclick = (e) => { const b = e.target.closest("[data-s]"); if (b) pick(list[+b.dataset.s]); }; };
    $("#rsMore", el).onclick = sugg; sugg();
    const run = async (qq) => {
      const g = sheetGen; const box = $("#rsR", el); if (!qq) { box.innerHTML = ""; return; }
      const bdAll = ((S.bd && S.bd.recipes) || []).filter((r) => r.slot === "diner");
      if (qq === "📗 Broodje Dunner") { const L = bdAll.map(bdIdea); box.innerHTML = L.map((r, i) => row(r, i, "data-n")).join(""); box.onclick = (e) => { const b = e.target.closest("[data-n]"); if (b) pick(L[+b.dataset.n]); }; return; }
      const loc = bdAll.filter((r) => qq.toLowerCase().split(/\s+/).filter((w) => w.length > 2).some((w) => r.t.toLowerCase().includes(w))).map(bdIdea);
      box.innerHTML = '<div class="skeleton" style="height:72px"></div><div class="skeleton" style="height:72px"></div>';
      try { const clean = qq.replace(/\(.*?\)/g, " ").split(/[:,]/)[0].replace(/['"’]/g, "").replace(/\s+/g, " ").trim(); const words = clean.split(" ").filter((w) => w.length > 2 && !/^(met|van|uit|en|de|het|een)$/i.test(w));
        const tries = [clean, words.slice(0, 3).join(" "), words.slice(0, 2).join(" "), words[0] || clean].filter((v, i, a) => v && a.indexOf(v) === i);
        let d = null; for (const t of tries) { d = searchCache[t] || (searchCache[t] = await ahCall({ action: "recipes", q: t, size: 12 })); if (d.recipes.length) break; }
        if (!sheetLive(g)) return;
        const all = loc.concat(d.recipes); box.innerHTML = all.map((r, i) => row(r, i, "data-n")).join("") || '<p class="mute small">Niets gevonden. Probeer een ander woord.</p>';
        box.onclick = (e) => { const b = e.target.closest("[data-n]"); if (b) pick(all[+b.dataset.n]); };
      } catch (e) { if (sheetLive(g)) box.innerHTML = '<p class="err">Zoeken lukte niet. Probeer het zo opnieuw.</p>'; }
    };
    $("#rsF", el).onsubmit = (e) => { e.preventDefault(); $("#rsQ", el).blur(); run($("#rsQ", el).value.trim()); };
    el.querySelector(".chips").onclick = (e) => { const c = e.target.dataset.q; if (c) { $("#rsQ", el).value = c; run(c); } };
    if (q) run(q);
  });
}
function productSheet(key) {
  const it = shopList().find((x) => itemKey(x) === key); if (!it) return; const q = (it.q || it.t).replace(/\(.*?\)/g, "").replace(/€.*$/, "").replace(/\b\d+([.,]\d+)?\s*(kg|g|gram|l|liter|ml|stuks?|x)\b/gi, "").replace(/\s+/g, " ").trim();
  openSheet(`<h2>Goedkoopst bij AH</h2><p class="small mute">Gesorteerd op prijs per kilo of liter. Bonus staat erbij.</p>
  <form class="row" id="psF" style="margin-top:10px"><input class="grow" id="psQ" value="${esc(q)}"><button class="btn sm">Zoek</button></form><div id="psR" class="stack" style="gap:8px;margin-top:10px"></div>`, (el) => {
    const run = async (qq) => { const g = sheetGen; const box = $("#psR", el); box.innerHTML = '<div class="skeleton" style="height:64px"></div><div class="skeleton" style="height:64px"></div>';
      try { const d = await ahCall({ action: "products", q: qq, size: 20, sort: "price" }); if (!sheetLive(g)) return;
        box.innerHTML = d.products.slice(0, 12).map((p, n) => `<button class="prow" data-n="${n}">${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy">` : "<span></span>"}<span class="mtxt"><span class="mt">${esc(p.title)}</span><span class="tiny mute">${esc(p.size || "")}${p.perUnit ? " · " + euro(p.perUnit) + (p.perUnitLabel ? "/" + esc(p.perUnitLabel) : "") : ""}</span>${p.bonus ? `<span class="bonus">${esc(p.bonusText || "Bonus")}</span>` : ""}</span><span class="pprice num">${p.was ? `<s class="tiny mute">${euro(p.was)}</s>` : ""}${euro(p.now)}</span></button>`).join("") || '<p class="mute small">Niets gevonden.</p>';
        box.onclick = (e) => { const b = e.target.closest("[data-n]"); if (!b) return; const p = d.products[+b.dataset.n]; const nu = { at: it.at || Date.now(), id: it.id || newId(), t: `${p.title} ${p.size || ""}`.trim(), q: qq, productId: p.id, price: p.now, bonus: p.bonus, done: false }; closeSheet(); mutateMenu((m) => { const n = m.shopping.findIndex((x) => itemKey(x) === key); if (n >= 0) m.shopping[n] = nu; else m.shopping.push(nu); }); toast("Product gekozen"); };
      } catch (e) { if (sheetLive(g)) box.innerHTML = '<p class="err">AH reageert even niet. Probeer het zo opnieuw.</p>'; } };
    $("#psF", el).onsubmit = (e) => { e.preventDefault(); $("#psQ", el).blur(); run($("#psQ", el).value.trim()); }; run(q);
  });
}

/* ---------------- Training ---------------- */
const EX = {
  deadbug: { toesUp: true, n: "Dead bug", q: "dead bug oefening uitleg", cue: ["Onderrug plat tegen de grond", "Arm en tegenovergesteld been langzaam uitstrekken", "Uitademen terwijl je strekt, dan wisselen"],
    A: { h: [22, 86], s: [38, 90], p: [98, 92], kn: [102, 62], an: [134, 62], kf: [104, 63], af: [136, 64], en: [42, 68], wn: [44, 46], ef: [46, 69], wf: [48, 47] },
    B: { h: [22, 86], s: [38, 90], p: [98, 92], kn: [134, 88], an: [172, 88], kf: [104, 63], af: [136, 64], en: [18, 82], wn: [0, 86], ef: [46, 69], wf: [48, 47] } },
  plank: { n: "Plank", q: "plank oefening goede houding", cue: ["Ellebogen onder je schouders", "Billen en buik aanspannen, lichaam in één lijn", "Rustig doorademen"],
    A: { h: [28, 64], s: [44, 72], p: [110, 78], kn: [142, 86], an: [176, 96], kf: [144, 85], af: [178, 95], en: [44, 96], wn: [68, 96], ef: [48, 95], wf: [72, 95] },
    B: { h: [28, 63], s: [44, 71], p: [110, 76], kn: [142, 85], an: [176, 96], kf: [144, 84], af: [178, 95], en: [44, 96], wn: [68, 96], ef: [48, 95], wf: [72, 95] } },
  revcrunch: { toesUp: true, n: "Reverse crunch", q: "reverse crunch uitleg", cue: ["Handen naast je lichaam op de grond", "Knieën naar je borst, billen net los van de grond", "Langzaam terug, niet zwaaien"],
    A: { h: [22, 86], s: [38, 90], p: [98, 92], kn: [112, 62], an: [140, 70], kf: [114, 63], af: [142, 71], en: [64, 96], wn: [88, 97], ef: [66, 95], wf: [90, 96] },
    B: { h: [22, 86], s: [38, 90], p: [94, 82], kn: [82, 48], an: [108, 34], kf: [84, 49], af: [110, 35], en: [64, 96], wn: [88, 97], ef: [66, 95], wf: [90, 96] } },
  side: { stack: true, n: "Zijplank", q: "zijplank side plank uitleg", cue: ["Elleboog onder je schouder", "Heupen hoog, lichaam in één lijn", "Halverwege van kant wisselen"],
    A: { h: [40, 44], s: [54, 54], p: [112, 74], kn: [144, 86], an: [176, 96], kf: [146, 84], af: [178, 93], en: [54, 96], wn: [76, 96], ef: [60, 34], wf: [66, 14] },
    B: { h: [40, 46], s: [54, 56], p: [112, 78], kn: [144, 88], an: [176, 96], kf: [146, 86], af: [178, 93], en: [54, 96], wn: [76, 96], ef: [60, 36], wf: [66, 16] } },
  climber: { n: "Mountain climber, rustig", q: "mountain climbers slow uitleg", cue: ["Handen onder je schouders", "Knie rustig naar je borst, heupen laag", "Gecontroleerd wisselen, geen haast"],
    A: { h: [30, 48], s: [46, 58], p: [112, 66], kn: [82, 80], an: [98, 98], kf: [144, 80], af: [176, 96], en: [46, 78], wn: [46, 98], ef: [50, 78], wf: [50, 98] },
    B: { h: [30, 48], s: [46, 58], p: [112, 66], kn: [144, 80], an: [176, 96], kf: [84, 80], af: [100, 98], en: [46, 78], wn: [46, 98], ef: [50, 78], wf: [50, 98] } },
  hollow: { toesUp: true, n: "Hollow hold, knieën gebogen", q: "hollow body hold beginner", cue: ["Onderrug tegen de grond drukken", "Schouders en voeten net los van de grond", "Vanaf week 5: benen verder strekken"],
    A: { h: [26, 74], s: [40, 82], p: [100, 94], kn: [114, 66], an: [140, 74], kf: [116, 67], af: [142, 75], en: [64, 74], wn: [86, 68], ef: [66, 75], wf: [88, 69] },
    B: { h: [26, 72], s: [40, 80], p: [100, 94], kn: [114, 64], an: [140, 72], kf: [116, 65], af: [142, 73], en: [64, 72], wn: [86, 66], ef: [66, 73], wf: [88, 67] } },
  pushup: { focus: "chest", prop: "bench", n: "Opdrukken", q: "push up elbows 45 degrees technique", cue: ["Handen net buiten schouderbreedte", "Ellebogen schuin naar achteren, ongeveer 45°", "Lichaam als een plank, borst bijna tegen de rand"], x: '<rect x="12" y="66" width="48" height="32" rx="7" class="b-obj"/><rect x="12" y="66" width="48" height="6" rx="3" class="b-objtop"/>',
    A: { h: [34, 34], s: [50, 44], p: [112, 68], kn: [144, 84], an: [176, 98], kf: [146, 83], af: [178, 97], en: [46, 56], wn: [42, 68], ef: [50, 56], wf: [46, 68] },
    B: { h: [40, 50], s: [56, 58], p: [114, 76], kn: [146, 88], an: [176, 98], kf: [148, 87], af: [178, 97], en: [74, 58], wn: [42, 68], ef: [78, 58], wf: [46, 68] } },
};
const lerp = (A, B, t) => { const o = {}; for (const k in A) o[k] = [A[k][0] + (B[k][0] - A[k][0]) * t, A[k][1] + (B[k][1] - A[k][1]) * t]; return o; };
// Filled, tapered body segments (capsules) for a clean illustrated athlete.
const f1 = (v) => v.toFixed(1);
function circ(c, r) { return `M${f1(c[0] - r)} ${f1(c[1])}a${r} ${r} 0 1 1 ${f1(2 * r)} 0a${r} ${r} 0 1 1 ${f1(-2 * r)} 0Z`; }
function cap(a, b, ra, rb) { // quad + two end circles, all wound clockwise so overlaps never punch holes
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L;
  let q = [[a[0] + nx * ra, a[1] + ny * ra], [b[0] + nx * rb, b[1] + ny * rb], [b[0] - nx * rb, b[1] - ny * rb], [a[0] - nx * ra, a[1] - ny * ra]];
  let area = 0; for (let i = 0; i < 4; i++) { const u = q[i], v = q[(i + 1) % 4]; area += u[0] * v[1] - v[0] * u[1]; }
  if (area < 0) q = q.reverse();
  return "M" + q.map((v) => f1(v[0]) + " " + f1(v[1])).join("L") + "Z" + circ(a, ra) + circ(b, rb);
}
const mid = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
function footPath(an, kn, up) { // small shoe pointing away from the shin
  const dx = an[0] - kn[0], dy = an[1] - kn[1], L = Math.hypot(dx, dy) || 1; let fx = -dy / L, fy = dx / L; if (up ? fy > 0 : fy < 0) { fx = -fx; fy = -fy; }
  return cap(an, [an[0] + fx * 7, an[1] + fy * 7], 4.2, 3.4);
}
function bodyLayers(P, e) {
  const far = cap(P.p, P.kf, 8.6, 6.2) + cap(P.kf, P.af, 6, 3.9) + cap(P.s, P.ef, 5.2, 4) + cap(P.ef, P.wf, 3.9, 3);
  const near = cap(P.p, P.kn, 9, 6.4) + cap(P.kn, P.an, 6.2, 4) + cap(P.s, P.en, 5.4, 4.1) + cap(P.en, P.wn, 4, 3.1);
  const neck = mid(P.s, P.h, 0.55);
  const torso = cap(P.s, mid(P.s, P.p, 0.92), 11.2, 9.6) + cap(P.s, neck, 4.4, 4.2);
  const shorts = cap(mid(P.p, P.s, 0.12), mid(P.p, P.kn, 0.45), 10.2, 7.6) + cap(P.p, mid(P.p, P.kf, 0.42), 9.4, 7.2);
  const shoes = footPath(P.an, P.kn, e.toesUp) + footPath(P.af, P.kf, e.toesUp);
  const core = mid(P.s, P.p, e.focus === "chest" ? 0.2 : 0.62);
  return { far, near, torso, shorts, shoes, head: P.h, core };
}
function applyPose(svg, P, e) {
  const L = bodyLayers(P, e);
  for (const k of ["far", "near", "torso", "shorts", "shoes"]) { const el = svg.querySelector(".b-" + k); if (el) el.setAttribute("d", L[k]); }
  const h = svg.querySelector(".b-head"); h.setAttribute("cx", f1(L.head[0])); h.setAttribute("cy", f1(L.head[1]));
  const g = svg.querySelector(".b-glow"); g.setAttribute("cx", f1(L.core[0])); g.setAttribute("cy", f1(L.core[1]));
  const xs = [P.h, P.s, P.p, P.an, P.af, P.wn, P.wf].map((q) => q[0]); const sh = svg.querySelector(".b-shadow"); sh.setAttribute("cx", f1((Math.min(...xs) + Math.max(...xs)) / 2)); sh.setAttribute("rx", f1((Math.max(...xs) - Math.min(...xs)) / 2 + 6));
}
let figN = 0;
function figSvg(k) {
  const e = EX[k], id = "g" + ++figN, L = bodyLayers(e.A, e);
  const xs = [e.A.h, e.A.s, e.A.p, e.A.an, e.A.af, e.A.wn, e.A.wf].map((q) => q[0]);
  return `<svg viewBox="-6 6 212 104" class="fig3" data-ex="${k}" role="img" aria-label="${esc(e.n)}">
  <defs>
    <linearGradient id="${id}t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff7457"/><stop offset="1" stop-color="#e63c1d"/></linearGradient>
    <linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--skin1)"/><stop offset="1" style="stop-color:var(--skin2)"/></linearGradient>
    <linearGradient id="${id}p" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1f6359"/><stop offset="1" stop-color="#0d3934"/></linearGradient>
    <radialGradient id="${id}g"><stop offset="0" stop-color="#ff4d2e" stop-opacity=".55"/><stop offset="1" stop-color="#ff4d2e" stop-opacity="0"/></radialGradient>
  </defs>
  <rect x="-2" y="97" width="204" height="7" rx="3.5" class="b-mat"/>
  ${e.x || ""}
  <ellipse class="b-shadow" cx="${f1((Math.min(...xs) + Math.max(...xs)) / 2)}" cy="99" rx="${f1((Math.max(...xs) - Math.min(...xs)) / 2 + 6)}" ry="3.2"/>
  <path class="b-far" d="${L.far}"/>
  <circle class="b-glow" r="26" cx="${f1(L.core[0])}" cy="${f1(L.core[1])}" fill="url(#${id}g)"/>
  <path class="b-torso" d="${L.torso}" fill="url(#${id}t)"/>
  <path class="b-shorts" d="${L.shorts}" fill="url(#${id}p)"/>
  <circle class="b-head" r="8.6" cx="${f1(L.head[0])}" cy="${f1(L.head[1])}" fill="url(#${id}s)"/>
  <path class="b-near" d="${L.near}" fill="url(#${id}s)"/>
  <path class="b-shoes" d="${L.shoes}"/>
</svg>`;
}
{ // smooth pose animation for every visible figure
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const loop = (now) => {
    if (!still.matches) {
      const ph = (now % 3000) / 3000; const seg = ph < 0.38 ? ph / 0.38 : ph < 0.5 ? 1 : ph < 0.88 ? 1 - (ph - 0.5) / 0.38 : 0; const t = seg * seg * (3 - 2 * seg);
      document.querySelectorAll("svg.fig3[data-ex]").forEach((svg) => { const e = EX[svg.dataset.ex]; if (e && e.B) applyPose(svg, lerp(e.A, e.B, t), e); });
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
const coreTiming = () => { const w = WK(), work = w <= 2 ? 35 : w <= 4 ? 40 : 45; return { work, rest: 60 - work }; };
const PUSH = [{ w: 2, l: "Week 1-2", t: "Schuin tegen het aanrecht of de bank", r: "3 × 8-10" }, { w: 4, l: "Week 3-4", t: "Lager: op een stoel of traptrede", r: "3 × 8" }, { w: 6, l: "Week 5-6", t: "Op de grond, alleen langzaam zakken (3 tellen)", r: "3 × 5" }, { w: 999, l: "Week 7+", t: "Op de grond, volledige herhalingen", r: "3 × zoveel als netjes gaat" }];
const pushPhase = () => PUSH.find((p) => WK() <= p.w);
const yt = (q) => "https://www.youtube.com/results?search_query=" + encodeURIComponent(q);
/* ---------- 3D figures (lazy) + muscle map ---------- */
let F3 = null; const f3 = () => F3 || (F3 = import("./fig3d.js"));
const figImg = (k, w, h, cls = "") => `<img class="snap ${cls}" data-fig="${k}" data-w="${w}" data-h="${h}" alt="${esc(EX[k].n)}">`;
function hydrateFigs(root) {
  const imgs = [...(root || document).querySelectorAll("img[data-fig]:not([src])")]; if (!imgs.length) return;
  f3().then((m) => { let i = 0; const step = () => { const img = imgs[i++]; if (!img) return; try { img.src = m.snapshot(EX, img.dataset.fig, +img.dataset.w, +img.dataset.h, true); } catch (e) { img.outerHTML = figSvg(img.dataset.fig); } setTimeout(step, 16); }; step(); })
    .catch(() => imgs.forEach((img) => (img.outerHTML = figSvg(img.dataset.fig))));
}
let live = null; // one live WebGL view at a time
function mountLive(el, k) { if (live) { live.stop(); live = null; } return f3().then((m) => { if (!el.isConnected) return null; live = m.mount(el, EX, k); return live; }).catch(() => { el.innerHTML = figSvg(k); return null; }); }
function stopLive() { if (live) { live.stop(); live = null; } }
const MUS = { abs: "Rechte buikspieren", obliques: "Schuine buikspieren", chest: "Borst", triceps: "Triceps", shoulders: "Schouders", glutes: "Bilspieren", quads: "Bovenbenen", hipflex: "Heupbuigers", lowerback: "Onderrug" };
const MUSDATA = { deadbug: [["abs"], ["obliques", "hipflex", "lowerback"]], plank: [["abs"], ["shoulders", "glutes", "obliques"]], revcrunch: [["abs"], ["hipflex", "obliques"]], side: [["obliques"], ["abs", "shoulders", "glutes"]], climber: [["abs"], ["shoulders", "hipflex", "quads"]], hollow: [["abs"], ["hipflex", "quads"]], pushup: [["chest", "triceps"], ["shoulders", "abs"]] };
function muscleMap(prim, sec) {
  const c = (g) => (prim.includes(g) ? "m-p" : sec.includes(g) ? "m-s" : "m-o");
  const body = `<circle cx="50" cy="16" r="10"/><path d="M44 26h12v6H44z"/><path d="M30 34q20-6 40 0l6 6 4 30-4 30-6-2-2-28-2 30q0 10-4 16l-2 6H40l-2-6q-4-6-4-16l-2-30-2 28-6 2-4-30 4-30z"/><path d="M38 106h24l-2 44-3 40h-6l-3-40-3 40h-6l-3-40z"/>`;
  const front = `<g class="m-body">${body}</g>
    <path class="${c("shoulders")}" d="M30 34q-6 2-7 10l7 2 4-8z M70 34q6 2 7 10l-7 2-4-8z"/>
    <path class="${c("chest")}" d="M36 38q7-3 13 0v12q-7 3-14-1z M64 38q-7-3-13 0v12q7 3 14-1z"/>
    <g class="${c("abs")}"><rect x="43" y="54" width="6" height="8" rx="2"/><rect x="51" y="54" width="6" height="8" rx="2"/><rect x="43" y="64" width="6" height="8" rx="2"/><rect x="51" y="64" width="6" height="8" rx="2"/><rect x="43" y="74" width="6" height="9" rx="2"/><rect x="51" y="74" width="6" height="9" rx="2"/></g>
    <path class="${c("obliques")}" d="M36 54l5 2v26l-4-4z M64 54l-5 2v26l4-4z"/>
    <path class="${c("hipflex")}" d="M40 88l7 6v10l-8-6z M60 88l-7 6v10l8-6z"/>
    <path class="${c("quads")}" d="M39 108l9 2-1 34h-6z M61 108l-9 2 1 34h6z"/>`;
  const back = `<g class="m-body">${body}</g>
    <path class="${c("shoulders")}" d="M30 34q-6 2-7 10l7 2 4-8z M70 34q6 2 7 10l-7 2-4-8z"/>
    <path class="${c("triceps")}" d="M24 46l5 1-1 18-5-2z M76 46l-5 1 1 18 5-2z"/>
    <path class="${c("lowerback")}" d="M43 70h14v16H43z"/>
    <path class="${c("glutes")}" d="M38 90q6-3 12 0v14q-6 3-12 0z M62 90q-6-3-12 0v14q6 3 12 0z"/>`;
  return `<div class="mmap"><svg viewBox="0 0 100 196" aria-hidden="true">${front}</svg><svg viewBox="0 0 100 196" aria-hidden="true">${back}</svg></div>`;
}
const exPlan = (k) => { const c = coreTiming(); if (k === "plank") return { sets: ["2×"], rest: `${plankSecs()}s`, label: "per dag" }; if (k === "pushup") { const pp = pushPhase(); return { sets: ["3×", pp.r.replace("3 × ", "")], rest: "75s", label: pp.t }; } return { sets: ["2 rondes"], rest: `${c.work}s / ${c.rest}s`, label: "in Core 12" }; };

// What kind of training a plan text means
function planKind(t) { const x = String(t || "").toLowerCase(); if (!x.trim() || /^(rust|-|niets)$/.test(x.trim())) return "rest"; if (/volt|hyrox|hiit|les|strength|bootcamp|spinning|crossfit/.test(x)) return "class"; if (/hardlo|run|loop|fiets|zwem|wandel/.test(x)) return "cardio"; if (/core|opdruk/.test(x)) return "home"; return "other"; }
const trainedOn = (d) => S.t.some((x) => x.date === d) || !!(S.c[d] && S.c[d].move);
function viewTrain() {
  const c = coreTiming(), pp = pushPhase(), p = P(); const wd = WD[new Date().getDay()]; const plan = (p.plan && p.plan[wd]) || ""; const kind = planKind(plan);
  const mon = weekKey(0); const done = trainedOn(today());
  const strip = WEEK.map((k) => { const d = dateOf(mon, k); const t = (p.plan && p.plan[k]) || ""; const kd = planKind(t); const ok = trainedOn(d); const past = d < today();
    return `<button class="tday${d === today() ? " today" : ""}${ok ? " ok" : past && kd !== "rest" ? " miss" : ""}" data-tp="${esc(DAYNAME[k] + ": " + (t || "Rust") + (ok ? " · gedaan ✓" : ""))}"><span>${k}</span><i>${ok ? ICON_CHECK : kd === "rest" ? "💤" : kd === "class" ? "🏋️" : kd === "cardio" ? (/wandel/i.test(t) ? "🚶" : /fiets/i.test(t) ? "🚴" : "🏃") : "🧘"}</i></button>`; }).join("");
  const time = (plan.match(/(\d{1,2})[:.](\d{2})/) || [])[0];
  const hero = kind === "class" || kind === "cardio" || kind === "other"
    ? `<section class="tw-hero plain"><div class="tw-body"><span class="tw-tag">${done ? "✓ Gedaan vandaag" : "Vandaag"}</span><h2>${esc(plan.replace(/\s*\d{1,2}[:.]\d{2}/, ""))}</h2><div class="tw-meta">${time ? `<span>${esc(time.replace(".", ":"))}</span>` : ""}<span>${kind === "class" ? "Les bij Volt" : "Eigen training"}</span>${p.goal === "sixpack" ? `<span>+ plank ${plankSecs()}s</span>` : ""}</div>
        <div class="row" style="margin-top:14px;gap:8px">${done ? `<span class="btn ghost tw-start" style="background:rgba(255,255,255,.12);color:#fff">Goed bezig</span>` : `<button class="btn tw-start" id="logToday">Gedaan, log het</button>`}<button class="btn ghost tw-start" data-start="plank" style="background:rgba(255,255,255,.12);color:#fff">Plank</button></div></div></section>`
    : kind === "rest"
    ? `<section class="tw-hero plain"><div class="tw-body"><span class="tw-tag">Rustdag</span><h2>Herstel telt ook</h2><div class="tw-meta"><span>15 min wandelen</span>${p.goal === "sixpack" ? `<span>plank 2× ${plankSecs()}s</span>` : ""}</div><div class="row" style="margin-top:14px;gap:8px">${p.goal === "sixpack" ? `<button class="btn tw-start" data-start="plank">Start plank</button>` : ""}<button class="btn ghost tw-start" data-start="core" style="background:rgba(255,255,255,.12);color:#fff">Toch core 12</button></div></div></section>`
    : `<section class="tw-hero" data-start="core" role="button" tabindex="0">${figImg("deadbug", 680, 600, "tw-img")}<div class="tw-shade"></div>
      <div class="tw-body"><span class="tw-tag">${done ? "✓ Gedaan vandaag" : "Workout van vandaag"}</span><h2>Core 12</h2><div class="tw-meta"><span>12 min</span><span>6 oefeningen × 2 rondes</span><span>${c.work}s aan · ${c.rest}s rust</span></div><span class="btn tw-start">${done ? "Nog een keer" : "Start workout"}</span></div></section>`;
  const recent = S.t.slice(0, 5);
  $("#root").innerHTML = header("Training", "Week " + WK() + " · bouwt vanzelf op") + `
  <main class="pad view">
    <div class="tweek">${strip}</div>
    <div class="row" style="justify-content:space-between;margin:-2px 2px 12px"><span class="tiny mute">${WEEK.filter((k) => trainedOn(dateOf(mon, k))).length} van ${WEEK.filter((k) => planKind(p.plan && p.plan[k]) !== "rest").length} trainingen deze week</span><button class="link small" id="editPlan">Schema aanpassen</button></div>
    ${hero}
    <div class="grid${kind === "home" ? "2" : "3"}" style="margin-top:12px">
      ${kind === "home" ? "" : `<section class="tw-tile" data-start="core" role="button" tabindex="0">${figImg("deadbug", 340, 380, "tw-img")}<div class="tw-shade"></div><div class="tw-body sm"><h3>Core 12</h3><span>12 min</span></div></section>`}
      <section class="tw-tile" data-start="plank" role="button" tabindex="0">${figImg("plank", 340, 380, "tw-img")}<div class="tw-shade"></div><div class="tw-body sm"><h3>Plank</h3><span>${plankSecs()} sec · 2× per dag</span></div></section>
      <section class="tw-tile" data-start="push" role="button" tabindex="0">${figImg("pushup", 340, 380, "tw-img")}<div class="tw-shade"></div><div class="tw-body sm"><h3>Opdrukken</h3><span>${esc(pp.r)}</span></div></section>
    </div>
    <div class="section-title"><h2>Laatst gedaan</h2><button class="link small" id="addT2">+ Toevoegen</button></div>
    <div class="card" style="padding:4px 16px"><ul class="list">${recent.map((x) => `<li><div><div style="font-weight:600">${esc(x.type)}</div><div class="tiny mute">${esc(nlDate(x.date))}${x.note ? " · " + esc(x.note) : ""}</div></div><span class="num small">${esc(x.min || "")}′</span></li>`).join("") || '<li class="mute small">Nog niets gelogd. Trainingen van je Garmin komen hier vanzelf via Apple Gezondheid.</li>'}</ul></div>
    <div class="section-title"><h2>Oefeningen</h2><span class="tiny mute">Tik voor uitleg</span></div>
    <div class="exgrid">${Object.keys(EX).map((k) => `<button class="extile" data-ex="${k}">${figImg(k, 360, 230, "ex-img")}<span class="ex-n">${esc(EX[k].n)}</span><span class="ex-m">${esc(MUS[MUSDATA[k][0][0]])}</span></button>`).join("")}</div>
  </main>`;
  $("#root").querySelectorAll(".extile").forEach((b) => (b.onclick = () => exerciseSheet(b.dataset.ex)));
  $("#root").querySelector(".tweek").onclick = (e) => { const d = e.target.closest("[data-tp]"); if (d) toast(d.dataset.tp); };
  $("#editPlan").onclick = pgPlan; $("#addT2").onclick = () => workoutSheet();
  const lt = $("#logToday"); if (lt) lt.onclick = () => { logWorkout(plan.replace(/\s*\d{1,2}[:.]\d{2}/, "") || "Training", kind === "class" ? 45 : 30, "via app"); saveCheck("move", true); toast("Training gelogd. Sterk!"); draw(); };
  hydrateFigs($("#root"));
}
function exerciseSheet(k) {
  const e = EX[k], [prim, sec] = MUSDATA[k], pl = exPlan(k);
  openSheet(`<div class="ex-stage" id="exStage"></div>
    <h2 style="margin-top:14px">${esc(e.n)}</h2><div class="row tiny mute" style="gap:6px;margin-top:4px"><span class="lvl"><i></i><i></i><i class="off"></i></span>Beginner · ${esc(pl.label)}</div>
    <div class="ex-grid">${pl.sets.map((s) => `<div>${esc(s)}</div>`).join("")}<div class="t">⏱ ${esc(pl.rest)}</div></div>
    <div class="section-title"><h3>Zo doe je het</h3></div>
    <ol class="steps">${e.cue.map((c) => `<li>${esc(c)}</li>`).join("")}</ol>
    ${k === "pushup" ? `<div class="card flat small" style="margin-top:8px"><b>Jouw aandachtspunt:</b> ellebogen schuin naar achteren (±45°), niet recht opzij. Duw "de vloer uit elkaar", dan draaien ze vanzelf goed. Opbouw nu: ${esc(pushPhase().t)}, ${esc(pushPhase().r)}.</div>` : ""}
    <div class="ex-mus"><div><div class="tiny mute">Primair</div><b>${prim.map((g) => esc(MUS[g])).join(", ")}</b><div class="tiny mute" style="margin-top:10px">Secundair</div><span class="small">${sec.map((g) => esc(MUS[g])).join(", ")}</span></div>${muscleMap(prim, sec)}</div>
    <p style="margin-top:14px"><a class="link small" href="${yt(e.q)}" target="_blank" rel="noopener">Uitleg-filmpje zoeken op YouTube</a></p>`, (el) => { mountLive($("#exStage", el), k); });
  sheetCleanup = stopLive;
}
let R = null, actx = null;
function beep(f, d) { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); const o = actx.createOscillator(), g = actx.createGain(); o.frequency.value = f; g.gain.value = 0.15; o.connect(g); g.connect(actx.destination); o.start(); o.stop(actx.currentTime + (d || 0.15)); } catch (e) {} }
function buildSteps(kind) {
  const s = [{ ex: null, secs: 5, name: "Klaar maken" }];
  if (kind === "core") { const { work, rest } = coreTiming(), list = ["deadbug", "plank", "revcrunch", "side", "climber", "hollow"]; for (let r = 1; r <= 2; r++) list.forEach((k, i) => { s.push({ ex: k, secs: work, name: EX[k].n, round: r }); if (!(r === 2 && i === list.length - 1)) s.push({ ex: null, secs: rest, name: "Rust", next: list[(i + 1) % list.length] }); }); }
  if (kind === "plank") s.push({ ex: "plank", secs: plankSecs(), name: "Plank" });
  if (kind === "push") { const pp = pushPhase(); for (let i = 1; i <= 3; i++) { s.push({ ex: "pushup", secs: 0, name: `Set ${i} van 3`, reps: pp.t + ": " + pp.r.replace("3 × ", "") }); if (i < 3) s.push({ ex: null, secs: 75, name: "Rust", next: "pushup" }); } }
  s[0].next = s[1].ex; return s;
}
const RING = 2 * Math.PI * 92;
const IC = { pause: '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1.5"/><rect x="14" y="5" width="4" height="14" rx="1.5"/></svg>', play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>', next: '<svg viewBox="0 0 24 24"><path d="M5 6.2v11.6a1 1 0 0 0 1.6.8l8-5.8a1 1 0 0 0 0-1.6l-8-5.8A1 1 0 0 0 5 6.2z"/><rect x="16.5" y="5" width="3" height="14" rx="1.2"/></svg>', close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>' };
let voiceOn = true; try { voiceOn = localStorage.getItem("bb-voice") !== "0"; } catch (e) {}
let nlVoice = null; const pickVoice = () => { try { const vs = speechSynthesis.getVoices(); nlVoice = vs.find((v) => /nl[-_]NL/i.test(v.lang)) || vs.find((v) => /^nl/i.test(v.lang)) || null; } catch (e) {} };
if ("speechSynthesis" in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
// iOS Safari: speech only plays after a first utterance inside a tap, and cancel() directly before speak() can swallow the new line.
let sayT = 0;
function speakNow(t) { try { if (!nlVoice) pickVoice(); const u = new SpeechSynthesisUtterance(t); u.lang = "nl-NL"; if (nlVoice) u.voice = nlVoice; u.rate = 1.03; u.volume = 1; speechSynthesis.speak(u); } catch (e) {} }
function say(t) {
  if (!voiceOn || !("speechSynthesis" in window)) return;
  try { clearTimeout(sayT); if (speechSynthesis.speaking || speechSynthesis.pending) { speechSynthesis.cancel(); sayT = setTimeout(() => speakNow(t), 120); } else speakNow(t); if (speechSynthesis.paused) speechSynthesis.resume(); } catch (e) {}
}
function unlockAudio() { // call synchronously inside the tap that starts a workout
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === "suspended") actx.resume(); } catch (e) {}
  if (voiceOn && "speechSynthesis" in window) { try { speechSynthesis.cancel(); speakNow(" "); } catch (e) {} }
}
const VOL_ON = '<svg viewBox="0 0 24 24"><path d="M4 9.5v5a1 1 0 0 0 1 1h3l4.4 3.6a.6.6 0 0 0 1-.5V5.4a.6.6 0 0 0-1-.5L8 8.5H5a1 1 0 0 0-1 1z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const VOL_OFF = '<svg viewBox="0 0 24 24"><path d="M4 9.5v5a1 1 0 0 0 1 1h3l4.4 3.6a.6.6 0 0 0 1-.5V5.4a.6.6 0 0 0-1-.5L8 8.5H5a1 1 0 0 0-1 1z"/><path d="M17 9.5l5 5M22 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const mmss = (sec) => Math.floor(sec / 60) + ":" + String(Math.max(0, Math.round(sec % 60))).padStart(2, "0");
function startSession(kind) {
  if (!P()) return; unlockAudio(); R = { kind, steps: buildSteps(kind), i: 0, end: 0, paused: false, left: 0, done: false }; beep(660, 0.05);
  const work = R.steps.filter((s) => s.ex).length;
  const pl = $("#player"); pl.innerHTML = `<div class="pl">
    <div class="pl-top"><button class="pl-ic" id="pClose" aria-label="Stoppen">${IC.close}</button><div class="pl-count" id="pCount"></div><button class="pl-ic" id="pVoice" aria-label="Stem aan of uit">${voiceOn ? VOL_ON : VOL_OFF}</button></div>
    <div class="pl-bar"><i id="pBar"></i></div>
    <div class="pl-stage"><div class="pl-glow"></div><div class="pl-fig" id="pFig"></div></div>
    <div class="pl-kicker" id="pKick"></div><h2 class="pl-name" id="pName"></h2>
    <div class="pl-timer" id="pTimer"><svg viewBox="0 0 200 200"><circle cx="100" cy="100" r="92" class="pl-track"/><circle cx="100" cy="100" r="92" class="pl-prog" id="pRing" stroke-dasharray="${RING.toFixed(1)}" stroke-dashoffset="0"/></svg><div class="pl-time"><b id="pTime"></b><span id="pUnit"></span></div></div>
    <ul class="pl-cues" id="pCue"></ul>
    <div class="pl-next" id="pNext"></div>
    <div class="pl-ctrl"><span style="width:56px"></span><button class="pl-main" id="pPause" aria-label="Pauze">${IC.pause}</button><button class="pl-ic big" id="pSkip" aria-label="Volgende">${IC.next}</button></div>
    <a class="pl-vid" id="pVid" target="_blank" rel="noopener" href="https://www.youtube.com">Uitleg-filmpje zoeken</a>
  </div>`;
  R.work = work;
  requestAnimationFrame(() => pl.classList.add("open")); document.body.style.overflow = "hidden";
  $("#pPause").onclick = () => { if (!R || R.done) return; const st = R.steps[R.i]; if (!st.secs) { goStep(R.i + 1); return; } if (R.paused) { R.end = Date.now() + R.left; R.paused = false; $("#pPause").innerHTML = IC.pause; } else { R.left = Math.max(0, R.end - Date.now()); R.paused = true; $("#pPause").innerHTML = IC.play; } };
  $("#pSkip").onclick = () => { if (!R) return; if (R.done) closeSession(); else goStep(R.i + 1); };
  $("#pClose").onclick = closeSession;
  $("#pVoice").onclick = () => { voiceOn = !voiceOn; try { localStorage.setItem("bb-voice", voiceOn ? "1" : "0"); } catch (e) {} $("#pVoice").innerHTML = voiceOn ? VOL_ON : VOL_OFF; if (!voiceOn && "speechSynthesis" in window) speechSynthesis.cancel(); else say("Stem staat aan"); };
  try { navigator.wakeLock && navigator.wakeLock.request("screen").then((l) => (R && (R.lock = l))).catch(() => {}); } catch (e) {}
  goStep(0);
}
function goStep(i) {
  if (i >= R.steps.length) return finishSession();
  R.i = i; const st = R.steps[i], k = st.ex || st.next; R.end = Date.now() + st.secs * 1000; R.paused = false;
  const pl = $("#player .pl"); pl.classList.toggle("rest", !st.ex); pl.classList.toggle("reps", !st.secs);
  if (k) { if (live && R.liveOn) live.set(k); else { R.liveOn = true; mountLive($("#pFig"), k); } }
  const n = R.steps.slice(0, i + 1).filter((s) => s.ex).length;
  $("#pCount").textContent = st.ex ? `Oefening ${n} van ${R.work}` : i === 0 ? "Maak je klaar" : "Even op adem komen";
  $("#pKick").textContent = st.ex ? (st.round ? `Ronde ${st.round}` : R.kind === "push" ? "Opdrukschool" : "Plank") : i === 0 ? "Maak je klaar" : "Rust · straks";
  $("#pName").textContent = st.ex ? EX[st.ex].n : st.next ? EX[st.next].n : "";
  $("#pCue").innerHTML = st.ex ? EX[st.ex].cue.slice(0, 2).map((c) => `<li>${esc(c)}</li>`).join("") : "";
  const nx = R.steps.slice(i + 1).find((s) => s.ex);
  $("#pNext").innerHTML = st.ex && nx ? `<span class="tiny">Hierna</span><b>${esc(EX[nx.ex].n)}</b>` : "";
  $("#pUnit").textContent = st.secs ? "sec" : "herhalingen"; if (!st.secs) $("#pTime").textContent = (st.reps || "").split(": ").pop();
  $("#pPause").innerHTML = st.secs ? IC.pause : IC.next.replace("<svg", '<svg class="chk"'); $("#pPause").setAttribute("aria-label", st.secs ? "Pauze" : "Klaar, verder");
  $("#pBar").style.width = (i / R.steps.length) * 100 + "%"; $("#pVid").href = yt(k ? EX[k].q : "core workout thuis");
  if (i > 0) { beep(st.ex ? 880 : 520); if (navigator.vibrate) navigator.vibrate(st.ex ? [60] : [30, 40, 30]); }
  R.said = {};
  if (st.ex) say(`${st.round === 2 && n === R.work ? "Laatste oefening. " : ""}${EX[st.ex].n}${st.secs ? ", " + st.secs + " seconden" : ", " + (st.reps || "").split(": ").pop() + " herhalingen"}. ${EX[st.ex].cue[0]}.`);
  else if (i === 0) setTimeout(() => say(`Maak je klaar. We beginnen met ${EX[st.next].n}.`), 250);
  else if (st.next) say(`Rust, ${st.secs} seconden. Hierna: ${EX[st.next].n}.`);
  tick();
}
function tick() {
  if (!R || R.done) return; const st = R.steps[R.i]; const ring = $("#pRing"); if (!ring) return;
  if (!st.secs) { ring.style.strokeDashoffset = "0"; return; }
  const left = R.paused ? R.left : Math.max(0, R.end - Date.now()); const s = Math.ceil(left / 1000);
  if ($("#pTime").textContent !== String(s)) { $("#pTime").textContent = s; if (s <= 3 && s > 0 && !R.paused) beep(660, 0.06);
    const restAll = left / 1000 + R.steps.slice(R.i + 1).reduce((a, x) => a + (x.secs || 40), 0); const n = R.steps.slice(0, R.i + 1).filter((x) => x.ex).length;
    $("#pCount").textContent = (st.ex ? `Oefening ${n} van ${R.work}` : R.i === 0 ? "Maak je klaar" : "Rust") + ` · nog ${mmss(restAll)}`;
    if (!R.paused && st.ex && st.secs >= 30 && s === Math.round(st.secs / 2) && !R.said.half) { R.said.half = 1; say("Halverwege. Goed bezig."); }
    if (!R.paused && st.ex && s === 10 && !R.said.ten) { R.said.ten = 1; say("Nog tien seconden."); } }
  ring.style.strokeDashoffset = String(RING * (1 - left / (st.secs * 1000)));
  if (!R.paused && left <= 0) goStep(R.i + 1);
}
setInterval(tick, 100);
function finishSession() {
  const k = R.kind; R.done = true; beep(988, 0.3); say("Klaar! Goed gedaan. Je training is opgeslagen."); if (navigator.vibrate) navigator.vibrate([80, 60, 120]);
  if (k === "core") { saveCheck("core", true); saveCheck("move", true); logWorkout("Core thuis", 12); }
  if (k === "plank") saveCheck(new Date().getHours() < 14 ? "plankAM" : "plankPM", true);
  if (k === "push") { saveCheck("push", true); logWorkout("Opdrukschool", 8); }
  const pl = $("#player .pl"); pl.classList.remove("rest", "reps"); pl.classList.add("done");
  $("#pCount").textContent = "Klaar"; $("#pKick").textContent = "Goed gedaan"; $("#pName").textContent = k === "core" ? "Core 12 afgerond" : k === "push" ? "Opdrukschool afgerond" : "Plank afgerond";
  stopLive(); $("#pFig").innerHTML = '<div class="pl-trophy"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="5 12.5 10 17 19 7"/></svg></div>';
  $("#pTime").textContent = "✓"; $("#pUnit").textContent = "opgeslagen"; $("#pCue").innerHTML = ""; $("#pNext").innerHTML = ""; $("#pBar").style.width = "100%"; $("#pRing").style.strokeDashoffset = "0";
  $("#pPause").innerHTML = IC.close; $("#pPause").setAttribute("aria-label", "Sluiten"); $("#pPause").onclick = closeSession; $("#pSkip").classList.add("hide");
}
function closeSession() { try { speechSynthesis.cancel(); } catch (e) {} stopLive(); if (R && R.lock) try { R.lock.release(); } catch (e) {} R = null; $("#player").classList.remove("open"); document.body.style.overflow = ""; setTimeout(() => ($("#player").innerHTML = ""), 450); flushRender(); draw(); }

/* ---------------- Coach ---------------- */
let coachBusy = false;
const CHIPS = ["Hoe ging mijn week?", "Stel een trainingsweek voor", "Stel een weekmenu voor", "Hoe lig ik op schema?", "Ik ben alleen thuis en heb trek", "Mijn les gaat niet door, wat nu?", "Wat neem ik als lunch?"];
const PROMPTS = { "Hoe ging mijn week?": "Geef me een korte terugblik op mijn afgelopen 7 dagen (gewicht, eiwit, trainingen, trek, wat goed ging) en één concreet focuspunt voor komende week.", "Stel een trainingsweek voor": "Stel een trainingsweek voor me voor, passend bij mijn doel en bij wanneer mijn partner sport. Laat eerst het voorstel per dag zien en pas het pas aan in de app als ik ja zeg.", "Stel een weekmenu voor": "Stel een gezinsweekmenu voor (kindvriendelijk, past bij onze doelen, budget, met boodschappenlijst). Laat eerst het voorstel zien en zet het pas in de app als ik ja zeg." };
function viewCoach() {
  $("#root").innerHTML = header("Coach", "Denkt mee en past je plan aan") + `
  <main class="pad view coachview">${S.chat.length ? `<div class="row" style="justify-content:flex-end;margin-bottom:6px"><button type="button" class="btn sm ghost" id="chatNew">Nieuw gesprek</button></div>` : ""}<div class="chat" id="chatLog"></div><div class="chips" id="chips">${CHIPS.map((c) => `<button type="button">${esc(c)}</button>`).join("")}</div>
  <form class="composer" id="chatForm"><textarea id="chatIn" rows="1" placeholder="Vraag iets aan je coach…"></textarea><button class="btn" id="chatSend" aria-label="Versturen"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button></form>
  <p class="tiny mute" id="chatMsg" style="margin-top:8px"></p></main>`;
  renderChat();
  const cn = $("#chatNew"); if (cn) { let t; cn.onclick = () => { if (coachBusy) return; if (!cn.dataset.sure) { cn.dataset.sure = "1"; cn.textContent = "Gesprek wissen?"; cn.classList.add("warn"); t = setTimeout(() => { delete cn.dataset.sure; cn.textContent = "Nieuw gesprek"; cn.classList.remove("warn"); }, 3000); return; } clearTimeout(t); S.chat = []; save("chat/" + S.slot, { turns: [] }); draw(); toast("Nieuw gesprek. De coach kent je doelen en gegevens nog steeds."); }; }
  $("#chips").onclick = (e) => { if (e.target.tagName === "BUTTON") ask(PROMPTS[e.target.textContent] || e.target.textContent); };
  $("#chatForm").onsubmit = (e) => { e.preventDefault(); const v = $("#chatIn").value.trim(); if (v) { $("#chatIn").value = ""; ask(v); } };
  const ta = $("#chatIn"); ta.oninput = () => { ta.style.height = "auto"; ta.style.height = Math.min(140, ta.scrollHeight) + "px"; };
  setTimeout(() => window.scrollTo({ top: document.body.scrollHeight }), 50);
}
function renderChat(extra) {
  const el = $("#chatLog"); if (!el) return;
  const log = S.chat.slice(-30);
  el.innerHTML = (log.length ? log.map((t) => `<div class="bubble ${t.role === "user" ? "me" : t.role === "tool" ? "tool" : "ai"}">${esc(t.content)}</div>`).join("") : `<div class="bubble ai">Hoi ${esc(P().name)}! Ik ken je doelen, je schema en jullie menu. Vraag gerust iets, of laat me iets aanpassen.</div>`) + (extra || "");
}
function context() {
  const p = P(); const since = new Date(); since.setDate(since.getDate() - 21); const s = ymd(since);
  return JSON.stringify({ vandaag: today(), weekdag: WD[new Date().getDay()], week: WK(), profiel: p, gewicht: S.w.filter((x) => x.date >= s).map((x) => [x.date, x.kg, x.waist || null]), trainingen: S.t.filter((x) => x.date >= s).map((x) => [x.date, x.type, x.min]), dagen: Object.values(S.c).filter((x) => x.date >= s).map((x) => { const f = x.food || []; return { datum: x.date, eiwit: f.reduce((a, b) => a + (b.p || 0), 0) || null, kcal: f.reduce((a, b) => a + (b.k || 0), 0) || null, afgevinkt: Object.keys(x).filter((k) => x[k] === true), trek: (x.cravings || []).map((c) => c.at + " " + c.res) }; }), gezondheid: Object.values(S.h).filter((x) => x.date >= s).map((x) => [x.date, x.steps || null, x.sleepHours || null, x.restingHR || null, x.activeKcal || null]), weekplan: Object.fromEntries([["deze", 0], ["volgende", 1]].map(([n, o]) => [n, Object.fromEntries(WEEK.map((k) => [k, Object.fromEntries(PLAN_SLOTS.map((sl) => { const pm = planMeal(weekKey(o), k, sl); return [sl, pm.off ? "niet thuis" : sl === "diner" ? (pm.recipe ? pm.recipe.meal : null) : `${pm.id} ${pm.item ? pm.item.t : ""}${pm.who.length < SLOTS.length ? " (alleen " + pm.who.map(nameOf).join(", ") + ")" : ""}`]; }))]))])), maaltijdkeuzes: Object.fromEntries(["ontbijt", "snack1", "lunch", "snack2"].map((sl) => [sl, mealOptions(sl, S.slot).slice(0, 40).map((m) => `${m.id}: ${m.t}${m.fat ? " [" + fatLabel(m.fat) + "]" : ""}`)])), eetplan: bdOn(S.slot) ? "Broodje Dunner (e-books van Bo). Regels: per dag maximaal 2 vettere maaltijden (ontbijt, lunch, avond), minstens 1 magere. Max 2 eieren per dag. Tussendoortjes bij voorkeur mager (rauwkost, gerookte kipfilet met augurk, kwark met rood fruit); niet nog een handje noten als er al noten in de maaltijden zitten. Zondagavond cheatmeal met 2 à 3 glazen wijn. Recepten met id b..-.. komen uit de e-books; noem deze bij voorkeur." : null, boodschappen: shopList().map((x) => x.t), picnicVaakBesteld: ((S.picnic && S.picnic.top) || []).slice(0, 20).map((x) => x.name), partner: SLOTS.filter((x) => x !== S.slot).map((x) => (S.profiles[x] ? { naam: S.profiles[x].name, doel: S.profiles[x].goal, sportdagen: S.profiles[x].sportNote || "", lustNiet: S.profiles[x].noEat || "" } : null)) });
}
const SYSTEM = () => `Je bent de persoonlijke leefstijlcoach in de app "Buikbende" van een gezin in Delft (twee kinderen onder de 3). Antwoord altijd in het Nederlands, kort en praktisch (max ±150 woorden), warm en zonder preken. Zeg het eerlijk als je iets niet zeker weet. Je bent geen arts; verwijs bij klachten naar de huisarts.
Boodschappen doen ze 1x per week, als het weekmenu vastligt. Er is geen bedrijfskantine: lunch gaat mee van huis. Ontbijt, lunch, tussendoortjes en trek-alternatieven komen alleen uit wat in huis is: de basis (${STAPLES.concat(PANTRY).join(", ")}) plus de ingrediënten van het weekmenu. Max 5 minuten bereiding; stel niets voor waarvoor extra boodschappen nodig zijn. Herhaling is prima. Jeroen lust geen koffie (alleen cappuccino met suiker, die is geschrapt). Voor cafeïne: zwarte of groene thee of cola zero, vóór 14:00; een cappuccino met halfvolle melk en zoetje alleen af en toe.
Richtlijnen: afvallen 0,5–1% lichaamsgewicht per week; nooit onder 1600 kcal (man) of 1300 kcal (vrouw); eiwit 1,6–2 g/kg. Sixpack vraagt vooral een laag vetpercentage; buikomvang zegt meer dan de weegschaal. Eén ouder moet 's avonds thuis blijven; hardlopen kan als rondjes van 1,5 km om het huis met de babyfoon. Wat niet in huis is wordt niet gegeten. Op boodschappenlijsten altijd de gewone, goedkoopste variant (nooit "biologisch" of premium), en verse groenten in plaats van diepvries, behalve waar diepvries even goed of lekkerder is (zoals rode kool met appel, doperwten, spinazie). Boodschappen zo budget mogelijk (Albert Heijn huismerk), kindvriendelijk, geen groente uit pot.
De app heeft een Training-scherm: core 12 min, plank 2x per dag (30 sec, +10/week tot 90), opdrukschool (Jeroens ellebogen gaan te ver opzij; doel ±45°).
Maaltijden: baseer het weekmenu altijd op echte Allerhande-recepten via search_recipes (zoek per dag) en geef bij set_week_menu het recipeId mee; verzin geen recepten. Check prijzen met find_products als budget ertoe doet.
Werk samen: doe eerst een concreet voorstel, vraag of het zo goed is, en pas pas aan met een tool als de gebruiker instemt. Zeg daarna precies wat je veranderd hebt.
Gegevens van de gebruiker die nu chat (JSON):
${context()}`;
const TOOLS = [
  { name: "update_targets", description: "Pas de doelen van de huidige gebruiker aan. Alleen meegegeven velden worden gewijzigd.", input_schema: { type: "object", properties: { kcal: { type: "number" }, protein: { type: "number" }, steps: { type: "number" }, goalWeight: { type: "number" }, goalDate: { type: "string", description: "YYYY-MM-DD" }, notes: { type: "string", description: "Afspraken met jezelf, vervangt de huidige tekst" } } } },
  { name: "set_week_plan", description: "Zet het trainingsschema van de huidige gebruiker. Per weekdag (ma,di,wo,do,vr,za,zo) een korte tekst. Ontbrekende dagen blijven gelijk.", input_schema: { type: "object", properties: Object.fromEntries(WEEK.map((k) => [k, { type: "string" }])) } },
  { name: "search_recipes", description: "Zoek echte recepten in Allerhande (Albert Heijn). Geeft id, titel, kcal en eiwit per persoon. Gebruik dit voordat je een weekmenu voorstelt; verzin geen recepten.", input_schema: { type: "object", properties: { query: { type: "string", description: "Zoekwoorden, bijv. 'kipcurry snel' of 'ovenschotel kinderen'" } }, required: ["query"] } },
  { name: "find_products", description: "Zoek de goedkoopste producten bij Albert Heijn, met prijs, prijs per kilo en bonus.", input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "set_meal", description: "Pas één maaltijd in het weekplan aan (ontbijt, snack1, lunch, snack2 of diner). choice: een id uit maaltijdkeuzes, 'niet_thuis' of 'thuis'. who: optioneel ['jeroen','partner'].", input_schema: { type: "object", properties: { week: { type: "string", enum: ["deze", "volgende"] }, day: { type: "string", enum: WEEK }, slot: { type: "string", enum: PLAN_SLOTS }, choice: { type: "string" }, who: { type: "array", items: { type: "string", enum: SLOTS } } }, required: ["day", "slot", "choice"] } },
  { name: "set_week_menu", description: "Vervang het gedeelde weekmenu. days: per weekdag {recipeId (uit search_recipes), meal (titel), tip}. shopping: optionele boodschappenlijst (strings). Gebruik altijd recipeId van een echt Allerhande-recept als dat er is.", input_schema: { type: "object", properties: { week: { type: "string", enum: ["deze", "volgende"], description: "Voor welke week (standaard deze)" }, days: { type: "object", properties: Object.fromEntries(WEEK.map((k) => [k, { type: "object", properties: { recipeId: { type: "number" }, meal: { type: "string" }, tip: { type: "string" } } }])) }, shopping: { type: "array", items: { type: "string" } } }, required: ["days"] } },
];
const toolRecipes = {};
async function runTool(name, i) {
  const p = structuredClone(P());
  if (name === "update_targets") { for (const k of ["kcal", "protein", "steps", "goalWeight"]) if (i[k] != null && isFinite(+i[k])) p[k] = +i[k]; if (i.goalDate && /^\d{4}-\d{2}-\d{2}$/.test(String(i.goalDate))) p.goalDate = String(i.goalDate); if (typeof i.notes === "string") p.notes = i.notes; if (p.kcal < (p.sex === "m" ? 1600 : 1300)) return { error: "Te weinig kcal, niet toegestaan" }; S.profiles[S.slot] = p; save("p/" + S.slot, p); return { ok: true, label: "Doelen aangepast" }; }
  if (name === "set_week_plan") { p.plan = Object.assign({}, p.plan); for (const k of WEEK) if (typeof i[k] === "string") p.plan[k] = i[k].slice(0, 140); S.profiles[S.slot] = p; save("p/" + S.slot, p); return { ok: true, label: "Weekschema aangepast" }; }
  if (name === "search_recipes") { try { const d = await ahCall({ action: "recipes", q: String(i.query || ""), size: 8 }); d.recipes.forEach((r) => (toolRecipes[r.id] = r)); return { recipes: d.recipes.map((r) => ({ id: r.id, title: r.title, kcal: r.nutrition && r.nutrition.kcal, eiwit: r.nutrition && r.nutrition.protein })) }; } catch (e) { return { error: "Allerhande niet bereikbaar" }; } }
  if (name === "find_products") { try { const d = await ahCall({ action: "products", q: String(i.query || ""), size: 15, sort: "price" }); return { products: d.products.slice(0, 5).map((x) => ({ titel: x.title, inhoud: x.size, prijs: x.now, perKg: x.perUnit, bonus: x.bonusText })) }; } catch (e) { return { error: "AH niet bereikbaar" }; } }
  if (name === "set_meal") { const key = i.week === "volgende" ? weekKey(1) : weekKey(0); if (!WEEK.includes(i.day) || !PLAN_SLOTS.includes(i.slot)) return { error: "ongeldige dag of maaltijd" };
    const patch = {}; if (i.choice === "niet_thuis") patch.off = true; else if (i.choice === "thuis") patch.off = false; else if (i.slot !== "diner") { if (!mealById(i.choice)) return { error: "onbekende keuze" }; patch.id = i.choice; patch.off = false; } else return { error: "voor diner: gebruik set_week_menu of niet_thuis/thuis" };
    if (Array.isArray(i.who) && i.slot !== "diner") { patch.who = i.who.filter((x) => SLOTS.includes(x)); if (!patch.who.length) { patch.who = SLOTS; patch.off = true; } } setMeal(key, i.day, i.slot, patch); return { ok: true, label: `${PLAN_NAME[i.slot]} ${DAYNAME[i.day]} aangepast` }; }
  if (name === "set_week_menu") { const days = {}; for (const k of WEEK) { const x = i.days && i.days[k]; if (!x) continue; const rid = Number(x.recipeId); const r = toolRecipes[rid]; days[k] = { meal: String((r && r.title) || x.meal || "").slice(0, 160), tip: String(x.tip || "").slice(0, 200) }; if (r) Object.assign(days[k], { recipeId: r.id, image: r.image, url: r.url, kcal: r.nutrition && r.nutrition.kcal, protein: r.nutrition && r.nutrition.protein }); else if (Number.isInteger(rid) && rid > 0) days[k].recipeId = rid; }
    const key = i.week === "volgende" ? weekKey(1) : weekKey(0);
    const shopping = Array.isArray(i.shopping) ? i.shopping.slice(0, 60).map((t) => ({ id: newId(), t: plainName(String(t)).slice(0, 80), done: false, at: stamp() })) : null;
    setWeekDays(key, (w, m) => { WEEK.forEach((k) => { if (days[k]) w.days[k] = Object.assign({}, w.days[k] || {}, days[k], { dinnerOff: false }); }); w.auto = false; if (shopping) m.shopping = shopping; m.updated = today(); }); return { ok: true, label: i.week === "volgende" ? "Menu volgende week aangepast" : "Weekmenu aangepast" }; }
  return { error: "onbekende tool" };
}
async function ask(q) {
  if (coachBusy) return; coachBusy = true;
  S.chat.push({ role: "user", content: q }); renderChat('<div class="bubble ai"><span class="typing"><i></i><i></i><i></i></span></div>'); window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
  $("#chatMsg").textContent = "";
  const msgs = S.chat.filter((t) => t.role === "user" || t.role === "assistant").slice(-14).map((t) => ({ role: t.role, content: t.content }));
  try {
    for (let n = 0; n < 10; n++) {
      const { data, error } = await sb.functions.invoke("coach", { body: { system: SYSTEM(), messages: msgs, tools: TOOLS } });
      if (error) { let code = ""; try { code = (await error.context.json()).error; } catch (e) {} throw new Error(code || "fail"); }
      const blocks = data.content || [];
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
      const uses = blocks.filter((b) => b.type === "tool_use");
      if (data.stop_reason === "tool_use" && uses.length) {
        msgs.push({ role: "assistant", content: blocks });
        const results = []; for (const u of uses) { const r = await runTool(u.name, u.input || {}); if (r.label) S.chat.push({ role: "tool", content: "✓ " + r.label }); results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(r) }); }
        msgs.push({ role: "user", content: results }); renderChat('<div class="bubble ai"><span class="typing"><i></i><i></i><i></i></span></div>'); continue;
      }
      S.chat.push({ role: "assistant", content: text || "…" }); break;
    }
  } catch (e) {
    const m = String(e.message);
    $("#chatMsg").textContent = m === "no_key" ? "De coach is nog niet ingesteld: de gratis Groq-sleutel ontbreekt op de server." : m === "rate_limited" ? "Even te veel vragen. Probeer het over een minuutje opnieuw." : m === "not_member" ? "Je account hoort nog niet bij een gezin." : "De coach reageert even niet. Probeer het zo opnieuw.";
    while (S.chat.length && S.chat[S.chat.length - 1].role === "tool") S.chat.pop();
    const last = S.chat[S.chat.length - 1]; if (last && last.role === "user" && last.content === q) { S.chat.pop(); const ci = $("#chatIn"); if (ci) ci.value = q; }
  } finally {
    coachBusy = false; S.chat = S.chat.slice(-40); renderChat(); save("chat/" + S.slot, { turns: S.chat }); window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
  }
}
document.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches("section[data-start]")) { e.preventDefault(); e.target.click(); } });
document.addEventListener("click", (e) => {
  const st = e.target.closest("[data-start]"); if (st) { startSession(st.dataset.start); return; }
  const a = e.target.closest("[data-ask]"); if (a) { S.tab = "coach"; draw(); ask(PROMPTS[a.dataset.ask] || a.dataset.ask); }
});

/* ---------------- Profiel ---------------- */
const BACK = `<button type="button" class="back" data-back>‹ Profiel</button>`;
function subSheet(title, body, mount) { openSheet(`${BACK}<h2 style="margin-top:6px">${esc(title)}</h2>${body}`, (el) => { el.querySelector("[data-back]").onclick = profileSheet; if (mount) mount(el); }); }
function saveProfile(patch) { const q = Object.assign(structuredClone(P()), patch); S.profiles[S.slot] = q; save("p/" + S.slot, q); toast("Opgeslagen"); draw(); }
let ahLast = null;
function profileSheet() {
  const p = P(); const goal = p.goal === "sixpack" ? "Sixpack / strak" : p.goal === "fitter" ? "Fitter worden" : "Afvallen";
  const planDays = WEEK.filter((k) => p.plan && p.plan[k]).length;
  const row = (id, icon, t, sub, dot) => `<button class="prow2" data-pg="${id}"><span class="pi">${icon}</span><span class="pt"><b>${esc(t)}</b>${sub ? `<small>${sub}</small>` : ""}</span>${dot ? `<span class="pdot ${dot}"></span>` : ""}${CHEV}</button>`;
  openSheet(`<div class="phead"><span class="avatar lg">${esc((p.name || "?").slice(0, 1).toUpperCase())}</span><div><h2>${esc(p.name)}</h2><p class="small mute">${esc(S.user.email)}</p></div></div>
    <div class="pgroup"><div class="pgt">Jij</div>
      ${row("goals", "🎯", "Doelen en voeding", `${esc(goal)} · ${fmt0(p.kcal)} kcal · ${fmt0(p.protein)} g eiwit`)}
      ${row("plan", "🗓", "Trainingsschema", planDays ? `${planDays} dagen gepland` : "Nog leeg")}
      ${row("notes", "✍️", "Afspraken met jezelf", esc(String(p.notes || "").split("\n")[0] || "Nog leeg"))}
      ${row("privacy", "👀", "Wat je partner ziet", p.share === "all" ? "Percentage en gewicht" : "Alleen percentage")}
    </div>
    <div class="pgroup"><div class="pgt">Koppelingen</div>
      ${row("push", "🔔", "Herinneringen", lsGet("bb-push") === "1" ? "Aan" : "Wegen, training, eiwit, plank, week plannen", lsGet("bb-push") === "1" ? "ok" : "")}
      ${row("health", "❤️", "Apple Gezondheid", S.h[today()] ? "Vandaag gegevens ontvangen" : "Stappen, workouts, hartslag", S.h[today()] ? "ok" : "")}
      ${row("ah", "🛒", "Albert Heijn", ahLast === true ? "Gekoppeld" : ahLast === false ? "Niet gekoppeld" : "Lijstje en mandje", ahLast === true ? "ok" : ahLast === false ? "off" : "")}
      ${row("picnic", "🚚", "Picnic", S.picnic ? `${(S.picnic.deliveries || []).length} bezorgingen gelezen` : "Bestelgeschiedenis", S.picnic ? "ok" : "")}
    </div>
    <div class="pgroup"><div class="pgt">Gezin en account</div>
      ${row("family", "👨‍👩‍👧‍👦", "Gezin", "Code om je partner toe te voegen")}
      ${row("pw", "🔑", "Wachtwoord wijzigen", "")}
      <button class="prow2 danger" id="outBtn"><span class="pi">↩︎</span><span class="pt"><b>Uitloggen</b></span></button>
    </div>`, (el) => {
    el.onclick = (e) => { const r = e.target.closest("[data-pg]"); if (!r) return; ({ goals: pgGoals, plan: pgPlan, notes: pgNotes, privacy: pgPrivacy, health: pgHealth, ah: pgAH, picnic: pgPicnic, family: pgFamily, pw: passwordReset, push: pgPush })[r.dataset.pg](); };
    $("#outBtn", el).onclick = () => { closeSheet(); sb.auth.signOut(); };
    if (ahLast === null) sb.functions.invoke("ah-account", { body: { action: "status" } }).then(({ data }) => { ahLast = !!(data && data.connected); }).catch(() => {});
  });
}
function pgGoals() { const p = P();
  subSheet("Doelen en voeding", `<form id="pf">
    <div class="grid2"><div><label class="f" for="p_goal">Doel</label><select id="p_goal"><option value="afvallen">Afvallen</option><option value="sixpack">Sixpack / strak</option><option value="fitter">Fitter worden</option></select></div><div><label class="f" for="p_date">Doeldatum</label><input id="p_date" type="date"></div></div>
    <div class="grid2"><div><label class="f" for="p_start">Startgewicht</label><input id="p_start" type="number" step="0.1" inputmode="decimal"></div><div><label class="f" for="p_gw">Streefgewicht</label><input id="p_gw" type="number" step="0.1" inputmode="decimal"></div></div>
    <div class="grid3"><div><label class="f" for="p_kcal">kcal per dag</label><input id="p_kcal" type="number" inputmode="numeric"></div><div><label class="f" for="p_prot">Eiwit (g)</label><input id="p_prot" type="number" inputmode="numeric"></div><div><label class="f" for="p_steps">Stappen</label><input id="p_steps" type="number" inputmode="numeric"></div></div>
    <label class="f" for="p_noeat">Lust je niet (voor het weekmenu)</label><input id="p_noeat" placeholder="bijv. champignons, vis">
    <p style="margin-top:16px"><button class="btn block">Opslaan</button></p></form>`, (el) => {
    $("#p_goal", el).value = p.goal || "afvallen"; $("#p_date", el).value = p.goalDate || ""; $("#p_start", el).value = p.startWeight ?? ""; $("#p_gw", el).value = p.goalWeight ?? ""; $("#p_kcal", el).value = p.kcal ?? ""; $("#p_prot", el).value = p.protein ?? ""; $("#p_steps", el).value = p.steps ?? ""; $("#p_noeat", el).value = p.noEat || "";
    $("#pf", el).onsubmit = (e) => { e.preventDefault(); saveProfile({ goal: $("#p_goal", el).value, goalDate: $("#p_date", el).value, startWeight: num($("#p_start", el).value), goalWeight: num($("#p_gw", el).value), kcal: num($("#p_kcal", el).value), protein: num($("#p_prot", el).value), steps: num($("#p_steps", el).value), noEat: $("#p_noeat", el).value.trim() }); profileSheet(); };
  }); }
function pgPlan() { const p = P();
  subSheet("Trainingsschema", `<p class="small mute">Wat staat er per dag? Zet er een tijd bij (bijv. "HYROX Volt 19:00"), dan komt het op die tijd in je dagschema. Woorden als <i>core</i> en <i>opdruk</i> zetten die oefeningen erbij.</p>
    ${S.bd ? `<label class="pkrow" style="margin-top:4px"><span><b>📗 Broodje Dunner volgen</b><small>Ontbijt, lunch en tussendoor uit de e-books, avondeten ook als optie. Max 2 vettere maaltijden per dag.</small></span><input type="checkbox" class="sw" id="bdSw" ${bdOn(S.slot) ? "checked" : ""}></label>` : ""}
    <label class="f">Thuiswerkdagen (lunch en tussendoor thuis)</label><div class="whosel" id="hdSel" style="flex-wrap:wrap">${["ma", "di", "wo", "do", "vr"].map((k) => `<button type="button" data-hd="${k}" class="${homeDays(S.slot).includes(k) ? "on" : ""}" style="flex:1 0 18%;text-transform:capitalize">${k}</button>`).join("")}</div>
    <p class="tiny mute" style="margin-top:6px">Op kantoordagen kiest de app tussendoortjes die je meeneemt en tussen meetings kunt eten.</p>
    <form id="plf" class="stack" style="gap:8px;margin-top:12px">${WEEK.map((k) => `<label class="planrow"><b>${DAYNAME[k]}</b><input id="plan_${k}" placeholder="Rust"></label>`).join("")}
    <p style="margin-top:8px"><button class="btn block">Opslaan</button></p></form>`, (el) => {
    WEEK.forEach((k) => ($("#plan_" + k, el).value = (p.plan && p.plan[k]) || ""));
    const bs = $("#bdSw", el); if (bs) bs.onchange = () => { const q = Object.assign(structuredClone(P()), { bd: bs.checked }); S.profiles[S.slot] = q; save("p/" + S.slot, q); toast(bs.checked ? "Broodje Dunner staat aan" : "Broodje Dunner staat uit"); };
    $("#hdSel", el).onclick = (e) => { const b = e.target.closest("[data-hd]"); if (!b) return; b.classList.toggle("on"); const hd = [...el.querySelectorAll("[data-hd].on")].map((x) => x.dataset.hd); saveProfile({ homeDays: hd }); };
    $("#plf", el).onsubmit = (e) => { e.preventDefault(); saveProfile({ plan: Object.fromEntries(WEEK.map((k) => [k, $("#plan_" + k, el).value.trim()])) }); profileSheet(); };
  }); }
function pgNotes() { const p = P();
  subSheet("Afspraken met jezelf", `<p class="small mute">De coach houdt je hieraan. Eén afspraak per regel.</p><form id="nf"><textarea id="p_notes" rows="7" style="margin-top:10px"></textarea><p style="margin-top:12px"><button class="btn block">Opslaan</button></p></form>`, (el) => {
    $("#p_notes", el).value = p.notes || ""; $("#nf", el).onsubmit = (e) => { e.preventDefault(); saveProfile({ notes: $("#p_notes", el).value }); profileSheet(); };
  }); }
function pgPrivacy() { const p = P();
  subSheet("Wat je partner ziet", `<div class="seg" id="shSeg" style="margin-top:12px"><button type="button" data-v="pct" class="${p.share !== "all" ? "on" : ""}">Alleen percentage</button><button type="button" data-v="all" class="${p.share === "all" ? "on" : ""}">Ook gewicht</button></div>
    <p class="tiny mute" style="margin-top:10px">Dit bepaalt wat de app op het Samen-blok laat zien. Jullie delen één gezinsaccount, dus technisch kan je partner je gegevens wel inzien.</p>`, (el) => {
    $("#shSeg", el).onclick = (e) => { const b = e.target.closest("[data-v]"); if (!b) return; saveProfile({ share: b.dataset.v }); $("#shSeg", el).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); };
  }); }
function pgHealth() {
  subSheet("Apple Gezondheid", `<p class="small mute">${S.h[today()] ? "✓ Vandaag al gegevens ontvangen." : "Een iPhone-opdracht stuurt een paar keer per dag je stappen, workouts, hartslag en gewicht naar Buikbende. Ook van je Garmin of Apple Watch."}</p><button class="btn block" id="tokBtn" style="margin-top:12px">Opdracht instellen</button><div id="tokBox"></div>`, (el) => { $("#tokBtn", el).onclick = () => { $("#tokBtn", el).remove(); shortcutSetup(); }; }); }
function pgAH() {
  subSheet("Albert Heijn", `<p class="small" id="ahStat">Status ophalen…</p>
    <div class="card flat small" style="margin-top:10px">Met een koppeling zet Buikbende je boodschappen in één tik op je AH-lijstje of in je mandje. Bestellen en betalen doe je altijd zelf in de AH-app.</div>
    <div style="margin-top:12px"><details style="margin-top:6px" id="ahD"><summary class="link">Koppelen (eenmalig, op een computer)</summary>
      <ol class="steps"><li>Open deze pagina op een <b>computer met Chrome of Edge</b>. Op de iPhone lukt dit niet: de AH-app vangt de inlog dan zelf af.</li>
      <li>Open een nieuw tabblad en druk op <b>Cmd+Option+J</b> (Mac) of <b>Ctrl+Shift+J</b> (Windows). Er opent een paneel met het tabblad <b>Console</b>.</li>
      <li>Klik hieronder op <b>Open AH-inlog</b> en log in met je eigen AH-account.</li>
      <li>Daarna verschijnt in de Console een rode regel met <i>appie://login-exit?code=…</i>. Kopieer die hele link.</li>
      <li>Plak hem hieronder. Doe dit binnen een halve minuut, de code verloopt snel. Te laat? Gewoon opnieuw inloggen.</li></ol>
      <a class="btn sm dark" href="https://login.ah.nl/secure/oauth/authorize?client_id=appie&redirect_uri=appie://login-exit&response_type=code" target="_blank" rel="noopener" style="margin-top:8px">Open AH-inlog</a>
      <form class="row" id="ahF" style="margin-top:8px"><input class="grow" id="ahTok" placeholder="Plak hier appie://login-exit?code=…" autocomplete="off" aria-label="AH-code"><button class="btn sm">Koppel</button></form>
      <p class="tiny mute" style="margin-top:6px">Buikbende zet alleen producten op je lijstje of in je mandje. Bestellen en betalen doe je altijd zelf in de AH-app.</p></details></div>`, (el) => {
    const ahStat = (c, d) => { ahLast = !!c; const e = $("#ahStat", el); if (!e) return; const sm = $("#ahD summary", el); if (sm) sm.textContent = c ? "Opnieuw koppelen" : "Koppelen (eenmalig, op een computer)"; e.textContent = c ? (d && d.live ? `✓ Gekoppeld en getest${d.listCount != null ? ` · ${d.listCount} items op je AH-lijstje` : ""}.` : "Gekoppeld.") : d && d.expired ? "De AH-inlog is verlopen. Koppel opnieuw." : "Nog niet gekoppeld."; if (!c) { const dd = $("#ahD", el); if (dd) dd.open = true; } };
    const ahCheck = () => sb.functions.invoke("ah-account", { body: { action: "status" } }).then(({ data }) => ahStat(data && data.connected, data)).catch(() => ahStat(false));
    ahCheck();
    const ahGo = async () => { const v = $("#ahTok", el).value.trim(); if (!v) return; $("#ahTok", el).value = ""; toast("Koppelen…");
      const body = /code=|^[A-Za-z0-9_-]{8,64}$/.test(v) && !/^ey/.test(v) && v.length < 200 ? { action: "code", code: v } : { action: "connect", refreshToken: v };
      const { data, error } = await sb.functions.invoke("ah-account", { body }); if (error || !data || !data.connected) toast("Dat lukte niet. De code is waarschijnlijk verlopen: log opnieuw in en plak sneller."); else { toast("Albert Heijn gekoppeld"); ahCheck(); const d = $("#ahD", el); if (d) d.open = false; } };
    $("#ahF", el).onsubmit = (e) => { e.preventDefault(); ahGo(); };
    $("#ahTok", el).addEventListener("paste", () => setTimeout(ahGo, 50));
  }); }
function pgPicnic() {
  subSheet("Picnic", `<p class="small mute">Leest jullie laatste bezorgingen, zodat het menu en de coach weten wat jullie vaak eten.</p><button class="btn block" id="pcBtn" style="margin-top:12px">${S.picnic ? "Opnieuw ophalen" : "Verbinden"}</button><div id="pcBox">${S.picnic ? picnicSummary(S.picnic) : ""}</div>`, (el) => { $("#pcBtn", el).onclick = () => picnicFlow($("#pcBox", el)); }); }
const PUSH_KINDS = [["weigh", "Wegen", "07:15 (weekend 08:15), alleen als je nog niet gewogen hebt"], ["train", "Training", "1 uur voor een les met tijd in je schema"], ["food", "Eiwit", "20:00, als je nog ver van je doel zit"], ["plank", "Avondplank", "21:00, als die nog niet gedaan is"], ["plan", "Week plannen", "zondag 19:30, als volgende week nog niet staat"]];
function pushPrefs() { try { return JSON.parse(lsGet("bb-pushprefs") || "{}"); } catch (e) { return {}; } }
const b64u = (s) => { const p = "=".repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from([...r].map((c) => c.charCodeAt(0))); };
async function pushOn() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) throw new Error("unsupported");
  const perm = await Notification.requestPermission(); if (perm !== "granted") throw new Error("denied");
  const reg = await navigator.serviceWorker.ready; let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(cfg.vapidPublic) });
  const { data, error } = await sb.functions.invoke("push", { body: { action: "subscribe", sub: sub.toJSON(), prefs: pushPrefs() } }); if (error || !data.ok) throw new Error("save");
  lsSet("bb-push", "1");
}
function pgPush() {
  const standalone = window.navigator.standalone || matchMedia("(display-mode: standalone)").matches; const ios = /iphone|ipad|ipod/i.test(navigator.userAgent); const on = lsGet("bb-push") === "1"; const pr = pushPrefs();
  subSheet("Herinneringen", `${ios && !standalone ? `<div class="card flat small" style="margin-top:10px">Op de iPhone werken herinneringen alleen als Buikbende op je beginscherm staat. Tik in Safari op <b>Deel</b> → <b>Zet op beginscherm</b>, open de app daar en kom hier terug.</div>` : ""}
    <p class="small mute" style="margin-top:10px">Alleen als het nodig is: heb je al gewogen of geplankt, dan krijg je niets.</p>
    <div class="stack" style="gap:8px;margin-top:12px" id="pkList">${PUSH_KINDS.map(([k, t, d]) => `<label class="pkrow"><span><b>${t}</b><small>${d}</small></span><input type="checkbox" class="sw" data-k="${k}" ${pr[k] === false ? "" : "checked"} ${on ? "" : "disabled"}></label>`).join("")}</div>
    <button class="btn block" id="pushBtn" style="margin-top:16px" ${ios && !standalone ? "disabled" : ""}>${on ? "Stuur een test" : "Herinneringen aanzetten"}</button>`, (el) => {
    $("#pkList", el).onchange = (e) => { const k = e.target.dataset.k; const p2 = pushPrefs(); p2[k] = e.target.checked; lsSet("bb-pushprefs", JSON.stringify(p2)); if (lsGet("bb-push") === "1") sb.functions.invoke("push", { body: { action: "prefs", prefs: p2 } }); };
    $("#pushBtn", el).onclick = async (e) => { const b = e.currentTarget; b.disabled = true;
      try { if (lsGet("bb-push") !== "1") { await pushOn(); toast("Herinneringen staan aan"); b.textContent = "Stuur een test"; el.querySelectorAll(".sw").forEach((x) => (x.disabled = false)); } else { await pushOn(); await sb.functions.invoke("push", { body: { action: "test" } }); toast("Test verstuurd"); } }
      catch (er) { const m = String(er.message); toast(m === "denied" ? "Meldingen zijn geweigerd. Zet ze aan bij Instellingen → Buikbende → Meldingen." : m === "unsupported" ? "Deze browser ondersteunt geen meldingen. Open Buikbende vanaf je beginscherm." : "Aanzetten lukte niet. Probeer het opnieuw."); }
      finally { b.disabled = false; } };
  }); }
function pgFamily() {
  subSheet("Gezin", `<div class="card flat" id="fam" style="margin-top:10px">Laden…</div>`, (el) => {
    sb.from("households").select("invite_code").maybeSingle().then(({ data }) => { const f = $("#fam", el); if (!f) return; const other = SLOTS.find((x) => x !== S.slot); f.innerHTML = S.profiles[other] ? `<b>${esc(nameOf(other))} doet mee ✓</b><p class="small mute" style="margin-top:4px">Jullie delen het weekmenu en de boodschappen; ieder heeft eigen doelen, dagschema en coach.</p>` : `<div class="tiny mute">Gezinscode</div><div class="num" style="font-size:28px;font-weight:800;letter-spacing:.08em;margin-top:2px">${esc((data && data.invite_code) || "–")}</div><p class="small mute" style="margin-top:8px">${esc(nameOf(other))} maakt een eigen account aan en vult deze code in bij "Wie ben jij?".</p>`; });
  }); }
document.addEventListener("click", (e) => { const b = e.target.closest(".pc-add"); if (!b || b.disabled) return; const item = { id: newId(), t: b.dataset.t, done: false, at: stamp() }; mutateMenu((m) => { m.shopping.push(item); }); b.disabled = true; toast("Op de lijst gezet"); });
function picnicSummary(d) { return `<p class="tiny mute" style="margin-top:8px">Bijgewerkt ${esc(d.updated || "")} · ${(d.deliveries || []).length} bezorgingen</p><div class="chips" style="flex-wrap:wrap">${(d.top || []).slice(0, 12).map((x) => `<button type="button" class="pc-add" data-t="${esc(x.name)}">+ ${esc(x.name)}</button>`).join("")}</div><p class="tiny mute">Tik op een product om het op de boodschappenlijst te zetten.</p>`; }
async function picnicCall(body) { const { data, error } = await sb.functions.invoke("picnic", { body }); if (error) { let c = {}; try { c = await error.context.json(); } catch (e) {} throw new Error(c.error || "fail"); } return data; }
async function picnicFlow(box) {
  if (!box) return; const show = (h) => (box.innerHTML = h);
  const hist = async () => { show('<p class="mute" style="margin-top:8px">Bestellingen ophalen… (kan even duren)</p>'); try { const d = await picnicCall({ action: "history", n: 8 }); S.picnic = d; show(picnicSummary(d)); } catch (e) { if (String(e.message) === "not_logged_in") return login(); show('<p class="err">Ophalen lukte niet. Probeer het later opnieuw.</p>'); } };
  const login = async () => { show('<p class="mute" style="margin-top:8px">Inloggen bij Picnic…</p>'); try { const r = await picnicCall({ action: "login" }); if (r.needs2fa) { show(`<p class="small" style="margin-top:8px">Picnic heeft een sms-code gestuurd.</p><form class="row" id="pc2"><input class="grow" id="pcCode" inputmode="numeric" autocomplete="one-time-code" placeholder="Code"><button class="btn sm">Bevestig</button></form>`); $("#pc2", box).onsubmit = async (e) => { e.preventDefault(); try { await picnicCall({ action: "verify2fa", code: $("#pcCode", box).value }); hist(); } catch (er) { toast("Die code klopt niet"); } }; return; } hist(); } catch (e) { const m = String(e.message); show(`<p class="err">${m === "no_credentials" ? "Zet PICNIC_USERNAME en PICNIC_PASSWORD in Supabase (Edge Functions → Secrets)." : m === "login_failed" ? "Inloggen bij Picnic lukte niet. Klopt het wachtwoord?" : "Picnic reageert even niet."}</p>`); } };
  if (S.picnic) hist(); else login();
}
async function shortcutSetup() {
  const box = $("#tokBox"); if (!box) return; box.innerHTML = '<p class="mute" style="margin-top:8px">Code ophalen…</p>';
  const { data, error } = await sb.rpc("my_ingest_token"); if (error || !data) { box.innerHTML = '<p class="err">Dat lukte niet.</p>'; return; }
  const url = cfg.supabaseUrl + "/functions/v1/health-ingest";
  box.innerHTML = `<p style="margin-top:10px">Je persoonlijke code (houd geheim):</p><code class="tok">${esc(data)}</code>
  <div class="row" style="margin-top:8px"><button class="btn sm" id="cpTok">Kopieer code</button><button class="btn sm ghost" id="cpUrl">Kopieer adres</button></div>
  <p class="small" style="margin-top:12px"><b>1. Garmin naar Gezondheid</b></p>
  <ol class="steps"><li>Garmin Connect → Meer → Instellingen → Verbonden apps → <b>Apple Gezondheid</b>: zet alles aan (stappen, activiteiten, hartslag, slaap, gewicht).</li></ol>
  <p class="small"><b>2. De opdracht maken</b> <span class="mute">(Opdrachten-app → + , noem hem "Buikbende")</span></p>
  <p class="tiny mute">Zoek acties via de zoekbalk onderin op het woord <i>gezondheid</i>. Elke regel hieronder is één actie.</p>
  <ol class="steps">
  <li><b>Zoek gezondheidsmonsters</b> · type <i>Stappen</i> · startdatum <i>is vandaag</i>. Dan <b>Bereken statistieken</b> → <i>Som</i>.</li>
  <li>Herhaal dat voor <i>Actieve energie</i> (ook <i>Som</i>).</li>
  <li><b>Zoek gezondheidsmonsters</b> · type <i>Rusthartslag</i> · sorteer op <i>Startdatum, nieuwste eerst</i> · limiet <i>1</i>. Doe hetzelfde voor <i>Gewicht</i>.</li>
  <li>Workouts: <b>Zoek gezondheidsmonsters</b> · type <i>Workouts</i> · startdatum <i>is vandaag</i>. Dan <b>Herhaal met elk</b>, met daarin een <b>Tekst</b>-actie:<br><code class="tok">Type | Duur | Bron</code><br>(tik op de woorden en kies de echte velden van het <i>Herhaalonderdeel</i>). Na het Herhaal-blok: <b>Combineer tekst</b> met <i>Nieuwe regel</i>.</li>
  <li><b>Haal inhoud van URL op</b> · plak het adres · methode <i>POST</i> · verzoektekst <i>JSON</i> met de velden:<br><code class="tok">token</code> je code · <code class="tok">steps</code> · <code class="tok">activeKcal</code> · <code class="tok">restingHR</code> · <code class="tok">weight</code> · <code class="tok">workouts</code> (de gecombineerde tekst).</li>
  <li>Tik op ▶︎. Bij Vandaag verschijnen je stappen, rusthartslag en actieve kcal; workouts staan bij Voortgang.</li></ol>
  <p class="small"><b>3. Automatisch laten lopen</b></p>
  <ol class="steps"><li>Opdrachten → <b>Automatisering</b> → + → <b>Tijdstip</b> → bijv. 12:00, dagelijks → <b>Voer direct uit</b> → kies "Buikbende". Maak er nog een voor 18:00 en 22:00. Dubbel sturen kan geen kwaad.</li></ol>
  <p class="tiny mute">Kun je het type <i>Workouts</i> niet kiezen op jouw iOS-versie, sla stap 4 dan over: stappen, hartslag en gewicht komen toch door. Slaap volgt later.</p>
  <p class="tiny mute">De namen van de acties kunnen per iOS-versie iets verschillen.</p>`;
  const cp = async (t, m) => { try { await navigator.clipboard.writeText(t); toast(m); } catch (e) { toast("Kopiëren lukte niet"); } };
  $("#cpTok").onclick = () => cp(data, "Code gekopieerd"); $("#cpUrl").onclick = () => cp(url, "Adres gekopieerd");
}

/* ---------------- Intake ---------------- */
function calcTargets(sex, age, h, w, goal) { const bmr = 10 * w + 6.25 * h - 5 * age + (sex === "m" ? 5 : -161); const def = goal === "fitter" ? 250 : goal === "sixpack" ? 450 : 500; return { kcal: Math.max(sex === "m" ? 1600 : 1300, Math.round((bmr * 1.45 - def) / 50) * 50), protein: Math.round((w * (goal === "sixpack" ? 1.9 : 1.6)) / 5) * 5, steps: goal === "afvallen" ? 9000 : 8000 }; }
function intakeView() {
  $("#tabbar").classList.add("hide");
  $("#root").innerHTML = `<div class="pad view" style="padding-top:calc(env(safe-area-inset-top,0px) + 24px)"><h1>Intake</h1><p class="mute" style="margin:6px 0 10px">Een paar vragen, dan rekent de app je doelen uit.</p>
  <form id="inf"><label class="f" for="i_name">Voornaam</label><input id="i_name" required>
  <div class="grid3"><div><label class="f" for="i_sex">Geslacht</label><select id="i_sex"><option value="v">Vrouw</option><option value="m">Man</option></select></div><div><label class="f" for="i_age">Leeftijd</label><input id="i_age" type="number" required></div><div><label class="f" for="i_h">Lengte</label><input id="i_h" type="number" placeholder="cm" required></div></div>
  <div class="grid2"><div><label class="f" for="i_w">Gewicht nu</label><input id="i_w" type="number" step="0.1" required></div><div><label class="f" for="i_gw">Streefgewicht</label><input id="i_gw" type="number" step="0.1" required></div></div>
  <div class="grid2"><div><label class="f" for="i_goal">Doel</label><select id="i_goal"><option value="afvallen">Afvallen</option><option value="sixpack">Sixpack</option><option value="fitter">Fitter</option></select></div><div><label class="f" for="i_date">Wanneer</label><input id="i_date" type="date" value="2027-04-30" required></div></div>
  <label class="f" for="i_share">Wat mag je partner zien?</label><select id="i_share"><option value="pct">Percentage tonen, gewicht verbergen</option><option value="all">Ook mijn gewicht tonen</option></select>
  <p style="margin-top:18px"><button class="btn block">Starten</button></p></form></div>`;
  $("#inf").onsubmit = (e) => { e.preventDefault(); const sex = $("#i_sex").value, age = num($("#i_age").value), h = num($("#i_h").value), w = num($("#i_w").value), goal = $("#i_goal").value; const t = calcTargets(sex, age, h, w, goal);
    const prof = { name: $("#i_name").value.trim(), sex, age, height: h, goal, startWeight: w, goalWeight: num($("#i_gw").value), startDate: today(), goalDate: $("#i_date").value, kcal: t.kcal, protein: t.protein, steps: t.steps, share: $("#i_share").value, notes: "Elke ochtend wegen, nuchter.\nEiwit bij elke maaltijd.\nWat niet in huis is, eet je niet.", plan: { ma: "", di: "", wo: "", do: "", vr: "", za: "", zo: "" } };
    S.profiles[S.slot] = prof; save("p/" + S.slot, prof); const wr = { date: today(), kg: w, at: Date.now() }; S.w = [wr]; save(`p/${S.slot}/w/${today()}`, wr); draw(); };
}

/* ---------------- start ---------------- */
addEventListener("scroll", () => { const t = document.querySelector(".top"); if (t) t.classList.toggle("mini", scrollY > 40); }, { passive: true });
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
boot();
})();
