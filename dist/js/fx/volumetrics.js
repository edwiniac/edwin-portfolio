// ── Volumetrics ──────────────────────────────────────────────────────────────
// Visible, volumetric light — all faked with additive shaders (no THREE lights):
//   1. God rays (GPU Gems 3 radial scattering) toward the portal + the carried lamp   [slot 'light']
//      → publishes ctx.shared.brightTex (half-res bright pass of the scene) for other modules
//   2. Torch light cones + violet skylight shafts through the arch gaps (one draw call)
//   3. Ground fog: stacked fbm planes lit by torches, lamp and portal (one draw call)
//   4. Heat haze above lit torches (shared distortion pass)
//   5. Lens: anamorphic streaks + procedural ghosts / halo                              [slot 'lens']
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const NOISE = /* glsl */`
  float volHash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float volNoise(vec3 x){
    vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(volHash(i), volHash(i + vec3(1,0,0)), f.x), mix(volHash(i + vec3(0,1,0)), volHash(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(volHash(i + vec3(0,0,1)), volHash(i + vec3(1,0,1)), f.x), mix(volHash(i + vec3(0,1,1)), volHash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }`;

const FSQ_VERT = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export function install(ctx) {
  const { scene, cam, renderer, state: S, tier, reduce, coarse } = ctx;
  const mobile = tier < 2 || coarse;
  const TORCHES = S.torches;
  const NT = TORCHES.length; // 10

  // ═════════════════════════════════════════════════════════════════════════
  // 1. GOD RAYS
  // ═════════════════════════════════════════════════════════════════════════
  const rtOpts = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
  const rtBright = new THREE.WebGLRenderTarget(4, 4, rtOpts);
  const rtRays = new THREE.WebGLRenderTarget(4, 4, rtOpts);
  rtBright.texture.name = 'vol.bright';
  ctx.shared.brightTex = rtBright.texture;

  const brightMat = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null }, uThresh: { value: 0.55 }, uKnee: { value: 0.45 } },
    vertexShader: FSQ_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D tDiffuse; uniform float uThresh, uKnee; varying vec2 vUv;
      void main(){
        vec3 c = texture2D(tDiffuse, vUv).rgb;
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        float w = smoothstep(uThresh, uThresh + uKnee, l);
        gl_FragColor = vec4(min(c * w, vec3(12.0)), 1.0);
      }`,
    depthTest: false, depthWrite: false,
  });

  const raysMat = new THREE.ShaderMaterial({
    uniforms: {
      tBright: { value: rtBright.texture },
      uSrc0: { value: new THREE.Vector2(0.5, 0.5) }, uSrc1: { value: new THREE.Vector2(0.5, 0.5) },
      uS0: { value: 0 }, uS1: { value: 0 }, uN0: { value: 48 }, uN1: { value: 24 },
      uAsp: { value: 1 },
    },
    vertexShader: FSQ_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D tBright; uniform vec2 uSrc0, uSrc1; uniform float uS0, uS1, uAsp; uniform int uN0, uN1;
      varying vec2 vUv;
      float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
      // only light near the source scatters (keeps star fields / far sparks from smearing)
      vec3 march(vec2 src, int n, float density, float decay, float weight, float focus){
        vec2 delta = (vUv - src) * density / float(n);
        vec2 c = vUv - delta * hash12(gl_FragCoord.xy);
        float illum = 1.0; vec3 acc = vec3(0.0);
        for (int i = 0; i < 64; i++) {
          if (i >= n) break;
          c -= delta;
          vec2 inb = step(vec2(0.0), c) * step(c, vec2(1.0));
          vec2 ds = (c - src) * vec2(uAsp, 1.0);
          acc += texture2D(tBright, c).rgb * illum * weight * inb.x * inb.y * exp(-dot(ds, ds) * focus);
          illum *= decay;
        }
        return acc;
      }
      void main(){
        vec3 col = vec3(0.0);
        if (uS0 > 0.001) {
          vec3 r = march(uSrc0, uN0, 0.92, 0.965, 1.0 / float(uN0), 5.0);
          col += r * uS0 * vec3(0.82, 0.78, 1.0);
        }
        if (uS1 > 0.001) {
          vec2 d = (vUv - uSrc1) * vec2(uAsp, 1.0);
          float near = exp(-dot(d, d) * 3.0);   // the lamp's shafts stay local
          vec3 r = march(uSrc1, uN1, 0.55, 0.93, 1.0 / float(uN1), 12.0);
          col += r * uS1 * near * vec3(1.0, 0.72, 0.42);
        }
        gl_FragColor = vec4(col, 1.0);
      }`,
    depthTest: false, depthWrite: false,
  });

  const compMat = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null }, tRays: { value: rtRays.texture }, uGain: { value: 1 } },
    vertexShader: FSQ_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D tDiffuse, tRays; uniform float uGain; varying vec2 vUv;
      void main(){
        vec4 c = texture2D(tDiffuse, vUv);
        vec3 r = texture2D(tRays, vUv).rgb * uGain;
        r /= 1.0 + max(max(r.r, r.g), r.b) * 0.9;     // soft-clip: rays glow, never wash out
        // keep the text columns readable: soften rays toward the left/right thirds a touch
        float side = 1.0 - 0.25 * smoothstep(0.18, 0.5, abs(vUv.x - 0.5));
        gl_FragColor = vec4(c.rgb + r * side, c.a);
      }`,
    depthTest: false, depthWrite: false,
  });

  class GodRayPass extends Pass {
    constructor() {
      super();
      this.q = new FullScreenQuad(null);
      this.w = 4; this.h = 4; this.div = 2;
    }
    setSize(w, h) { this.w = w; this.h = h; this.resize(); }
    resize() {
      const w = Math.max(4, Math.round(this.w / this.div)), h = Math.max(4, Math.round(this.h / this.div));
      if (rtBright.width !== w || rtBright.height !== h) { rtBright.setSize(w, h); rtRays.setSize(w, h); }
      raysMat.uniforms.uAsp.value = this.w / Math.max(1, this.h);
    }
    render(renderer, writeBuffer, readBuffer) {
      const q = this.q;
      brightMat.uniforms.tDiffuse.value = readBuffer.texture;
      renderer.setRenderTarget(rtBright); q.material = brightMat; q.render(renderer);
      const on = raysMat.uniforms.uS0.value > 0.001 || raysMat.uniforms.uS1.value > 0.001;
      renderer.setRenderTarget(rtRays);
      if (on) { q.material = raysMat; q.render(renderer); }
      else renderer.clear(true, false, false);
      compMat.uniforms.tDiffuse.value = readBuffer.texture;
      compMat.uniforms.uGain.value = on ? 1 : 0;
      q.material = compMat;
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
      q.render(renderer);
    }
    dispose() { this.q.dispose(); }
  }
  const godPass = ctx.addPass(new GodRayPass(), 'light');

  // ═════════════════════════════════════════════════════════════════════════
  // 2. TORCH CONES + SKYLIGHT SHAFTS (one merged mesh, one draw call)
  // ═════════════════════════════════════════════════════════════════════════
  const pieces = [];
  const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _d = new THREE.Vector3(), _u = new THREE.Vector3(), _w = new THREE.Vector3();
  // frustum from top centre A (radius ra) to bottom centre B (radius rb)
  function frustum(A, B, ra, rb, segs, idx, kind, U, W) {
    const pos = [], aH = [], aU = [], index = [];
    for (let r = 0; r < 2; r++) {
      const C = r ? B : A, rad = r ? rb : ra;
      for (let i = 0; i <= segs; i++) {
        const ang = (i / segs) * Math.PI * 2 + (kind === 1 ? Math.PI / 4 : 0);
        const cr = kind === 1 ? Math.SQRT2 : 1;
        const cx = Math.cos(ang) * rad * cr, cz = Math.sin(ang) * rad * cr;
        pos.push(C.x + U.x * cx + W.x * cz, C.y + U.y * cx + W.y * cz, C.z + U.z * cx + W.z * cz);
        aH.push(r); aU.push(i / segs);
      }
    }
    for (let i = 0; i < segs; i++) {
      const a = i, b = i + 1, c = segs + 1 + i, d = segs + 2 + i;
      index.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(index); g.computeVertexNormals();
    const n = pos.length / 3;
    g.setAttribute('aH', new THREE.Float32BufferAttribute(aH, 1));
    g.setAttribute('aU', new THREE.Float32BufferAttribute(aU, 1));
    g.setAttribute('aIdx', new THREE.Float32BufferAttribute(new Array(n).fill(idx), 1));
    g.setAttribute('aKind', new THREE.Float32BufferAttribute(new Array(n).fill(kind), 1));
    pieces.push(g);
  }
  // torch cones: apex at the flame, opening downward and leaning into the corridor
  TORCHES.forEach((tc, i) => {
    const p = tc.flame.position, side = tc.side;
    _a.set(p.x - side * 0.45, p.y - 0.1, p.z);
    _b.set(p.x - side * 3.3, ctx.floorY + 0.05, p.z);
    _d.copy(_b).sub(_a).normalize();
    _w.set(0, 0, 1); _u.crossVectors(_d, _w).normalize(); _w.crossVectors(_u, _d).normalize();
    frustum(_a.clone(), _b.clone(), 0.1, 1.75, mobile ? 12 : 18, i, 0, _u.clone(), _w.clone());
  });
  // slanted skylight shafts through the gaps between the arches (arches every 9 from z=-2.5)
  const SHAFT_Z = [];
  for (let z = -2.5 - 4.5; z > ctx.PORTAL_Z + 2; z -= 9) SHAFT_Z.push(z);
  SHAFT_Z.forEach((z, i) => {
    const lean = i % 2 ? 1 : -1;
    _a.set(5.5 * lean + (i * 1.7 % 2) - 1, 17, z + 1.2);
    _b.set(-1.2 * lean + Math.sin(i * 2.3) * 1.5, ctx.floorY, z - 0.6);
    frustum(_a.clone(), _b.clone(), 1.0, 1.0, 4, -1 - (i % 4), 1, new THREE.Vector3(0.9 + (i % 3) * 0.2, 0, 0), new THREE.Vector3(0, 0, 1.6 + (i % 2) * 0.6));
  });

  // merge (manual — all pieces share layout)
  function mergeAll(list) {
    const names = ['position', 'normal', 'aH', 'aU', 'aIdx', 'aKind'];
    const g = new THREE.BufferGeometry();
    let vCount = 0, iCount = 0;
    list.forEach(p => { vCount += p.attributes.position.count; iCount += p.index.count; });
    names.forEach(nm => {
      const sz = list[0].attributes[nm].itemSize, arr = new Float32Array(vCount * sz);
      let off = 0; list.forEach(p => { arr.set(p.attributes[nm].array, off); off += p.attributes[nm].array.length; });
      g.setAttribute(nm, new THREE.BufferAttribute(arr, sz));
    });
    const idx = new Uint32Array(iCount); let io = 0, vo = 0;
    list.forEach(p => { const a = p.index.array; for (let i = 0; i < a.length; i++) idx[io++] = a[i] + vo; vo += p.attributes.position.count; p.dispose(); });
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    return g;
  }
  const beamGeo = mergeAll(pieces);
  const beamMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 }, uLit: { value: new Float32Array(NT) }, uMood: { value: 1 }, uSky: { value: 1 }, uK: { value: 0 },
      uFogD: { value: 0.011 },
    },
    vertexShader: /* glsl */`
      attribute float aH, aU, aIdx, aKind;
      uniform float uLit[${NT}];
      varying vec3 vWorld, vN; varying float vH, vU, vKind, vLit, vSeed;
      void main(){
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz; vN = normalize(mat3(modelMatrix) * normal);
        vH = aH; vU = aU; vKind = aKind;
        int ii = int(clamp(aIdx, 0.0, ${NT - 1}.0) + 0.5);
        vLit = aIdx >= 0.0 ? uLit[ii] : 0.0;
        vSeed = aIdx;
        vec4 mv = viewMatrix * w;
        gl_Position = projectionMatrix * mv;
        // depth bias toward the camera so wall stones the volume grazes don't slice it with hard edges
        float L = length(mv.xyz);
        float bias = min(aKind < 0.5 ? 1.8 : 1.0, max(0.0, L - 0.6));
        vec4 cb = projectionMatrix * vec4(mv.xyz * ((L - bias) / L), 1.0);
        gl_Position.z = cb.z / cb.w * gl_Position.w;
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime, uMood, uSky, uK, uFogD;
      varying vec3 vWorld, vN; varying float vH, vU, vKind, vLit, vSeed;
      ${NOISE}
      void main(){
        vec3 V = normalize(cameraPosition - vWorld);
        float ndv = abs(dot(normalize(vN), V));
        float dist = length(cameraPosition - vWorld);
        float fogF = exp(-pow(uFogD * dist, 2.0));
        vec3 col;
        if (vKind < 0.5) {
          // torch cone
          float edge = pow(ndv, 1.3);
          float along = pow(1.0 - vH, 2.2) * smoothstep(0.0, 0.05, vH);
          vec3 np = vWorld * vec3(0.9, 0.55, 0.9) + vec3(0.0, uTime * 0.35, uTime * 0.12);
          float n = volNoise(np) * 0.65 + volNoise(np * 2.3 + 7.1) * 0.35;
          // dusty streaks radiating from the flame
          float st = volNoise(vec3(vU * 22.0 + vSeed * 5.0, uTime * 0.25, vSeed));
          n *= 0.45 + 1.1 * st * st;
          float flick = 0.85 + 0.15 * sin(uTime * 9.0 + vSeed * 3.7) * sin(uTime * 13.1 + vSeed);
          float I = (0.02 + vLit * uMood * 0.32 * flick) * edge * along * (0.35 + 1.2 * n * n) * smoothstep(1.5, 6.0, dist);
          vec3 c = mix(vec3(0.30, 0.22, 0.75), vec3(1.0, 0.48, 0.14), vLit);
          col = c * I;
        } else {
          // skylight shaft (square section): soft across each face, fade at sky + floor
          float across = sin(fract(vU * 4.0) * 3.14159);
          across = pow(across, 1.4) * (0.35 + 0.65 * ndv);
          float along = smoothstep(0.0, 0.45, vH) * (1.0 - smoothstep(0.75, 1.0, vH));
          vec3 np = vWorld * vec3(0.35, 0.25, 0.35) + vec3(uTime * 0.05, -uTime * 0.18, 0.0);
          float n = volNoise(np) * 0.6 + volNoise(np * 2.7 + 3.0) * 0.4;
          float I = 0.07 * uSky * across * along * smoothstep(3.0, 16.0, dist) * (0.3 + 1.2 * n * n) * (1.0 + uK * 2.0);
          col = vec3(0.50, 0.36, 1.0) * I;
        }
        gl_FragColor = vec4(col * fogF, 1.0);
      }`,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    fog: false,
  });
  const beams = new THREE.Mesh(beamGeo, beamMat);
  beams.frustumCulled = false; beams.renderOrder = 12;
  scene.add(beams);

  // ═════════════════════════════════════════════════════════════════════════
  // 3. GROUND FOG
  // ═════════════════════════════════════════════════════════════════════════
  const LAYERS = mobile ? 2 : 4;
  const fogGeo = (() => {
    const pos = [], lay = [], index = [];
    const x0 = -8.6, x1 = 8.6, z0 = 4, z1 = ctx.PORTAL_Z - 3;
    for (let l = 0; l < LAYERS; l++) {
      const y = THREE.MathUtils.lerp(-0.4, 1.2, LAYERS > 1 ? l / (LAYERS - 1) : 0);
      const b = pos.length / 3;
      pos.push(x0, y, z0, x1, y, z0, x0, y, z1, x1, y, z1);
      lay.push(l, l, l, l);
      index.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aLayer', new THREE.Float32BufferAttribute(lay, 1));
    g.setIndex(index);
    return g;
  })();
  const torchPos = [];
  for (let i = 0; i < NT; i++) torchPos.push(new THREE.Vector4());
  const fogMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 }, uTorch: { value: torchPos }, uLamp: { value: new THREE.Vector4() },
      uPortal: { value: new THREE.Vector4(0, 3.8, ctx.PORTAL_Z, 1) }, uFogD: { value: 0.011 },
      uLayers: { value: LAYERS }, uOct: { value: mobile ? 3 : 4 }, uK: { value: 0 }, uWarm: { value: 0 },
    },
    vertexShader: /* glsl */`
      attribute float aLayer; varying vec3 vWorld; varying float vLayer;
      void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; vLayer = aLayer; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */`
      uniform float uTime, uFogD, uLayers, uK, uWarm; uniform int uOct;
      uniform vec4 uTorch[${NT}]; uniform vec4 uLamp; uniform vec4 uPortal;
      varying vec3 vWorld; varying float vLayer;
      ${NOISE}
      float fbm(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { if (i >= uOct) break; s += a * volNoise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s; }
      void main(){
        float L = vLayer / max(1.0, uLayers - 1.0);   // 0 low … 1 high
        vec3 p = vec3(vWorld.x * 0.16 + uTime * 0.045 + vLayer * 3.7, vLayer * 1.9 + uTime * 0.03, vWorld.z * 0.13 + uTime * (0.07 + uK * 1.5));
        float n = fbm(p);
        float dens = smoothstep(0.32, 0.75, n); dens *= dens * (1.0 - L * 0.5);
        if (dens < 0.003) discard;
        float edge = (1.0 - smoothstep(5.8, 8.6, abs(vWorld.x))) * (1.0 - smoothstep(-2.0, 4.0, vWorld.z)) * smoothstep(${(ctx.PORTAL_Z - 3).toFixed(1)}, ${(ctx.PORTAL_Z + 3).toFixed(1)}, vWorld.z);
        // fade planes seen edge-on (camera at the same height)
        float dy = abs(cameraPosition.y - vWorld.y);
        float view = smoothstep(0.2, 1.4, dy);
        float dist = length(cameraPosition - vWorld);
        float fogF = exp(-pow(uFogD * dist, 2.0));
        float nearF = smoothstep(1.5, 7.0, dist);
        // fake lighting
        float torch = 0.0;
        for (int i = 0; i < ${NT}; i++) {
          vec3 d = vWorld - uTorch[i].xyz; d.y *= 0.55;
          torch += uTorch[i].w * exp(-dot(d, d) * 0.09);
        }
        vec3 dl = vWorld - uLamp.xyz;
        float lamp = uLamp.w * exp(-dot(dl, dl) * 0.25);
        vec3 dp = vWorld - uPortal.xyz; dp.y *= 0.4;
        float portal = uPortal.w * (exp(-dot(dp, dp) * 0.035) + 0.08 * exp(-abs(dp.z) * 0.08));
        vec3 base = vec3(0.075, 0.045, 0.15) * (0.45 + 0.8 * n);
        vec3 col = base
          + vec3(0.85, 0.42, 0.14) * min(torch, 1.2) * 0.7
          + mix(vec3(0.5, 0.42, 0.85), vec3(0.8, 0.58, 0.4), uWarm * 0.6) * portal * 0.45 * (0.4 + n)
          + vec3(0.8, 0.5, 0.25) * lamp * 0.45;
        float a = dens * edge * view * nearF * fogF * (0.22 + 0.2 * min(1.0, torch + lamp + portal * 0.4)) * (1.0 - 0.45 * uWarm);
        gl_FragColor = vec4(col, a);
      }`,
    transparent: true, depthWrite: false, depthTest: true, fog: false, side: THREE.DoubleSide,
  });
  const fog = new THREE.Mesh(fogGeo, fogMat);
  fog.frustumCulled = false; fog.renderOrder = 10;
  scene.add(fog);

  // ═════════════════════════════════════════════════════════════════════════
  // 4. HEAT HAZE (shared distortion pass)
  // ═════════════════════════════════════════════════════════════════════════
  const haze = [];
  for (let i = 0; i < NT; i++) haze.push(new THREE.Vector4(0, 0, 0, 0.05));
  let hazeU = null;
  if (!reduce) {
    hazeU = ctx.addDistort({
      decl: /* glsl */`
        uniform vec4 uVolHaze[${NT}];
        float volHz(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453), b = fract(sin(dot(i + vec2(1,0), vec2(127.1, 311.7))) * 43758.5453);
          float c = fract(sin(dot(i + vec2(0,1), vec2(127.1, 311.7))) * 43758.5453), d = fract(sin(dot(i + vec2(1,1), vec2(127.1, 311.7))) * 43758.5453);
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }`,
      body: /* glsl */`
        for (int i = 0; i < ${NT}; i++) {
          vec4 h = uVolHaze[i];
          if (h.z < 1e-5) continue;
          vec2 d = (uv - h.xy) * vec2(asp, 1.0);
          d.y -= h.w * 1.1;                          // centre sits above the flame
          float m = exp(-(d.x * d.x) / (h.w * h.w * 0.22) - (d.y * d.y) / (h.w * h.w * 1.6));
          if (m < 0.01) continue;
          vec2 q = vec2(d.x / h.w * 3.0, d.y / h.w * 1.5 - uTime * 2.2) + float(i) * 7.3;
          vec2 o = vec2(volHz(q) - 0.5, volHz(q + 19.1) - 0.5);
          off += o * m * h.z;
        }`,
      uniforms: { uVolHaze: { value: haze } },
    });
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 5. LENS: anamorphic streaks + ghosts / halo
  // ═════════════════════════════════════════════════════════════════════════
  const streaksOn = tier >= 2;
  const rtS0 = new THREE.WebGLRenderTarget(4, 4, rtOpts), rtS1 = new THREE.WebGLRenderTarget(4, 4, rtOpts);
  const downMat = new THREE.ShaderMaterial({
    uniforms: { tSrc: { value: rtBright.texture }, uTexel: { value: new THREE.Vector2() } },
    vertexShader: FSQ_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
      void main(){
        vec3 c = texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb
               + texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
        c *= 0.25;
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        gl_FragColor = vec4(c * smoothstep(0.5, 2.2, l), 1.0);   // only the hottest points streak
      }`,
    depthTest: false, depthWrite: false,
  });
  const blurMat = new THREE.ShaderMaterial({
    uniforms: { tSrc: { value: null }, uStep: { value: 1 }, uTexel: { value: new THREE.Vector2() } },
    vertexShader: FSQ_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D tSrc; uniform float uStep; uniform vec2 uTexel; varying vec2 vUv;
      void main(){
        vec3 c = vec3(0.0); float wsum = 0.0;
        for (int i = -4; i <= 4; i++) {
          float w = exp(-float(i * i) * 0.12);
          c += texture2D(tSrc, vUv + vec2(float(i) * uStep * uTexel.x, 0.0)).rgb * w; wsum += w;
        }
        gl_FragColor = vec4(c / wsum * 1.12, 1.0);
      }`,
    depthTest: false, depthWrite: false,
  });
  const lensMat = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null }, tStreak: { value: rtS1.texture }, tBright: { value: rtBright.texture },
      uStreak: { value: 0 }, uSrc0: { value: new THREE.Vector2(0.5, 0.5) }, uSrc1: { value: new THREE.Vector2(0.5, 0.5) },
      uF0: { value: 0 }, uF1: { value: 0 }, uAsp: { value: 1 }, uTime: { value: 0 },
    },
    vertexShader: FSQ_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D tDiffuse, tStreak, tBright; uniform float uStreak, uF0, uF1, uAsp, uTime;
      uniform vec2 uSrc0, uSrc1; varying vec2 vUv;
      float lum(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
      float vis(vec2 p){
        vec2 o = vec2(0.012 / uAsp, 0.012);
        float l = max(lum(texture2D(tBright, p).rgb), 0.5 * (lum(texture2D(tBright, p + o).rgb) + lum(texture2D(tBright, p - o).rgb)
                + lum(texture2D(tBright, p + vec2(o.x, -o.y)).rgb) + lum(texture2D(tBright, p + vec2(-o.x, o.y)).rgb)));
        float inb = step(0.0, p.x) * step(p.x, 1.0) * step(0.0, p.y) * step(p.y, 1.0);
        return smoothstep(0.05, 0.9, l) * inb;
      }
      // soft rotated square (voxel aperture)
      float sq(vec2 d, float r, float rot){
        float c = cos(rot), s = sin(rot); d = mat2(c, -s, s, c) * d;
        float m = max(abs(d.x), abs(d.y));
        return (1.0 - smoothstep(r * 0.55, r, m)) * (0.55 + 0.45 * smoothstep(r * 0.6, r, m));
      }
      vec3 flare(vec2 src, float amt, vec3 tint){
        vec3 o = vec3(0.0);
        vec2 dir = vec2(0.5) - src;
        float rot = atan(dir.y, dir.x) + 0.785;
        vec2 uvA = (vUv - 0.5) * vec2(uAsp, 1.0);
        // ghosts along src → centre → beyond
        for (int i = 0; i < 5; i++) {
          float fi = float(i);
          float t = 0.45 + fi * 0.42 + (i == 2 ? 0.25 : 0.0);
          vec2 g = src + dir * t;
          vec2 d = (vUv - g) * vec2(uAsp, 1.0);
          float r = 0.02 + fract(fi * 0.618 + 0.21) * 0.06;
          vec3 c = vec3(0.5 + 0.5 * cos(6.28 * (fi * 0.19 + vec3(0.0, 0.33, 0.67)) + 3.6));
          c = mix(c, tint, 0.45);
          // tiny chromatic fringe: R larger, B smaller
          o += vec3(sq(d, r * 1.06, rot), sq(d, r, rot), sq(d, r * 0.94, rot)) * c * (0.16 - fi * 0.018);
        }
        // halo ring around the centre, brightest on the side facing away from the source
        vec2 sA = (src - 0.5) * vec2(uAsp, 1.0);
        float rr = length(uvA);
        float ring = exp(-pow((rr - 0.42) / 0.035, 2.0));
        float facing = max(0.0, dot(normalize(uvA + 1e-4), -normalize(sA + 1e-4)));
        o += vec3(0.55, 0.45, 1.0) * ring * pow(facing, 3.0) * 0.06;
        // starburst at the source
        vec2 ds = (vUv - src) * vec2(uAsp, 1.0);
        float ls = length(ds);
        float ang = atan(ds.y, ds.x);
        float rays = pow(abs(cos(ang * 2.0)), 40.0) + 0.5 * pow(abs(cos(ang * 3.0 + 0.4)), 60.0);
        o += tint * rays * exp(-ls * 16.0) * 0.1;
        return o * amt;
      }
            void main(){
        vec4 c = texture2D(tDiffuse, vUv);
        vec3 add = vec3(0.0);
        if (uStreak > 0.001) add += texture2D(tStreak, vUv).rgb * vec3(0.55, 0.42, 1.0) * uStreak;
        if (uF0 > 0.001) add += flare(uSrc0, uF0 * vis(uSrc0), vec3(0.78, 0.7, 1.0));
        if (uF1 > 0.001) add += flare(uSrc1, uF1 * vis(uSrc1), vec3(1.0, 0.7, 0.4));
        gl_FragColor = vec4(c.rgb + add, c.a);
      }`,
    depthTest: false, depthWrite: false,
  });

  class LensPass extends Pass {
    constructor() { super(); this.q = new FullScreenQuad(null); this.w = 4; this.h = 4; this.streaks = streaksOn; }
    setSize(w, h) {
      this.w = w; this.h = h;
      const sw = Math.max(4, Math.round(w / 8)), sh = Math.max(4, Math.round(h / 8));
      rtS0.setSize(sw, sh); rtS1.setSize(sw, sh);
      blurMat.uniforms.uTexel.value.set(1 / sw, 1 / sh);
      lensMat.uniforms.uAsp.value = w / Math.max(1, h);
    }
    render(renderer, writeBuffer, readBuffer) {
      const q = this.q;
      if (this.streaks && lensMat.uniforms.uStreak.value > 0.001) {
        downMat.uniforms.uTexel.value.set(0.5 / rtBright.width, 0.5 / rtBright.height);
        renderer.setRenderTarget(rtS0); q.material = downMat; q.render(renderer);
        // horizontal chain, widening each step: S0→S1→S0→S1
        q.material = blurMat;
        blurMat.uniforms.tSrc.value = rtS0.texture; blurMat.uniforms.uStep.value = 1.0; renderer.setRenderTarget(rtS1); q.render(renderer);
        blurMat.uniforms.tSrc.value = rtS1.texture; blurMat.uniforms.uStep.value = 3.0; renderer.setRenderTarget(rtS0); q.render(renderer);
        blurMat.uniforms.tSrc.value = rtS0.texture; blurMat.uniforms.uStep.value = 8.0; renderer.setRenderTarget(rtS1); q.render(renderer);
      }
      lensMat.uniforms.tDiffuse.value = readBuffer.texture;
      q.material = lensMat;
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
      q.render(renderer);
    }
    dispose() { this.q.dispose(); }
  }
  const lensPass = ctx.addPass(new LensPass(), 'lens');

  // ═════════════════════════════════════════════════════════════════════════
  // per-frame
  // ═════════════════════════════════════════════════════════════════════════
  const v = new THREE.Vector3();
  let portalFade = 0, lampFade = 0, lastQ = -1;
  const edgeFade = (x, y) => 1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(x), Math.abs(y)), 0.95, 1.5);

  function applyQuality(q) {
    lastQ = q;
    godPass.div = (tier < 2 || q < 2) ? 4 : 2;
    godPass.resize();
    const n0 = mobile ? 16 : (q >= 2 ? 48 : q === 1 ? 32 : 16);
    raysMat.uniforms.uN0.value = n0;
    raysMat.uniforms.uN1.value = mobile || q < 1 ? 12 : 24;
    lensPass.streaks = streaksOn && q >= 1;
    fogMat.uniforms.uOct.value = mobile || q < 2 ? 3 : 4;
    fog.visible = q >= 1 || !mobile;
  }

  return {
    update(dt, t, s) {
      if (s.quality !== lastQ) applyQuality(s.quality);

      // god rays
      const pOn = s.portalOn ? edgeFade(s.portalNDC.x, s.portalNDC.y) : 0;
      const lOn = s.lampOn ? edgeFade(s.lampNDC.x, s.lampNDC.y) : 0;
      const kf = 1 - Math.exp(-dt * 4);
      portalFade += (pOn - portalFade) * kf;
      lampFade += (lOn - lampFade) * kf;
      const str = s.moodPortal * (0.4 + s.warm * 0.4) + s.k * 1.5;
      const ru = raysMat.uniforms;
      ru.uSrc0.value.set(s.portalNDC.x * 0.5 + 0.5, s.portalNDC.y * 0.5 + 0.5);
      ru.uSrc1.value.set(s.lampNDC.x * 0.5 + 0.5, s.lampNDC.y * 0.5 + 0.5);
      ru.uS0.value = portalFade * str * 1.15;
      ru.uS1.value = lampFade * (0.55 + s.warm * 0.3 + s.level * 0.6) * (s.begun ? 1 : 0);

      // cones + shafts
      const bu = beamMat.uniforms;
      bu.uTime.value = t; bu.uLit.value.set(s.torchLit); bu.uMood.value = s.moodTorch;
      bu.uSky.value = (0.55 + 0.45 * s.moodTorch) * (1 - s.warm * 0.3); bu.uK.value = s.k;

      // fog
      const fu = fogMat.uniforms;
      fu.uTime.value = t; fu.uK.value = reduce ? 0 : s.k; fu.uWarm.value = s.warm;
      for (let i = 0; i < NT; i++) {
        const fp = TORCHES[i].flame.position;
        torchPos[i].set(fp.x - TORCHES[i].side * 0.8, fp.y, fp.z, s.torchLit[i] * (0.3 + 0.7 * s.moodTorch));
      }
      fu.uLamp.value.set(s.lamp.x, s.lamp.y, s.lamp.z, s.begun ? 0.9 + s.level : 0);
      fu.uPortal.value.w = (0.5 + s.warm * 0.3) * s.moodPortal + s.k * 0.6;

      // heat haze
      if (hazeU) {
        for (let i = 0; i < NT; i++) {
          const tc = TORCHES[i], h = haze[i];
          const lit = s.torchLit[i];
          if (lit < 0.02) { h.z = 0; continue; }
          v.copy(tc.flame.position); v.y += 0.15;
          const d = v.distanceTo(cam.position);
          v.project(cam);
          if (v.z > 1 || Math.abs(v.x) > 1.4 || Math.abs(v.y) > 1.4) { h.z = 0; continue; }
          h.x = v.x * 0.5 + 0.5; h.y = v.y * 0.5 + 0.5;
          h.w = Math.min(0.12, 1.6 / Math.max(d, 1));         // screen size (uv-height units)
          h.z = lit * s.moodTorch * 0.004 * Math.min(1.5, 12 / Math.max(d, 4));
        }
      }

      // lens
      const lu = lensMat.uniforms;
      lu.uTime.value = t;
      lu.uStreak.value = lensPass.streaks ? (0.45 + s.warm * 0.35 + s.k * 1.6) : 0;
      lu.uSrc0.value.copy(ru.uSrc0.value); lu.uSrc1.value.copy(ru.uSrc1.value);
      const spike = 1 + s.k * 3;
      lu.uF0.value = portalFade * (0.5 + s.warm * 0.6) * s.moodPortal * spike;
      lu.uF1.value = lampFade * 0.6 * spike * (s.begun ? 1 : 0);
    },
    onResize() {
      // composer.setSize → Pass.setSize handles the render targets; just re-derive sizes for the quality level
      godPass.resize();
    },
  };
}
