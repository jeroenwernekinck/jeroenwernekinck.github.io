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

/* ---------------- toast / sheet ---------------- */
let toastT;
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2400); }
function openSheet(html, onMount) {
  $("#sheetBody").innerHTML = html; $("#scrim").classList.add("open"); $("#sheet").classList.add("open");
  document.body.style.overflow = "hidden"; if (onMount) onMount($("#sheetBody"));
}
function closeSheet() { $("#scrim").classList.remove("open"); $("#sheet").classList.remove("open"); document.body.style.overflow = ""; setTimeout(() => { if (!$("#sheet").classList.contains("open")) $("#sheetBody").innerHTML = ""; }, 450); flushRender(); }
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
async function run(w) {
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
  const parent = path.slice(0, path.lastIndexOf("/"));
  watchers.forEach((w) => { if ((w.type === "doc" && w.key === path) || (w.type === "col" && w.key === parent)) { clearTimeout(w.t); w.t = setTimeout(() => run(w), 150); } });
}
const queues = {};
function save(path, data) {
  queues[path] = (queues[path] || Promise.resolve()).then(() => DB.set(path, data)).catch((e) => { console.warn(e); toast("Opslaan lukte niet. Check je verbinding."); });
  return queues[path];
}
function remove(path) { return (queues[path] = (queues[path] || Promise.resolve()).then(() => DB.del(path)).catch(() => toast("Verwijderen lukte niet."))); }
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)).replace(/-/g, "").slice(0, 14);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && S.ready) watchers.forEach(run); });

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
      const m = String(err.message || "");
      $("#a_err").textContent = /Invalid login/i.test(m) ? "E-mail of wachtwoord klopt niet." : /not confirmed/i.test(m) ? "Bevestig eerst je account via de mail." : /already registered/i.test(m) ? "Dit e-mailadres heeft al een account. Log in." : "Dat lukte niet: " + m;
    } finally { const b = $("#a_btn"); if (b) b.disabled = false; }
  };
  const f = $("#a_forgot"); if (f) f.onclick = async () => {
    const email = $("#a_email").value.trim(); if (!email) { $("#a_err").textContent = "Vul eerst je e-mail in."; return; }
    await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }); $("#a_err").textContent = "Mail verstuurd, als dit adres bekend is.";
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
  channel = sb.channel("docs-" + S.hh).on("postgres_changes", { event: "*", schema: "public", table: "docs", filter: "household_id=eq." + S.hh }, (p) => { const path = (p.new && p.new.path) || (p.old && p.old.path); if (path) notify(path); }).subscribe();
  const s = S.slot;
  let loaded = 0; const need = 3; const mark = () => { if (++loaded >= need && !S.ready) { S.ready = true; render(); } };
  SLOTS.forEach((x) => DB.watch("doc", "p/" + x, (d) => { S.profiles[x] = d; if (x === s) mark(); else if (x !== s && loaded === 0) {} if (S.ready) soon(); }));
  SLOTS.forEach((x) => DB.watch("col", `p/${x}/w`, (rows) => { S.latest[x] = rows[0] ? rows[0].kg : null; if (S.ready) soon(); }, { order: "date", desc: true, limit: 1 }));
  DB.watch("col", `p/${s}/w`, (rows) => { S.w = rows.filter((r) => typeof r.kg === "number"); mark(); if (S.ready) soon(); }, { order: "date" });
  DB.watch("col", `p/${s}/t`, (rows) => { S.t = rows; if (S.ready) soon(); }, { order: "date", desc: true, limit: 200 });
  DB.watch("col", `p/${s}/c`, (rows) => { S.c = {}; rows.forEach((r) => (S.c[r.id] = r)); mark(); if (S.ready) soon(); }, { order: "date", desc: true, limit: 120 });
  DB.watch("col", `p/${s}/h`, (rows) => { S.h = {}; rows.forEach((r) => (S.h[r.id] = r)); if (S.ready) soon(); }, { order: "date", desc: true, limit: 60 });
  DB.watch("doc", "chat/" + s, (d) => { if (!coachBusy) { S.chat = (d && d.turns) || []; if (S.ready && S.tab === "coach") soon(); } });
  DB.watch("doc", "shared/menu", (d) => { S.menu = d; if (S.ready) soon(); });
}
sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_IN" && !S.ready) boot(); if (ev === "SIGNED_OUT") { S.ready = false; watchers.clear(); authView(); } if (ev === "PASSWORD_RECOVERY") passwordReset(); });
function passwordReset() {
  openSheet(`<h2>Nieuw wachtwoord</h2><form id="pwf"><label class="f" for="np">Wachtwoord (min. 8)</label><input id="np" type="password" minlength="8" required><p style="margin-top:14px"><button class="btn block">Opslaan</button></p></form>`, (el) => {
    $("#pwf", el).onsubmit = async (e) => { e.preventDefault(); const { error } = await sb.auth.updateUser({ password: $("#np", el).value }); toast(error ? "Dat lukte niet." : "Wachtwoord opgeslagen"); if (!error) closeSheet(); };
  });
}

/* ---------------- helpers on state ---------------- */
const P = () => S.profiles[S.slot] || null;
const nameOf = (s) => (S.profiles[s] && S.profiles[s].name) || (s === "jeroen" ? "Jeroen" : "Florien");
const lastW = () => (S.w.length ? S.w[S.w.length - 1] : null);
const WK = () => Math.max(1, Math.floor(dBetween((P() && P().startDate) || today(), today()) / 7) + 1);
const plankSecs = () => Math.min(90, 30 + 10 * (WK() - 1));
const stepsToday = () => { const h = S.h[today()], c = S.c[today()] || {}; return Math.max((h && h.steps) || 0, c.steps || 0) || null; };
function checkItems() {
  const p = P(); const wd = WD[new Date().getDay()]; const pl = ((p.plan && p.plan[wd]) || "").toLowerCase();
  const it = [{ k: "weigh", t: "Gewogen", s: "'s Ochtends, nuchter" }, { k: "prot", t: "Eiwit gehaald", s: `${p.protein || "–"} gram` }, { k: "kcal", t: "Binnen je calorieën", s: `${fmt0(p.kcal)} kcal` }, { k: "move", t: "Getraind of flink bewogen" }];
  if (p.goal === "sixpack") it.push({ k: "plankAM", t: "Plank ochtend", s: `${plankSecs()} sec` }, { k: "plankPM", t: "Plank avond", s: `${plankSecs()} sec` });
  if (pl.includes("core")) it.push({ k: "core", t: "Core 12 minuten" });
  if (pl.includes("opdruk")) it.push({ k: "push", t: "Opdrukschool" });
  it.push({ k: "nosnack", t: "Geen avondsnack" });
  return it;
}
function dayScore(d) {
  const c = S.c[d] || {}; const ks = checkItems().map((i) => i.k); let done = ks.filter((k) => c[k]).length, tot = ks.length + 1;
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
  if (!P()) { intakeView(); return; }
  drawTabbar();
  $("#root").onclick = null;
  const v = { vandaag: viewToday, train: viewTrain, voortgang: viewProgress, menu: viewMenu, coach: viewCoach }[S.tab] || viewToday;
  v();
  const a = $("#avatarBtn"); if (a) a.onclick = profileSheet;
}
function renderLite() { // in-place refresh of small parts without rebuilding the view
  if (S.tab === "vandaag" && $("#checks")) { $("#checks").innerHTML = checksHTML(); paintRing(); }
}

/* ---------------- Vandaag ---------------- */
function checksHTML() {
  const c = S.c[today()] || {}; const p = P();
  const rows = checkItems().map((i) => `<div class="check${c[i.k] ? " on" : ""}" role="checkbox" tabindex="0" aria-checked="${!!c[i.k]}" data-k="${i.k}"><span class="tick">${ICON_CHECK}</span><div class="label"><div>${esc(i.t)}</div>${i.s ? `<div class="sub">${esc(i.s)}</div>` : ""}</div></div>`);
  const st = stepsToday(); const hs = S.h[today()] && S.h[today()].steps;
  rows.push(`<div class="check${st && st >= (p.steps || 8000) ? " on" : ""}"><span class="tick">${ICON_CHECK}</span><div class="label"><div>Stappen</div><div class="sub">Doel ${fmt0(p.steps || 8000)}${hs ? ' · <span class="badge">Apple Gezondheid</span>' : ""}</div></div><input class="val num" id="stepsIn" type="number" inputmode="numeric" placeholder="0" value="${esc(st || "")}" aria-label="Stappen vandaag"></div>`);
  return rows.join("");
}
function ringSVG() { return `<svg viewBox="0 0 120 120"><circle class="track" cx="60" cy="60" r="52" stroke-width="12" fill="none"/><circle class="bar" id="ringBar" cx="60" cy="60" r="52" stroke-width="12" fill="none" stroke-dasharray="326.7" stroke-dashoffset="326.7"/></svg>`; }
function paintRing() { const sc = dayScore(today()); const b = $("#ringBar"); if (b) requestAnimationFrame(() => (b.style.strokeDashoffset = String(326.7 * (1 - sc.pct)))); const t = $("#ringTxt"); if (t) t.textContent = `${sc.done}/${sc.tot}`; }
function viewToday() {
  const p = P(), h = new Date().getHours(); const wd = WD[new Date().getDay()];
  const lw = lastW(), start = num(p.startWeight), left = dBetween(today(), p.goalDate || "2027-04-30");
  const meal = S.menu && S.menu.days && S.menu.days[wd];
  const pl = ((p.plan && p.plan[wd]) || "").toLowerCase();
  const standalone = window.navigator.standalone || matchMedia("(display-mode: standalone)").matches;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  $("#root").innerHTML = header((h < 12 ? "Goedemorgen " : h < 18 ? "Goedemiddag " : "Goedenavond ") + p.name, new Date().toLocaleDateString("nl-NL", { weekday: "long", day: "numeric", month: "long" })) + `
  <main class="pad view">
    ${ios && !standalone ? `<div class="card flat small" style="margin-bottom:12px">Tip: tik op <b>Deel</b> en kies <b>Zet op beginscherm</b>. Dan werkt Buikbende als een echte app.</div>` : ""}
    <section class="hero">
      <div class="hero-grid">
        <div class="ring">${ringSVG()}<div class="center"><div><b id="ringTxt" class="num">0/0</b><span>vandaag</span></div></div></div>
        <div class="stack" style="gap:12px">
          <span class="chip" style="justify-self:start">${p.goal === "sixpack" ? "Sixpack" : p.goal === "afvallen" ? "Afvallen" : "Fitter"} · ${esc(nlDate(p.goalDate || "2027-04-30", { day: "numeric", month: "short" }))}</span>
          <div class="kpis">
            <div class="kpi"><b class="num">${lw ? fmt1(lw.kg) : "–"}</b><span>kg nu</span></div>
            <div class="kpi"><b class="num">${lw && start ? (lw.kg - start > 0 ? "+" : "") + fmt1(lw.kg - start) : "–"}</b><span>verschil</span></div>
            <div class="kpi"><b class="num">${Math.max(0, left)}</b><span>dagen</span></div>
          </div>
        </div>
      </div>
    </section>
    <div class="section-title"><h2>Vandaag</h2><span class="tiny mute">Tik om af te vinken</span></div>
    <div class="card checks" id="checks" style="padding:0">${checksHTML()}</div>
    <div class="section-title"><h2>Plan</h2></div>
    <div class="card stack">
      <div><div class="tiny mute">Training</div><h3 style="margin-top:2px">${esc((p.plan && p.plan[wd]) || "Niets gepland")}</h3>
        <div class="row" style="margin-top:10px">${pl.includes("core") ? '<button class="btn sm" data-start="core">Start core 12</button>' : ""}${pl.includes("opdruk") ? '<button class="btn sm ghost" data-start="push">Opdrukschool</button>' : ""}${p.goal === "sixpack" ? `<button class="btn sm ghost" data-start="plank">Plank ${plankSecs()} sec</button>` : ""}</div></div>
      <div style="border-top:1px solid var(--line);padding-top:12px"><div class="tiny mute">Avondeten</div><h3 style="margin-top:2px">${esc(meal ? meal.meal : "Nog geen weekmenu")}</h3>${meal && meal.tip ? `<p class="small mute" style="margin-top:4px">${esc(meal.tip)}</p>` : ""}</div>
    </div>
    <button class="btn lime block" id="sosBtn" style="margin-top:14px">Ik heb trek in iets lekkers</button>
    <div class="section-title"><h2>Samen</h2></div>
    <div class="grid2">${SLOTS.map(duoCard).join("")}</div>
  </main>`;
  paintRing();
  $("#checks").onclick = (e) => { const r = e.target.closest(".check[data-k]"); if (!r) return; const k = r.dataset.k; const on = !(S.c[today()] || {})[k]; if (navigator.vibrate) navigator.vibrate(8); saveCheck(k, on); if (on && k === "weigh" && !S.w.find((x) => x.date === today())) weighSheet(); };
  $("#checks").onkeydown = (e) => { if ((e.key === " " || e.key === "Enter") && e.target.dataset.k) { e.preventDefault(); e.target.click(); } };
  $("#checks").addEventListener("change", (e) => { if (e.target.id === "stepsIn") { saveCheck("steps", num(e.target.value)); } });
  $("#sosBtn").onclick = sosSheet;
}
function duoCard(s) {
  const p = S.profiles[s]; if (!p) return `<div class="card"><h3>${esc(nameOf(s))}</h3><p class="small mute">Nog geen intake</p></div>`;
  const lk = S.latest[s], sw = num(p.startWeight), gw = num(p.goalWeight);
  const pct = lk && sw && gw && sw !== gw ? Math.max(0, Math.min(100, Math.round(((sw - lk) / (sw - gw)) * 100))) : 0;
  const showKg = s === S.slot || p.share === "all";
  return `<div class="card"><h3>${esc(p.name)}</h3><p class="small mute num" style="margin-top:2px">${pct}% van de route${showKg && lk ? " · " + fmt1(lk) + " kg" : ""}</p><div class="prog"><i style="width:${pct}%"></i></div></div>`;
}
function sosSheet() {
  openSheet(`<h2>Even pauze</h2><p class="mute">Drink een glas water en wacht 10 minuten. Nog steeds trek? Kies dan bewust één van deze:</p>
  <ul class="list" style="margin:10px 0"><li>Magere kwark met cacao en wat honing<span class="tiny mute">± 200 kcal</span></li><li>Light popcorn uit de magnetron<span class="tiny mute">± 250 kcal</span></li><li>Zelfgemaakte wrap-pizza i.p.v. bezorgen<span class="tiny mute">± 550 kcal</span></li><li>Twee blokjes pure chocolade<span class="tiny mute">± 60 kcal</span></li></ul>
  <div class="grid2"><button class="btn" data-r="weerstaan">Weerstaan</button><button class="btn ghost" data-r="genomen">Bewust genomen</button></div>
  <p class="tiny mute" style="margin-top:10px">Allebei is prima. De coach ziet zo je patroon.</p>`, (el) => {
    el.onclick = (e) => { const r = e.target.dataset.r; if (!r) return; const c = S.c[today()] || {}; saveCheck("cravings", (c.cravings || []).concat([{ at: new Date().toTimeString().slice(0, 5), res: r }])); closeSheet(); toast(r === "weerstaan" ? "Sterk. Genoteerd." : "Genoteerd. Morgen weer verder."); };
  });
}
function weighSheet() {
  openSheet(`<h2>Wegen</h2><p class="small mute">Na het plassen, vóór ontbijt, zonder kleren.</p>
  <form id="wf"><div class="grid2"><div><label class="f" for="w_kg">Gewicht (kg)</label><input id="w_kg" type="number" step="0.1" inputmode="decimal" required></div><div><label class="f" for="w_waist">Buikomvang (cm)</label><input id="w_waist" type="number" step="0.5" inputmode="decimal" placeholder="optioneel"></div></div>
  <label class="f" for="w_date">Datum</label><input id="w_date" type="date" value="${today()}">
  <p style="margin-top:16px"><button class="btn block">Opslaan</button></p></form>`, (el) => {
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
  $("#root").innerHTML = header("Voortgang", "Week " + WK() + " van je schema") + `
  <main class="pad view">
    <div class="card"><div class="row" style="justify-content:space-between"><div><div class="tiny mute">Gewicht</div><h2 class="num">${lw ? fmt1(lw.kg) + " kg" : "Nog niet gewogen"}</h2></div><button class="btn sm" id="weighBtn">Wegen</button></div>
      <div class="fig" id="fig" style="margin-top:10px"></div><p class="tiny mute" id="figNote" style="margin-top:8px"></p></div>
    <div class="grid3" style="margin-top:12px">
      <div class="card"><div class="tiny mute">Gem. 7 dagen</div><b class="num" style="font:800 20px Archivo,sans-serif">${avg ? fmt1(avg) : "–"}</b></div>
      <div class="card"><div class="tiny mute">Buikomvang</div><b class="num" style="font:800 20px Archivo,sans-serif">${waist ? fmt1(waist.waist) + " cm" : "–"}</b></div>
      <div class="card"><div class="tiny mute">Slaap gem.</div><b class="num" style="font:800 20px Archivo,sans-serif">${avgSleep ? fmt1(avgSleep) + " u" : "–"}</b></div>
    </div>
    <div class="section-title"><h2>Stappen</h2><span class="tiny mute">Doel ${fmt0(p.steps || 8000)}</span></div>
    <div class="card"><div class="bars">${days.map((d, i) => `<div class="${d === today() ? "today" : ""}"><span class="num tiny">${steps[i] ? (steps[i] / 1000).toFixed(1) + "k" : ""}</span><i style="height:${Math.max(3, (steps[i] / maxS) * 100)}%"></i><span>${WD[parse(d).getDay()]}</span></div>`).join("")}</div></div>
    <div class="section-title"><h2>Trainingen</h2><button class="link" id="addT">+ Toevoegen</button></div>
    <div class="card" style="padding:4px 16px"><ul class="list" id="tList">${S.t.slice(0, 15).map((x) => `<li><div><div style="font-weight:600">${esc(x.type)}</div><div class="tiny mute">${esc(nlDate(x.date))}${x.note ? " · " + esc(x.note) : ""}</div></div><div class="row" style="flex:none"><span class="num small">${esc(x.min || "")}′</span><button class="x" data-del="${esc(x.id)}" aria-label="Verwijder">×</button></div></li>`).join("") || '<li class="mute small">Nog geen trainingen.</li>'}</ul></div>
    <div class="section-title"><h2>Laatste 8 weken</h2></div>
    <div class="card"><div class="heat" id="heat"></div><p class="tiny mute" style="margin-top:10px">Elk vakje is een dag. Hoe voller, hoe meer gelukt.</p></div>
    <div class="section-title"><h2>Metingen</h2></div>
    <div class="card" style="padding:4px 16px"><ul class="list">${S.w.slice().reverse().slice(0, 20).map((x) => `<li><span>${esc(nlDate(x.date))}</span><span class="num"><b>${fmt1(x.kg)}</b> kg${x.waist ? " · " + fmt1(x.waist) + " cm" : ""}</span><button class="x" data-delw="${esc(x.date)}" aria-label="Verwijder">×</button></li>`).join("") || '<li class="mute small">Nog geen metingen.</li>'}</ul></div>
  </main>`;
  drawChart(); drawHeat();
  $("#weighBtn").onclick = weighSheet; $("#addT").onclick = workoutSheet;
  $("#root").onclick = (e) => {
    const id = e.target.dataset.del; if (id) { S.t = S.t.filter((x) => x.id !== id); remove(`p/${S.slot}/t/${id}`); draw(); }
    const dw = e.target.dataset.delw; if (dw) { S.w = S.w.filter((x) => x.date !== dw); remove(`p/${S.slot}/w/${dw}`); draw(); }
  };
}
function workoutSheet() {
  openSheet(`<h2>Training toevoegen</h2><form id="tf"><label class="f" for="t_type">Soort</label><select id="t_type"><option>HYROX (Volt)</option><option>HIIT (Volt)</option><option>Strength &amp; Endurance (Volt)</option><option>Hardlopen</option><option>Core thuis</option><option>Wandelen</option><option>Les of training</option><option>Anders</option></select>
  <div class="grid2"><div><label class="f" for="t_date">Datum</label><input id="t_date" type="date" value="${today()}"></div><div><label class="f" for="t_min">Minuten</label><input id="t_min" type="number" inputmode="numeric" value="45"></div></div>
  <label class="f" for="t_note">Notitie</label><input id="t_note" placeholder="bijv. 4,5 km, zwaar, lekker"><p style="margin-top:16px"><button class="btn block">Toevoegen</button></p></form>`, (el) => {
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
  for (let i = 0; i < 56; i++) { const d = new Date(start); d.setDate(start.getDate() + i); const k = ymd(d); const fut = k > today(); const s = fut ? 0 : dayScore(k).pct;
    h += `<i title="${esc(nlDate(k))}" style="${fut ? "opacity:.35" : s > 0 ? "background:color-mix(in srgb,var(--hot) " + Math.round(15 + s * 85) + "%,var(--surface-2))" : ""}"></i>`; }
  el.innerHTML = h;
}

/* ---------------- Menu ---------------- */
const recipeCache = {}, searchCache = {};
async function ahCall(body) { const { data, error } = await sb.functions.invoke("ah", { body }); if (error) throw error; if (data && data.error) throw new Error(data.error); return data; }
function getRecipe(id) { if (!recipeCache[id]) recipeCache[id] = ahCall({ action: "recipe", id }).catch((e) => { delete recipeCache[id]; throw e; }); return recipeCache[id]; }
const fmtQ = (q) => (q == null ? "" : Number(q).toLocaleString("nl-NL", { maximumFractionDigits: 2 }));
const euro = (n) => (n == null ? "" : "€" + Number(n).toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const CHEV = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>';
function viewMenu() {
  const wd = WD[new Date().getDay()], m = S.menu || {}, list = m.shopping || [];
  const total = list.filter((x) => !x.done && x.price).reduce((a, b) => a + b.price, 0);
  $("#root").innerHTML = header("Menu", "Recepten uit Allerhande") + `
  <main class="pad view">
    <div class="card" style="padding:0">${WEEK.map((k) => { const x = (m.days && m.days[k]) || {}; const meta = x.kcal ? `${fmt0(x.kcal)} kcal · ${fmt0(x.protein)} g eiwit p.p.` : x.recipeId ? "Allerhande-recept" : x.tip || "Tik om een recept te kiezen"; return `<button class="mday${k === wd ? " now" : ""}" data-day="${k}"><b>${k}</b>${x.image ? `<img class="thumb" src="${esc(x.image)}" alt="" loading="lazy">` : '<span class="thumb ph"></span>'}<span class="mtxt"><span class="mt">${esc(x.meal || "Nog niets gekozen")}</span><span class="tiny mute">${esc(meta)}</span></span>${CHEV}</button>`; }).join("")}</div>
    <button class="btn ghost block" style="margin-top:12px" data-ask="Stel een weekmenu voor">Nieuw weekmenu via de coach</button>
    <div class="section-title"><h2>Boodschappen</h2><span class="tiny mute num">${list.filter((x) => !x.done).length} open${total ? " · ± " + euro(total) : ""}</span></div>
    <div class="card">
      <form class="row" id="shopForm"><input class="grow" id="shopIn" placeholder="Iets toevoegen"><button class="btn sm" aria-label="Toevoegen">+</button></form>
      <ul class="list shop" id="shopList" style="margin-top:6px">${list.map((x, i) => `<li class="${x.done ? "done" : ""}"><div class="check${x.done ? " on" : ""}" style="padding:0;border:0;flex:1" data-i="${i}" role="checkbox" aria-checked="${!!x.done}" tabindex="0"><span class="tick">${ICON_CHECK}</span><span>${esc(x.t)}</span></div><button class="pbtn${x.price ? " set" : ""}" data-p="${i}" aria-label="Goedkoopste bij AH zoeken">${x.price ? euro(x.price) : "AH €"}</button></li>`).join("") || '<li class="mute small">Lijst is leeg.</li>'}</ul>
      <div class="grid2" style="margin-top:12px"><button class="btn lime" id="copyShop">Kopieer lijst</button><button class="btn ghost" id="clearDone">Afgevinkt weg</button></div>
      <p class="tiny mute" style="margin-top:10px">Tik op "AH €" om de goedkoopste variant bij Albert Heijn te kiezen, met bonus.</p>
    </div>
  </main>`;
  $("#root").querySelectorAll(".mday").forEach((b) => (b.onclick = () => dayMenuSheet(b.dataset.day)));
  $("#shopList").onclick = (e) => { const pb = e.target.closest("[data-p]"); if (pb) { productSheet(+pb.dataset.p); return; } const r = e.target.closest("[data-i]"); if (!r) return; const mm = structuredClone(S.menu); mm.shopping[+r.dataset.i].done = !mm.shopping[+r.dataset.i].done; if (navigator.vibrate) navigator.vibrate(8); saveMenu(mm); };
  $("#shopForm").onsubmit = (e) => { e.preventDefault(); const v = $("#shopIn").value.trim(); if (!v) return; const mm = structuredClone(S.menu || { days: {}, shopping: [] }); mm.shopping = (mm.shopping || []).concat([{ t: v, done: false }]); $("#shopIn").value = ""; $("#shopIn").blur(); saveMenu(mm); };
  $("#clearDone").onclick = () => { if (!S.menu) return; const mm = structuredClone(S.menu); mm.shopping = (mm.shopping || []).filter((x) => !x.done); saveMenu(mm); toast("Opgeruimd"); };
  $("#copyShop").onclick = async () => { const txt = list.filter((x) => !x.done).map((x) => "- " + x.t).join("\n"); try { await navigator.clipboard.writeText(txt); toast("Lijst gekopieerd"); } catch (e) { toast("Kopiëren lukte niet"); } };
}
function saveMenu(mm) { S.menu = mm; save("shared/menu", mm); if (S.tab === "menu" && !$("#sheet").classList.contains("open")) draw(); else pending = true; }
function dayMenuSheet(k) { const x = (S.menu && S.menu.days && S.menu.days[k]) || {}; if (x.recipeId) recipeSheet(k, x.recipeId); else recipeSearchSheet(k, x.meal || ""); }
const DAYNAME = { ma: "maandag", di: "dinsdag", wo: "woensdag", do: "donderdag", vr: "vrijdag", za: "zaterdag", zo: "zondag" };
async function recipeSheet(k, id) {
  openSheet(`<div class="skeleton" style="height:200px"></div><div class="skeleton" style="height:22px;margin-top:14px;width:70%"></div><div class="skeleton" style="height:140px;margin-top:14px"></div>`);
  let r; try { r = await getRecipe(id); } catch (e) { $("#sheetBody").innerHTML = `<h2>Recept laden lukte niet</h2><p class="mute small">Albert Heijn reageert even niet. Probeer het zo opnieuw.</p>`; return; }
  const x = (S.menu.days && S.menu.days[k]) || {};
  $("#sheetBody").innerHTML = `${r.image ? `<img class="rhero" src="${esc(r.image)}" alt="">` : ""}
    <div class="tiny mute" style="margin-top:12px;text-transform:capitalize">${esc(DAYNAME[k] || "")}</div><h2 style="margin-top:2px">${esc(r.title)}</h2>
    <div class="row tiny" style="margin:8px 0 4px;gap:8px">${r.cookTime ? `<span class="badge">${esc(r.cookTime)} min</span>` : ""}${x.kcal ? `<span class="badge">${fmt0(x.kcal)} kcal p.p.</span>` : ""}${x.protein ? `<span class="badge">${fmt0(x.protein)} g eiwit p.p.</span>` : ""}</div>
    ${r.description ? `<p class="mute small" style="margin-top:6px">${esc(r.description)}</p>` : ""}
    <div class="section-title" style="margin-top:16px"><h3>Ingrediënten</h3></div>
    <ul class="list ing">${r.ingredients.map((i) => `<li><span>${esc(i.name || "")}</span><span class="num mute">${esc(fmtQ(i.quantity))} ${esc(i.unit || "")}</span></li>`).join("")}</ul>
    <div class="section-title"><h3>Bereiding</h3></div>
    <ol class="steps rsteps">${r.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
    ${r.tips.length ? `<div class="card flat small" style="margin-top:10px"><b>Tip</b> ${r.tips.map(esc).join("<br>")}</div>` : ""}
    <div class="stack" style="margin-top:16px;gap:10px"><button class="btn block" id="toList">Ingrediënten op boodschappenlijst</button><button class="btn ghost block" id="other">Ander recept kiezen</button></div>
    <p style="margin-top:12px"><a class="link small" href="${esc(r.url)}" target="_blank" rel="noopener">Bekijk op Allerhande</a></p>`;
  $("#toList").onclick = () => {
    const mm = structuredClone(S.menu || { days: {}, shopping: [] }); mm.shopping = mm.shopping || [];
    const have = new Set(mm.shopping.map((s) => s.t.toLowerCase())); let n = 0;
    r.ingredients.forEach((i) => { if (!i.name || /kraanwater|^water$/i.test(i.name)) return; const t = `${i.name} (${fmtQ(i.quantity)} ${i.unit || ""})`.replace(/\s+\)/, ")"); if (!have.has(t.toLowerCase())) { mm.shopping.push({ t, q: i.name, done: false }); n++; } });
    saveMenu(mm); toast(n ? `${n} ingrediënten toegevoegd` : "Staat al op de lijst");
  };
  $("#other").onclick = () => recipeSearchSheet(k, x.meal || r.title);
}
function recipeSearchSheet(k, q) {
  openSheet(`<h2>Recept voor ${esc(DAYNAME[k] || "")}</h2><p class="small mute">Zoek in Allerhande, met voedingswaarde per persoon.</p>
  <form class="row" id="rsF" style="margin-top:10px"><input class="grow" id="rsQ" value="${esc(q)}" placeholder="bijv. kipcurry, wraps, ovenschotel"><button class="btn sm">Zoek</button></form>
  <div class="chips" style="margin-top:8px">${["kip eiwitrijk", "snel 20 minuten", "ovenschotel kinderen", "pasta mager", "vis airfryer"].map((c) => `<button type="button" data-q="${esc(c)}">${esc(c)}</button>`).join("")}</div>
  <div id="rsR" class="stack" style="gap:10px;margin-top:6px"></div>`, (el) => {
    const run = async (qq) => {
      const box = $("#rsR", el); if (!qq) { box.innerHTML = ""; return; } box.innerHTML = '<div class="skeleton" style="height:72px"></div><div class="skeleton" style="height:72px"></div>';
      try { const d = searchCache[qq] || (searchCache[qq] = await ahCall({ action: "recipes", q: qq, size: 12 }));
        box.innerHTML = d.recipes.map((r, i) => `<button class="rres" data-n="${i}">${r.image ? `<img class="thumb" src="${esc(r.image)}" alt="" loading="lazy">` : '<span class="thumb ph"></span>'}<span class="mtxt"><span class="mt">${esc(r.title)}</span><span class="tiny mute">${r.nutrition && r.nutrition.kcal ? `${fmt0(r.nutrition.kcal)} kcal · ${fmt0(r.nutrition.protein)} g eiwit` : "Allerhande"}</span></span>${CHEV}</button>`).join("") || '<p class="mute small">Niets gevonden. Probeer een ander woord.</p>';
        box.onclick = (e) => { const b = e.target.closest("[data-n]"); if (!b) return; const r = d.recipes[+b.dataset.n]; const mm = structuredClone(S.menu || { days: {}, shopping: [] }); mm.days = mm.days || {};
          mm.days[k] = { meal: r.title, recipeId: r.id, image: r.image, url: r.url, kcal: r.nutrition && r.nutrition.kcal, protein: r.nutrition && r.nutrition.protein, tip: "" }; saveMenu(mm); toast("Recept gekozen"); recipeSheet(k, r.id); };
      } catch (e) { box.innerHTML = '<p class="err">Zoeken lukte niet. Probeer het zo opnieuw.</p>'; }
    };
    $("#rsF", el).onsubmit = (e) => { e.preventDefault(); $("#rsQ", el).blur(); run($("#rsQ", el).value.trim()); };
    el.querySelector(".chips").onclick = (e) => { const c = e.target.dataset.q; if (c) { $("#rsQ", el).value = c; run(c); } };
    run(q);
  });
}
function productSheet(i) {
  const it = S.menu.shopping[i]; const q = (it.q || it.t).replace(/\(.*?\)/g, "").replace(/€.*$/, "").replace(/\b\d+([.,]\d+)?\s*(kg|g|gram|l|liter|ml|stuks?|x)\b/gi, "").replace(/\s+/g, " ").trim();
  openSheet(`<h2>Goedkoopst bij AH</h2><p class="small mute">Gesorteerd op prijs per kilo of liter. Bonus staat erbij.</p>
  <form class="row" id="psF" style="margin-top:10px"><input class="grow" id="psQ" value="${esc(q)}"><button class="btn sm">Zoek</button></form><div id="psR" class="stack" style="gap:8px;margin-top:10px"></div>`, (el) => {
    const run = async (qq) => { const box = $("#psR", el); box.innerHTML = '<div class="skeleton" style="height:64px"></div><div class="skeleton" style="height:64px"></div>';
      try { const d = await ahCall({ action: "products", q: qq, size: 20, sort: "price" });
        box.innerHTML = d.products.slice(0, 12).map((p, n) => `<button class="prow" data-n="${n}">${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy">` : "<span></span>"}<span class="mtxt"><span class="mt">${esc(p.title)}</span><span class="tiny mute">${esc(p.size || "")}${p.perUnit ? " · " + euro(p.perUnit) + "/" + esc(p.perUnitLabel) : ""}</span>${p.bonus ? `<span class="bonus">${esc(p.bonusText || "Bonus")}</span>` : ""}</span><span class="pprice num">${p.was ? `<s class="tiny mute">${euro(p.was)}</s>` : ""}${euro(p.now)}</span></button>`).join("") || '<p class="mute small">Niets gevonden.</p>';
        box.onclick = (e) => { const b = e.target.closest("[data-n]"); if (!b) return; const p = d.products[+b.dataset.n]; const mm = structuredClone(S.menu); mm.shopping[i] = { t: `${p.title} ${p.size || ""}`.trim(), q: qq, productId: p.id, price: p.now, bonus: p.bonus, done: false }; saveMenu(mm); closeSheet(); toast("Product gekozen"); };
      } catch (e) { box.innerHTML = '<p class="err">AH reageert even niet. Probeer het zo opnieuw.</p>'; } };
    $("#psF", el).onsubmit = (e) => { e.preventDefault(); $("#psQ", el).blur(); run($("#psQ", el).value.trim()); }; run(q);
  });
}

/* ---------------- Training ---------------- */
const EX = {
  deadbug: { n: "Dead bug", q: "dead bug oefening uitleg", cue: ["Onderrug plat tegen de grond", "Arm en tegenovergesteld been langzaam uitstrekken", "Uitademen terwijl je strekt, dan wisselen"],
    A: { h: [22, 86], s: [38, 90], p: [98, 92], kn: [102, 62], an: [134, 62], kf: [104, 63], af: [136, 64], en: [42, 68], wn: [44, 46], ef: [46, 69], wf: [48, 47] },
    B: { h: [22, 86], s: [38, 90], p: [98, 92], kn: [134, 88], an: [172, 88], kf: [104, 63], af: [136, 64], en: [18, 82], wn: [0, 86], ef: [46, 69], wf: [48, 47] } },
  plank: { n: "Plank", q: "plank oefening goede houding", cue: ["Ellebogen onder je schouders", "Billen en buik aanspannen, lichaam in één lijn", "Rustig doorademen"],
    A: { h: [28, 64], s: [44, 72], p: [110, 78], kn: [142, 86], an: [176, 96], kf: [144, 85], af: [178, 95], en: [44, 96], wn: [68, 96], ef: [48, 95], wf: [72, 95] },
    B: { h: [28, 63], s: [44, 71], p: [110, 76], kn: [142, 85], an: [176, 96], kf: [144, 84], af: [178, 95], en: [44, 96], wn: [68, 96], ef: [48, 95], wf: [72, 95] } },
  revcrunch: { n: "Reverse crunch", q: "reverse crunch uitleg", cue: ["Handen naast je lichaam op de grond", "Knieën naar je borst, billen net los van de grond", "Langzaam terug, niet zwaaien"],
    A: { h: [22, 86], s: [38, 90], p: [98, 92], kn: [112, 62], an: [140, 70], kf: [114, 63], af: [142, 71], en: [64, 96], wn: [88, 97], ef: [66, 95], wf: [90, 96] },
    B: { h: [22, 86], s: [38, 90], p: [94, 82], kn: [82, 48], an: [108, 34], kf: [84, 49], af: [110, 35], en: [64, 96], wn: [88, 97], ef: [66, 95], wf: [90, 96] } },
  side: { n: "Zijplank", q: "zijplank side plank uitleg", cue: ["Elleboog onder je schouder", "Heupen hoog, lichaam in één lijn", "Halverwege van kant wisselen"],
    A: { h: [40, 44], s: [54, 54], p: [112, 74], kn: [144, 86], an: [176, 96], kf: [146, 84], af: [178, 93], en: [54, 96], wn: [76, 96], ef: [60, 34], wf: [66, 14] },
    B: { h: [40, 46], s: [54, 56], p: [112, 78], kn: [144, 88], an: [176, 96], kf: [146, 86], af: [178, 93], en: [54, 96], wn: [76, 96], ef: [60, 36], wf: [66, 16] } },
  climber: { n: "Mountain climber, rustig", q: "mountain climbers slow uitleg", cue: ["Handen onder je schouders", "Knie rustig naar je borst, heupen laag", "Gecontroleerd wisselen, geen haast"],
    A: { h: [30, 48], s: [46, 58], p: [112, 66], kn: [82, 80], an: [98, 98], kf: [144, 80], af: [176, 96], en: [46, 78], wn: [46, 98], ef: [50, 78], wf: [50, 98] },
    B: { h: [30, 48], s: [46, 58], p: [112, 66], kn: [144, 80], an: [176, 96], kf: [84, 80], af: [100, 98], en: [46, 78], wn: [46, 98], ef: [50, 78], wf: [50, 98] } },
  hollow: { n: "Hollow hold, knieën gebogen", q: "hollow body hold beginner", cue: ["Onderrug tegen de grond drukken", "Schouders en voeten net los van de grond", "Vanaf week 5: benen verder strekken"],
    A: { h: [26, 74], s: [40, 82], p: [100, 94], kn: [114, 66], an: [140, 74], kf: [116, 67], af: [142, 75], en: [64, 74], wn: [86, 68], ef: [66, 75], wf: [88, 69] },
    B: { h: [26, 72], s: [40, 80], p: [100, 94], kn: [114, 64], an: [140, 72], kf: [116, 65], af: [142, 73], en: [64, 72], wn: [86, 66], ef: [66, 73], wf: [88, 67] } },
  pushup: { n: "Opdrukken", q: "push up elbows 45 degrees technique", cue: ["Handen net buiten schouderbreedte", "Ellebogen schuin naar achteren, ongeveer 45°", "Lichaam als een plank, borst bijna tegen de rand"], x: '<rect x="14" y="68" width="44" height="31" rx="5" class="obj"/>',
    A: { h: [34, 34], s: [50, 44], p: [112, 68], kn: [144, 84], an: [176, 98], kf: [146, 83], af: [178, 97], en: [46, 56], wn: [42, 68], ef: [50, 56], wf: [46, 68] },
    B: { h: [40, 50], s: [56, 58], p: [114, 76], kn: [146, 88], an: [176, 98], kf: [148, 87], af: [178, 97], en: [74, 58], wn: [42, 68], ef: [78, 58], wf: [46, 68] } },
};
const lerp = (A, B, t) => { const o = {}; for (const k in A) o[k] = [A[k][0] + (B[k][0] - A[k][0]) * t, A[k][1] + (B[k][1] - A[k][1]) * t]; return o; };
const pth = (...pts) => "M" + pts.map((p) => p[0].toFixed(1) + " " + p[1].toFixed(1)).join("L");
function poseParts(P) {
  const sh = [P.p[0] + (P.kn[0] - P.p[0]) * 0.38, P.p[1] + (P.kn[1] - P.p[1]) * 0.38];
  return { lf: pth(P.p, P.kf, P.af), af: pth(P.s, P.ef, P.wf), tor: pth(P.s, P.p), sh: pth(P.p, sh), ln: pth(P.p, P.kn, P.an), an: pth(P.s, P.en, P.wn) };
}
function applyPose(svg, P) {
  const q = poseParts(P); for (const k in q) { const el = svg.querySelector(".f-" + k); if (el) el.setAttribute("d", q[k]); }
  const h = svg.querySelector(".f-h"); h.setAttribute("cx", P.h[0].toFixed(1)); h.setAttribute("cy", P.h[1].toFixed(1));
  const ft = svg.querySelector(".f-ft"); ft.setAttribute("cx", P.an[0].toFixed(1)); ft.setAttribute("cy", P.an[1].toFixed(1));
}
function figSvg(k) {
  const e = EX[k], q = poseParts(e.A);
  return `<svg viewBox="0 0 200 110" class="fig2" data-ex="${k}" role="img" aria-label="${esc(e.n)}"><ellipse cx="100" cy="101" rx="92" ry="4" class="f-mat"/>${e.x || ""}<path class="f-lf far" d="${q.lf}"/><path class="f-af far arm" d="${q.af}"/><path class="f-tor" d="${q.tor}"/><path class="f-sh" d="${q.sh}"/><circle class="f-h" r="9.5" cx="${e.A.h[0]}" cy="${e.A.h[1]}"/><path class="f-ln near" d="${q.ln}"/><circle class="f-ft" r="5" cx="${e.A.an[0]}" cy="${e.A.an[1]}"/><path class="f-an near arm" d="${q.an}"/></svg>`;
}
{ // smooth pose animation for every visible figure
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const loop = (now) => {
    if (!still.matches) {
      const ph = (now % 2800) / 2800; const seg = ph < 0.35 ? ph / 0.35 : ph < 0.5 ? 1 : ph < 0.85 ? 1 - (ph - 0.5) / 0.35 : 0; const t = seg * seg * (3 - 2 * seg);
      document.querySelectorAll("svg.fig2[data-ex]").forEach((svg) => { const e = EX[svg.dataset.ex]; if (e && e.B) applyPose(svg, lerp(e.A, e.B, t)); });
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
const coreTiming = () => { const w = WK(), work = w <= 2 ? 35 : w <= 4 ? 40 : 45; return { work, rest: 60 - work }; };
const PUSH = [{ w: 2, l: "Week 1-2", t: "Schuin tegen het aanrecht of de bank", r: "3 × 8-10" }, { w: 4, l: "Week 3-4", t: "Lager: op een stoel of traptrede", r: "3 × 8" }, { w: 6, l: "Week 5-6", t: "Op de grond, alleen langzaam zakken (3 tellen)", r: "3 × 5" }, { w: 999, l: "Week 7+", t: "Op de grond, volledige herhalingen", r: "3 × zoveel als netjes gaat" }];
const pushPhase = () => PUSH.find((p) => WK() <= p.w);
const yt = (q) => "https://www.youtube.com/results?search_query=" + encodeURIComponent(q);
function viewTrain() {
  const c = coreTiming(), pp = pushPhase();
  $("#root").innerHTML = header("Training", "Week " + WK() + " · bouwt vanzelf op") + `
  <main class="pad view">
    <p class="small mute">Core: ${c.work} sec oefenen, ${c.rest} sec rust, 2 rondes. Plank: ${plankSecs()} sec, 's ochtends en 's avonds.</p>
    <div class="tcards" style="margin-top:12px">${[["core", "hollow", "Core 12", "6 oefeningen, 2 rondes, 12 minuten."], ["plank", "plank", `Plank ${plankSecs()} sec`, "Elke dag 2 keer. Elke week 10 sec langer, tot 90."], ["push", "pushup", "Opdrukschool", `${pp.t}, ${pp.r}.`]].map(([k, f, t, d]) => `<div class="card tcard">${figSvg(f)}<h3>${esc(t)}</h3><p class="small mute" style="margin:4px 0 12px">${esc(d)}</p><button class="btn block" data-start="${k}">Start</button></div>`).join("")}</div>
    <div class="section-title"><h2>Opdrukken: ellebogen</h2></div>
    <div class="card elb">
      <svg viewBox="0 0 230 100" role="img" aria-label="Bovenaanzicht: ellebogen opzij versus schuin naar achteren"><circle cx="55" cy="22" r="9" class="b"/><rect x="38" y="34" width="34" height="56" rx="10" class="b"/><polyline points="40,44 8,44" class="bad"/><polyline points="70,44 102,44" class="bad"/><circle cx="175" cy="22" r="9" class="b"/><rect x="158" y="34" width="34" height="56" rx="10" class="b"/><polyline points="160,44 142,70 146,44" class="good"/><polyline points="190,44 208,70 204,44" class="good"/></svg>
      <div class="grid2 small"><span><b>Nu:</b> ellebogen recht opzij. Belast je schouders.</span><span><b>Doel:</b> schuin naar achteren, ±45°.</span></div>
      <ul class="small" style="padding-left:18px;margin:10px 0 0"><li>Handen net buiten schouderbreedte, vingers naar voren.</li><li>Duw "de vloer uit elkaar"; je ellebogen draaien vanzelf naar achteren.</li><li>Lukt het niet netjes? Een stap hoger. Techniek gaat voor aantallen.</li></ul>
      <ul class="list small" style="margin-top:10px">${PUSH.map((p) => `<li style="${p === pp ? "color:var(--hot);font-weight:600" : ""}"><span>${esc(p.l)}</span><span style="text-align:right">${esc(p.t)} · ${esc(p.r)}</span></li>`).join("")}</ul>
    </div>
    <div class="section-title"><h2>Oefeningen</h2></div>
    <div class="stack">${Object.entries(EX).map(([k, e]) => `<div class="card lib">${figSvg(k)}<div><h3>${esc(e.n)}</h3><ul>${e.cue.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><a class="link tiny" href="${yt(e.q)}" target="_blank" rel="noopener">Filmpje zoeken op YouTube</a></div></div>`).join("")}</div>
  </main>`;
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
function startSession(kind) {
  if (!P()) return; R = { kind, steps: buildSteps(kind), i: 0, end: 0, paused: false, left: 0, done: false }; beep(660, 0.05);
  const pl = $("#player"); pl.innerHTML = `<div class="pbar"><i id="pBar"></i></div><div class="pad" style="padding-top:14px;padding-bottom:24px"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><h2 id="pName"></h2><button class="btn sm ghost" id="pClose">Stop</button></div><div class="pfig" id="pFig"></div><div class="ptime" id="pTime"></div><p id="pReps" style="text-align:center;font-weight:600;font-size:18px"></p><ul class="pcue" id="pCue"></ul><div class="grid2"><button class="btn ghost" id="pPause">Pauze</button><button class="btn" id="pSkip">Volgende</button></div><p style="margin-top:14px"><a class="link small" id="pVid" target="_blank" rel="noopener" href="https://www.youtube.com">Filmpje zoeken op YouTube</a></p></div>`;
  requestAnimationFrame(() => pl.classList.add("open")); document.body.style.overflow = "hidden";
  $("#pPause").onclick = () => { if (!R || R.done) return; if (R.paused) { R.end = Date.now() + R.left; R.paused = false; $("#pPause").textContent = "Pauze"; } else { R.left = Math.max(0, R.end - Date.now()); R.paused = true; $("#pPause").textContent = "Verder"; } };
  $("#pSkip").onclick = () => { if (!R) return; if (R.done) closeSession(); else goStep(R.i + 1); };
  $("#pClose").onclick = closeSession;
  try { navigator.wakeLock && navigator.wakeLock.request("screen").then((l) => (R && (R.lock = l))).catch(() => {}); } catch (e) {}
  goStep(0);
}
function goStep(i) {
  if (i >= R.steps.length) return finishSession();
  R.i = i; const st = R.steps[i], k = st.ex || st.next; R.end = Date.now() + st.secs * 1000; R.paused = false;
  $("#pFig").innerHTML = k ? figSvg(k) : ""; $("#pName").textContent = st.name + (st.round ? `, ronde ${st.round}` : "");
  $("#pCue").innerHTML = st.ex ? EX[st.ex].cue.map((c) => `<li>${esc(c)}</li>`).join("") : st.next ? `<li>Hierna: ${esc(EX[st.next].n)}</li>` : "";
  $("#pReps").textContent = st.reps || ""; $("#pSkip").textContent = st.secs ? "Volgende" : "Klaar, verder"; $("#pPause").textContent = "Pauze"; $("#pPause").classList.toggle("hide", !st.secs);
  $("#pBar").style.width = (i / R.steps.length) * 100 + "%"; $("#pVid").href = yt(k ? EX[k].q : "core workout thuis");
  if (i > 0) { beep(st.ex ? 880 : 520); if (navigator.vibrate) navigator.vibrate(st.ex ? [60] : [30, 40, 30]); }
  tick();
}
function tick() { if (!R || R.done) return; const st = R.steps[R.i]; if (!st.secs) { $("#pTime").textContent = ""; return; } const left = R.paused ? R.left : Math.max(0, R.end - Date.now()); $("#pTime").textContent = Math.ceil(left / 1000); if (!R.paused && left <= 0) goStep(R.i + 1); }
setInterval(tick, 250);
function finishSession() {
  const k = R.kind; R.done = true; beep(988, 0.3);
  if (k === "core") { saveCheck("core", true); saveCheck("move", true); logWorkout("Core thuis", 12); }
  if (k === "plank") saveCheck(new Date().getHours() < 14 ? "plankAM" : "plankPM", true);
  if (k === "push") { saveCheck("push", true); logWorkout("Opdrukschool", 8); }
  $("#pName").textContent = "Klaar, goed gedaan"; $("#pTime").textContent = "✓"; $("#pReps").textContent = ""; $("#pFig").innerHTML = ""; $("#pCue").innerHTML = "<li>Opgeslagen bij vandaag.</li>"; $("#pBar").style.width = "100%"; $("#pPause").classList.add("hide"); $("#pSkip").textContent = "Sluiten";
}
function closeSession() { if (R && R.lock) try { R.lock.release(); } catch (e) {} R = null; $("#player").classList.remove("open"); document.body.style.overflow = ""; setTimeout(() => ($("#player").innerHTML = ""), 450); flushRender(); draw(); }

/* ---------------- Coach ---------------- */
let coachBusy = false;
const CHIPS = ["Stel een trainingsweek voor", "Stel een weekmenu voor", "Hoe lig ik op schema?", "Ik ben alleen thuis en heb trek", "Mijn les gaat niet door, wat nu?", "Wat neem ik als lunch?"];
const PROMPTS = { "Stel een trainingsweek voor": "Stel een trainingsweek voor me voor, passend bij mijn doel en bij wanneer mijn partner sport. Laat eerst het voorstel per dag zien en pas het pas aan in de app als ik ja zeg.", "Stel een weekmenu voor": "Stel een gezinsweekmenu voor (kindvriendelijk, past bij onze doelen, budget, met boodschappenlijst). Laat eerst het voorstel zien en zet het pas in de app als ik ja zeg." };
function viewCoach() {
  $("#root").innerHTML = header("Coach", "Denkt mee en past je plan aan") + `
  <main class="pad view"><div class="chat" id="chatLog"></div><div class="chips" id="chips">${CHIPS.map((c) => `<button type="button">${esc(c)}</button>`).join("")}</div>
  <form class="composer" id="chatForm"><textarea id="chatIn" rows="1" placeholder="Vraag iets aan je coach…"></textarea><button class="btn" id="chatSend" aria-label="Versturen"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button></form>
  <p class="tiny mute" id="chatMsg" style="margin-top:8px"></p></main>`;
  renderChat();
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
  return JSON.stringify({ vandaag: today(), weekdag: WD[new Date().getDay()], week: WK(), profiel: p, gewicht: S.w.filter((x) => x.date >= s).map((x) => [x.date, x.kg, x.waist || null]), trainingen: S.t.filter((x) => x.date >= s).map((x) => [x.date, x.type, x.min]), dagen: Object.values(S.c).filter((x) => x.date >= s), gezondheid: Object.values(S.h).filter((x) => x.date >= s).map((x) => [x.date, x.steps || null, x.sleepHours || null]), weekmenu: (S.menu && S.menu.days) || null, boodschappen: ((S.menu && S.menu.shopping) || []).map((x) => x.t), partner: SLOTS.filter((x) => x !== S.slot).map((x) => (S.profiles[x] ? { naam: S.profiles[x].name, doel: S.profiles[x].goal, sportdagen: S.profiles[x].sportNote || "", lustNiet: S.profiles[x].noEat || "" } : null)) });
}
const SYSTEM = () => `Je bent de persoonlijke leefstijlcoach in de app "Buikbende" van een gezin in Delft (twee kinderen onder de 3). Antwoord altijd in het Nederlands, kort en praktisch (max ±150 woorden), warm en zonder preken. Zeg het eerlijk als je iets niet zeker weet. Je bent geen arts; verwijs bij klachten naar de huisarts.
Richtlijnen: afvallen 0,5–1% lichaamsgewicht per week; nooit onder 1600 kcal (man) of 1300 kcal (vrouw); eiwit 1,6–2 g/kg. Sixpack vraagt vooral een laag vetpercentage; buikomvang zegt meer dan de weegschaal. Eén ouder moet 's avonds thuis blijven; hardlopen kan als rondjes van 1,5 km om het huis met de babyfoon. Wat niet in huis is wordt niet gegeten. Boodschappen zo budget mogelijk (Albert Heijn huismerk), kindvriendelijk, geen groente uit pot.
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
  { name: "set_week_menu", description: "Vervang het gedeelde weekmenu. days: per weekdag {recipeId (uit search_recipes), meal (titel), tip}. shopping: optionele boodschappenlijst (strings). Gebruik altijd recipeId van een echt Allerhande-recept als dat er is.", input_schema: { type: "object", properties: { days: { type: "object", properties: Object.fromEntries(WEEK.map((k) => [k, { type: "object", properties: { recipeId: { type: "number" }, meal: { type: "string" }, tip: { type: "string" } } }])) }, shopping: { type: "array", items: { type: "string" } } }, required: ["days"] } },
];
const toolRecipes = {};
async function runTool(name, i) {
  const p = structuredClone(P());
  if (name === "update_targets") { for (const k of ["kcal", "protein", "steps", "goalWeight"]) if (i[k] != null && isFinite(+i[k])) p[k] = +i[k]; if (i.goalDate && /^\d{4}-\d{2}-\d{2}$/.test(String(i.goalDate))) p.goalDate = String(i.goalDate); if (typeof i.notes === "string") p.notes = i.notes; if (p.kcal < (p.sex === "m" ? 1600 : 1300)) return { error: "Te weinig kcal, niet toegestaan" }; S.profiles[S.slot] = p; save("p/" + S.slot, p); return { ok: true, label: "Doelen aangepast" }; }
  if (name === "set_week_plan") { p.plan = Object.assign({}, p.plan); for (const k of WEEK) if (typeof i[k] === "string") p.plan[k] = i[k].slice(0, 140); S.profiles[S.slot] = p; save("p/" + S.slot, p); return { ok: true, label: "Weekschema aangepast" }; }
  if (name === "search_recipes") { try { const d = await ahCall({ action: "recipes", q: String(i.query || ""), size: 8 }); d.recipes.forEach((r) => (toolRecipes[r.id] = r)); return { recipes: d.recipes.map((r) => ({ id: r.id, title: r.title, kcal: r.nutrition && r.nutrition.kcal, eiwit: r.nutrition && r.nutrition.protein })) }; } catch (e) { return { error: "Allerhande niet bereikbaar" }; } }
  if (name === "find_products") { try { const d = await ahCall({ action: "products", q: String(i.query || ""), size: 15, sort: "price" }); return { products: d.products.slice(0, 5).map((x) => ({ titel: x.title, inhoud: x.size, prijs: x.now, perKg: x.perUnit, bonus: x.bonusText })) }; } catch (e) { return { error: "AH niet bereikbaar" }; } }
  if (name === "set_week_menu") { const days = {}; for (const k of WEEK) { const x = i.days && i.days[k]; if (!x) continue; const rid = Number(x.recipeId); const r = toolRecipes[rid]; days[k] = { meal: String((r && r.title) || x.meal || "").slice(0, 160), tip: String(x.tip || "").slice(0, 200) }; if (r) Object.assign(days[k], { recipeId: r.id, image: r.image, url: r.url, kcal: r.nutrition && r.nutrition.kcal, protein: r.nutrition && r.nutrition.protein }); else if (Number.isInteger(rid) && rid > 0) days[k].recipeId = rid; }
    const shopping = Array.isArray(i.shopping) ? i.shopping.slice(0, 60).map((t) => ({ t: String(t).slice(0, 80), done: false })) : (S.menu && S.menu.shopping) || []; S.menu = { days, shopping, updated: today() }; save("shared/menu", S.menu); return { ok: true, label: "Weekmenu aangepast" }; }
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
    S.chat.pop();
  } finally {
    coachBusy = false; S.chat = S.chat.slice(-40); renderChat(); save("chat/" + S.slot, { turns: S.chat }); window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
  }
}
document.addEventListener("click", (e) => {
  const st = e.target.closest("[data-start]"); if (st) { startSession(st.dataset.start); return; }
  const a = e.target.closest("[data-ask]"); if (a) { S.tab = "coach"; draw(); ask(PROMPTS[a.dataset.ask] || a.dataset.ask); }
});

/* ---------------- Profiel ---------------- */
async function profileSheet() {
  const p = P();
  openSheet(`<h2>${esc(p.name)}</h2><p class="small mute">${esc(S.user.email)}</p>
  <form id="pf">
    <div class="section-title" style="margin-top:14px"><h3>Doelen</h3></div>
    <div class="grid2"><div><label class="f" for="p_goal">Doel</label><select id="p_goal"><option value="afvallen">Afvallen</option><option value="sixpack">Sixpack / strak</option><option value="fitter">Fitter worden</option></select></div><div><label class="f" for="p_date">Doeldatum</label><input id="p_date" type="date"></div></div>
    <div class="grid2"><div><label class="f" for="p_start">Startgewicht</label><input id="p_start" type="number" step="0.1"></div><div><label class="f" for="p_gw">Streefgewicht</label><input id="p_gw" type="number" step="0.1"></div></div>
    <div class="grid3"><div><label class="f" for="p_kcal">kcal</label><input id="p_kcal" type="number"></div><div><label class="f" for="p_prot">Eiwit (g)</label><input id="p_prot" type="number"></div><div><label class="f" for="p_steps">Stappen</label><input id="p_steps" type="number"></div></div>
    <label class="f" for="p_share">Partner ziet van mij</label><select id="p_share"><option value="pct">Alleen percentage</option><option value="all">Ook mijn gewicht</option></select>
    <label class="f" for="p_notes">Afspraken met jezelf</label><textarea id="p_notes" rows="4"></textarea>
    <div class="section-title"><h3>Weekschema training</h3></div>
    ${WEEK.map((k) => `<div class="row" style="flex-wrap:nowrap;margin-bottom:6px"><b style="width:30px;text-transform:capitalize">${k}</b><input id="plan_${k}" aria-label="Training ${k}"></div>`).join("")}
    <p style="margin-top:14px"><button class="btn block">Opslaan</button></p>
  </form>
  <div class="section-title"><h3>Koppelingen</h3></div>
  <div class="card flat stack small" id="links">
    <div><b>Apple Gezondheid</b> (stappen, slaap, gewicht; ook van je Garmin of Apple Watch)<p class="mute">Een iPhone-opdracht stuurt elke avond je cijfers naar de app.</p><button class="btn sm dark" id="tokBtn" style="margin-top:8px">Instellen</button><div id="tokBox"></div></div>
  </div>
  <div class="section-title"><h3>Gezin</h3></div>
  <div class="card flat small" id="fam">Laden…</div>
  <div class="grid2" style="margin-top:16px"><button class="btn ghost" id="pwBtn">Wachtwoord wijzigen</button><button class="btn ghost" id="outBtn">Uitloggen</button></div>`, (el) => {
    $("#p_goal", el).value = p.goal || "afvallen"; $("#p_date", el).value = p.goalDate || ""; $("#p_start", el).value = p.startWeight ?? ""; $("#p_gw", el).value = p.goalWeight ?? ""; $("#p_kcal", el).value = p.kcal ?? ""; $("#p_prot", el).value = p.protein ?? ""; $("#p_steps", el).value = p.steps ?? ""; $("#p_share", el).value = p.share || "pct"; $("#p_notes", el).value = p.notes || "";
    WEEK.forEach((k) => ($("#plan_" + k, el).value = (p.plan && p.plan[k]) || ""));
    $("#pf", el).onsubmit = (e) => { e.preventDefault(); const q = structuredClone(P()); Object.assign(q, { goal: $("#p_goal", el).value, goalDate: $("#p_date", el).value, startWeight: num($("#p_start", el).value), goalWeight: num($("#p_gw", el).value), kcal: num($("#p_kcal", el).value), protein: num($("#p_prot", el).value), steps: num($("#p_steps", el).value), share: $("#p_share", el).value, notes: $("#p_notes", el).value, plan: Object.fromEntries(WEEK.map((k) => [k, $("#plan_" + k, el).value])) }); S.profiles[S.slot] = q; save("p/" + S.slot, q); closeSheet(); toast("Opgeslagen"); draw(); };
    $("#outBtn", el).onclick = () => { closeSheet(); sb.auth.signOut(); };
    $("#pwBtn", el).onclick = passwordReset;
    $("#tokBtn", el).onclick = shortcutSetup;
    sb.from("households").select("invite_code").maybeSingle().then(({ data }) => { const f = $("#fam", el); if (!f) return; const other = SLOTS.find((x) => x !== S.slot); f.innerHTML = `Gezinscode: <b class="num">${esc((data && data.invite_code) || "–")}</b><p class="mute" style="margin-top:4px">${esc(nameOf(other))} maakt een eigen account en vult deze code in bij "Wie ben jij?".</p>`; });
  });
}
async function shortcutSetup() {
  const box = $("#tokBox"); if (!box) return; box.innerHTML = '<p class="mute" style="margin-top:8px">Code ophalen…</p>';
  const { data, error } = await sb.rpc("my_ingest_token"); if (error || !data) { box.innerHTML = '<p class="err">Dat lukte niet.</p>'; return; }
  const url = cfg.supabaseUrl + "/functions/v1/health-ingest";
  box.innerHTML = `<p style="margin-top:10px">Je persoonlijke code (houd geheim):</p><code class="tok">${esc(data)}</code>
  <div class="row" style="margin-top:8px"><button class="btn sm" id="cpTok">Kopieer code</button><button class="btn sm ghost" id="cpUrl">Kopieer adres</button></div>
  <ol class="steps"><li>Garmin: zet in de Garmin Connect-app de koppeling met <b>Apple Gezondheid</b> aan. Apple Watch doet dit vanzelf.</li>
  <li>Open <b>Opdrachten</b> → <b>Automatisering</b> → <b>+</b> → <b>Tijdstip</b>: 21:30, dagelijks → <b>Voer direct uit</b>.</li>
  <li>Actie <b>Zoek gezondheidsmonsters</b>: type <i>Stappen</i>, startdatum <i>vandaag</i>. Daarna <b>Bereken statistieken</b> → <i>Som</i>.</li>
  <li>Optioneel: nog een <b>Zoek gezondheidsmonsters</b> voor <i>Gewicht</i>, sorteer op nieuwste, limiet 1.</li>
  <li>Actie <b>Haal inhoud van URL op</b>: plak het adres, methode <b>POST</b>, verzoek <b>JSON</b> met velden <i>token</i> (je code), <i>steps</i> (de som) en eventueel <i>weight</i>.</li>
  <li>Tik één keer op ▶︎ om te testen. Je stappen verschijnen dan bij Vandaag met het label Apple Gezondheid.</li></ol>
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
  <label class="f" for="i_share">Wat mag je partner zien?</label><select id="i_share"><option value="pct">Alleen percentage</option><option value="all">Ook mijn gewicht</option></select>
  <p style="margin-top:18px"><button class="btn block">Starten</button></p></form></div>`;
  $("#inf").onsubmit = (e) => { e.preventDefault(); const sex = $("#i_sex").value, age = num($("#i_age").value), h = num($("#i_h").value), w = num($("#i_w").value), goal = $("#i_goal").value; const t = calcTargets(sex, age, h, w, goal);
    const prof = { name: $("#i_name").value.trim(), sex, age, height: h, goal, startWeight: w, goalWeight: num($("#i_gw").value), startDate: today(), goalDate: $("#i_date").value, kcal: t.kcal, protein: t.protein, steps: t.steps, share: $("#i_share").value, notes: "Elke ochtend wegen, nuchter.\nEiwit bij elke maaltijd.\nWat niet in huis is, eet je niet.", plan: { ma: "", di: "", wo: "", do: "", vr: "", za: "", zo: "" } };
    S.profiles[S.slot] = prof; save("p/" + S.slot, prof); const wr = { date: today(), kg: w, at: Date.now() }; S.w = [wr]; save(`p/${S.slot}/w/${today()}`, wr); draw(); };
}

/* ---------------- start ---------------- */
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
boot();
})();
