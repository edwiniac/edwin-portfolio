// GPU particle systems — every particle is analytic in the vertex shader from (seed attributes, time).
// No per-particle CPU work, no FBOs: the CPU only advances a few clocks and blends chapter "modes".
//
//   1. embers     — torch sparks riding a curl field, cooling white-amber → deep red
//   2. streams    — data packets along the floor rune channels, helixing into the portal (Merkle tree in ch 2)
//   3. fireflies  — drifting motes that orbit the carried light and scatter on fast pointer moves
//   4. streaks    — hyperspace lines during a warp kick (instanced screen-space quads, 1 draw call)
//   5. vortex     — log-spiral inflow into the portal, swelling as the story warms
//
// Chapter modes (blended ~1.5 s): uMode = (branch, snap-to-lattice, spiral-to-portal, hush)
import * as THREE from 'three';

const COUNTS = {            // [desktop, mobile]
  embers: [6000, 1500],
  streams: [12000, 3000],
  flies: [1500, 600],
  streaks: [4000, 1000],
  vortex: [8000, 2000],
};

// per chapter: ember, stream, fly, vortex, branch, snap, spiral, hush, clock speed
const MODES = [
  [0.45, 0.35, 0.75, 0.30, 0, 0, 0, 0, 0.6],
  [1.00, 0.50, 0.60, 0.35, 0, 0, 0, 0, 1.0],
  [0.70, 1.00, 0.50, 0.45, 1, 0, 0, 0, 1.0],
  [0.70, 0.75, 0.60, 0.55, 0, 1, 0, 0, 0.9],
  [0.08, 0.10, 1.70, 0.35, 0, 0, 0, 1, 0.7],
  [0.70, 0.70, 0.50, 1.00, 0, 0, 1, 0, 1.0],
];

// ── shared GLSL ──────────────────────────────────────────────────────────────
const COMMON_V = /* glsl */`
  uniform float uTime;      // module clock (s), same timeline as burst times
  uniform float uHalfH;     // drawing-buffer height / 2 (device px)
  uniform float uPR;        // renderer pixel ratio
  uniform float uI;         // per-system intensity
  uniform vec4  uMode;      // x branch, y snap, z spiral, w hush
  uniform vec3  uPortal;
  uniform vec4  uBurst[4];  // xyz world, w start time
  varying vec3 vCol; varying float vA;

  float hash1(float n){ return fract(sin(n) * 43758.5453123); }

  // analytic curl of a two-octave sine vector potential (divergence-free, cheap)
  vec3 curl(vec3 p){
    float t = uTime * 0.25;
    vec3 c = vec3(
      1.3 * cos(1.3 * p.y + 1.7 + t) - 1.1 * cos(1.1 * p.z + 0.3),
      0.9 * cos(0.9 * p.z + 2.1 - t) - 1.2 * cos(1.2 * p.x + 0.8),
      1.4 * cos(1.4 * p.x + 0.5 + t) - 0.8 * cos(0.8 * p.y + 2.9));
    vec3 q = p * 2.3 + 4.0;
    c += 0.5 * vec3(
      2.1 * cos(2.1 * q.y + t) - 1.9 * cos(1.9 * q.z),
      1.7 * cos(1.7 * q.z - t) - 2.3 * cos(2.3 * q.x),
      2.2 * cos(2.2 * q.x + t) - 1.8 * cos(1.8 * q.y));
    return c * 0.35;
  }

  // localized shockwaves: push outward, return a brightness kick
  vec3 burst(vec3 p, inout float glow){
    for (int i = 0; i < 4; i++){
      vec4 b = uBurst[i];
      float age = uTime - b.w;
      if (age > 0.0 && age < 1.3){
        vec3 d = p - b.xyz; float L = length(d) + 1e-3;
        float env = (1.0 - exp(-age * 7.0)) * pow(1.0 - age / 1.3, 2.0);
        float fall = exp(-L * L * 0.08);
        p += d / L * 2.4 * env * fall;
        glow += fall * (1.0 - age / 1.3) * 1.5;
      }
    }
    return p;
  }

  vec3 snapLattice(vec3 p){ return mix(p, floor(p * 4.0) / 4.0 + 0.125, uMode.y); }

  // chapter 5: a share of everything is drawn into a log-spiral around the portal
  vec3 spiralIn(vec3 p, float sd){
    if (uMode.z < 0.001) return p;
    float h = hash1(sd * 91.3);
    float w = smoothstep(h * 0.6, h * 0.6 + 0.35, uMode.z) * step(hash1(sd * 17.9), 0.45);
    if (w < 0.001) return p;
    float ph = fract(sd * 7.13 + uTime * 0.06);
    float r = 7.0 * exp(-ph * 2.8) + 0.15;
    float arm = floor(hash1(sd * 5.7) * 3.0) / 3.0 * 6.2832;
    float th = arm + ph * 10.0 + uTime * 0.3 + (h - 0.5) * 0.22;
    vec3 tgt = uPortal + vec3(cos(th) * r, sin(th) * r * 0.9, 6.0 * (1.0 - ph) * (1.0 - ph) + 0.2);
    return mix(p, tgt, w);
  }

  void finish(vec3 p, vec3 col, float a, float size){
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float dep = -mv.z;
    gl_Position = projectionMatrix * mv;
    float ps = size * projectionMatrix[1][1] * uHalfH / max(dep, 0.05);
    a *= smoothstep(0.6, 2.0, dep) * exp(-dep * dep * 1.0e-4);   // near-camera + manual fog fade
    float sub = clamp(ps / 1.5, 0.0, 1.0); a *= sub * sub;           // sub-pixel: dim instead of grain
    gl_PointSize = clamp(ps, 1.5, 24.0 * uPR);
    vCol = col; vA = a * uI;
    if (vA < 0.002) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
`;

// soft voxel square: rounded-box SDF on gl_PointCoord, hot core + halo
const POINT_F = /* glsl */`
  varying vec3 vCol; varying float vA;
  void main(){
    vec2 q = abs(gl_PointCoord - 0.5) * 2.0;
    vec2 dq = q - vec2(0.36);
    float sd = length(max(dq, 0.0)) + min(max(dq.x, dq.y), 0.0) - 0.12;
    float body = 1.0 - smoothstep(-0.07, 0.05, sd);
    float hot = 1.0 - smoothstep(-0.42, -0.08, sd);
    float halo = exp(-max(sd, 0.0) * 9.0) * 0.3;
    float a = (body * 0.6 + hot * 0.55 + halo) * vA;
    if (a < 0.003) discard;
    gl_FragColor = vec4(vCol * a, 1.0);
  }
`;

const EMBER_V = /* glsl */`
  attribute vec4 aSeed; attribute float aTi;
  uniform float uT, uLevel, uMood;
  uniform float uLit[10];
  ${COMMON_V}
  void main(){
    float life = 1.8 + aSeed.y * 2.2;
    float cl = aSeed.x + uT / life;
    float age = fract(cl), cyc = floor(cl);
    float r1 = hash1(cyc * 12.9898 + aSeed.z * 78.233);
    float r2 = hash1(r1 * 91.7 + aSeed.w * 13.1);
    float side = sign(position.x);
    float boost = 1.0 + uLevel * 1.3;
    vec3 p = position + vec3(0.0, 0.15, 0.0);
    float ang = r1 * 6.2832, rad = (0.04 + 0.16 * r2) * boost * (1.0 + age * 2.0);
    p += vec3(cos(ang) * rad, 0.0, sin(ang) * rad);
    p.y += age * (1.6 + 2.4 * aSeed.z) * boost;
    p.x -= side * age * age * 2.6;
    p += curl(p * 0.6 + vec3(0.0, -uT * 0.5, cyc * 0.37 + aSeed.w * 3.0)) * 0.9 * age * age * (1.0 + 0.6 * uLevel);
    float glow = 0.0;
    p = burst(p, glow);
    p = spiralIn(p, aSeed.w);
    p = snapLattice(p);
    vec3 hot = vec3(1.0, 0.86, 0.62), amber = vec3(1.0, 0.42, 0.1), red = vec3(0.5, 0.035, 0.015);
    vec3 col = age < 0.28 ? mix(hot, amber, age / 0.28) : mix(amber, red, (age - 0.28) / 0.72);
    float flick = 0.7 + 0.3 * sin(uT * 23.0 + aSeed.w * 40.0);
    float lit = uLit[int(aTi + 0.5)];
    float a = pow(1.0 - age, 1.3) * smoothstep(0.0, 0.06, age) * lit * uMood * flick * 1.3 + glow * lit * 0.5;
    finish(p, col, a, (0.05 + 0.05 * aSeed.y) * (1.0 - age * 0.45));
  }
`;

const STREAM_V = /* glsl */`
  attribute vec4 aSeed; attribute vec4 aSeed2;
  uniform float uT;
  ${COMMON_V}
  const float NPK = 80.0;
  void main(){
    float side = aSeed.w < 0.5 ? -1.0 : 1.0;
    float pk = floor(aSeed.x * NPK);
    bool trace = aSeed2.w < 0.3;   // dim dust that draws the channel / tree outline between packets
    float u = trace ? fract(aSeed.x + uT * 0.028) : fract(pk / NPK + aSeed.y * 0.008 + uT * 0.028 + (side > 0.0 ? 0.37 : 0.0));
    float hp = hash1(pk * 3.7 + side * 17.0);
    float glow = 0.0;
    vec3 p;
    const float ZA = 3.0, ZB = -55.0, SPLIT = 0.8;
    float lane = (aSeed2.x - 0.5) * 0.16;
    if (u < SPLIT){
      float w = u / SPLIT;
      // Merkle tree: leaves spread wide upstream, merge pairwise down to one root
      float bits = floor((trace ? aSeed2.y : hash1(pk * 7.31 + side * 3.0)) * 8.0);
      float b0 = mod(bits, 2.0) * 2.0 - 1.0, b1 = mod(floor(bits / 2.0), 2.0) * 2.0 - 1.0, b2 = floor(bits / 4.0) * 2.0 - 1.0;
      float off = b0 * 0.32 * (1.0 - smoothstep(0.14, 0.24, w))
                + b1 * 0.65 * (1.0 - smoothstep(0.36, 0.46, w))
                + b2 * 1.30 * (1.0 - smoothstep(0.58, 0.68, w));
      off *= uMode.x;
      glow += uMode.x * (exp(-pow((w - 0.24) / 0.018, 2.0)) + exp(-pow((w - 0.46) / 0.018, 2.0)) + exp(-pow((w - 0.68) / 0.018, 2.0)));
      p = vec3(side * 3.0 + off + lane, -0.40 + aSeed2.z * 0.06, mix(ZA, ZB, w));
      p.y += 0.05 * sin(p.z * 1.7 + uT * 3.0 + side);
    } else {
      // helix up into the portal, starting exactly at the channel end
      float w = (u - SPLIT) / (1.0 - SPLIT);
      float ang0 = side > 0.0 ? -0.95 : -2.19;
      float ang = ang0 + side * w * 9.42;
      float r = 5.2 * pow(1.0 - w, 1.25) + 0.12 + lane;
      p = uPortal + vec3(cos(ang) * r, sin(ang) * r, 7.0 * pow(1.0 - w, 1.5));
      glow += smoothstep(0.7, 1.0, w) * 0.8;
    }
    p = burst(p, glow);
    p = spiralIn(p, aSeed.z);
    p = snapLattice(p);
    vec3 violet = vec3(0.36, 0.12, 1.0), lav = vec3(0.68, 0.6, 1.0), amber = vec3(1.0, 0.5, 0.16);
    vec3 col = trace ? violet : hp > 0.88 ? amber : mix(violet, lav, step(0.55, hp));
    // packet head is brighter than its tail
    float head = 0.55 + 0.45 * aSeed.y;
    float a = (trace ? 0.2 : 0.42 * head) * (1.0 + glow) * smoothstep(0.0, 0.02, u) * smoothstep(1.0, 0.97, u);
    finish(p, col, a, 0.05 + 0.02 * aSeed2.w);
  }
`;

const FLY_V = /* glsl */`
  attribute vec4 aSeed;
  uniform float uT, uScatter, uAttract;
  uniform vec3 uLamp;
  ${COMMON_V}
  void main(){
    vec3 p = position + vec3(sin(uT * 0.31 + aSeed.x * 40.0) * 1.2, sin(uT * 0.23 + aSeed.y * 40.0) * 0.7, cos(uT * 0.27 + aSeed.z * 40.0) * 1.2);
    p += curl(p * 0.35 + vec3(0.0, uT * 0.05, 0.0)) * 0.7;
    // attraction: nearby motes orbit the carried light
    float L = length(p - uLamp);
    float w = uAttract * (1.0 - smoothstep(2.5, 8.0, L)) * step(aSeed.w, 0.75);
    float oa = uT * (0.7 + aSeed.x) + aSeed.y * 6.2832, orad = 0.45 + 1.4 * aSeed.z;
    vec3 orb = vec3(cos(oa) * orad, sin(oa * 1.3 + aSeed.x * 6.0) * orad * 0.55, sin(oa) * orad);
    vec3 jit = vec3(sin(uT * 13.0 + aSeed.x * 90.0), sin(uT * 11.0 + aSeed.y * 90.0), sin(uT * 12.0 + aSeed.z * 90.0)) * 0.05;
    p = mix(p, uLamp + orb + jit, w * 0.85);
    // scatter on fast pointer motion
    vec3 dd = p - uLamp; float LL = length(dd) + 1e-3;
    p += dd / LL * uScatter * 2.8 * exp(-LL * 0.3);
    float glow = 0.0;
    p = burst(p, glow);
    p = spiralIn(p, aSeed.w);
    p = snapLattice(p);
    float blink = pow(0.5 + 0.5 * sin(uT * (1.2 + aSeed.y * 2.0) + aSeed.x * 30.0), 6.0);
    vec3 col = aSeed.z > 0.8 ? vec3(0.72, 0.62, 1.0) : vec3(1.0, 0.7, 0.3);
    float a = (0.07 + 1.1 * blink) * (1.0 + w * 0.7 + glow) * (1.0 + uMode.w * 0.6);
    finish(p, col, a, 0.045 + 0.035 * aSeed.z);
  }
`;

const VORTEX_V = /* glsl */`
  attribute vec4 aSeed;
  uniform float uT;
  ${COMMON_V}
  void main(){
    float u = fract(aSeed.x + uT * (0.05 + 0.04 * aSeed.w));
    float arm = floor(aSeed.y * 4.0) / 4.0 * 6.2832;
    float r = 9.0 * exp(-3.4 * u) + 0.12;
    float th = arm + (aSeed.z - 0.5) * 0.35 + 3.4 * u / 0.3 + uT * 0.12;
    float thick = (aSeed.w - 0.5) * 0.5 * r * 0.15;
    vec3 p = uPortal + vec3(cos(th) * (r + thick), sin(th) * (r + thick), 0.15 + 2.2 * pow(r / 9.0, 1.5) + thick);
    float glow = 0.0;
    p = burst(p, glow);
    p = snapLattice(p);
    float inner = 1.0 - r / 9.0;
    vec3 col = mix(vec3(0.3, 0.1, 0.95), vec3(0.75, 0.66, 1.0), smoothstep(0.2, 0.75, inner));
    col = mix(col, vec3(1.0, 0.72, 0.42), smoothstep(0.82, 0.98, inner) * 0.8);
    float a = 0.6 * smoothstep(0.0, 0.12, u) * smoothstep(1.0, 0.9, u) * (0.6 + 0.8 * inner) * (1.0 + glow);
    finish(p, col, a, 0.04 + 0.04 * aSeed.z);
  }
`;

const STREAK_V = /* glsl */`
  attribute vec2 corner; attribute vec4 aSeed;
  uniform float uTime, uT, uLen, uI, uPR;
  uniform vec3 uCam, uPortal;
  uniform vec2 uRes;
  varying vec3 vCol; varying float vA; varying vec2 vUv;
  void main(){
    float ph = fract(aSeed.x + uT * (0.7 + aSeed.w * 0.6));
    float e = ph * ph * ph;
    float ang = aSeed.y * 6.2832, rad = 1.3 + aSeed.z * aSeed.z * 9.0;
    vec3 nearP = vec3(uCam.x + cos(ang) * rad, uCam.y + sin(ang) * rad * 0.75, uCam.z + 1.0);
    vec3 farP = uPortal + vec3(cos(ang), sin(ang) * 0.75, 0.0) * 0.5;
    vec3 head = mix(farP, nearP, e);
    vec3 dir = normalize(farP - nearP);
    vec3 tail = head + dir * uLen * (0.3 + 1.4 * e);
    mat4 pv = projectionMatrix * viewMatrix;
    vec4 ch = pv * vec4(head, 1.0), ct = pv * vec4(tail, 1.0);
    float NW = 0.4;
    if (ct.w < NW){ gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vA = 0.0; return; }
    if (ch.w < NW) ch = mix(ch, ct, (NW - ch.w) / (ct.w - ch.w));
    vec2 sh = ch.xy / ch.w * uRes, st = ct.xy / ct.w * uRes;
    vec2 sd = sh - st; float sl = length(sd);
    vec2 n = sl > 1e-3 ? vec2(-sd.y, sd.x) / sl : vec2(0.0, 1.0);
    float wpx = (0.8 + 1.6 * e) * uPR;
    vec4 c = mix(ct, ch, corner.x);
    c.xy += n * corner.y * wpx * 2.0 / uRes * c.w;
    gl_Position = c;
    vUv = corner;
    vCol = aSeed.w > 0.85 ? vec3(1.0, 0.6, 0.25) : mix(vec3(0.5, 0.35, 1.0), vec3(0.9, 0.88, 1.0), aSeed.z);
    vA = uI * 0.4 * smoothstep(0.0, 0.12, ph) * (1.0 - smoothstep(0.75, 1.0, e)) * (0.4 + e);
  }
`;
const STREAK_F = /* glsl */`
  varying vec3 vCol; varying float vA; varying vec2 vUv;
  void main(){
    float across = 1.0 - abs(vUv.y);
    float a = across * across * (0.15 + 0.85 * vUv.x * vUv.x) * vA;
    if (a < 0.003) discard;
    gl_FragColor = vec4(vCol * a, 1.0);
  }
`;

export function install(ctx) {
  const { scene, renderer, state: s0, reduce, tier, cam } = ctx;
  const mobile = tier < 2 || ctx.coarse;
  const n = key => COUNTS[key][mobile ? 1 : 0];
  const rnd = Math.random;

  const v2 = new THREE.Vector2();
  const U = {
    uTime: { value: 0 },
    uHalfH: { value: 400 },
    uPR: { value: renderer.getPixelRatio() },
    uMode: { value: new THREE.Vector4() },
    uPortal: { value: ctx.PORTAL_CENTER.clone() },
    uBurst: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, -999, 0, -100)) },
  };
  const sizeUniforms = () => {
    renderer.getDrawingBufferSize(v2);
    U.uHalfH.value = v2.y * 0.5; U.uPR.value = renderer.getPixelRatio();
  };
  sizeUniforms();

  const systems = [];
  function makeMat(vs, fs, own) {
    return new THREE.ShaderMaterial({
      uniforms: { ...U, uI: { value: 0 }, ...own },
      vertexShader: vs, fragmentShader: fs,
      transparent: true, depthWrite: false, depthTest: true, fog: false,
      blending: THREE.AdditiveBlending,
    });
  }
  function addPoints(name, count, fill, vs, own, reflect = true) {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    const attrs = fill(count, pos);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    for (const [k, [arr, sz]] of Object.entries(attrs)) geo.setAttribute(k, new THREE.BufferAttribute(arr, sz));
    const mat = makeMat(vs, POINT_F, own);
    const mesh = new THREE.Points(geo, mat);
    mesh.frustumCulled = false; mesh.renderOrder = 20;
    if (reflect) mesh.layers.enable(ctx.LAYER_REFLECT ?? 1);
    mesh.name = 'fx-' + name;
    scene.add(mesh);
    const sys = { name, mesh, mat, count, cur: 0, setCount(c) { geo.setDrawRange(0, c); } };
    systems.push(sys);
    return sys;
  }
  const seeds = (count, k = 4) => { const a = new Float32Array(count * k); for (let i = 0; i < a.length; i++) a[i] = rnd(); return a; };

  // ── 1. embers ──
  let embers = null, streams = null, vortex = null, streaks = null;
  if (!reduce) {
    embers = addPoints('embers', n('embers'), (c, pos) => {
      const ti = new Float32Array(c);
      for (let i = 0; i < c; i++) {
        const t = Math.floor(rnd() * 10); ti[i] = t;
        pos[i * 3] = (t % 2 === 0 ? -1 : 1) * 7.9; pos[i * 3 + 1] = 5.0; pos[i * 3 + 2] = ctx.TORCH_Z[1 + (t >> 1)];
      }
      return { aSeed: [seeds(c), 4], aTi: [ti, 1] };
    }, EMBER_V, { uT: { value: 0 }, uLevel: { value: 0 }, uMood: { value: 1 }, uLit: { value: s0.torchLit } });

    // ── 2. data streams ──
    streams = addPoints('streams', n('streams'), c => ({ aSeed: [seeds(c), 4], aSeed2: [seeds(c), 4] }),
      STREAM_V, { uT: { value: 0 } });

    // ── 5. portal vortex ──
    vortex = addPoints('vortex', n('vortex'), c => ({ aSeed: [seeds(c), 4] }), VORTEX_V, { uT: { value: 0 } }, false);   // sits on the portal; its reflection only adds haze
  }

  // ── 3. fireflies ──
  const flies = addPoints('flies', n('flies'), (c, pos) => {
    for (let i = 0; i < c; i++) {
      pos[i * 3] = (rnd() * 2 - 1) * 7.0;
      pos[i * 3 + 1] = 0.2 + Math.pow(rnd(), 1.4) * 7.0;
      pos[i * 3 + 2] = 4 - rnd() * 66;
    }
    return { aSeed: [seeds(c), 4] };
  }, FLY_V, { uT: { value: 0 }, uScatter: { value: 0 }, uAttract: { value: 1 }, uLamp: { value: s0.lamp } });

  // ── 4. hyperspace streaks (instanced screen-space quads) ──
  if (!reduce) {
    const count = n('streaks');
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    geo.setAttribute('corner', new THREE.BufferAttribute(new Float32Array([0, -1, 1, -1, 1, 1, 0, 1]), 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds(count), 4));
    geo.instanceCount = count;
    const res = new THREE.Vector2();
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: U.uTime, uPR: U.uPR, uPortal: U.uPortal, uI: { value: 0 }, uT: { value: 0 }, uLen: { value: 0 },
        uCam: { value: cam.position }, uRes: { value: res },
      },
      vertexShader: STREAK_V, fragmentShader: STREAK_F,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false; mesh.renderOrder = 20; mesh.visible = false; mesh.name = 'fx-streaks';
    scene.add(mesh);
    streaks = { name: 'streaks', mesh, mat, count, res, setCount(c) { geo.instanceCount = c; } };
  }
  const setRes = () => { if (streaks) renderer.getDrawingBufferSize(streaks.res); };
  setRes();

  // ── runtime state ──
  const cur = MODES[0].slice();
  let T = 0, burstIdx = 0, pmx = 0, pmy = 0, ptrSpeed = 0, scatter = 0, lastQ = -1;
  const clocks = { embers: 0, streams: 0, flies: 0, vortex: 0, streaks: 0 };
  const QF = [0.3, 0.6, 1];
  const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  function applyQuality(q) {
    lastQ = q;
    for (const sys of systems) sys.setCount(Math.floor(sys.count * QF[q]));
    if (streaks) streaks.setCount(Math.floor(streaks.count * QF[q]));
  }
  applyQuality(s0.quality ?? 2);

  return {
    update(dt, t, s) {
      T += dt; U.uTime.value = T;
      if (s.quality !== lastQ) applyQuality(s.quality);

      // pointer speed (NDC/s), fast attack, slow release
      const sp = Math.hypot(s.mouse.x - pmx, s.mouse.y - pmy) / Math.max(dt, 1e-3);
      pmx = s.mouse.x; pmy = s.mouse.y;
      ptrSpeed += (Math.min(sp, 10) - ptrSpeed) * (1 - Math.exp(-dt * (sp > ptrSpeed ? 10 : 1.8)));
      scatter = reduce ? 0 : sstep(0.8, 4.0, ptrSpeed);

      // blend chapter modes (~1.5 s)
      const tgt = MODES[s.chapter] || MODES[0], kb = 1 - Math.exp(-dt * 2.6);
      for (let i = 0; i < cur.length; i++) cur[i] += (tgt[i] - cur[i]) * kb;
      const iEmb = cur[0], iStr = cur[1], iFly = cur[2], iVor = cur[3], branch = cur[4], snap = cur[5], spiral = cur[6], hush = cur[7], speed = cur[8];
      U.uMode.value.set(branch, reduce ? 0 : snap, reduce ? 0 : spiral, hush);

      const slow = reduce ? 0.45 : 1;
      const sp0 = dt * speed * slow;
      clocks.embers += sp0 * (1 + s.level * 0.8);
      clocks.streams += sp0 * (1 + s.k * 5 + s.level * 0.6);
      clocks.flies += sp0;
      clocks.vortex += sp0 * (0.6 + s.warm * 0.8 + s.k * 3);
      clocks.streaks += dt * (0.5 + s.k * 1.2);

      if (embers) {
        const u = embers.mat.uniforms;
        u.uT.value = clocks.embers; u.uLevel.value = s.level; u.uMood.value = 0.25 + 0.75 * s.moodTorch;
        u.uI.value = iEmb;
      }
      if (streams) { streams.mat.uniforms.uT.value = clocks.streams; streams.mat.uniforms.uI.value = iStr * (1 + s.k); }
      if (vortex) {
        vortex.mat.uniforms.uT.value = clocks.vortex;
        vortex.mat.uniforms.uI.value = iVor * (0.3 + 0.7 * s.warm) * (1 + s.k * 1.5) * (0.8 + 0.4 * s.moodPortal);
      }
      {
        const u = flies.mat.uniforms;
        u.uT.value = clocks.flies; u.uScatter.value = scatter;
        u.uAttract.value = s.begun ? 1 : 0;
        u.uI.value = (reduce ? 0.8 : 1) * iFly;
      }
      for (const sys of systems) sys.mesh.visible = sys.mat.uniforms.uI.value > 0.004;
      if (streaks) {
        const on = s.k > 0.02;
        streaks.mesh.visible = on;
        if (on) {
          const u = streaks.mat.uniforms;
          u.uT.value = clocks.streaks; u.uLen.value = s.k * 6;
          u.uI.value = sstep(0.02, 0.2, s.k);
        }
      }
    },
    onBurst(p) {
      if (reduce || !p) return;
      U.uBurst.value[burstIdx].set(p.x, p.y, p.z, T);
      burstIdx = (burstIdx + 1) % 4;
    },
    onResize() { sizeUniforms(); setRes(); },
  };
}
