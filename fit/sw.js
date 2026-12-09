// Network first (with a short timeout) for app files; cache as fallback so the app opens offline or on a weak signal.
const CACHE = "buikbende-v30";
const SHELL = ["./", "index.html", "styles.css?v=30", "app.js?v=30", "config.js?v=30", "vendor/supabase.min.js?v=30", "fig3d.js", "vendor/three.module.min.js", "manifest.webmanifest", "icons/icon-192.png", "icons/logo.svg"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  const net = fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; });
  const fallback = () => caches.match(e.request).then((r) => r || (e.request.mode === "navigate" ? caches.match("index.html") : undefined));
  e.respondWith(new Promise((resolve) => {
    let done = false; const finish = (r) => { if (!done && r) { done = true; resolve(r); } };
    const t = setTimeout(() => fallback().then(finish), 4000); // weak signal: use the cached copy
    net.then((r) => { clearTimeout(t); finish(r); }).catch(() => { clearTimeout(t); fallback().then((r) => { if (r) finish(r); else if (!done) { done = true; resolve(Response.error()); } }); });
    net.catch(() => {});
  }));
});
// Reminders (web push)
self.addEventListener("push", (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (er) { d = { title: "Buikbende", body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "Buikbende", { body: d.body || "", icon: "icons/icon-192.png", badge: "icons/icon-192.png", data: { tab: d.tab || "vandaag" } }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close(); const url = "./?tab=" + encodeURIComponent((e.notification.data && e.notification.data.tab) || "vandaag");
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => { for (const c of cs) { if ("focus" in c) { c.postMessage({ tab: e.notification.data && e.notification.data.tab }); return c.focus(); } } return self.clients.openWindow(url); }));
});
