// Buikbende — 3D athlete renderer (Three.js). Poses come from the 2D keypoints in app.js
// (x along the floor, y downwards, floor at y=101) and are lifted into 3D with a shoulder/hip width.
import * as THREE from "./vendor/three.module.min.js";

const COL = { skin: 0xd8b49a, top: 0xff4d2e, shorts: 0x123c37, shoe: 0xd7f36b, sole: 0xf4f6f5, hair: 0x2a1f1a };
const W = { sh: 9.5, hip: 6.5, arm: 10.5, leg: 6.5 }; // half widths in depth

const v3 = (x, y, z) => new THREE.Vector3(x, y, z);
function to3D(P, stack) {
  const X = (q) => q[0] - 100, Y = (q) => 101 - q[1];
  const at = (q, w) => (stack ? v3(X(q), Math.max(2, Y(q) + (w < 0 ? -w * 0.9 : -w * 0.25)), w * 0.25) : v3(X(q), Y(q), w));
  const p = {};
  p.head = v3(X(P.h), Y(P.h), 0);
  p.shL = at(P.s, W.sh); p.shR = at(P.s, -W.sh);
  p.hipL = at(P.p, W.hip); p.hipR = at(P.p, -W.hip);
  p.elL = at(P.en, W.arm); p.wrL = at(P.wn, W.arm);
  p.elR = stack ? v3(X(P.ef), Y(P.ef), 0) : at(P.ef, -W.arm); p.wrR = stack ? v3(X(P.wf), Y(P.wf), 0) : at(P.wf, -W.arm);
  p.knL = at(P.kn, W.leg); p.anL = at(P.an, W.leg);
  p.knR = at(P.kf, -W.leg); p.anR = at(P.af, -W.leg);
  p.chest = p.shL.clone().add(p.shR).multiplyScalar(0.5);
  p.pelvis = p.hipL.clone().add(p.hipR).multiplyScalar(0.5);
  return p;
}
function lerpPose(A, B, t) { const o = {}; for (const k in A) o[k] = A[k].clone().lerp(B[k], t); return o; }

const UP = v3(0, 1, 0);
class Limb { // tapered capsule between two points
  constructor(group, ra, rb, mat) {
    this.cyl = new THREE.Mesh(new THREE.CylinderGeometry(rb, ra, 1, 28, 1, true), mat);
    this.ca = new THREE.Mesh(new THREE.SphereGeometry(ra, 28, 18), mat);
    this.cb = new THREE.Mesh(new THREE.SphereGeometry(rb, 28, 18), mat);
    for (const m of [this.cyl, this.ca, this.cb]) { m.castShadow = true; m.receiveShadow = true; group.add(m); }
  }
  set(a, b) {
    const d = b.clone().sub(a), L = Math.max(d.length(), 0.001);
    this.cyl.position.copy(a).addScaledVector(d, 0.5); this.cyl.scale.set(1, L, 1);
    this.cyl.quaternion.setFromUnitVectors(UP, d.normalize());
    this.ca.position.copy(a); this.cb.position.copy(b);
  }
}

class Athlete {
  constructor() {
    this.group = new THREE.Group();
    const std = (c, r = 0.55, m = 0) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m });
    const skin = std(COL.skin, 0.62), top = std(COL.top, 0.5), shorts = std(COL.shorts, 0.7), shoe = std(COL.shoe, 0.45), hair = std(COL.hair, 0.8);
    const g = this.group;
    this.torso = new Limb(g, 10.4, 11.6, top);            // pelvis -> chest
    this.shoulders = new Limb(g, 5.6, 5.6, top);          // across
    this.hips = new Limb(g, 7.4, 7.4, shorts);
    this.neck = new Limb(g, 3.8, 3.6, skin);
    this.head = new THREE.Mesh(new THREE.SphereGeometry(8.4, 32, 24), skin); this.head.castShadow = true; g.add(this.head);
    this.hair = new THREE.Mesh(new THREE.SphereGeometry(8.7, 32, 24, 0, Math.PI * 2, 0, Math.PI * 0.42), hair); this.hair.castShadow = true; g.add(this.hair);
    const arm = () => ({ up: new Limb(g, 5, 3.9, skin), lo: new Limb(g, 3.8, 3, skin), hand: new THREE.Mesh(new THREE.SphereGeometry(3.4, 20, 14), skin) });
    this.aL = arm(); this.aR = arm();
    for (const a of [this.aL, this.aR]) { a.hand.castShadow = true; g.add(a.hand); }
    const leg = () => ({ th: new Limb(g, 7.2, 5.4, shorts), sh: new Limb(g, 5, 3.6, skin), foot: new Limb(g, 3.6, 3.1, shoe) });
    this.lL = leg(); this.lR = leg();
    // thighs: shorts top half, skin bottom half
    this.lL.thSkin = new Limb(g, 6.2, 5.2, skin); this.lR.thSkin = new Limb(g, 6.2, 5.2, skin);
  }
  pose(p, toesUp) {
    const mid = (a, b, t) => a.clone().lerp(b, t);
    this.torso.set(mid(p.pelvis, p.chest, 0.08), mid(p.pelvis, p.chest, 0.92));
    this.shoulders.set(p.shL, p.shR); this.hips.set(p.hipL, p.hipR);
    const neckTop = mid(p.chest, p.head, 0.6); this.neck.set(p.chest, neckTop);
    this.head.position.copy(p.head);
    const dirH = p.head.clone().sub(p.chest).normalize(); this.hair.position.copy(p.head); this.hair.quaternion.setFromUnitVectors(UP, dirH);
    for (const [a, sh, el, wr] of [[this.aL, p.shL, p.elL, p.wrL], [this.aR, p.shR, p.elR, p.wrR]]) { a.up.set(sh, el); a.lo.set(el, wr); a.hand.position.copy(wr); }
    for (const [l, hip, kn, an] of [[this.lL, p.hipL, p.knL, p.anL], [this.lR, p.hipR, p.knR, p.anR]]) {
      const half = mid(hip, kn, 0.5); l.th.set(hip, half); l.thSkin.set(half, kn); l.sh.set(kn, an);
      const shin = an.clone().sub(kn); const f = v3(-shin.y, shin.x, 0).normalize();
      if (Math.abs(f.y) < 0.3) { if (f.x < 0) f.negate(); } else if (toesUp ? f.y < 0 : f.y > 0) f.negate();
      l.foot.set(an, an.clone().addScaledVector(f, 7.5));
    }
  }
}

function makeScene(dark) {
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, dark ? 0x1b2b29 : 0xc8d4d0, dark ? 1.1 : 1.35));
  const key = new THREE.DirectionalLight(0xffffff, 2.4); key.position.set(-60, 160, 120); key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024); key.shadow.camera.left = -140; key.shadow.camera.right = 140; key.shadow.camera.top = 140; key.shadow.camera.bottom = -140; key.shadow.radius = 6; key.shadow.bias = -0.0008;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xff8a6a, dark ? 1.6 : 0.8); rim.position.set(120, 60, -140); scene.add(rim);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(700, 700), new THREE.ShadowMaterial({ opacity: dark ? 0.45 : 0.18 }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
  const mat = new THREE.Mesh(new THREE.BoxGeometry(186, 1.2, 50), new THREE.MeshStandardMaterial({ color: dark ? 0x1d3a36 : 0xdfe7e4, roughness: 0.9 }));
  mat.position.y = 0.6; mat.receiveShadow = true; scene.add(mat);
  return { scene, mat };
}
function addProp(scene, kind) {
  if (kind !== "bench") return null;
  const m = new THREE.Mesh(new THREE.BoxGeometry(48, 33, 44), new THREE.MeshStandardMaterial({ color: 0x5f7470, roughness: 0.7 }));
  m.position.set(-64, 17.5, 0); m.castShadow = true; m.receiveShadow = true; scene.add(m);
  const top = new THREE.Mesh(new THREE.BoxGeometry(50, 4, 46), new THREE.MeshStandardMaterial({ color: 0x2b3836, roughness: 0.6 })); top.position.set(-64, 34, 0); top.castShadow = true; scene.add(top);
  return m;
}
function fitCamera(cam, P3, w, h, yaw) {
  const box = new THREE.Box3(); for (const k in P3) box.expandByPoint(P3[k]); box.expandByScalar(10);
  const c = box.getCenter(v3()), size = box.getSize(v3());
  const dist = Math.max(size.x * 1.05 / (2 * Math.tan((cam.fov * Math.PI) / 360) * (w / h)), size.y * 1.15 / (2 * Math.tan((cam.fov * Math.PI) / 360))) + 18;
  cam.position.set(c.x + Math.sin(yaw) * dist, c.y + dist * 0.38, c.z + Math.cos(yaw) * dist);
  cam.lookAt(c.x, c.y * 0.8, c.z);
}

const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const cache = {};
let snapR = null;
export function snapshot(EX, k, w = 480, h = 300, dark = true) {
  const key = k + w + "x" + h + dark; if (cache[key]) return cache[key];
  if (!snapR) { snapR = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); snapR.shadowMap.enabled = true; snapR.shadowMap.type = THREE.PCFSoftShadowMap; snapR.toneMapping = THREE.ACESFilmicToneMapping; snapR.outputColorSpace = THREE.SRGBColorSpace; snapR.setPixelRatio(Math.min(2, devicePixelRatio || 1)); }
  snapR.setSize(w, h, false);
  const e = EX[k]; const { scene } = makeScene(dark); addProp(scene, e.prop); const a = new Athlete(); scene.add(a.group);
  const p3 = to3D(e.A, e.stack); a.pose(p3, e.toesUp);
  const cam = new THREE.PerspectiveCamera(30, w / h, 1, 2000); fitCamera(cam, p3, w, h, 0.5);
  snapR.render(scene, cam);
  return (cache[key] = snapR.domElement.toDataURL("image/png"));
}

export function mount(el, EX, k, opts = {}) {
  const dark = opts.dark !== false;
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true }); r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap; r.toneMapping = THREE.ACESFilmicToneMapping; r.outputColorSpace = THREE.SRGBColorSpace; r.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  el.innerHTML = ""; el.appendChild(r.domElement); r.domElement.style.width = "100%"; r.domElement.style.height = "100%"; r.domElement.style.display = "block";
  let cur = null, scene, cam, a, A3, B3, raf = 0, alive = true, t0 = performance.now();
  function setExercise(key) {
    cur = key; const e = EX[key]; ({ scene } = makeScene(dark)); addProp(scene, e.prop); a = new Athlete(); scene.add(a.group);
    A3 = to3D(e.A, e.stack); B3 = e.B ? to3D(e.B, e.stack) : null; cam = new THREE.PerspectiveCamera(30, 1, 1, 2000); t0 = performance.now(); size();
  }
  function size() { const w = el.clientWidth || 300, h = el.clientHeight || 200; r.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); }
  const ro = new ResizeObserver(size); ro.observe(el);
  function frame(now) {
    if (!alive) return; raf = requestAnimationFrame(frame);
    const e = EX[cur]; const per = 3000, ph = ((now - t0) % per) / per;
    const seg = ph < 0.38 ? ph / 0.38 : ph < 0.5 ? 1 : ph < 0.88 ? 1 - (ph - 0.5) / 0.38 : 0; const t = reduce || !B3 ? 0 : seg * seg * (3 - 2 * seg);
    const P = B3 ? lerpPose(A3, B3, t) : A3; a.pose(P, e.toesUp);
    const w = el.clientWidth || 300, h = el.clientHeight || 200; fitCamera(cam, A3, w, h, 0.55 + (reduce ? 0 : Math.sin(now / 4200) * 0.22));
    r.render(scene, cam);
  }
  setExercise(k); raf = requestAnimationFrame(frame);
  return { set: setExercise, stop() { alive = false; cancelAnimationFrame(raf); ro.disconnect(); r.dispose(); r.forceContextLoss && r.forceContextLoss(); el.innerHTML = ""; } };
}
