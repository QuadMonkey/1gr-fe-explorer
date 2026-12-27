// Renderer, studio lighting, materials and the post-processing chain.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';

// name: [colour, metalness, roughness, grain type, extra MeshPhysicalMaterial params]
// grain: 1 cast, 2 brushed, 3 orange peel, 4 weave, 0 none
const MATERIALS = {
  cast_alu: [0xd3d5d6, 0.95, 0.42, 1],
  machined_alu: [0xe4e6e8, 1, 0.22, 2],
  steel: [0xaaadb1, 1, 0.3, 2],
  dark_steel: [0x55585d, 0.95, 0.36, 1],
  stainless: [0xc2baad, 1, 0.28, 2],
  heatshield: [0xd0d2d1, 0.95, 0.4, 1],
  black_plastic: [0x141516, 0, 0.36, 3, { clearcoat: 0.35, clearcoatRoughness: 0.22 }],
  gloss_black: [0x0b0c0d, 0, 0.14, 0, { clearcoat: 1, clearcoatRoughness: 0.08 }],
  rubber: [0x141414, 0, 0.82, 3],
  black_paint: [0x101113, 0.2, 0.3, 3, { clearcoat: 0.5, clearcoatRoughness: 0.16 }],
  nylon: [0xcfc7ab, 0, 0.5, 3],
  copper: [0xb87352, 1, 0.34, 0],
  brass: [0xb59a5b, 1, 0.34, 0],
  connector_grey: [0x6d7275, 0, 0.55, 3],
  loom: [0x17181a, 0, 0.88, 4],
  cast_iron: [0x5a5b60, 0.85, 0.55, 1],
  gasket: [0x3c4146, 0.4, 0.6, 0],
  label_white: [0xdcdcd6, 0, 0.6, 0],
  orange: [0xd4641c, 0, 0.45, 3],
  yellow: [0xe5b013, 0, 0.4, 3],
};

// frequency (per scene unit = 100 mm), bump height, roughness variation
const GRAIN = { 1: [170, 0.00042, 0.06], 2: [140, 0.00025, 0.08], 3: [100, 0.0004, 0.04], 4: [22, 0.004, 0.08] };

export function createMaterial(name) {
  const [color, metalness, roughness, grain, extra] = MATERIALS[name] || [0x8a8d90, 0.6, 0.5, 0];
  const material = new THREE.MeshPhysicalMaterial({ color, metalness, roughness, side: THREE.DoubleSide, ...extra });
  material.name = name;
  material.userData.baseColor = material.color.clone();
  const rim = material.userData.rim = { value: 0 };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uRim = rim;
    let head = 'uniform float uRim;\n';
    if (grain) {
      const [freq, bump, rough] = GRAIN[grain];
      shader.uniforms.uGrain = { value: new THREE.Vector3(freq, bump, rough) };
      // Mesh-local position: the pattern travels with the part when exploded.
      shader.vertexShader = 'varying vec3 vObjPos;\n' + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position;');
      const coord = grain === 2 ? 'p * vec3(1.0, 0.08, 1.0)' : 'p';
      const field = grain === 4
        ? 'sin(q.x * 3.0 + q.z * 3.0) * sin(q.y * 3.0 - q.z * 3.0) * 0.5'
        : 'vnoise(q) - 0.5';
      head += `uniform vec3 uGrain;
varying vec3 vObjPos;
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float grainHeight(vec3 p) { vec3 q = ${coord} * uGrain.x; return ${field}; }\n`;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
float grainFade = 1.0 - smoothstep(0.6, 1.6, length(fwidth(vObjPos)) * uGrain.x);
float grainH = grainFade > 0.0 ? grainHeight(vObjPos) * grainFade : 0.0;
roughnessFactor = clamp(roughnessFactor + grainH * uGrain.z * 2.0, 0.04, 1.0);`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
  vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
  float det = dot(sx, r1);
  vec3 g = sign(det) * (dFdx(grainH) * r1 + dFdy(grainH) * r2) * uGrain.y;
  normal = normalize(abs(det) * normal - g);
}`);
    }
    shader.fragmentShader = head + shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += vec3(0.17, 0.62, 0.57) * uRim * pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 2.0);`);
  };
  material.customProgramCacheKey = () => `grain${grain}`;
  return material;
}

// Product-photo studio: dark room, big key softbox upper front-left (of the default view),
// thin strips for edge highlights, cool rim from behind.
function studioEnvironment(renderer) {
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(30, 32, 16), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.07, 0.07, 0.07), side: THREE.BackSide })));
  const panel = (w, h, intensity, x, y, z, tint = 0xffffff) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(intensity), side: THREE.DoubleSide }));
    mesh.position.set(x, y, z).setLength(16);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
  };
  panel(13, 10, 4.6, -8, 10, 9, 0xfff8f0); // key softbox
  panel(12, 8, 1.0, 0, 15, -2); // overhead fill
  panel(1.1, 20, 9, 15, 3, 3); // strip, right
  panel(0.9, 18, 6, -15, 2, -3); // strip, left
  panel(18, 0.8, 3, -6, -3, 14); // low horizontal strip, below the camera
  panel(1, 16, 5, 7, 3, -14, 0xbcd4ff); // cool rim strips, behind
  panel(1, 16, 3.5, -9, 4, -13, 0xdbe6fa);
  panel(9, 8, 1.0, 14, 1, -8); // soft side fill
  panel(6, 10, 0.5, 15, 2, 8); // right fill; behind the camera stays dark so flat faces keep shape
  panel(22, 22, 0.35, 0, -16, 0); // floor bounce
  const pmrem = new THREE.PMREMGenerator(renderer);
  const texture = pmrem.fromScene(scene, 0.004).texture;
  pmrem.dispose();
  return texture;
}

// Neutral graphite with a soft glow; main.js slides it to stay behind the engine.
function backdrop() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(256, 256, 0, 256, 256, 330);
  gradient.addColorStop(0, '#6c6c6e');
  gradient.addColorStop(0.3, '#515153');
  gradient.addColorStop(0.65, '#333335');
  gradient.addColorStop(1, '#242425');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 512, 512);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const QUAD_VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

// Scene render (MSAA, HalfFloat) plus a half-resolution depth-only ambient occlusion.
// GTAOPass is not part of the vendored addons, hence this small one.
class SceneAOPass extends Pass {
  constructor(scene, camera) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.ao = true;
    this.needsSwap = true;
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(1, 1) });
    this.aoTarget = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
    this.aoMaterial = new THREE.ShaderMaterial({
      uniforms: { tDepth: { value: this.target.depthTexture }, projection: { value: new THREE.Matrix4() }, inverse: { value: new THREE.Matrix4() }, texel: { value: new THREE.Vector2() } },
      vertexShader: QUAD_VERTEX,
      fragmentShader: `uniform sampler2D tDepth; uniform mat4 projection, inverse; uniform vec2 texel; varying vec2 vUv;
vec3 viewPos(vec2 uv) { vec4 p = inverse * vec4(vec3(uv, texture2D(tDepth, uv).x) * 2.0 - 1.0, 1.0); return p.xyz / p.w; }
void main() {
  if (texture2D(tDepth, vUv).x >= 1.0) { gl_FragColor = vec4(1.0); return; }
  vec3 p = viewPos(vUv);
  vec3 r = viewPos(vUv + vec2(texel.x, 0)) - p, l = p - viewPos(vUv - vec2(texel.x, 0));
  vec3 u = viewPos(vUv + vec2(0, texel.y)) - p, d = p - viewPos(vUv - vec2(0, texel.y));
  vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(d.z) ? u : d));
  float angle = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2832;
  float radius = 0.32, occlusion = 0.0;
  float screen = radius * projection[1][1] * 0.5 / -p.z;
  for (int i = 0; i < 16; i++) {
    float k = (float(i) + 0.5) / 16.0, a = angle + float(i) * 2.3999;
    vec2 uv = vUv + vec2(cos(a) * texel.x / texel.y, sin(a)) * screen * sqrt(k);
    vec3 v = viewPos(uv) - p;
    float len = length(v);
    occlusion += max(dot(n, v / max(len, 1e-4)) - 0.08, 0.0) * (1.0 - smoothstep(radius * 0.7, radius * 1.6, len));
  }
  gl_FragColor = vec4(vec3(pow(clamp(1.0 - occlusion / 16.0 * 2.4, 0.0, 1.0), 1.6)), 1.0);
}`,
    });
    this.composite = new THREE.ShaderMaterial({
      uniforms: { tColor: { value: this.target.texture }, tAO: { value: this.aoTarget.texture }, tDepth: { value: this.target.depthTexture }, nearFar: { value: new THREE.Vector2() }, texel: { value: new THREE.Vector2() }, strength: { value: 1 } },
      vertexShader: QUAD_VERTEX,
      fragmentShader: `uniform sampler2D tColor, tAO, tDepth; uniform vec2 texel, nearFar; uniform float strength; varying vec2 vUv;
float viewZ(vec2 uv) { return nearFar.x * nearFar.y / (nearFar.y - texture2D(tDepth, uv).x * (nearFar.y - nearFar.x)); }
void main() {
  float ao = 0.0, total = 1e-4, z = viewZ(vUv);
  for (int x = -1; x <= 2; x++) for (int y = -1; y <= 2; y++) {
    vec2 uv = vUv + (vec2(x, y) - 0.5) * texel;
    float w = 1.0 / (0.001 + abs(viewZ(uv) - z) * 30.0 / z);
    ao += texture2D(tAO, uv).r * w; total += w;
  }
  vec4 color = texture2D(tColor, vUv);
  gl_FragColor = vec4(color.rgb * mix(1.0, ao / total, strength), color.a);
}`,
    });
    this.quad = new FullScreenQuad(this.composite);
  }

  setSize(width, height) {
    this.target.setSize(width, height);
    const w = Math.max(1, width >> 1), h = Math.max(1, height >> 1);
    this.aoTarget.setSize(w, h);
    this.aoMaterial.uniforms.texel.value.set(1 / w, 1 / h);
    this.composite.uniforms.texel.value.set(1 / w, 1 / h);
  }

  render(renderer, writeBuffer) {
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.camera);
    this.composite.uniforms.strength.value = this.ao ? 1 : 0;
    if (this.ao) {
      this.aoMaterial.uniforms.projection.value.copy(this.camera.projectionMatrix);
      this.aoMaterial.uniforms.inverse.value.copy(this.camera.projectionMatrixInverse);
      this.quad.material = this.aoMaterial;
      renderer.setRenderTarget(this.aoTarget);
      this.quad.render(renderer);
    }
    this.composite.uniforms.nearFar.value.set(this.camera.near, this.camera.far);
    this.quad.material = this.composite;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
}

// Silhouette of the meshes on layer 1 (the selected part), about 2 px wide.
class OutlinePass extends Pass {
  constructor(scene, camera) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.active = false;
    this.mask = new THREE.WebGLRenderTarget(1, 1);
    this.white = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    this.material = new THREE.ShaderMaterial({
      uniforms: { tColor: { value: null }, tMask: { value: this.mask.texture }, texel: { value: new THREE.Vector2() }, outlined: { value: 0 } },
      vertexShader: QUAD_VERTEX,
      fragmentShader: `uniform sampler2D tColor, tMask; uniform vec2 texel; uniform float outlined; varying vec2 vUv;
void main() {
  vec4 color = texture2D(tColor, vUv);
  if (outlined > 0.5 && texture2D(tMask, vUv).r < 0.5) {
    float edge = 0.0;
    for (int i = 0; i < 8; i++) { float a = float(i) * 0.7854; edge = max(edge, texture2D(tMask, vUv + vec2(cos(a), sin(a)) * texel * 2.0).r); }
    color.rgb = mix(color.rgb, vec3(0.50, 0.88, 0.85), edge);
  }
  gl_FragColor = color;
}`,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setSize(width, height) {
    this.mask.setSize(width, height);
    this.material.uniforms.texel.value.set(1 / width, 1 / height);
  }

  render(renderer, writeBuffer, readBuffer) {
    if (this.active) {
      const { background } = this.scene, layers = this.camera.layers.mask;
      this.scene.background = null;
      this.scene.overrideMaterial = this.white;
      this.camera.layers.set(1);
      renderer.setRenderTarget(this.mask);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(this.scene, this.camera);
      this.camera.layers.mask = layers;
      this.scene.overrideMaterial = null;
      this.scene.background = background;
    }
    this.material.uniforms.outlined.value = this.active ? 1 : 0;
    this.material.uniforms.tColor.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
}

export function createStage(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  container.appendChild(renderer.domElement);
  renderer.domElement.tabIndex = 0;
  renderer.domElement.setAttribute('aria-label', 'Engine model. Arrow keys rotate, plus and minus zoom, R resets.');

  const scene = new THREE.Scene();
  scene.background = backdrop();
  scene.environment = studioEnvironment(renderer);
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 500);
  const rimLight = new THREE.DirectionalLight(0xd6e2f8, 0.6);
  rimLight.position.set(0.3, 0.5, -1);
  scene.add(rimLight);
  const key = new THREE.DirectionalLight(0xfff6ec, 2.0);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.radius = 5;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.03;
  scene.add(key, key.target);

  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }));
  const scenePass = new SceneAOPass(scene, camera);
  composer.addPass(scenePass);
  composer.addPass(new OutputPass());
  const outline = new OutlinePass(scene, camera);
  composer.addPass(outline);
  composer.addPass(new SMAAPass());

  // The rig is laid out for the three-quarter view; turnLights swings it with the camera.
  const KEY = new THREE.Vector3(-0.45, 0.75, 0.5).normalize(), RIM = new THREE.Vector3(0.3, 0.5, -1);
  const UP = new THREE.Vector3(0, 1, 0), HOME_YAW = Math.atan2(0.68, 0.78);
  let turn = 0, shadowCenter = new THREE.Vector3(), shadowRadius = 1;
  const placeKey = () => key.position.copy(KEY).applyAxisAngle(UP, turn).multiplyScalar(shadowRadius * 2).add(shadowCenter);
  const turnLights = (yaw) => {
    turn = yaw - HOME_YAW;
    scene.environmentRotation.y = turn;
    rimLight.position.copy(RIM).applyAxisAngle(UP, turn);
    placeKey();
  };

  const fitShadow = (center, radius) => {
    key.target.position.copy(center);
    shadowCenter.copy(center);
    shadowRadius = radius;
    placeKey();
    const c = key.shadow.camera;
    c.left = c.bottom = -radius;
    c.right = c.top = radius;
    c.near = radius * 0.5;
    c.far = radius * 3.5;
    c.updateProjectionMatrix();
    key.target.updateMatrixWorld();
  };

  let scale = 0;
  const setQuality = (ratio, ao, width, height) => {
    scenePass.ao = ao;
    const next = `${ratio}|${width}|${height}`;
    if (next === scale) return;
    scale = next;
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    composer.setPixelRatio(ratio);
    composer.setSize(width, height);
  };

  return { renderer, scene, camera, composer, outline, fitShadow, turnLights, setQuality };
}
