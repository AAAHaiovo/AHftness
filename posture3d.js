/* ============================================================
   AI 体态报告 · 3D 解剖模型（肌肉 + 骨骼，Three.js）
   数据来源：
   - BodyParts3D © The Database Center for Life Science, CC BY-SA 2.1 Japan
   - Z-Anatomy by Gauthier Kervyn, CC BY-SA 4.0
   - 网格整理自开源项目 BodyExplorer（MIT 代码）
   画布透明，不画外框；只渲染人体 + 脚下严重度渐变圆盘。
   ============================================================ */
import * as THREE from './3d/three.module.js';
import { GLTFLoader } from './3d/GLTFLoader.js';
import { OrbitControls } from './3d/OrbitControls.js';
import { DRACOLoader } from './3d/DRACOLoader.js';

const STATE_COLORS = {
  tight: 0xFF3B30,
  weak: 0x2F8BFF,
  inhib: 0xB44CFF,
  attention: 0xFFB000
};

const HIDE_MUSCLES = /orbicularis|zygomaticus|masseter|temporalis|frontalis|occipitalis|nasalis|buccinator|mentalis|risorius|depressor|corrugator|procerus|tongue|genioglossus|mylohyoid|geniohyoid|stylohyoid|digastric|arytenoid|crico|thyro|vocal|levator veli|tensor veli|palpebrae|pharyn|soft palate|of left hand|of right hand|of left foot|of right foot|lumbrical|interosse|thenar|hypothenar|palmaris brevis|dorsal interos|plantar/i;

const S = {
  mounted: false,
  active: false,
  renderer: null,
  scene: null,
  camera: null,
  controls: null,
  raf: 0,
  container: null,
  muscleMeshes: [],
  mats: {},
  baseMats: {},
  report: null,
  loadPromise: null,
  loadProgress: 0,
  onProgress: null,
  ground: null,
  tween: null,
  ready: false
};

function normalizeName(n) {
  return String(n || '').toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
}

function makeMat(state) {
  if (S.mats[state]) return S.mats[state];
  if (state === 'tendon') {
    S.mats.tendon = new THREE.MeshStandardMaterial({ color: 0xE7D8C4, roughness: 0.55, metalness: 0.02 });
  } else if (state === 'healthy') {
    S.mats.healthy = new THREE.MeshStandardMaterial({ color: 0xB85A4C, roughness: 0.56, metalness: 0.03 });
  } else {
    const c = STATE_COLORS[state] || 0xB85A4C;
    S.mats[state] = new THREE.MeshStandardMaterial({
      color: c, roughness: 0.44, metalness: 0.03, emissive: c, emissiveIntensity: 0.36
    });
  }
  return S.mats[state];
}

/* 根据报告里的肌肉关键词决定一块肌肉的状态（优先级：需关注 > 紧张 > 薄弱 > 抑制） */
function stateFor(name, tendon, highlights) {
  if (tendon) return 'tendon';
  const n = normalizeName(name);
  if (highlights) {
    const order = ['attention', 'tight', 'weak', 'inhib'];
    for (const st of order) {
      const kw = highlights[st];
      if (!kw) continue;
      for (let i = 0; i < kw.length; i++) {
        if (kw[i] && n.includes(String(kw[i]).toLowerCase())) return st;
      }
    }
  }
  return 'healthy';
}

function scoreColor(t) {
  // t: 0 = 健康(绿) → 1 = 严重(红)
  t = Math.max(0, Math.min(1, Number(t) || 0));
  const stops = [
    [0.00, [52, 199, 89]],
    [0.30, [163, 214, 62]],
    [0.52, [255, 204, 0]],
    [0.72, [255, 149, 10]],
    [0.88, [255, 92, 48]],
    [1.00, [255, 59, 48]]
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (t <= b[0]) {
      const k = (t - a[0]) / (b[0] - a[0] || 1);
      return a[1].map((v, j) => Math.round(v + (b[1][j] - v) * k));
    }
  }
  return stops[stops.length - 1][1];
}

function makeGroundTexture(severity) {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const ctx = c.getContext('2d');
  const rgb = scoreColor(severity);
  const col = (a) => 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + a + ')';
  const g = ctx.createRadialGradient(256, 256, 6, 256, 256, 250);
  g.addColorStop(0, col(0.92));
  g.addColorStop(0.28, col(0.68));
  g.addColorStop(0.50, col(0.38));
  g.addColorStop(0.68, col(0.12));
  g.addColorStop(0.80, col(0));
  g.addColorStop(1, col(0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 512);
  // 细同心圆环
  ctx.strokeStyle = col(0.28);
  ctx.lineWidth = 2;
  [0.42, 0.58, 0.74].forEach((r, i) => {
    ctx.beginPath();
    ctx.arc(256, 256, 250 * r, 0, Math.PI * 2);
    ctx.globalAlpha = 0.6 - i * 0.15;
    ctx.stroke();
  });
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function updateGround(severity) {
  if (!S.ground) {
    const geo = new THREE.CircleGeometry(1.18, 72);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: 0.98 });
    S.ground = new THREE.Mesh(geo, mat);
    S.ground.position.set(0, 0.012, 0);
    S.ground.renderOrder = 0;
    S.scene.add(S.ground);
  }
  if (S.ground.material.map) S.ground.material.map.dispose();
  S.ground.material.map = makeGroundTexture(severity);
  S.ground.material.needsUpdate = true;
}

function applyHighlights(report) {
  S.report = report || null;
  const hl = report && report.highlights ? report.highlights : null;
  S.muscleMeshes.forEach((o) => {
    if (!o.visible && o.userData.forceHide) return;
    const st = stateFor(o.name, o.userData.tendon, hl);
    o.material = makeMat(st);
    o.userData.state = st;
  });
  updateGround(report && report.severity != null ? report.severity : 0.3);
}

function initThree(container) {
  if (S.mounted) return;
  S.container = container;
  container.innerHTML = '';
  const W = container.clientWidth || 358;
  const H = container.clientHeight || 360;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(W, H);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.domElement.style.cssText = 'width:100%;height:100%;display:block;touch-action:none';
  /* iOS 在内存吃紧时可能回收 WebGL 画布：交给调用方显示「正在恢复」，恢复后再刷新高亮 */
  renderer.domElement.addEventListener('webglcontextlost', function (e) {
    e.preventDefault();
    if (S.onContextLost) S.onContextLost();
  });
  renderer.domElement.addEventListener('webglcontextrestored', function () {
    if (S.onContextRestored) S.onContextRestored();
  });
  container.appendChild(renderer.domElement);
  S.renderer = renderer;

  const scene = new THREE.Scene();
  S.scene = scene;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x6a4038, 2.0));
  scene.add(new THREE.AmbientLight(0xffffff, 0.55));
  const key = new THREE.DirectionalLight(0xfff5ea, 2.0); key.position.set(2.5, 4, 5); scene.add(key);
  const fill = new THREE.DirectionalLight(0xffe2d2, 1.2); fill.position.set(-4, 2, 3); scene.add(fill);
  const backK = new THREE.DirectionalLight(0xdfeaff, 1.9); backK.position.set(1.5, 3.5, -5); scene.add(backK);
  const backF = new THREE.DirectionalLight(0xbfd4ff, 1.0); backF.position.set(-3, 2, -4); scene.add(backF);
  const rim = new THREE.DirectionalLight(0x66ccff, 0.8); rim.position.set(4, 2, -2); scene.add(rim);

  const camera = new THREE.PerspectiveCamera(26, W / H, 0.1, 100);
  camera.position.set(0.6, 1.5, 7.5);
  S.camera = camera;

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 1.32, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 3.2;
  controls.maxDistance = 12;
  controls.minPolarAngle = 0.35;
  controls.maxPolarAngle = Math.PI - 0.35;
  controls.rotateSpeed = 0.85;
  controls.zoomSpeed = 0.8;
  controls.update();
  controls.enableZoom = true;
  S.controls = controls;

  /* 双指缩放模型时别让整页跟着缩放：画布上的多指触摸 / Safari 手势事件就地拦掉（OrbitControls 仍收到 pointer 事件） */
  const stopPinch = (e) => { if (e.touches && e.touches.length > 1 && e.cancelable) e.preventDefault(); };
  container.addEventListener('touchstart', stopPinch, { passive: false });
  container.addEventListener('touchmove', stopPinch, { passive: false });
  container.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
  container.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false });

  if (window.ResizeObserver) {
    S.ro = new ResizeObserver(() => {
      if (!S.renderer || !S.container) return;
      const w = S.container.clientWidth || 358, h = S.container.clientHeight || 360;
      S.renderer.setSize(w, h);
      S.camera.aspect = w / h;
      S.camera.updateProjectionMatrix();
    });
    S.ro.observe(container);
  }
  S.mounted = true;
}

function animate() {
  if (!S.active) { S.raf = 0; return; }
  S.raf = requestAnimationFrame(animate);
  if (S.tween) {
    const t = S.tween;
    const k = Math.min(1, (performance.now() - t.t0) / t.dur);
    const e = 1 - Math.pow(1 - k, 3);
    S.camera.position.lerpVectors(t.from, t.to, e);
    if (k >= 1) S.tween = null;
  }
  if (S.controls) S.controls.update();
  S.renderer.render(S.scene, S.camera);
}

/* ---------- 模型文件：流式下载（带进度）+ 本机缓存（IndexedDB） ----------
   v111：模型已减面（anatomy 约 1.5MB / skeleton 约 0.25MB，原 25MB + 9.8MB），首次下载很快；
   下载后存进同一个 IndexedDB（fitness-app / kv），以后打开直接从本机取，离线也能看。 */
const GLB_CACHE = { anatomy: 'glb:anatomy:4', skeleton: 'glb:skeleton:4' };
function idbOpen() {
  return new Promise((res) => {
    try {
      const r = indexedDB.open('fitness-app', 1);
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('kv')) r.result.createObjectStore('kv'); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch (e) { res(null); }
  });
}
function cacheGet(key) {
  return idbOpen().then((db) => {
    if (!db) return null;
    return new Promise((res) => {
      try {
        const g = db.transaction('kv', 'readonly').objectStore('kv').get(key);
        g.onsuccess = () => { const v = g.result; res(v && v.byteLength ? v : null); };
        g.onerror = () => res(null);
      } catch (e) { res(null); }
    });
  }).catch(() => null);
}
function cachePut(key, buf) {
  idbOpen().then((db) => {
    if (!db) return;
    try { db.transaction('kv', 'readwrite').objectStore('kv').put(buf, key); } catch (e) {}
  }).catch(() => {});
}
function fetchBuffer(url, onProg) {
  return fetch(url, { cache: 'force-cache' }).then((res) => {
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const total = parseInt(res.headers.get('content-length') || '0', 10) || 0;
    if (!res.body || !res.body.getReader) {
      return res.arrayBuffer().then((b) => { if (onProg) onProg(1); return b; });
    }
    const reader = res.body.getReader();
    const chunks = [];
    let loaded = 0;
    function pump() {
      return reader.read().then((r) => {
        if (r.done) {
          const out = new Uint8Array(loaded);
          let off = 0;
          for (let i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].length; }
          return out.buffer;
        }
        chunks.push(r.value); loaded += r.value.length;
        if (onProg) onProg(total ? Math.min(1, loaded / total) : 0);
        return pump();
      });
    }
    return pump();
  });
}

function loadModels() {
  if (S.loadPromise) return S.loadPromise;
  S.loadPromise = new Promise((resolve, reject) => {
    const loader = new GLTFLoader();
    /* Draco 压缩的 GLB（解码器放在 ./3d/draco/，不走外网 CDN） */
    if (!S.draco) {
      S.draco = new DRACOLoader();
      S.draco.setDecoderPath('./3d/draco/');
    }
    loader.setDRACOLoader(S.draco);
    const added = [];
    let stallT = null, failed = false;
    const clearStall = () => { if (stallT) { clearTimeout(stallT); stallT = null; } };
    const fail = (err) => {
      if (failed) return;
      failed = true;
      clearStall();
      /* 回滚已经放进场景的半成品（例如肌肉到了、骨架失败），重试时才不会重复叠加 */
      added.forEach((o) => { if (o.parent) o.parent.remove(o); });
      S.muscleMeshes = [];
      S.ground = null;
      S.ready = false;
      S.loadPromise = null;      /* 允许「重新加载」再次调用 loadModels() */
      reject(err || new Error("load failed"));
    };
    const touch = () => {
      clearStall();
      /* 30 秒没有任何进度 = 网络卡死，别让加载转圈永远转下去 */
      stallT = setTimeout(() => fail(new Error("timeout")), 30000);
    };
    const report = (p) => { if (failed) return; touch(); if (S.onProgress) S.onProgress(p); };
    const loadOne = (url, weight, cacheKey) => new Promise((res, rej) => {
      touch();
      const base = weight === 1 ? 0 : 0.62;
      const span = weight === 1 ? 0.62 : 0.38;
      const onProg = (k) => { if (!failed) report(Math.min(1, base + span * k)); };
      cacheGet(cacheKey).then((cached) => {
        if (failed) { rej(new Error("aborted")); return null; }
        if (cached) { onProg(1); return cached; }
        return fetchBuffer(url, onProg).then((buf) => { if (buf && buf.byteLength) cachePut(cacheKey, buf); return buf; });
      }).then((buf) => {
        if (failed) { rej(new Error("aborted")); return; }
        if (!buf || !buf.byteLength) { rej(new Error("empty")); return; }
        loader.parse(buf, '', (g) => { if (failed) rej(new Error("aborted")); else res(g); }, (e) => rej(e || new Error("parse failed")));
      }).catch((e) => rej(e));
    });
    touch();
    report(0);
    loadOne('./3d/anatomy.glb', 1, GLB_CACHE.anatomy).then((gltf) => {
      if (failed) return;
      const root = gltf.scene;
      root.rotation.x = -Math.PI / 2;
      root.updateMatrixWorld(true);
      let box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const s = 2.6 / size.y;
      root.scale.setScalar(s);
      root.updateMatrixWorld(true);
      box = new THREE.Box3().setFromObject(root);
      const c = box.getCenter(new THREE.Vector3());
      root.position.x -= c.x; root.position.z -= c.z; root.position.y -= box.min.y;
      root.updateMatrixWorld(true);
      const meshes = [];
      root.traverse((o) => { if (o.isMesh) meshes.push(o); });
      meshes.forEach((o) => {
        const n = normalizeName(o.name);
        const tendon = (o.material && o.material.name === 'tendon') || /tendon|retinaculum|aponeuro|fascia|ligament/i.test(n);
        o.userData.tendon = tendon;
        const hide = HIDE_MUSCLES.test(n) && !tendon;
        if (hide) { o.visible = false; o.userData.forceHide = true; }
        o.material = makeMat(tendon ? 'tendon' : 'healthy');
        o.userData.state = tendon ? 'tendon' : 'healthy';
      });
      S.muscleMeshes = meshes;
      S.scene.add(root);
      added.push(root);
      report(0.62);
      return loadOne('./3d/skeleton.glb', 2, GLB_CACHE.skeleton).then((skG) => {
        if (failed) return;
        const sk = skG.scene;
        sk.rotation.x = -Math.PI / 2;
        sk.scale.setScalar(s);
        sk.position.copy(root.position);
        sk.updateMatrixWorld(true);
        const boneMat = new THREE.MeshStandardMaterial({
          color: 0xEAD9B7, roughness: 0.6, metalness: 0.02, emissive: 0x4a3a22, emissiveIntensity: 0.16
        });
        sk.traverse((o) => { if (o.isMesh) { o.material = boneMat; o.renderOrder = 1; } });
        S.scene.add(sk);
        added.push(sk);
        report(1);
        clearStall();
        S.ready = true;
        if (S.report) applyHighlights(S.report);
        else updateGround(0.3);
        resolve(true);
      });
    }).catch((e) => fail(e));
  });
  return S.loadPromise;
}

const VIEWS = {
  front: new THREE.Vector3(0.6, 1.5, 7.5),
  back: new THREE.Vector3(-0.6, 1.5, -7.5),
  left: new THREE.Vector3(-7.5, 1.5, 0.4),
  right: new THREE.Vector3(7.5, 1.5, 0.4)
};

function setView(name) {
  if (!S.camera || !S.controls) return;
  if (name === 'reset') name = 'front';
  const to = VIEWS[name] || VIEWS.front;
  S.tween = { from: S.camera.position.clone(), to: to.clone(), t0: performance.now(), dur: 460 };
  S.controls.target.set(0, 1.32, 0);
  S.controls.update();
}

const API = {
  mount(container, opts) {
    opts = opts || {};
    S.onProgress = opts.onProgress || null;
    S.onContextLost = opts.onContextLost || null;
    S.onContextRestored = opts.onContextRestored || null;
    if (S.mounted && S.container !== container) {
      /* 报告页重新打开：容器已重建，把已有画布重新挂到新容器上，不重复加载模型 */
      S.container = container;
      container.innerHTML = '';
      if (S.renderer) {
        container.appendChild(S.renderer.domElement);
        const w = container.clientWidth || 358, h = container.clientHeight || 360;
        S.renderer.setSize(w, h);
        S.camera.aspect = w / h;
        S.camera.updateProjectionMatrix();
        if (S.ro) { S.ro.disconnect(); S.ro.observe(container); }
      }
      if (S.camera && S.controls) {
        S.tween = null;
        S.camera.position.copy(VIEWS.front);
        S.controls.target.set(0, 1.32, 0);
        S.controls.update();
      }
      S.active = true;
      if (!S.raf) S.raf = requestAnimationFrame(animate);
      if (S.ready && S.report) applyHighlights(S.report);
      return loadModels();
    }
    initThree(container);
    S.active = true;
    if (!S.raf) S.raf = requestAnimationFrame(animate);
    return loadModels();
  },
  setActive(on) {
    S.active = !!on;
    if (S.active && !S.raf) S.raf = requestAnimationFrame(animate);
  },
  setReport(report) {
    S.report = report || null;
    if (S.ready) applyHighlights(report);
  },
  setView,
  onProgress(fn) { S.onProgress = fn; },
  isReady() { return S.ready; }
};
window.AHPosture3D = API;
