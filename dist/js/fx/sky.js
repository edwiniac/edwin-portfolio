// sky.js — the epic beyond the corridor.
// Nebula skydome (1 draw) · ring-world halo (1 instanced draw) · data-cathedral monoliths + portal spires
// (1 instanced draw) · aurora curtains (1 draw). No lights, no textures: every glow is emissive shader maths.
import * as THREE from 'three';

const TAU = Math.PI * 2;

// Per-chapter environment presets (interpolated ~2s).
//   neb: nebula strength · stars · rise: monolith reveal · lattice: tower window grid · aur: aurora
//   warm: amber shift · ring: ring emissive · align: ring frames the portal · cold: sparse/cold · glow: tower lines
const PRESETS = [
  { neb: 0.10, stars: 1.0,  rise: 0, lattice: 0, aur: 0.00, warm: 0, ring: 0.08, align: 0, cold: 0, glow: 0.4 },
  { neb: 1.00, stars: 1.0,  rise: 0, lattice: 0, aur: 0.18, warm: 0, ring: 0.35, align: 0, cold: 0, glow: 0.7 },
  { neb: 0.95, stars: 0.95, rise: 1, lattice: 0, aur: 0.22, warm: 0.05, ring: 0.45, align: 0, cold: 0, glow: 1.0 },
  { neb: 0.85, stars: 0.9,  rise: 1, lattice: 1, aur: 0.25, warm: 0.1, ring: 0.5, align: 0, cold: 0, glow: 1.0 },
  { neb: 0.40, stars: 0.75, rise: 1, lattice: 0, aur: 1.00, warm: 0, ring: 0.2, align: 0, cold: 1, glow: 0.55 },
  { neb: 1.00, stars: 0.9,  rise: 1, lattice: 0.3, aur: 0.45, warm: 1, ring: 0.8, align: 1, cold: 0, glow: 1.1 },
];
const KEYS = Object.keys(PRESETS[0]);

const NOISE = /* glsl */`
  float h13(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  vec3 h33(vec3 p){ p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
  float h12(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float vnoise(vec3 p){
    vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(h13(i), h13(i + vec3(1,0,0)), f.x), mix(h13(i + vec3(0,1,0)), h13(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(h13(i + vec3(0,0,1)), h13(i + vec3(1,0,1)), f.x), mix(h13(i + vec3(0,1,1)), h13(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
`;

export function install(ctx) {
  const { scene, cam, tier, reduce, PORTAL_CENTER } = ctx;
  const desktop = tier >= 2;
  cam.far = Math.max(cam.far, 600); cam.updateProjectionMatrix();

  const C = {
    violet: new THREE.Color('#7c3aed'), lav: new THREE.Color('#c4b5fd'), amber: new THREE.Color('#ffb066'),
    ember: new THREE.Color('#e8862c'),
  };
  const P = {}; for (const k of KEYS) P[k] = PRESETS[0][k];
  let target = PRESETS[0];

  // ─────────────────────────── 1. Nebula skydome ───────────────────────────
  const skyU = {
    uIVP: { value: new THREE.Matrix4() }, uTime: { value: 0 }, uNeb: { value: 0.1 }, uStars: { value: 1 },
    uWarm: { value: 0 }, uCold: { value: 0 }, uK: { value: 0 }, uLevel: { value: 0 },
    uPortal: { value: new THREE.Vector2() }, uPix: { value: 0.001 }, uStreak: { value: reduce ? 0 : 1 },
  };
  const skyGeo = new THREE.BufferGeometry();
  skyGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyU, depthWrite: false, depthTest: false, fog: false, toneMapped: false,
    defines: { OCT: desktop ? 4 : 3, WOCT: desktop ? 2 : 1 },
    vertexShader: /* glsl */`
      varying vec2 vNdc;
      void main(){ vNdc = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }`,
    fragmentShader: /* glsl */`
      precision highp float;
      uniform mat4 uIVP; uniform float uTime, uNeb, uStars, uWarm, uCold, uK, uLevel, uPix, uStreak; uniform vec2 uPortal;
      varying vec2 vNdc;
      ${NOISE}
      float fbm(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < OCT; i++){ s += a * vnoise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s; }
      float fbmW(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < WOCT; i++){ s += a * vnoise(p); p = p * 2.11 + vec3(4.1, 1.3, 7.7); a *= 0.5; } return s / (1.0 - pow(0.5, float(WOCT))); }
      float ridged(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < OCT - 1; i++){ float n = 1.0 - abs(2.0 * vnoise(p) - 1.0); s += a * n * n; p = p * 2.07 + vec3(3.3, 0.7, 5.9); a *= 0.5; } return s; }
      vec3 rayAt(vec2 ndc){ vec4 w = uIVP * vec4(ndc, 1.0, 1.0); return normalize(w.xyz / w.w - cameraPosition); }
      vec3 hue(vec3 c, float a){ // rotate around the grey axis
        const vec3 k = vec3(0.57735); float ca = cos(a);
        return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
      }
      // one star per cube cell, slightly square (Chebyshev distance), twinkling
      vec3 starLayer(vec3 d, float scale, float dens, float bright){
        vec3 p = d * scale, c = floor(p), h = h33(c);
        if (h.x > dens) return vec3(0.0);
        vec3 sd = normalize(c + 0.3 + 0.4 * h33(c + 17.1));
        vec3 df = (d - sd) * scale;
        float m = max(max(abs(df.x), abs(df.y)), abs(df.z));
        float px = uPix * scale;
        float size = max(px * 0.75, (0.025 + 0.06 * h.y * h.y * h.y));
        float core = 1.0 - smoothstep(size * 0.55, size + px * 0.6, m);
        float halo = exp(-m / (size * 1.6)) * 0.06;
        float tw = 0.6 + 0.4 * sin(uTime * (0.7 + h.z * 3.5) + h.y * 40.0);
        float b = (0.05 + 1.1 * pow(h.y, 7.0)) * tw * bright;
        vec3 col = h.z > 0.88 ? vec3(1.0, 0.62, 0.32) : (h.z > 0.5 ? vec3(0.78, 0.72, 1.0) : vec3(0.92, 0.9, 1.0));
        return col * (core + halo) * b;
      }
      vec3 stars(vec3 d, float band){
        vec3 s = starLayer(d, 55.0, 0.3 + band * 0.3, 1.0);
        s += starLayer(d.yzx, 140.0, 0.2 + band * 0.55, 0.35);
        return s;
      }
      void main(){
        vec3 d = rayAt(vNdc);
        // galactic band: a tilted great circle arcing over the corridor
        vec3 G = normalize(vec3(0.62, -0.42, 0.66));
        float gd = dot(d, G);
        float band = exp(-gd * gd / 0.035);
        float bandCore = exp(-gd * gd / 0.004);

        // domain-warped nebula
        vec3 p = d * 2.3 + vec3(0.0, 0.0, uTime * 0.006);
        vec3 q = vec3(fbmW(p + vec3(0.0, 1.3, 2.1)), fbmW(p + vec3(5.2, 1.3, 2.8)), fbmW(p + vec3(1.7, 9.2, 4.1)));
        float n = fbm(p * 1.3 + 2.2 * q);
        float dust = ridged(p * 2.4 + q * 1.6);
        float neb = smoothstep(0.32, 0.85, n);
        float wisp = smoothstep(0.55, 0.95, n);

        vec3 indigo = vec3(0.010, 0.006, 0.040), violet = vec3(0.085, 0.025, 0.24), lav = vec3(0.30, 0.20, 0.55);
        vec3 amber = vec3(0.55, 0.22, 0.05), cold = vec3(0.05, 0.09, 0.22);
        vec3 col = mix(indigo, violet, neb) * (0.35 + 0.9 * q.x);
        col += lav * wisp * wisp * 0.35;
        col += mix(violet * 0.6, lav * 0.5, q.y) * band * (0.35 + 0.8 * neb);
        col += mix(lav, amber, 0.35 + 0.65 * uWarm) * bandCore * (0.25 + 0.5 * n) * 0.55;
        col += amber * uWarm * smoothstep(0.6, 0.95, q.z) * neb * 0.25;
        col = mix(col, cold * (0.4 + neb), uCold * 0.6);
        // ridged dark dust lanes cut through the band
        float lane = smoothstep(0.35, 0.75, dust) * (0.35 + 0.65 * band);
        col *= 1.0 - 0.85 * lane;
        // near-black below the walls' horizon, gentle falloff toward the zenith
        float elev = d.y;
        col *= smoothstep(-0.25, 0.12, elev) * (0.75 + 0.25 * smoothstep(0.9, 0.3, elev));
        col *= uNeb * 0.45 * (1.0 + uLevel * 0.6);

        // stars; during a warp they stretch radially away from the portal
        vec3 st = stars(d, band) * (1.0 - 0.75 * lane);
        if (uK * uStreak > 0.01) {
          vec2 dir = vNdc - uPortal;
          for (int i = 1; i <= 7; i++){
            float f = float(i) / 7.0;
            vec3 dd = rayAt(vNdc - dir * uK * 0.16 * f);
            st = max(st, stars(dd, band) * (1.0 - f * 0.6));
          }
          st *= 1.0 + uK * 1.5;
        }
        col += st * uStars * smoothstep(-0.2, 0.05, elev);

        col = max(hue(col, uK * 1.1 * uStreak + uWarm * -0.25), 0.0);
        col += vec3(0.0016, 0.0004, 0.0024); // matches the #040106 base
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(skyGeo, skyMat);
  sky.frustumCulled = false; sky.renderOrder = -1000; sky.name = 'fx-sky';
  sky.onBeforeRender = (r, sc, camera) => {
    skyU.uIVP.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    skyU.uPix.value = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov || 64) / 2) / Math.max(1, r.domElement.height);
  };
  scene.add(sky);

  // shared face helpers for the instanced voxel structures
  const FACE = /* glsl */`
    // pick the two in-face coordinates (u horizontal-ish, v) + their half extents from the box-local normal
    void faceCoords(vec3 n, vec3 L, vec3 S, out vec2 fc, out vec2 hf){
      vec3 a = abs(n);
      if (a.x > 0.5){ fc = L.zy; hf = S.zy * 0.5; }
      else if (a.y > 0.5){ fc = L.xz; hf = S.xz * 0.5; }
      else { fc = L.xy; hf = S.xy * 0.5; }
    }
  `;
  const INST_VS_HEAD = /* glsl */`
    attribute vec4 aData;
    varying vec3 vL; varying vec3 vS; varying vec3 vN; varying vec4 vD; varying vec3 vW;
  `;

  // ─────────────────────────── 2. Ring-world halo ───────────────────────────
  const RING_R = 90, RING_DIST = 172;
  const ringN = desktop ? 1800 : 600;
  const segs = desktop ? 300 : 150;
  const ringGeo = new THREE.BoxGeometry(1, 1, 1);
  const ringData = new Float32Array(ringN * 4);
  const ring = new THREE.InstancedMesh(ringGeo, null, ringN);
  {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), scl = new THREE.Vector3(), z = new THREE.Vector3(0, 0, 1);
    const segLen = TAU * RING_R / segs;
    let i = 0;
    const put = (a, r, zz, sx, sy, sz, kind) => {
      if (i >= ringN) return;
      pos.set(Math.cos(a) * r, Math.sin(a) * r, zz); q.setFromAxisAngle(z, a); scl.set(sx, sy, sz);
      ring.setMatrixAt(i, m.compose(pos, q, scl));
      ringData.set([((a / TAU) % 1 + 1) % 1, kind, Math.random(), Math.random()], i * 4); i++;
    };
    for (let s = 0; s < segs; s++) put((s + 0.5) / segs * TAU, RING_R, 0, 3.2, segLen * 0.94, 7, 0);
    const per = Math.floor((ringN - segs) / segs);
    for (let s = 0; s < segs; s++) {
      for (let g = 0; g < per; g++) {
        const a = (s + Math.random()) / segs * TAU, side = Math.random();
        if (side < 0.35) put(a, RING_R + 1.6 + Math.random() * 1.2, (Math.random() - 0.5) * 6, 1 + Math.random() * 2.5, segLen * (0.3 + Math.random() * 1.2), 1 + Math.random() * 4, 1);
        else if (side < 0.6) put(a, RING_R - 1.6 - Math.random() * 1.0, (Math.random() - 0.5) * 6, 0.8 + Math.random() * 1.5, segLen * (0.3 + Math.random()), 1 + Math.random() * 3, 1);
        else put(a, RING_R + (Math.random() - 0.5) * 2.4, (Math.random() < 0.5 ? -1 : 1) * (3.6 + Math.random() * 0.8), 0.6 + Math.random() * 2, segLen * (0.4 + Math.random() * 1.4), 0.6 + Math.random() * 1.6, 2);
      }
    }
    while (i < ringN) put(Math.random() * TAU, RING_R + 2 + Math.random() * 2, 0, 0.6, 1.0, 1.0, 1);
    ring.instanceMatrix.needsUpdate = true;
  }
  ringGeo.setAttribute('aData', new THREE.InstancedBufferAttribute(ringData, 4));
  const ringU = {
    uTime: { value: 0 }, uScroll: { value: 0 }, uLit: { value: 0.1 }, uWarm: { value: 0 }, uCold: { value: 0 },
    uViolet: { value: C.violet }, uAmber: { value: C.amber }, uLav: { value: C.lav },
  };
  ring.material = new THREE.ShaderMaterial({
    uniforms: ringU, fog: false, toneMapped: false,
    vertexShader: /* glsl */`
      ${INST_VS_HEAD}
      void main(){
        vS = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vL = position * vS; vN = normal; vD = aData;
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0); vW = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime, uScroll, uLit, uWarm, uCold; uniform vec3 uViolet, uAmber, uLav;
      varying vec3 vL; varying vec3 vS; varying vec3 vN; varying vec4 vD; varying vec3 vW;
      ${NOISE}
      ${FACE}
      void main(){
        vec2 fc, hf; faceCoords(vN, vL, vS, fc, hf);
        vec2 e2 = hf - abs(fc); float edge = exp(-min(e2.x, e2.y) * 5.0);
        float ang = vD.x * 6.28318;
        // window grid
        vec2 g = (fc + hf) / vec2(1.1, 1.1); vec2 cell = floor(g), fr = fract(g);
        float win = step(0.2, fr.x) * step(fr.x, 0.8) * step(0.22, fr.y) * step(fr.y, 0.78);
        float on = step(0.42, h12(cell + vD.z * 97.0));
        // emissive bands scrolling along the ring
        float band = pow(0.5 + 0.5 * sin(ang * 22.0 - uScroll), 8.0);
        float pulse = smoothstep(0.9, 1.0, sin(ang * 3.0 + uScroll * 0.27));
        float spine = vD.y < 0.5 ? smoothstep(0.75, 1.0, 1.0 - abs(vL.z) / (vS.z * 0.5)) : 0.0;
        vec3 wc = mix(uLav * 0.8, uViolet * 1.2, vD.w);
        wc = mix(wc, uAmber, clamp(uWarm * 0.85 + step(0.9, vD.w) * 0.5, 0.0, 1.0));
        wc = mix(wc, vec3(0.45, 0.55, 1.0), uCold * 0.6);
        vec3 body = vec3(0.010, 0.006, 0.020) + uViolet * 0.012 * uLit;
        float e = win * on * (0.12 + band * 1.6 + pulse * 0.9) + edge * 0.10 + spine * (0.15 + band * 0.8);
        // a clean continuous light line along the inner rim: reads as one colossal halo
        float inner = (vD.y < 0.5 && vN.x < -0.5) ? exp(-abs(vL.z) * 1.6) : 0.0;
        e += inner * (0.35 + 0.5 * band);
        vec3 col = body + wc * e * uLit * 1.4;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  ring.frustumCulled = false; ring.name = 'fx-ring';
  scene.add(ring);
  // tilted resting pose: a colossal arc across the upper sky; aligned pose: the portal sits at its centre
  const ringRestPos = new THREE.Vector3(26, 48, PORTAL_CENTER.z - 160);
  const ringRestQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.95, 0.22, 0.35));
  const ringQ = new THREE.Quaternion(), ringAlignQ = new THREE.Quaternion(), spinQ = new THREE.Quaternion();
  const ringAlignPos = new THREE.Vector3(), tmpV = new THREE.Vector3(), tmpM = new THREE.Matrix4(), upV = new THREE.Vector3(0, 1, 0);
  const zAxis = new THREE.Vector3(0, 0, 1);
  let ringSpin = 0;

  // ─────────────────── 3. Data cathedral: monoliths + portal spires ───────────────────
  const monoN = desktop ? 300 : 120;
  const spireN = desktop ? 28 : 14;
  const SPIRE_C = new THREE.Vector3(0, 0, PORTAL_CENTER.z - 112);
  const monoGeo = new THREE.BoxGeometry(1, 1, 1);
  const monoData = new Float32Array(monoN * 4);
  const mono = new THREE.InstancedMesh(monoGeo, null, monoN);
  {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), scl = new THREE.Vector3(), y = new THREE.Vector3(0, 1, 0);
    const base = -12, CZ = -40;
    for (let i = 0; i < monoN; i++) {
      let x, z, w, d, h, kind;
      if (i < spireN) {
        const a = i / spireN * TAU + Math.random() * 0.2, r = 9 + Math.random() * 24;
        x = SPIRE_C.x + Math.cos(a) * r; z = SPIRE_C.z + Math.sin(a) * r;
        w = 1.4 + Math.random() * 2.2; d = w; h = 45 + Math.pow(Math.random(), 0.6) * 55 - r * 0.6; kind = 1;
      } else {
        // a wide arc biased to what the camera sees (looking down -z)
        let a, r, tries = 0;
        do {
          a = Math.PI + (Math.random() - 0.5) * TAU * 0.8; r = 70 + 80 * Math.pow(Math.random(), 0.8);
          x = Math.sin(a) * r; z = CZ + Math.cos(a) * r; tries++;
        } while (tries < 8 && Math.abs(x) < 30 && z < -150);   // keep the axis clear for the ring hero shot
        w = 3 + Math.random() * 7; d = 3 + Math.random() * 7;
        h = 14 + Math.pow(Math.random(), 1.8) * 66 * (0.6 + 0.4 * (r - 70) / 80); kind = 0;
        // inside the hero wedge (seen from the final stop) keep a low skyline so the ring reads clearly
        const wedge = Math.atan2(Math.abs(x), -(z + 50));
        if (z < -60 && wedge < 0.8) h = Math.min(h, 12 + 20 * Math.random() * (wedge / 0.8));
      }
      pos.set(x, base + h / 2, z); q.setFromAxisAngle(y, Math.random() * TAU); scl.set(w, h, d);
      mono.setMatrixAt(i, m.compose(pos, q, scl));
      monoData.set([h + base, kind, Math.random(), Math.random()], i * 4);
    }
    mono.instanceMatrix.needsUpdate = true;
  }
  monoGeo.setAttribute('aData', new THREE.InstancedBufferAttribute(monoData, 4));
  const monoU = {
    uTime: { value: 0 }, uRise: { value: 0 }, uLattice: { value: 0 }, uWarm: { value: 0 }, uCold: { value: 0 },
    uGlow: { value: 0.5 }, uScanPhase: { value: 0 }, uSpin: { value: 0 }, uSpire: { value: SPIRE_C }, uNeb: { value: 0 },
    uViolet: { value: C.violet }, uAmber: { value: C.amber }, uLav: { value: C.lav },
  };
  mono.material = new THREE.ShaderMaterial({
    uniforms: monoU, fog: false, toneMapped: false,
    vertexShader: /* glsl */`
      uniform float uRise, uSpin; uniform vec3 uSpire;
      ${INST_VS_HEAD}
      varying float vHF; varying float vLift;
      void main(){
        vS = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vL = position * vS; vN = normal; vD = aData; vHF = position.y + 0.5;
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        float r = clamp(uRise * 1.6 - aData.z * 0.6, 0.0, 1.0); r = r * r * (3.0 - 2.0 * r);
        vLift = (1.0 - r) * (vS.y + 14.0);
        wp.y -= vLift;
        if (aData.y > 0.5){
          vec2 o = wp.xz - uSpire.xz; float c = cos(uSpin), s = sin(uSpin);
          wp.xz = uSpire.xz + vec2(c * o.x - s * o.y, s * o.x + c * o.y);
        }
        vW = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime, uLattice, uWarm, uCold, uGlow, uScanPhase, uNeb; uniform vec3 uViolet, uAmber, uLav;
      varying vec3 vL; varying vec3 vS; varying vec3 vN; varying vec4 vD; varying vec3 vW;
      varying float vHF; varying float vLift;
      ${NOISE}
      ${FACE}
      void main(){
        vec3 an = abs(vN);
        float topY = vD.x - vLift;
        float wy = vW.y;
        vec3 body = vec3(0.007, 0.004, 0.014);
        bool cap = an.y > 0.5;
        float u = an.x > 0.5 ? vL.z : vL.x;
        float hu = (an.x > 0.5 ? vS.z : vS.x) * 0.5;
        float eU = hu - abs(u);
        float edge = cap ? 0.0 : exp(-eU * 2.6);
        float spire = vD.y;
        // light lines scanning up the towers
        float sc = fract(wy * 0.03 - uScanPhase * (0.6 + vD.w * 0.8) + vD.z * 7.0);
        float scan = smoothstep(0.965, 0.995, sc) * (1.0 - smoothstep(0.995, 1.0, sc));
        // vertical strips
        float st = fract(u / 2.4 + vD.w);
        float strip = smoothstep(0.07, 0.0, abs(st - 0.5)) * smoothstep(0.2, 1.0, vHF);
        // lattice windows (chapter 3)
        vec2 g = vec2((u + hu) / 1.5, wy / 2.0); vec2 cell = floor(g), fr = fract(g);
        float win = step(0.18, fr.x) * step(fr.x, 0.82) * step(0.2, fr.y) * step(fr.y, 0.8);
        float lat = win * step(0.5, h12(cell + vD.z * 53.0 + floor(vN.xz * 3.0) * 7.0)) * step(0.5, eU);
        float rim = smoothstep(topY - 1.2, topY - 0.05, wy);
        // which towers carry light: sparse when cold
        float lit = step(vD.z, 1.0 - 0.6 * uCold) * (0.55 + 0.45 * vD.w);
        vec3 c = mix(uViolet * 1.1, uLav, step(0.8, vD.w) * 0.6 + spire * 0.4);
        c = mix(c, uAmber, clamp(uWarm * 0.75 + step(0.93, vD.z) * 0.6, 0.0, 1.0));
        c = mix(c, vec3(0.5, 0.62, 1.0), uCold * 0.7);
        float e = edge * 0.10 + scan * (0.3 + edge * 0.8) * (cap ? 0.0 : 1.0) + strip * 0.06 + lat * uLattice * 0.45 + rim * 0.35;
        e *= lit * uGlow * (1.0 + spire * 0.6);
        vec3 col = body + c * e;
        // grounded darkness at the base, height-fade into the nebula haze at the top
        col *= smoothstep(-6.0, 22.0, wy);
        vec3 haze = mix(vec3(0.018, 0.008, 0.045), vec3(0.04, 0.02, 0.012), uWarm) * (0.3 + 0.7 * uNeb);
        col = mix(col, haze + c * e * 0.5, smoothstep(35.0, 95.0, wy) * 0.45);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  mono.frustumCulled = false; mono.name = 'fx-monoliths';
  scene.add(mono);

  // ─────────────────────────── 4. Aurora curtains ───────────────────────────
  let aurora = null, aurU = null;
  const RIB = 3, RSEG = desktop ? 180 : 90;
  if (tier >= 2 || (tier === 0 && !ctx.coarse)) {
    const vCount = RIB * (RSEG + 1) * 2;
    const aUv = new Float32Array(vCount * 3), idx = [];
    let v = 0;
    for (let r = 0; r < RIB; r++) {
      const b = v;
      for (let s = 0; s <= RSEG; s++) for (let j = 0; j < 2; j++) { aUv.set([s / RSEG, j, r], v * 3); v++; }
      for (let s = 0; s < RSEG; s++) { const a = b + s * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(aUv, 3));
    g.setIndex(idx);
    aurU = { uTime: { value: 0 }, uI: { value: 0 }, uWarm: { value: 0 }, uViolet: { value: C.violet }, uAmber: { value: C.amber }, uLav: { value: C.lav } };
    aurora = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: aurU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false, toneMapped: false,
      vertexShader: /* glsl */`
        uniform float uTime;
        varying vec3 vP; varying float vR;
        ${NOISE}
        void main(){
          float u = position.x, v = position.y, r = position.z;
          float t = uTime;
          float x = mix(-190.0, 190.0, u);
          float zc = -98.0 - r * 26.0;
          float sway = sin(u * 4.0 + t * 0.11 + r * 2.1) * 22.0 + sin(u * 9.5 - t * 0.19 + r) * 7.0
                     + (vnoise(vec3(u * 6.0, t * 0.07, r * 3.0)) - 0.5) * 18.0;
          float h = 34.0 + 12.0 * sin(u * 5.0 + r * 1.7 + t * 0.05);
          vec3 p = vec3(x, 21.0 + r * 7.0 + v * h, zc + sway + v * 10.0 * sin(u * 3.0 + t * 0.13));
          vP = vec3(u, v, r); vR = r;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */`
        uniform float uTime, uI, uWarm; uniform vec3 uViolet, uAmber, uLav;
        varying vec3 vP; varying float vR;
        ${NOISE}
        void main(){
          float u = vP.x, v = vP.y, t = uTime;
          // vertical striations (rays), slowly drifting
          // voxel-quantised curtain: blocky vertical rays, stepped vertical gradient
          float uq = floor(u * 420.0) / 420.0;
          float vq = floor(v * 36.0) / 36.0;
          float s1 = vnoise(vec3(uq * 150.0 + t * 0.35, vR * 5.0, t * 0.08));
          float s2 = vnoise(vec3(uq * 38.0 - t * 0.2, vR * 3.0 + 9.0, t * 0.05));
          float rays = 0.12 + 1.6 * pow(s1, 3.0) + 0.6 * s2 * s2;
          // wavy bright lower hem, long fade upward; feather the ends
          float hem = 0.06 * sin(u * 31.0 + t * 0.4 + vR * 2.0) + 0.04 * sin(u * 77.0 - t * 0.7);
          float vv = vq - max(hem, 0.0);
          float prof = smoothstep(0.0, 0.05, vv) * (exp(-vv * 3.2) + 0.18 * (1.0 - vq));
          float ends = smoothstep(0.0, 0.14, u) * smoothstep(1.0, 0.86, u);
          float fold = 0.45 + 0.55 * pow(0.5 + 0.5 * sin(u * 19.0 + t * 0.25 + vR * 4.0), 2.0);
          vec3 c = mix(uLav, uViolet * 1.4, smoothstep(0.02, 0.3, vq));
          c = mix(c, uAmber * 1.1, smoothstep(0.35, 0.9, vq) * (0.6 + 0.4 * uWarm));
          float a = rays * prof * ends * fold * uI * (1.0 - vR * 0.22);
          gl_FragColor = vec4(c * a * 0.9, 1.0);
        }`,
    }));
    aurora.frustumCulled = false; aurora.renderOrder = -999; aurora.name = 'fx-aurora';
    scene.add(aurora);
  }

  // ─────────────────────────── per-frame ───────────────────────────
  let scan = 0;
  return {
    onChapter(i) { target = PRESETS[Math.max(0, Math.min(PRESETS.length - 1, i))]; },
    update(dt, t, s) {
      const kf = 1 - Math.exp(-dt * 1.8);
      for (const k of KEYS) P[k] += (target[k] - P[k]) * kf;
      const k = reduce ? 0 : s.k, lvl = s.level || 0, q = s.quality ?? 2;

      // sky
      skyU.uTime.value = t; skyU.uNeb.value = P.neb; skyU.uStars.value = P.stars; skyU.uWarm.value = P.warm;
      skyU.uCold.value = P.cold; skyU.uK.value = k; skyU.uLevel.value = lvl;
      skyU.uPortal.value.copy(s.portalNDC);

      // ring: spin, scroll, align to frame the portal in the final chapter
      ringSpin += dt * (reduce ? 0.004 : 0.012 + k * 0.9 + lvl * 0.03);
      ringU.uScroll.value += dt * (reduce ? 0.3 : 1.4 + k * 12 + lvl * 3);
      ringU.uTime.value = t; ringU.uLit.value = P.ring * (1 + lvl * 0.8); ringU.uWarm.value = P.warm; ringU.uCold.value = P.cold;
      tmpV.copy(PORTAL_CENTER).sub(s.camPos).normalize();
      ringAlignPos.copy(s.camPos).addScaledVector(tmpV, RING_DIST);
      tmpM.lookAt(ringAlignPos, s.camPos, upV);      // local +z faces the camera
      ringAlignQ.setFromRotationMatrix(tmpM);
      const al = P.align * P.align * (3 - 2 * P.align);
      ring.position.lerpVectors(ringRestPos, ringAlignPos, al);
      ringQ.slerpQuaternions(ringRestQ, ringAlignQ, al);
      spinQ.setFromAxisAngle(zAxis, ringSpin);
      ring.quaternion.multiplyQuaternions(ringQ, spinQ);

      // monoliths
      scan += dt * (0.25 + lvl * 1.6 + k * 2.0) * (reduce ? 0.4 : 1);
      monoU.uTime.value = t; monoU.uScanPhase.value = scan; monoU.uRise.value = P.rise;
      monoU.uLattice.value = P.lattice; monoU.uWarm.value = P.warm; monoU.uCold.value = P.cold; monoU.uNeb.value = P.neb;
      monoU.uGlow.value = P.glow * (1 + lvl * 0.6); monoU.uSpin.value = t * (reduce ? 0.004 : 0.02);
      mono.count = q >= 1 ? monoN : Math.floor(monoN * 0.6);
      mono.visible = P.rise > 0.003;

      // aurora
      if (aurora) {
        aurU.uTime.value = reduce ? t * 0.3 : t; aurU.uWarm.value = P.warm;
        aurU.uI.value = P.aur * (0.4 + lvl * 1.5);
        aurora.visible = P.aur > 0.01;
        aurora.geometry.setDrawRange(0, (q >= 1 ? RIB : 1) * RSEG * 6);
      }
    },
  };
}
