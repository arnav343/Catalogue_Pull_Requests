// Particle scene for the homepage tour. One particle per product (capped); as the page scrolls,
// the particles morph between six formations that mirror the story sections:
// 0 cloud · 1 catalogue grid · 2 channel clusters · 3 three-way merge · 4 bisect · 5 ring.
// Imported dynamically by pitch.tsx, so three.js is only loaded on this page, in the browser.
import * as THREE from "three";

export interface SceneLabel { el: HTMLElement; formation: number; anchor: string }

interface Options {
  host: HTMLElement;
  labels: SceneLabel[];
  /** Scroll position in sections (0 = intro, 1 = first section, ...). */
  progress: () => number;
  particles: number;
  channels: number;
  rejectChannel: number;
  reducedMotion: boolean;
}

type V3 = [number, number, number];
interface Formation {
  pos(i: number, t: number, out: V3): void;
  col(i: number, t: number, out: V3): void;
  size(i: number): number;
}

const COLOR = {
  dim: [0.4, 0.48, 0.72], blue: [0.35, 0.65, 1.0], violet: [0.62, 0.45, 1.0], orange: [0.99, 0.55, 0.45],
  red: [1.0, 0.3, 0.38], green: [0.3, 0.8, 0.48], gray: [0.6, 0.65, 0.75], white: [0.86, 0.9, 1.0],
} satisfies Record<string, V3>;
const LAST = 5;

function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, v: number) => { const x = clamp01((v - a) / (b - a)); return x * x * (3 - 2 * x); };
const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const set = (out: V3, x: number, y: number, z: number) => { out[0] = x; out[1] = y; out[2] = z; };
const mix = (out: V3, a: V3, b: V3, k: number) => set(out, a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k);
const scaled = (out: V3, c: V3, k: number) => set(out, c[0] * k, c[1] * k, c[2] * k);
function bezier(out: V3, p0: V3, p1: V3, p2: V3, u: number) {
  const a = (1 - u) * (1 - u), b = 2 * (1 - u) * u, c = u * u;
  set(out, a * p0[0] + b * p1[0] + c * p2[0], a * p0[1] + b * p1[1] + c * p2[1], 0);
}

const VERTEX = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  uniform float uScale;
  varying vec3 vColor;
  void main() {
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uScale / -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;
const FRAGMENT = /* glsl */ `
  uniform float uDim;
  varying vec3 vColor;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = pow(smoothstep(0.5, 0.0, d), 1.6) * uDim;
    gl_FragColor = vec4(vColor * a, a);
  }`;

export function createScene(o: Options): { dispose: () => void } | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: "high-performance" });
  } catch {
    return null; // no WebGL: the page keeps its static fallback
  }
  const N = o.particles, K = o.channels;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  o.host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 0, 16);
  const group = new THREE.Group();
  scene.add(group);

  // per-particle random values, fixed so every visit looks the same
  const rand = mulberry32(42);
  const r1 = new Float32Array(N), r2 = new Float32Array(N), r3 = new Float32Array(N), r4 = new Float32Array(N);
  const dir = new Float32Array(N * 3), lift = new Float32Array(N * 3), delay = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    r1[i] = rand(); r2[i] = rand(); r3[i] = rand(); r4[i] = rand();
    const th = rand() * Math.PI * 2, ph = Math.acos(2 * rand() - 1);
    dir.set([Math.sin(ph) * Math.cos(th), Math.sin(ph) * Math.sin(th), Math.cos(ph)], i * 3);
    lift.set([(rand() - 0.5) * 2.4, (rand() - 0.5) * 2.4, rand() * 2.4], i * 3);
    delay[i] = rand() * 0.35;
  }

  // the products one change touches (formation 1) and the listings a channel rejects (formation 2)
  const changed = new Uint8Array(N);
  const order = Array.from({ length: N }, (_, i) => i).sort((a, b) => r3[a] - r3[b]);
  order.slice(0, Math.min(40, Math.round(N * 0.08))).forEach((i) => (changed[i] = 1));
  const rejected = new Uint8Array(N);
  const inReject = order.filter((i) => i % K === o.rejectChannel);
  inReject.slice(0, Math.min(18, Math.round(inReject.length * 0.2))).forEach((i) => (rejected[i] = 1));

  // formation geometry
  const cols = Math.ceil(Math.sqrt(N * 1.5)), rows = Math.ceil(N / cols), cell = 11 / cols;
  const tilt = -0.6, tc = Math.cos(tilt), ts = Math.sin(tilt);
  const clusterX = (k: number) => (k - (K - 1) / 2) * Math.min(2.5, 10 / Math.max(1, K - 1));
  const clusterY = (k: number) => (k % 2 ? -0.7 : 0.7);
  const lanes: Record<string, [V3, V3, V3]> = {
    supplier: [[-6, 3.2, 0], [-2, 3.0, 0], [0, 0, 0]],
    base: [[-6, 0, 0], [-3, 0, 0], [0, 0, 0]],
    ours: [[-6, -3.2, 0], [-2, -3.0, 0], [0, 0, 0]],
    merged: [[0, 0, 0], [3, 0, 0], [6.2, 0, 0]],
  };
  const laneOf = ["supplier", "base", "ours", "merged"] as const;
  const CAUSE = 1.6;
  const salesY = (x: number) => 1.0 + 0.35 * Math.sin(x * 2.3) + 0.18 * Math.sin(x * 5.1) - 2.2 * smooth(CAUSE, CAUSE + 0.6, x);
  const isLine = (i: number) => r4[i] < 0.82;
  /** Bisect: the search window halves toward the cause every 0.9 s, then holds. */
  function bisectWindow(t: number): [number, number, number] {
    const step = Math.min(4, Math.floor((t % 6) / 0.9));
    let lo = -6, hi = 6;
    for (let s = 0; s < step; s++) { const mid = (lo + hi) / 2; if (CAUSE < mid) hi = mid; else lo = mid; }
    return [lo, hi, step];
  }

  const F: Formation[] = [
    { // 0 · cloud
      pos(i, t, out) {
        const r = 4.6 * (0.55 + 0.45 * Math.cbrt(r1[i])) * (1 + 0.03 * Math.sin(t * 0.8 + i));
        const a = t * 0.1, ca = Math.cos(a), sa = Math.sin(a);
        const x = dir[i * 3] * r, y = dir[i * 3 + 1] * r, z = dir[i * 3 + 2] * r;
        set(out, x * ca + z * sa, y, -x * sa + z * ca);
      },
      col(i, _t, out) { mix(out, COLOR.blue, COLOR.violet, r2[i]); scaled(out, out, 0.65 + 0.35 * r3[i]); },
      size: () => 1,
    },
    { // 1 · catalogue grid, the products a change touches pop out in orange
      pos(i, t, out) {
        const c = i % cols, r = Math.floor(i / cols);
        const x = (c - (cols - 1) / 2) * cell, y = ((rows - 1) / 2 - r) * cell;
        const z = changed[i] ? 0.7 + 0.15 * Math.sin(t * 2.5 + i) : 0;
        set(out, x, y * tc - z * ts, y * ts + z * tc);
      },
      col(i, _t, out) { if (changed[i]) set(out, ...COLOR.orange); else scaled(out, COLOR.dim, 0.8 + 0.2 * r2[i]); },
      size: (i) => (changed[i] ? 1.6 : 0.9),
    },
    { // 2 · one cluster per channel; red = listings that channel would reject
      pos(i, t, out) {
        const k = i % K, r = 1.05 * Math.cbrt(r1[i]), a = t * 0.3 + k;
        const x = dir[i * 3] * r, y = dir[i * 3 + 1] * r, z = dir[i * 3 + 2] * r;
        set(out, clusterX(k) + x * Math.cos(a) + z * Math.sin(a), clusterY(k) + y, -x * Math.sin(a) + z * Math.cos(a));
      },
      col(i, _t, out) { if (rejected[i]) set(out, ...COLOR.red); else mix(out, COLOR.green, COLOR.white, r2[i] * 0.4); },
      size: (i) => (rejected[i] ? 1.9 : 0.95),
    },
    { // 3 · three lanes flow into one merged stream that keeps both colours
      pos(i, t, out) {
        const lane = lanes[laneOf[i % 4]], u = (r1[i] + t * 0.07) % 1, w = i % 4 === 3 ? 0.42 : 0.28;
        bezier(out, lane[0], lane[1], lane[2], u);
        set(out, out[0], out[1] + dir[i * 3 + 1] * w, dir[i * 3 + 2] * w);
      },
      col(i, _t, out) {
        const lane = laneOf[i % 4];
        if (lane === "supplier") set(out, ...COLOR.blue);
        else if (lane === "ours") set(out, ...COLOR.orange);
        else if (lane === "base") scaled(out, COLOR.gray, 0.7);
        else set(out, ...(r2[i] < 0.5 ? COLOR.blue : COLOR.orange));
      },
      size: (i) => (i % 4 === 3 ? 1.15 : 1),
    },
    { // 4 · daily sales line with a drop; the search window narrows onto the cause (red marker)
      pos(i, _t, out) {
        if (isLine(i)) { const x = -6 + 12 * r1[i]; set(out, x, salesY(x) - 0.3 + (r2[i] - 0.5) * 0.12, (r3[i] - 0.5) * 0.2); }
        else set(out, CAUSE + (r2[i] - 0.5) * 0.08, -3 + 6.2 * r1[i], (r3[i] - 0.5) * 0.1);
      },
      col(i, t, out) {
        const [lo, hi, step] = bisectWindow(t);
        if (!isLine(i)) { scaled(out, COLOR.red, 0.35 + 0.65 * (step / 4)); return; }
        const x = -6 + 12 * r1[i];
        if (x < lo || x > hi) scaled(out, COLOR.dim, 0.6);
        else set(out, ...(x > CAUSE ? COLOR.orange : COLOR.blue));
      },
      size: (i) => (isLine(i) ? 1.1 : 1.2),
    },
    { // 5 · calm ring
      pos(i, t, out) {
        const th = r1[i] * Math.PI * 2 + t * 0.12, ph = r2[i] * Math.PI * 2, rr = 0.7 * r3[i];
        const x = (4.3 + rr * Math.cos(ph)) * Math.cos(th), y = rr * Math.sin(ph), z = (4.3 + rr * Math.cos(ph)) * Math.sin(th);
        const tl = 1.15; set(out, x, y * Math.cos(tl) - z * Math.sin(tl), y * Math.sin(tl) + z * Math.cos(tl));
      },
      col(i, _t, out) { const k = r1[i]; if (k < 0.5) mix(out, COLOR.blue, COLOR.violet, k * 2); else mix(out, COLOR.violet, COLOR.orange, (k - 0.5) * 2); },
      size: () => 1,
    },
  ];

  // label anchors (group-local coordinates)
  const anchors: Record<string, V3> = {
    "merge:supplier": [-6, 3.9, 0], "merge:base": [-6, 0.7, 0], "merge:ours": [-6, -2.5, 0], "merge:merged": [5.0, 0.9, 0],
    "bisect:cause": [CAUSE, 3.8, 0],
  };
  for (let k = 0; k < K; k++) anchors[`channel:${k}`] = [clusterX(k), clusterY(k) + 1.6, 0];

  // particles
  const positions = new Float32Array(N * 3), colors = new Float32Array(N * 3), sizes = new Float32Array(N);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute("aColor", new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1).setUsage(THREE.DynamicDrawUsage));
  const uniforms = { uScale: { value: 100 }, uDim: { value: 1 } };
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  group.add(points);

  // faint background dust for depth (static)
  const S = 700, sPos = new Float32Array(S * 3), sCol = new Float32Array(S * 3), sSize = new Float32Array(S);
  for (let i = 0; i < S; i++) {
    sPos.set([(rand() - 0.5) * 60, (rand() - 0.5) * 36, -6 - rand() * 30], i * 3);
    const b = 0.15 + rand() * 0.3; sCol.set([b * 0.8, b * 0.9, b * 1.2], i * 3); sSize[i] = 0.5 + rand() * 0.6;
  }
  const dustGeometry = new THREE.BufferGeometry();
  dustGeometry.setAttribute("position", new THREE.BufferAttribute(sPos, 3));
  dustGeometry.setAttribute("aColor", new THREE.BufferAttribute(sCol, 3));
  dustGeometry.setAttribute("aSize", new THREE.BufferAttribute(sSize, 1));
  const dust = new THREE.Points(dustGeometry, material);
  scene.add(dust);

  let width = 1, height = 1, wide = true;
  function resize() {
    width = Math.max(1, o.host.clientWidth); height = Math.max(1, o.host.clientHeight);
    renderer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    wide = camera.aspect > 1.25;
    // desktop: visuals on the right, text on the left; narrow screens: smaller and dimmer behind the text
    group.position.set(wide ? 5.2 : 0, wide ? 0 : -1.2, 0);
    group.scale.setScalar(wide ? 0.9 : Math.min(0.75, camera.aspect * 0.9));
    uniforms.uDim.value = wide ? 1 : 0.7;
    uniforms.uScale.value = height * renderer.getPixelRatio() * 0.2;
  }
  const observer = new ResizeObserver(resize);
  observer.observe(o.host);
  resize();

  const mouse = { x: 0, y: 0 };
  const onPointer = (e: PointerEvent) => { mouse.x = (e.clientX / window.innerWidth) * 2 - 1; mouse.y = (e.clientY / window.innerHeight) * 2 - 1; };
  if (!o.reducedMotion) window.addEventListener("pointermove", onPointer, { passive: true });

  let current = clamp01(o.progress() / LAST) * LAST;
  let frame = 0, last = performance.now(), lost = false;
  const start = last;
  const A: V3 = [0, 0, 0], B: V3 = [0, 0, 0], ca: V3 = [0, 0, 0], cb: V3 = [0, 0, 0];
  const v = new THREE.Vector3();

  function tick(now: number) {
    if (lost) return;
    frame = requestAnimationFrame(tick);
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    // reduced motion: no flow or rotation, formations snap to the scroll position
    const t = o.reducedMotion ? 5.2 : (now - start) / 1000;
    const target = Math.min(LAST, Math.max(0, o.progress()));
    current = o.reducedMotion ? target : current + (target - current) * (1 - Math.exp(-dt * 5));

    const a = Math.min(LAST, Math.floor(current)), b = Math.min(LAST, a + 1), tt = current - a;
    const fa = F[a], fb = F[b];
    for (let i = 0; i < N; i++) {
      const e = easeInOut(clamp01((tt - delay[i]) / 0.65)), arc = Math.sin(Math.PI * e);
      fa.pos(i, t, A); fb.pos(i, t, B); fa.col(i, t, ca); fb.col(i, t, cb);
      positions[i * 3] = A[0] + (B[0] - A[0]) * e + lift[i * 3] * arc;
      positions[i * 3 + 1] = A[1] + (B[1] - A[1]) * e + lift[i * 3 + 1] * arc;
      positions[i * 3 + 2] = A[2] + (B[2] - A[2]) * e + lift[i * 3 + 2] * arc;
      colors[i * 3] = ca[0] + (cb[0] - ca[0]) * e;
      colors[i * 3 + 1] = ca[1] + (cb[1] - ca[1]) * e;
      colors[i * 3 + 2] = ca[2] + (cb[2] - ca[2]) * e;
      sizes[i] = fa.size(i) + (fb.size(i) - fa.size(i)) * e;
    }
    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.aColor.needsUpdate = true;
    geometry.attributes.aSize.needsUpdate = true;

    if (!o.reducedMotion) {
      camera.position.x += (mouse.x * 0.9 - camera.position.x) * 0.04;
      camera.position.y += (-mouse.y * 0.6 - camera.position.y) * 0.04;
      dust.rotation.z = t * 0.004;
    }
    camera.lookAt(0, 0, 0);
    renderer.render(scene, camera);

    // HTML labels follow their 3D anchors and fade in only around their own section
    for (const l of o.labels) {
      const w = clamp01(1 - Math.abs(current - l.formation) * 1.8), p = anchors[l.anchor];
      if (!p || w < 0.01) { l.el.style.opacity = "0"; continue; }
      v.set(p[0], p[1], p[2]); group.localToWorld(v); v.project(camera);
      l.el.style.transform = `translate(${((v.x + 1) / 2) * width}px, ${((1 - v.y) / 2) * height}px) translate(-50%, -50%)`;
      l.el.style.opacity = String(w);
    }
  }
  frame = requestAnimationFrame(tick);

  const onLost = (e: Event) => { e.preventDefault(); lost = true; cancelAnimationFrame(frame); };
  renderer.domElement.addEventListener("webglcontextlost", onLost);

  return {
    dispose() {
      lost = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("pointermove", onPointer);
      renderer.domElement.removeEventListener("webglcontextlost", onLost);
      geometry.dispose(); dustGeometry.dispose(); material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
