// ─────────────────────────────────────────────────────────────
// FX · surfaces — the things light lands on.
//   · a wet, voxel-tiled mirror floor (planar reflection of layer 1)
//   · the swarm turned holographic (fresnel rim, scanlines, glitch tear)
//   · a voxel shockwave + screen ripple on every chapter change
//   · click ripples on screen and on the wet floor
//   · the cinematic grade: ACES, lift/gamma/gain per chapter, split toning, lens dirt
// ─────────────────────────────────────────────────────────────
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const VIOLET = new THREE.Color('#7c3aed'), AMBER = new THREE.Color('#ffb066');

// ── Grade presets per chapter (lift is tiny: we are in linear light) ──
//   lift / gamma / gain (rgb), saturation, split-tone strength, contrast
const PRESETS = [
  { lift: [0.0010, 0.0000, 0.0025], gamma: [1.00, 0.98, 1.04], gain: [1.02, 0.99, 1.06], sat: 1.06, split: 0.85, con: 1.04 }, // Threshold
  { lift: [0.0006, 0.0002, 0.0025], gamma: [0.98, 1.00, 1.05], gain: [0.99, 1.00, 1.07], sat: 1.10, split: 0.80, con: 1.06 }, // Origin
  { lift: [0.0008, 0.0002, 0.0020], gamma: [1.00, 1.00, 1.02], gain: [1.04, 1.02, 1.04], sat: 1.08, split: 0.75, con: 1.08 }, // Works
  { lift: [0.0016, 0.0000, 0.0026], gamma: [1.02, 0.98, 1.03], gain: [1.06, 1.00, 1.03], sat: 1.12, split: 0.90, con: 1.06 }, // Craft
  { lift: [0.0008, 0.0002, 0.0030], gamma: [0.97, 0.97, 1.03], gain: [0.94, 0.94, 1.02], sat: 0.86, split: 1.05, con: 1.02 }, // Belief (quiet)
  { lift: [0.0018, 0.0006, 0.0014], gamma: [1.04, 1.00, 0.97], gain: [1.10, 1.02, 0.93], sat: 1.14, split: 1.00, con: 1.05 }, // Open Loop (warm)
];

// ── procedural lens dirt: soft smudges + hexagonal bokeh specks ──
function makeDirt(size = 512) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, size, size);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  g.globalCompositeOperation = 'lighter';
  // smudges (fingerprints / grease) — large, very soft
  for (let i = 0; i < 26; i++) {
    const x = rnd() * size, y = rnd() * size, r = size * (0.05 + rnd() * 0.18);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    const a = 0.05 + rnd() * 0.1;
    gr.addColorStop(0, `rgba(255,255,255,${a})`); gr.addColorStop(0.6, `rgba(255,255,255,${a * 0.4})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.save(); g.translate(x, y); g.rotate(rnd() * 3); g.scale(1, 0.4 + rnd() * 0.8); g.translate(-x, -y);
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); g.restore();
  }
  // a few wipe streaks
  g.lineCap = 'round';
  for (let i = 0; i < 7; i++) {
    g.strokeStyle = `rgba(255,255,255,${0.03 + rnd() * 0.04})`; g.lineWidth = 6 + rnd() * 22;
    g.beginPath(); const x = rnd() * size, y = rnd() * size;
    g.moveTo(x, y); g.quadraticCurveTo(x + (rnd() - 0.5) * 300, y + (rnd() - 0.5) * 300, x + (rnd() - 0.5) * 400, y + (rnd() - 0.5) * 200); g.stroke();
  }
  // hexagonal bokeh specks (aperture shaped dust)
  const hex = (x, y, r, a, ring) => {
    g.beginPath();
    for (let k = 0; k < 6; k++) { const t = k / 6 * Math.PI * 2 + 0.3; g[k ? 'lineTo' : 'moveTo'](x + Math.cos(t) * r, y + Math.sin(t) * r); }
    g.closePath();
    g.fillStyle = `rgba(255,255,255,${a})`; g.fill();
    if (ring) { g.strokeStyle = `rgba(255,255,255,${a * 1.6})`; g.lineWidth = Math.max(1, r * 0.12); g.stroke(); }
  };
  for (let i = 0; i < 90; i++) hex(rnd() * size, rnd() * size, 2 + rnd() * 5, 0.12 + rnd() * 0.3, false);
  for (let i = 0; i < 34; i++) hex(rnd() * size, rnd() * size, 8 + rnd() * 22, 0.03 + rnd() * 0.05, rnd() < 0.6);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

// ── GLSL helpers ──
const NOISE = /* glsl */`
  float sfHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float sfNoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
    return mix(mix(sfHash(i), sfHash(i+vec2(1,0)), f.x), mix(sfHash(i+vec2(0,1)), sfHash(i+vec2(1,1)), f.x), f.y); }
  float sfFbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++){ s += a*sfNoise(p); p = p*2.07 + 3.1; a *= 0.5; } return s; }
`;

// ─────────────────────────────────────────────────────────────
// Grade pass: ACES + LGG + saturation + split toning + lens dirt.
// ─────────────────────────────────────────────────────────────
const BrightShader = {
  // threshold + 4×4 box over a block of source texels → small, soft bright buffer
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
    void main(){
      vec3 s = vec3(0.0);
      for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++){
        vec2 o = (vec2(float(x), float(y)) - 1.5) * uTexel;
        vec3 c = texture2D(tSrc, vUv + o).rgb;
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        s += c * smoothstep(0.55, 2.2, l);
      }
      gl_FragColor = vec4(s / 16.0, 1.0);
    }`,
};

const GradeShader = {
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse, tBright, tDirt;
    uniform vec2 uBrightTexel;
    uniform float uExposure, uSat, uSplit, uCon, uDirt, uWarp, uWarm, uTime, uAspect;
    uniform vec3 uLift, uGamma, uGain;
    varying vec2 vUv;

    vec3 RRTAndODTFit(vec3 v){
      vec3 a = v * (v + 0.0245786) - 0.000090537;
      vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
      return a / b;
    }
    // identical to three's ACESFilmicToneMapping
    vec3 aces(vec3 color){
      const mat3 IN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
      const mat3 OUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
      color *= uExposure / 0.6;
      color = IN * color;
      color = RRTAndODTFit(color);
      color = OUT * color;
      return clamp(color, 0.0, 1.0);
    }
    float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

    void main(){
      vec3 hdr = texture2D(tDiffuse, vUv).rgb;

      // ── lens dirt, lit by what is bright around it (HDR, before the tone curve) ──
      if (uDirt > 0.001) {
        vec2 bo = uBrightTexel * 2.5;
        vec3 br = texture2D(tBright, vUv).rgb * 0.36
                + (texture2D(tBright, vUv + vec2(bo.x, 0.0)).rgb + texture2D(tBright, vUv - vec2(bo.x, 0.0)).rgb
                 + texture2D(tBright, vUv + vec2(0.0, bo.y)).rgb + texture2D(tBright, vUv - vec2(0.0, bo.y)).rgb) * 0.16;
        // the glass is square-ish; keep the dirt texture undistorted across aspect ratios
        vec2 duv = (vUv - 0.5) * vec2(uAspect, 1.0) / max(uAspect, 1.0) + 0.5;
        float dirt = texture2D(tDirt, duv).r;
        hdr += br * dirt * uDirt * vec3(1.0, 0.94, 1.06);
      }

      vec3 c = aces(hdr);

      // ── highlight roll-off: a gentle shoulder so hot cores stay creamy, not clipped ──
      float L = luma(c);
      c = mix(c, c / (1.0 + max(L - 0.78, 0.0) * 1.4), smoothstep(0.7, 1.0, L));

      // ── lift / gamma / gain ──
      c = uGain * (c + uLift * (1.0 - c));
      c = pow(max(c, 0.0), 1.0 / uGamma);

      // ── contrast around a dark pivot (keeps blacks deep, text areas readable) ──
      float pivot = 0.12;
      c = mix(c, pivot + (c - pivot) * uCon, step(vec3(pivot), c));

      // ── saturation ──
      L = luma(c);
      c = mix(vec3(L), c, uSat);

      // ── split toning: violet shadows, amber highlights ──
      vec3 shadowTint = mix(vec3(0.62, 0.42, 1.0), vec3(0.70, 0.45, 0.95), uWarm);
      vec3 highTint = mix(vec3(1.0, 0.86, 0.74), vec3(1.0, 0.78, 0.56), uWarm);
      float sh = (1.0 - smoothstep(0.0, 0.22, L)) * smoothstep(0.0, 0.02, L);
      float hi = smoothstep(0.35, 0.95, L);
      // tints are luma-normalised so toning shifts hue without lifting or dimming
      c = mix(c, c * shadowTint / luma(shadowTint), sh * 0.22 * uSplit);
      c = mix(c, c * highTint / luma(highTint), hi * 0.22 * uSplit);

      // ── warp: brief bleach + gain spike ──
      L = luma(c);
      c = mix(c, vec3(L) * vec3(0.96, 0.95, 1.05), uWarp * 0.55);
      c *= 1.0 + uWarp * 0.32;

      gl_FragColor = vec4(max(c, 0.0), 1.0);
    }`,
};

class GradePass extends Pass {
  constructor(ctx, dirtTex) {
    super();
    this.ctx = ctx;
    this.brightRT = new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType, depthBuffer: false });
    this.brightMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: BrightShader.vertexShader, fragmentShader: BrightShader.fragmentShader, depthTest: false, depthWrite: false,
    });
    this.uniforms = {
      tDiffuse: { value: null }, tBright: { value: this.brightRT.texture }, tDirt: { value: dirtTex },
      uBrightTexel: { value: new THREE.Vector2(1 / 64, 1 / 64) },
      uExposure: { value: 1.1 }, uSat: { value: 1 }, uSplit: { value: 1 }, uCon: { value: 1 }, uDirt: { value: 0.9 },
      uWarp: { value: 0 }, uWarm: { value: 0 }, uTime: { value: 0 }, uAspect: { value: 1 },
      uLift: { value: new THREE.Vector3() }, uGamma: { value: new THREE.Vector3(1, 1, 1) }, uGain: { value: new THREE.Vector3(1, 1, 1) },
    };
    this.mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: GradeShader.vertexShader, fragmentShader: GradeShader.fragmentShader,
      depthTest: false, depthWrite: false,
    });
    this.quadB = new FullScreenQuad(this.brightMat);
    this.quad = new FullScreenQuad(this.mat);
    this.ownBright = true;
  }
  setSize(w, h) {
    // bright buffer at 1/16: the 4×4 box covers each block, bilinear + 5 taps blur it further
    const bw = Math.max(8, Math.round(w / 16)), bh = Math.max(8, Math.round(h / 16));
    this.brightRT.setSize(bw, bh);
    this.brightMat.uniforms.uTexel.value.set(4 / w, 4 / h);
    this.uniforms.uAspect.value = w / Math.max(1, h);
  }
  render(renderer, writeBuffer, readBuffer) {
    const shared = this.ctx.shared;
    if (this.uniforms.uDirt.value > 0.001) {
      if (shared.brightTex && shared.brightTex.isTexture) {
        this.uniforms.tBright.value = shared.brightTex;
        const img = shared.brightTex.image;
        if (img && img.width) this.uniforms.uBrightTexel.value.set(1 / img.width, 1 / img.height);
      } else {
        this.brightMat.uniforms.tSrc.value = readBuffer.texture;
        renderer.setRenderTarget(this.brightRT);
        this.quadB.render(renderer);
        this.uniforms.tBright.value = this.brightRT.texture;
        this.uniforms.uBrightTexel.value.set(1 / this.brightRT.width, 1 / this.brightRT.height);
      }
    }
    this.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    this.quad.render(renderer);
  }
  dispose() { this.brightRT.dispose(); this.brightMat.dispose(); this.mat.dispose(); this.quad.dispose(); this.quadB.dispose(); }
}

// ─────────────────────────────────────────────────────────────
export function install(ctx) {
  const { scene, cam, renderer, swarmMat, swarmGroup, STOPS, tier, reduce } = ctx;
  const floorY = ctx.floorY ?? -0.5;
  const LAYER = ctx.LAYER_REFLECT ?? 1;

  // ═════════════ 1 · Wet mirror floor ═════════════
  const rtOpts = { type: THREE.HalfFloatType, depthBuffer: true, stencilBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
  const reflRT = new THREE.WebGLRenderTarget(16, 16, rtOpts);
  const mirrorCam = new THREE.PerspectiveCamera();
  mirrorCam.layers.set(LAYER);
  mirrorCam.matrixAutoUpdate = true;
  const texMat = new THREE.Matrix4();
  const _n = new THREE.Vector3(0, 1, 0), _planePt = new THREE.Vector3(0, floorY, 0);
  const _view = new THREE.Vector3(), _camPos = new THREE.Vector3(), _look = new THREE.Vector3(), _target = new THREE.Vector3();
  const _rot = new THREE.Matrix4(), _plane = new THREE.Plane(), _clip = new THREE.Vector4(), _q = new THREE.Vector4();
  const _clearCol = new THREE.Color();
  let reflScale = tier >= 2 ? 1 / 3 : 1 / 4;
  let reflFrame = 0, reflValid = false;

  function sizeRefl() {
    const v = renderer.getDrawingBufferSize(new THREE.Vector2());
    reflRT.setSize(Math.max(16, Math.round(v.x * reflScale)), Math.max(16, Math.round(v.y * reflScale)));
  }
  sizeRefl();

  const RIPPLES = 6;
  const floorUni = {
    tRefl: { value: reflRT.texture }, uTexMat: { value: texMat },
    uTime: { value: 0 }, uReflOn: { value: 0 }, uCamPos: { value: new THREE.Vector3() },
    uLamp: { value: new THREE.Vector3() }, uLampOn: { value: 0 }, uWarm: { value: 0 },
    uFogDensity: { value: 0.011 }, uReflGain: { value: 1 }, uRain: { value: reduce ? 0 : 1 },
    uRip: { value: Array.from({ length: RIPPLES }, () => new THREE.Vector4(0, 0, -100, 0)) }, // x, z, t0, amp
    uTexel: { value: new THREE.Vector2(1 / 16, 1 / 16) },
  };
  const floorMat = new THREE.ShaderMaterial({
    uniforms: floorUni,
    defines: { TAPS: tier >= 2 ? 5 : 3, RIPPLES },
    transparent: true, depthWrite: false, fog: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: /* glsl */`
      uniform mat4 uTexMat;
      varying vec4 vRefl; varying vec3 vWorld; varying float vViewZ;
      void main(){
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vRefl = uTexMat * w;
        vec4 mv = viewMatrix * w;
        vViewZ = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D tRefl; uniform float uTime, uReflOn, uReflGain, uLampOn, uWarm, uFogDensity, uRain;
      uniform vec3 uCamPos, uLamp; uniform vec4 uRip[RIPPLES]; uniform vec2 uTexel;
      varying vec4 vRefl; varying vec3 vWorld; varying float vViewZ;
      ${NOISE}
      // wetness of a 2×2 floor tile (tiles centred on odd x, odd z — matching world.js)
      float tileWet(vec2 tid){
        float h = sfHash(tid * 1.37 + 4.1);
        return h < 0.2 ? 0.25 : (h < 0.55 ? 0.65 : 1.0);
      }
      // procedural drip ripples: sparse rings on a jittered grid
      vec2 drips(vec2 p, float t){
        vec2 g = p * 1.6, id = floor(g), f = fract(g) - 0.5;
        vec2 n = vec2(0.0);
        float h = sfHash(id + 17.0);
        vec2 c = (vec2(sfHash(id + 3.0), sfHash(id + 9.0)) - 0.5) * 0.5;
        float ph = fract(t * (0.35 + h * 0.3) + h * 7.0);
        vec2 d = f - c; float r = length(d);
        float R = ph * 0.45;
        float ring = sin((r - R) * 60.0) * exp(-pow((r - R) * 16.0, 2.0)) * (1.0 - ph) * step(0.55, h);
        n += (r > 1e-4 ? d / r : vec2(0.0)) * ring;
        return n * 0.6;
      }
      void main(){
        vec2 p = vWorld.xz;
        // ── voxel puddle mask ──
        vec2 tid = floor((p + vec2(10.0, 0.0)) / 2.0);
        vec2 tf = fract((p + vec2(10.0, 0.0)) / 2.0);
        float wet = tileWet(tid);
        // water pools away from tile centres, gathers in the seams
        float pool = smoothstep(0.35, 0.75, sfFbm(p * 0.55 + tid * 3.3));
        wet = clamp(wet * mix(0.55, 1.15, pool), 0.0, 1.0);
        vec2 e = min(tf, 1.0 - tf);
        float seam = 1.0 - smoothstep(0.0, 0.035, min(e.x, e.y));
        wet = max(wet, seam * 0.95);
        // big slow puddles that span tiles
        wet *= mix(0.6, 1.0, smoothstep(0.3, 0.6, sfFbm(p * 0.12 + 11.0)));

        // ── surface normal perturbation (xz slope) ──
        float t = uTime;
        vec2 q = p * 1.3 + vec2(t * 0.05, -t * 0.08);
        float n0 = sfFbm(q), nx = sfFbm(q + vec2(0.08, 0.0)), nz = sfFbm(q + vec2(0.0, 0.08));
        vec2 slope = vec2(nx - n0, nz - n0) * 1.6 * (1.15 - wet * 0.6);  // drier = rougher
        slope += drips(p, t) * uRain * wet;
        for (int i = 0; i < RIPPLES; i++){
          vec4 R = uRip[i];
          float age = t - R.z;
          if (age > 0.0 && age < 3.0){
            vec2 d = p - R.xy; float r = length(d);
            float front = age * (2.2 + R.w * 2.5);
            float env = exp(-pow((r - front) * (1.6 / (0.4 + R.w)), 2.0)) * (1.0 - age / 3.0) * (1.0 - age / 3.0);
            slope += (r > 1e-4 ? d / r : vec2(0.0)) * sin((r - front) * 9.0) * env * (0.5 + R.w);
          }
        }
        vec3 N = normalize(vec3(-slope.x * 0.35, 1.0, -slope.y * 0.35));

        // ── reflection (projected, distorted, smeared vertically like a real wet floor) ──
        vec2 ruv = vRefl.xy / vRefl.w + N.xz * vec2(0.06, 0.09);
        vec3 refl = vec3(0.0);
        float wsum = 0.0;
        float smear = mix(6.0, 2.0, wet);
        for (int k = 0; k < TAPS; k++){
          float fk = float(k) - float(TAPS - 1) * 0.5;
          float w = exp(-fk * fk * 0.35);
          refl += texture2D(tRefl, ruv + vec2(0.0, fk * uTexel.y * smear)).rgb * w;
          wsum += w;
        }
        refl /= wsum;
        refl *= uReflOn * uReflGain;

        // ── fresnel ──
        vec3 V = normalize(uCamPos - vWorld);
        float cosT = clamp(dot(N, V), 0.0, 1.0);
        float F = 0.04 + 0.96 * pow(1.0 - cosT, 5.0);
        float rs = wet * mix(0.55, 1.0, F) * 1.5;

        vec3 col = refl * rs;

        // ── carried-light glint (fake specular, no THREE lights) ──
        if (uLampOn > 0.001){
          vec3 Ld = uLamp - vWorld; float ld = length(Ld); Ld /= ld;
          vec3 H = normalize(Ld + V);
          float spec = pow(max(dot(N, H), 0.0), mix(40.0, 260.0, wet)) * (0.6 + 2.0 * wet);
          col += mix(vec3(1.0, 0.62, 0.32), vec3(1.0, 0.72, 0.42), uWarm) * spec * uLampOn * 5.0 / (1.0 + ld * ld * 0.06);
        }
        // a faint violet sheen on wet stone so puddles read even where nothing reflects
        col += vec3(0.05, 0.02, 0.12) * wet * F * 0.4;

        float fog = exp(-uFogDensity * uFogDensity * vViewZ * vViewZ);
        // wet stone darkens a touch (alpha), reflections add on top
        gl_FragColor = vec4(col * fog, wet * 0.28 * fog);
      }`,
  });
  const floorGeo = new THREE.PlaneGeometry(18, 68, 1, 1);
  floorGeo.rotateX(-Math.PI / 2);
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.position.set(0, floorY + 0.012, (4 + -64) / 2);
  floor.renderOrder = 5;
  floor.frustumCulled = false;
  scene.add(floor);
  let ripIdx = 0;
  function pushFloorRipple(x, z, amp, t) {
    floorUni.uRip.value[ripIdx].set(x, z, t, amp);
    ripIdx = (ripIdx + 1) % RIPPLES;
  }

  function renderReflection() {
    cam.updateMatrixWorld();
    _camPos.setFromMatrixPosition(cam.matrixWorld);
    _view.subVectors(_planePt, _camPos);
    if (_view.dot(_n) > 0) return false;           // camera below the floor
    _view.reflect(_n).negate().add(_planePt);
    _rot.extractRotation(cam.matrixWorld);
    _look.set(0, 0, -1).applyMatrix4(_rot).add(_camPos);
    _target.subVectors(_planePt, _look).reflect(_n).negate().add(_planePt);
    mirrorCam.position.copy(_view);
    mirrorCam.up.set(0, 1, 0).applyMatrix4(_rot).reflect(_n);
    mirrorCam.lookAt(_target);
    mirrorCam.near = cam.near; mirrorCam.far = cam.far;
    mirrorCam.updateMatrixWorld();
    mirrorCam.projectionMatrix.copy(cam.projectionMatrix);

    texMat.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    texMat.multiply(mirrorCam.projectionMatrix).multiply(mirrorCam.matrixWorldInverse);

    // oblique near plane = the floor, so nothing below it leaks in
    _plane.setFromNormalAndCoplanarPoint(_n, _planePt).applyMatrix4(mirrorCam.matrixWorldInverse);
    _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
    const pm = mirrorCam.projectionMatrix.elements;
    _q.x = (Math.sign(_clip.x) + pm[8]) / pm[0];
    _q.y = (Math.sign(_clip.y) + pm[9]) / pm[5];
    _q.z = -1.0;
    _q.w = (1.0 + pm[10]) / pm[14];
    _clip.multiplyScalar(2.0 / _clip.dot(_q));
    pm[2] = _clip.x; pm[6] = _clip.y; pm[10] = _clip.z + 1.0; pm[14] = _clip.w;
    mirrorCam.projectionMatrixInverse.copy(mirrorCam.projectionMatrix).invert();

    const prevRT = renderer.getRenderTarget();
    const prevBg = scene.background;
    const prevAuto = renderer.autoClear;
    renderer.getClearColor(_clearCol); const prevAlpha = renderer.getClearAlpha();
    const floorVis = floor.visible; floor.visible = false;
    scene.background = null;
    renderer.setClearColor(0x000000, 1);
    renderer.setRenderTarget(reflRT);
    renderer.autoClear = true;
    renderer.clear();
    renderer.render(scene, mirrorCam);
    renderer.setRenderTarget(prevRT);
    renderer.setClearColor(_clearCol, prevAlpha);
    renderer.autoClear = prevAuto;
    scene.background = prevBg;
    floor.visible = floorVis;
    return true;
  }

  // ═════════════ 2 · Holographic swarm ═════════════
  const holo = {
    uHoloTime: { value: 0 }, uHoloWarm: { value: 0 }, uHoloTear: { value: 0 }, uHoloTearY: { value: 0 }, uHoloGlitch: { value: reduce ? 0 : 1 },
  };
  if (swarmMat) {
    const prevOBC = swarmMat.onBeforeCompile;
    swarmMat.onBeforeCompile = (sh, r) => {
      if (prevOBC) prevOBC.call(swarmMat, sh, r);
      Object.assign(sh.uniforms, holo);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>
          uniform float uHoloTime, uHoloTear, uHoloTearY, uHoloGlitch;
          varying vec3 vHoloN; varying vec3 vHoloV; varying vec3 vHoloW; varying vec3 vHoloL; varying float vHoloBand;
          float hoHash(float n){ return fract(sin(n) * 43758.5453); }`)
        .replace('#include <project_vertex>', `#include <project_vertex>
          {
            vec3 hN = normal;
            vec4 hW = vec4(transformed, 1.0);
            #ifdef USE_INSTANCING
              hN = mat3(instanceMatrix) * hN;
              hW = instanceMatrix * hW;
            #endif
            hW = modelMatrix * hW;
            vHoloN = normalize(normalMatrix * hN);
            vHoloV = -mvPosition.xyz;
            vHoloW = hW.xyz;
            vHoloL = position;
            // glitch tear: a band sweeping down the figure shoves slices sideways
            float band = 1.0 - smoothstep(0.0, 0.55, abs(hW.y - uHoloTearY));
            float slice = floor(hW.y * 9.0 + floor(uHoloTime * 24.0));
            float shove = (hoHash(slice) - 0.5) * 2.0;
            vHoloBand = band * uHoloTear;
            gl_Position.x += shove * band * uHoloTear * uHoloGlitch * 0.09 * gl_Position.w;
          }`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform float uHoloTime, uHoloWarm, uHoloTear;
          varying vec3 vHoloN; varying vec3 vHoloV; varying vec3 vHoloW; varying vec3 vHoloL; varying float vHoloBand;`)
        .replace('#include <opaque_fragment>', `
          {
            vec3 hn = normalize(vHoloN); vec3 hv = normalize(vHoloV);
            float fres = pow(1.0 - abs(dot(hn, hv)), 2.2);
            // voxel edges glow: second-largest |local coord| near the face boundary
            vec3 al = abs(vHoloL);
            float mx = max(al.x, max(al.y, al.z)), mn = min(al.x, min(al.y, al.z));
            float mid = al.x + al.y + al.z - mx - mn;
            float edge = smoothstep(0.36, 0.49, mid);
            vec3 rim = mix(vec3(0.62, 0.42, 1.0), vec3(1.0, 0.66, 0.32), uHoloWarm);
            float scan = 0.78 + 0.22 * sin(vHoloW.y * 46.0 - uHoloTime * 5.0);
            float fine = 0.92 + 0.08 * sin(gl_FragCoord.y * 1.9);
            float shimmer = 0.5 + 0.5 * sin(dot(vHoloW, vec3(13.0, 7.0, 11.0)) + uHoloTime * 3.1 + fres * 9.0);
            vec3 base = outgoingLight * scan * fine;
            vec3 irid = mix(vec3(0.55, 0.7, 1.0), vec3(1.0, 0.55, 0.9), shimmer);
            outgoingLight = base * (0.9 + 0.25 * shimmer)
              + rim * (fres * 1.1 + edge * 0.85) * (0.75 + 0.25 * scan)
              + irid * fres * 0.18;
            // tear band: overexposed, chromatic, flickering
            float fl = step(0.5, fract(uHoloTime * 31.0 + vHoloW.y * 3.0));
            outgoingLight += vHoloBand * (vec3(0.5, 0.25, 1.0) * fl + vec3(0.9, 0.5, 0.2) * (1.0 - fl)) * 1.4;
            diffuseColor.a *= clamp(0.62 + 0.38 * max(fres, edge) + vHoloBand * 0.4, 0.0, 1.0) * (0.85 + 0.15 * scan);
          }
          #include <opaque_fragment>`);
    };
    const prevKey = swarmMat.customProgramCacheKey?.bind(swarmMat);
    swarmMat.customProgramCacheKey = () => (prevKey ? prevKey() : '') + '|surfaces-holo';
    swarmMat.needsUpdate = true;
  }
  let tearT = -10;

  // ═════════════ 3 · Chapter shockwave ═════════════
  const SHOCK_N = 96;
  const shockGeo = new THREE.InstancedBufferGeometry();
  const ug = ctx.unit || new THREE.BoxGeometry(1, 1, 1);
  shockGeo.index = ug.index;
  shockGeo.setAttribute('position', ug.attributes.position);
  shockGeo.setAttribute('normal', ug.attributes.normal);
  const aAng = new Float32Array(SHOCK_N), aSeed = new Float32Array(SHOCK_N);
  for (let i = 0; i < SHOCK_N; i++) {
    const outer = i < 64;
    const n = outer ? 64 : 32, j = outer ? i : i - 64;
    aAng[i] = (j / n) * Math.PI * 2 + (outer ? 0 : Math.PI / 32);
    aSeed[i] = (outer ? 0 : 1) + ((i * 0.6180339) % 1) * 0.999;   // integer part = ring id
  }
  shockGeo.setAttribute('aAng', new THREE.InstancedBufferAttribute(aAng, 1));
  shockGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aSeed, 1));
  shockGeo.instanceCount = SHOCK_N;
  const shockUni = { uProg: { value: 1 }, uCenter: { value: new THREE.Vector3() }, uR: { value: 9 }, uWarm: { value: 0 }, uTime: { value: 0 } };
  const shockMat = new THREE.ShaderMaterial({
    uniforms: shockUni, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    vertexShader: /* glsl */`
      attribute float aAng, aSeed;
      uniform float uProg, uR, uTime; uniform vec3 uCenter;
      varying float vFade; varying vec3 vL; varying float vRing; varying float vS;
      void main(){
        float ring = floor(aSeed), sd = fract(aSeed);
        float p = clamp(uProg - ring * 0.08, 0.0, 1.0);
        float ease = 1.0 - pow(1.0 - p, 3.0);
        float r = mix(0.4, uR * (ring > 0.5 ? 0.62 : 1.0), ease) * (0.94 + 0.12 * sd);
        float a = aAng + p * (ring > 0.5 ? -0.25 : 0.18);
        float s = (ring > 0.5 ? 0.13 : 0.22) * (0.75 + 0.5 * sd) * (1.0 - 0.55 * p);
        vec3 lp = position * vec3(s * 1.6, s * (0.7 + 1.4 * sd), s);
        // tangent-align each voxel to the ring
        float ca = cos(a), sa = sin(a);
        lp = vec3(ca * lp.z - sa * lp.x, lp.y, sa * lp.z + ca * lp.x);
        vec3 c = uCenter + vec3(ca * r, 0.0, sa * r);
        c.y += s * 0.5 + sin(p * 3.14159) * (0.12 + 0.55 * sd) * (ring > 0.5 ? 0.5 : 1.0);
        gl_Position = projectionMatrix * viewMatrix * vec4(c + lp, 1.0);
        vFade = (1.0 - p) * (1.0 - p) * smoothstep(0.0, 0.05, p) * step(uProg, 1.0 - 1e-4) ;
        vL = position; vRing = ring; vS = sd;
      }`,
    fragmentShader: /* glsl */`
      uniform float uWarm;
      varying float vFade; varying vec3 vL; varying float vRing; varying float vS;
      void main(){
        vec3 al = abs(vL);
        float mx = max(al.x, max(al.y, al.z)), mn = min(al.x, min(al.y, al.z));
        float edge = smoothstep(0.34, 0.49, al.x + al.y + al.z - mx - mn);
        vec3 vio = vec3(0.55, 0.36, 1.0), pale = vec3(0.85, 0.8, 1.0), amb = vec3(1.0, 0.62, 0.3);
        vec3 col = mix(mix(vio, pale, vS * 0.6), amb, vRing > 0.5 ? 0.35 + uWarm * 0.65 : uWarm * 0.7);
        col *= 0.7 + edge * 1.8;
        gl_FragColor = vec4(col * vFade * 1.15, 1.0);
      }`,
  });
  const shock = new THREE.Mesh(shockGeo, shockMat);
  shock.frustumCulled = false;
  shock.renderOrder = 22;
  shock.visible = false;
  shock.layers.enable(LAYER);
  scene.add(shock);
  let shockT0 = -10;
  const SHOCK_DUR = 1.2;

  // ═════════════ 3b/4 · screen distortion (shared pass) ═════════════
  const distUni = {
    uSurfShock: { value: new THREE.Vector4(0.5, 0.5, -100, 0) },             // x, y (uv), t0, strength
    uSurfClick: { value: Array.from({ length: 4 }, () => new THREE.Vector4(0.5, 0.5, -100, 0)) },
  };
  let distortOK = false;
  if (ctx.addDistort) {
    try {
      ctx.addDistort({
        decl: 'uniform vec4 uSurfShock; uniform vec4 uSurfClick[4];',
        body: /* glsl */`
          // chapter shockwave: a refracting ring with a chromatic fringe
          float sAge = uTime - uSurfShock.z;
          if (sAge > 0.0 && sAge < 1.1 && uSurfShock.w > 0.0) {
            vec2 d = uv - uSurfShock.xy; d.x *= asp;
            float r = length(d), R = sAge * 1.05;
            float x = (r - R) / (0.05 + sAge * 0.05);
            float ring = exp(-x * x) * x;                     // signed: compress then rarefy
            float fade = (1.0 - sAge / 1.1); fade *= fade;
            vec2 n = r > 1e-4 ? d / r : vec2(0.0); n.x /= asp;
            off += n * ring * 0.028 * fade * uSurfShock.w;
            ca += abs(ring) * 0.009 * fade * uSurfShock.w;
          }
          // click ripples
          for (int i = 0; i < 4; i++) {
            vec4 c = uSurfClick[i];
            float a = uTime - c.z;
            if (a > 0.0 && a < 0.8) {
              vec2 d = uv - c.xy; d.x *= asp;
              float r = length(d), R = a * 0.42;
              float x = (r - R) / 0.03;
              float w = exp(-x * x) * sin(x * 2.2);
              float f = 1.0 - a / 0.8; f *= f;
              vec2 n = r > 1e-4 ? d / r : vec2(0.0); n.x /= asp;
              off += n * w * 0.012 * f * c.w;
              ca += abs(w) * 0.004 * f * c.w;
            }
          }`,
        uniforms: distUni,
      });
      distortOK = true;
    } catch (e) { console.warn('[fx] surfaces distort', e); }
  }
  let clickIdx = 0;
  const _sw = new THREE.Vector3();

  // ═════════════ 5 · Grade ═════════════
  const dirtTex = makeDirt(512);
  const grade = new GradePass(ctx, dirtTex);
  {
    const v = renderer.getDrawingBufferSize(new THREE.Vector2());
    grade.setSize(v.x, v.y);
  }
  ctx.addPass(grade, 'grade');
  // The film pass adds grain + vignette tuned for pre-tonemap HDR. Run the grade (which now owns the tone curve)
  // just after film so film keeps its original look; every later addPass re-sorts by __rank, which keeps this.
  grade.__rank = 6.5;
  if (ctx.composer?.passes) ctx.composer.passes.sort((a, b) => (a.__rank ?? 0) - (b.__rank ?? 0));
  renderer.toneMapping = THREE.NoToneMapping;
  const gU = grade.uniforms;
  let gIdx = ctx.state?.chapter ?? 0;
  const _lift = new THREE.Vector3(), _gamma = new THREE.Vector3(), _gain = new THREE.Vector3();
  function presetAt(f) {
    const i0 = Math.max(0, Math.min(PRESETS.length - 1, Math.floor(f))), i1 = Math.min(PRESETS.length - 1, i0 + 1);
    const a = PRESETS[i0], b = PRESETS[i1], u = THREE.MathUtils.clamp(f - i0, 0, 1);
    _lift.set(a.lift[0] + (b.lift[0] - a.lift[0]) * u, a.lift[1] + (b.lift[1] - a.lift[1]) * u, a.lift[2] + (b.lift[2] - a.lift[2]) * u);
    _gamma.set(a.gamma[0] + (b.gamma[0] - a.gamma[0]) * u, a.gamma[1] + (b.gamma[1] - a.gamma[1]) * u, a.gamma[2] + (b.gamma[2] - a.gamma[2]) * u);
    _gain.set(a.gain[0] + (b.gain[0] - a.gain[0]) * u, a.gain[1] + (b.gain[1] - a.gain[1]) * u, a.gain[2] + (b.gain[2] - a.gain[2]) * u);
    gU.uSat.value = a.sat + (b.sat - a.sat) * u;
    gU.uSplit.value = a.split + (b.split - a.split) * u;
    gU.uCon.value = a.con + (b.con - a.con) * u;
  }
  presetAt(gIdx);

  // ═════════════ hooks ═════════════
  const _ndc = new THREE.Vector3(), _dir = new THREE.Vector3();

  return {
    update(dt, t, s) {
      const q = s.quality ?? 2;

      // ── floor ──
      floorUni.uTime.value = t;
      floorUni.uCamPos.value.copy(cam.position);
      floorUni.uWarm.value = s.warm;
      floorUni.uLamp.value.copy(s.lamp);
      floorUni.uLampOn.value += ((s.begun ? 1 : 0) - floorUni.uLampOn.value) * Math.min(1, dt * 2);
      if (scene.fog && scene.fog.density !== undefined) floorUni.uFogDensity.value = scene.fog.density;
      const wantScale = (tier >= 2 && q >= 2) ? 1 / 3 : 1 / 4;
      if (wantScale !== reflScale) { reflScale = wantScale; sizeRefl(); }
      floorUni.uTexel.value.set(1 / reflRT.width, 1 / reflRT.height);
      if (q <= 0) {
        floorUni.uReflOn.value = 0; reflValid = false;
      } else {
        reflFrame++;
        const everyOther = tier < 2 || q < 2;
        if (!everyOther || (reflFrame & 1) === 0 || !reflValid) {
          if (renderReflection()) reflValid = true;
        }
        floorUni.uReflOn.value = reflValid ? 1 : 0;
      }
      // the quiet chapter (torches dimmed) keeps its floor quieter too
      floorUni.uReflGain.value = 0.55 + 0.45 * (s.moodTorch ?? 1);
      floorUni.uRain.value = reduce ? 0 : (q >= 1 ? 1 : 0);

      // ── hologram ──
      holo.uHoloTime.value = t;
      holo.uHoloWarm.value = s.warm;
      const ta = t - tearT;
      if (ta >= 0 && ta < 0.8 && !reduce) {
        holo.uHoloTear.value = Math.sin((ta / 0.8) * Math.PI) * (0.6 + 0.4 * Math.random());
        // sweep from above the figure to below, in world y
        swarmGroup.getWorldPosition(_sw);
        const sc = swarmGroup.scale.y * 4;
        holo.uHoloTearY.value = _sw.y + sc * (1 - 2 * (ta / 0.8));
      } else holo.uHoloTear.value = 0;

      // ── shockwave ring ──
      const sa = t - shockT0;
      if (sa >= 0 && sa < SHOCK_DUR) {
        shock.visible = true;
        shockUni.uProg.value = sa / SHOCK_DUR;
        shockUni.uWarm.value = s.warm;
      } else if (shock.visible) { shock.visible = false; shockUni.uProg.value = 1; }

      // ── screen shock follows the swarm ──
      if (distortOK && t - distUni.uSurfShock.value.z < 1.2) {
        swarmGroup.getWorldPosition(_sw).project(cam);
        const sv = distUni.uSurfShock.value;
        if (_sw.z < 1) { sv.x = _sw.x * 0.5 + 0.5; sv.y = _sw.y * 0.5 + 0.5; }
      }

      // ── grade ──
      const target = s.chapter;
      gIdx += (target - gIdx) * Math.min(1, dt * 1.1);
      presetAt(gIdx);
      const k = reduce ? s.k * 0.4 : s.k;
      gU.uLift.value.copy(_lift);
      gU.uGamma.value.copy(_gamma);
      gU.uGain.value.copy(_gain);
      gU.uWarp.value = k;
      gU.uWarm.value = s.warm;
      gU.uTime.value = t;
      gU.uDirt.value = q <= 0 ? 0 : (tier >= 2 ? 0.75 : 0.5);
    },

    onChapter(i, prev) {
      if (i === prev) return;
      const t = performance.now() * 0.001;
      const st = STOPS[i] || STOPS[0];
      // ring blooms on the floor just ahead of where the camera will stand
      shockUni.uCenter.value.set(st.x * 0.6, floorY, st.z - 4.5);
      shockUni.uR.value = i === STOPS.length - 1 ? 7.5 : 8.5;
      shockT0 = t;
      shockUni.uProg.value = 0;
      pushFloorRipple(st.x * 0.6, st.z - 4.5, 1.0, t);
      tearT = t;
      if (distortOK && !reduce) {
        const sv = distUni.uSurfShock.value;
        swarmGroup.getWorldPosition(_sw).project(cam);
        sv.set(_sw.z < 1 ? _sw.x * 0.5 + 0.5 : 0.5, _sw.z < 1 ? _sw.y * 0.5 + 0.5 : 0.5, t, 1);
      }
    },

    onBurst(worldPt, cx, cy) {
      const t = performance.now() * 0.001;
      const w = window.innerWidth, h = window.innerHeight;
      if (distortOK && !reduce) {
        distUni.uSurfClick.value[clickIdx].set(cx / w, 1 - cy / h, t, 1);
        clickIdx = (clickIdx + 1) & 3;
      }
      // does the click ray reach the floor?
      _ndc.set((cx / w) * 2 - 1, -(cy / h) * 2 + 1, 0.5).unproject(cam);
      _dir.copy(_ndc).sub(cam.position).normalize();
      if (_dir.y < -1e-3) {
        const d = (floorY - cam.position.y) / _dir.y;
        if (d > 0 && d < 80) {
          const x = cam.position.x + _dir.x * d, z = cam.position.z + _dir.z * d;
          if (Math.abs(x) < 9 && z < 4 && z > -64) pushFloorRipple(x, z, reduce ? 0.15 : 0.45, t);
        }
      }
    },

    onResize() {
      sizeRefl();
      const v = renderer.getDrawingBufferSize(new THREE.Vector2());
      grade.setSize(v.x, v.y);
    },
  };
}
