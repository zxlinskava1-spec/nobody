import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import './style.css';
import {
  createDiagnosticsPanel,
  MODEL_FALLBACK_URL,
  MODEL_URL,
  readRendererInfo,
  type DiagnosticsPanel,
  type LargestMesh,
  type ModelCandidate,
  type ModelStats,
} from './diagnostics';

const app = document.getElementById('app');
if (!app) throw new Error('#app not found');

const diagnostics: DiagnosticsPanel = createDiagnosticsPanel(app, THREE.REVISION, {
  onToggleVertexColors: (ignore) => setIgnoreVertexColors(ignore),
  onToggleHelpers: (show) => setShowHelpers(show),
});

let renderer: THREE.WebGLRenderer;
try {
  // WebGL2 only. No WebGPU renderer.
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
} catch (err) {
  diagnostics.setError(`WebGL2 renderer could not start: ${String(err)}`);
  throw err;
}

renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x0b0d11, 1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
app.append(renderer.domElement);

const gl = renderer.getContext();
const info = readRendererInfo(
  renderer.domElement,
  // Literal label: constructor names change in minified builds.
  'WebGLRenderer',
  THREE.REVISION,
  gl instanceof WebGL2RenderingContext,
);
diagnostics.setRenderer(info);

// Report the ANGLE backend another way too: create a throwaway context that was not
// already initialized by Three.js, so WEBGL_debug_renderer_info is readable.
try {
  const probeCanvas = document.createElement('canvas');
  const probeGl = probeCanvas.getContext('webgl2');
  if (probeGl) {
    const dbg = probeGl.getExtension('WEBGL_debug_renderer_info');
    let vendor = info.vendor;
    let rendererString = info.renderer;
    if (dbg) {
      vendor = String(probeGl.getParameter(dbg.UNMASKED_VENDOR_WEBGL));
      rendererString = String(probeGl.getParameter(dbg.UNMASKED_RENDERER_WEBGL));
    }
    if (info.vendor === 'unknown' || info.renderer === 'unknown') {
      diagnostics.setAngles({
        vendor,
        rendererString,
        angle: info.angleBackend,
      });
    }
  }
} catch {
  // Debug extension unavailable; the panel keeps the values it has.
}

const scene = new THREE.Scene();
const bgColor = new THREE.Color(0x0b0d11);
scene.background = bgColor;
const fog = new THREE.Fog(0x0b0d11, 9, 22);
scene.fog = fog;

const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.05, 60);
camera.position.set(1.6, 1.45, 3.4);

// Dark studio light: soft fill plus one key light and one rim light. No shadow maps.
const hemi = new THREE.HemisphereLight(0xbfd0e6, 0x1a1c22, 1.1);
scene.add(hemi);

const key = new THREE.DirectionalLight(0xffffff, 2.2);
key.position.set(2.5, 4, 3);
scene.add(key);

const rim = new THREE.DirectionalLight(0x7fa8ff, 1.4);
rim.position.set(-3, 2.5, -2.5);
scene.add(rim);

// Fill light from the front-left so untextured parts do not crush to black.
const fill = new THREE.DirectionalLight(0xdfe8ff, 0.9);
fill.position.set(-2, 1.4, 2.6);
scene.add(fill);

// Studio image-based light (PMREM) for soft reflections on untextured PBR materials.
// Built once at startup. The render-on-demand loop does not touch it.
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.85;
pmrem.dispose();

// Floor grids: one for the dark studio, one for the soft slate background.
function makeGrid(center: number, lines: number, opacity: number): THREE.GridHelper {
  // 60 m floor with 0.5 m cells. Fog fades the far edge before it ends, so there is no
  // hard floor cutoff when the camera looks across the floor or the user pans.
  const g = new THREE.GridHelper(60, 120, center, lines);
  g.material.opacity = opacity;
  g.material.transparent = true;
  return g;
}
const darkGrid = makeGrid(0x3a4658, 0x232b38, 0.75);
const slateGrid = makeGrid(0x6f7885, 0x59616c, 0.6);
slateGrid.visible = false;
scene.add(darkGrid, slateGrid);

// Touch orbit controls: 1 finger rotates, 2 fingers pinch and pan.
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.rotateSpeed = 0.8;
controls.zoomSpeed = 0.9;
controls.panSpeed = 0.8;
controls.minDistance = 0.4;
controls.maxDistance = 9;
controls.maxPolarAngle = Math.PI * 0.495;
controls.target.set(0, 0.9, 0);
controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

// Pan clamp: keep the orbit target inside the body (roughly 0.1 m to 1.4 m for the
// 1.7 m rig), so panning cannot push the head or the feet out of view. The camera moves
// by the same amount, so zoom, angle and framing stay the same.
const TARGET_Y_MIN = 0.1;
const TARGET_Y_MAX = 1.4;
/** Free space kept above the head at the top of the frame. */
const HEAD_MARGIN = 0.08;
/** Bounding box of the grounded model, used by Reset View and double-tap recenter. */
let modelBounds: THREE.Box3 | null = null;
/** True while the Hand Close-up view is active; it skips the pan height clamp. */
let closeupView = false;

function constrainTargetAndFloor(): void {
  const target = controls.target;
  const offset = camera.position.clone().sub(target);
  const distance = offset.length();
  // The lower the target, the higher the model sits in the frame. On wide screens (small
  // camera distance) 0.1 m would push the head off the top, so the lower bound rises
  // until the top of the frame is above the head. On tall screens it stays at 0.1 m.
  const elevation = Math.atan2(offset.y, Math.hypot(offset.x, offset.z));
  const halfHeight = distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.cos(elevation);
  const keepHead = modelBounds ? modelBounds.max.y + HEAD_MARGIN - halfHeight : TARGET_Y_MIN;
  const yMin = Math.min(TARGET_Y_MAX, Math.max(TARGET_Y_MIN, keepHead));
  // The Hand Close-up view frames a low, close target; keep its height while it is active.
  const clampedY = closeupView ? target.y : THREE.MathUtils.clamp(target.y, yMin, TARGET_Y_MAX);
  const dy = clampedY - target.y;
  if (dy !== 0) {
    target.y = clampedY;
    camera.position.y += dy;
  }
  // The floor grid follows the pan target, so the floor always continues around the model.
  darkGrid.position.set(target.x, 0, target.z);
  slateGrid.position.set(target.x, 0, target.z);
}
controls.addEventListener('change', constrainTargetAndFloor);
controls.update();

// Render on demand: only draw when something changed. With damping, OrbitControls
// fires 'change' while it settles, so the loop stops by itself at rest. A bone pose,
// a morph value or a look change asks for one frame.
let frameHandle = 0;
const requestRender = (): void => {
  if (frameHandle === 0) frameHandle = requestAnimationFrame(draw);
};

function draw(): void {
  frameHandle = 0;
  controls.update();
  renderer.render(scene, camera);
}

controls.addEventListener('change', requestRender);
controls.addEventListener('start', requestRender);
controls.addEventListener('end', requestRender);

let diagCollapsedBeforeCloseup = false;

/** Collapse the diagnostics panel during Hand Close-up so it cannot cover the hand. */
function setDiagCollapsed(collapse: boolean, remember = false): void {
  const panel = app!.querySelector<HTMLElement>('.diag');
  const toggle = panel?.querySelector<HTMLButtonElement>('.diag-toggle');
  if (!panel || !toggle) return;
  if (collapse) {
    if (remember) diagCollapsedBeforeCloseup = panel.classList.contains('collapsed');
    if (!panel.classList.contains('collapsed')) toggle.click();
  } else if (!diagCollapsedBeforeCloseup && panel.classList.contains('collapsed')) {
    toggle.click();
  }
}

// Hand Close-up framing runs once the model is loaded: it centres on the left wrist and
// middle finger, and fits the hand even on tall screens with a narrow field of view.
function applyHandCloseup(): void {
  closeupView = true;
  setDiagCollapsed(true, true);
  const target = controls.target;
  const wrist = scene.getObjectByName('Hand_L')?.getWorldPosition(new THREE.Vector3());
  const finger = scene.getObjectByName('Mid3_L')?.getWorldPosition(new THREE.Vector3());
  if (wrist && finger) target.copy(wrist).add(finger).multiplyScalar(0.5);
  else if (wrist) target.copy(wrist);
  else target.set(0.4, 0.93, 0.03);
  const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
  const distance = Math.max(
    controls.minDistance + 0.05,
    0.16 / (Math.tan(vHalf) * Math.min(camera.aspect, 1)),
    0.55,
  );
  applyPreset(HAND_CLOSEUP.azimuth, { distance, elevationDeg: HAND_CLOSEUP.elevationDeg });
}

/** Turnaround preset buttons: from the Hand Close-up they also restore the full-body framing. */
function selectTurnaroundPreset(azimuthDeg: number): void {
  if (closeupView) {
    closeupView = false;
    setDiagCollapsed(false);
    if (modelBounds) {
      frameCamera(modelBounds, azimuthDeg);
    } else {
      controls.target.set(0, 0.9, 0);
      applyPreset(azimuthDeg, { distance: 3.9, elevationDeg: DEFAULT_ELEVATION });
    }
    requestRender();
    return;
  }
  applyPreset(azimuthDeg);
}

// ---- Turnaround camera presets ----

const TARGET_HEIGHT = 1.7; // metres
const DEFAULT_ELEVATION = 5; // degrees above the orbit target

interface CameraPreset {
  id: string;
  label: string;
  /** Degrees around +Y, measured from the model front (+Z). */
  azimuth: number;
}

const PRESETS: readonly CameraPreset[] = [
  { id: 'front', label: 'FRONT 0°', azimuth: 0 },
  { id: 'three-quarter-front', label: '3/4 FRONT 45°', azimuth: 45 },
  { id: 'profile', label: 'PROFILE 90°', azimuth: 90 },
  { id: 'three-quarter-back', label: '3/4 BACK 135°', azimuth: 135 },
  { id: 'rear', label: 'REAR 180°', azimuth: 180 },
];

const presetBar = document.createElement('nav');
presetBar.className = 'presets';
presetBar.setAttribute('aria-label', 'Turnaround camera presets');
const presetButtons = new Map<string, HTMLButtonElement>();
for (const preset of PRESETS) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'preset';
  btn.textContent = preset.label;
  btn.title = `Turn camera to ${preset.label}`;
  btn.addEventListener('click', () => selectTurnaroundPreset(preset.azimuth));
  presetBar.append(btn);
  presetButtons.set(preset.id, btn);
}

// Compact close-up preset for the left hand (the hand on the right side of the screen in the
// 3/4 front view). It is a temporary inspection view: Reset View or any turnaround preset
// leaves it.
const HAND_CLOSEUP = { azimuth: 80, elevationDeg: 8 };
const handButton = document.createElement('button');
handButton.type = 'button';
handButton.className = 'preset';
handButton.textContent = 'Hand Close-up';
handButton.title = 'Zoom in on the left hand';
handButton.setAttribute('aria-pressed', 'false');
handButton.addEventListener('click', () => applyHandCloseup());
presetBar.append(handButton);
app.append(presetBar);

function cameraAzimuth(): number {
  const o = camera.position.clone().sub(controls.target);
  return THREE.MathUtils.euclideanModulo(THREE.MathUtils.radToDeg(Math.atan2(o.x, o.z)), 360);
}

function cameraElevation(): number {
  const o = camera.position.clone().sub(controls.target);
  const horiz = Math.hypot(o.x, o.z);
  if (horiz < 1e-3) return DEFAULT_ELEVATION;
  return THREE.MathUtils.radToDeg(Math.atan2(o.y, horiz));
}

/** Orbit the camera around the target to the given azimuth. Keeps distance and elevation. */
function applyPreset(azimuthDeg: number, opts?: { distance?: number; elevationDeg?: number }): void {
  const target = controls.target;
  const offset = camera.position.clone().sub(target);
  const distance = Math.max(opts?.distance ?? offset.length(), 0.01);
  const elevationDeg = opts?.elevationDeg ?? cameraElevation();
  const az = THREE.MathUtils.degToRad(azimuthDeg);
  const el = THREE.MathUtils.degToRad(elevationDeg);
  camera.position.set(
    target.x + Math.sin(az) * Math.cos(el) * distance,
    target.y + Math.sin(el) * distance,
    target.z + Math.cos(az) * Math.cos(el) * distance,
  );
  camera.lookAt(target);
  controls.update();
  requestRender();
}

function updatePresetHighlight(): void {
  const az = cameraAzimuth();
  for (const preset of PRESETS) {
    const diff = Math.abs(az - preset.azimuth);
    const angular = Math.min(diff, 360 - diff);
    const btn = presetButtons.get(preset.id);
    if (!btn) continue;
    const active = !closeupView && angular <= 2;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  handButton.classList.toggle('active', closeupView);
  handButton.setAttribute('aria-pressed', closeupView ? 'true' : 'false');
}

controls.addEventListener('change', updatePresetHighlight);

// Start at a 3/4 front view, framed for a human-height model.
applyPreset(PRESETS[1].azimuth, { distance: 3.9, elevationDeg: DEFAULT_ELEVATION });

// ---- Look and feel: shading presets, background toggle, Hide UI ----

type ShadingId = 'clay' | 'warm' | 'matte' | 'skin';

interface ShadingPreset {
  id: ShadingId;
  label: string;
  /** Base colour for untextured, non-metal parts. */
  color: number;
  roughnessScale: number;
  roughnessMin: number;
  roughnessMax: number;
  metalness: number;
  envIntensity: number;
  goldRoughness: number;
  goldEnvIntensity: number;
  /** True for the procedural skin preset: adds melanin, warmth and age/wear controls. */
  skin?: boolean;
}

// Untextured parts take the preset colour and roughness. Gold keeps its own colour
// and stays fully metallic in every preset. Values stay in a range that does not
// blow out the white base model under the studio lights.
const SHADING_PRESETS: readonly ShadingPreset[] = [
  {
    id: 'clay',
    label: 'Neutral Clay',
    color: 0xd9dde3,
    roughnessScale: 1,
    roughnessMin: 0.3,
    roughnessMax: 1,
    metalness: 0,
    envIntensity: 0.85,
    goldRoughness: 0.4,
    goldEnvIntensity: 1,
  },
  {
    id: 'warm',
    label: 'Warm Sculpt',
    color: 0xdba885,
    roughnessScale: 0.95,
    roughnessMin: 0.45,
    roughnessMax: 0.95,
    metalness: 0,
    envIntensity: 0.8,
    goldRoughness: 0.45,
    goldEnvIntensity: 1,
  },
  {
    id: 'matte',
    label: 'Matte Studio',
    color: 0xaeb6c0,
    roughnessScale: 1,
    roughnessMin: 0.72,
    roughnessMax: 1,
    metalness: 0,
    envIntensity: 0.55,
    goldRoughness: 0.36,
    goldEnvIntensity: 1.05,
  },
  {
    id: 'skin',
    label: 'Procedural Skin (Lite)',
    // The shader sets the real tone from the Melanin and Warmth sliders; this is the base.
    color: 0xd9a37f,
    roughnessScale: 1,
    roughnessMin: 0.4,
    roughnessMax: 0.9,
    metalness: 0,
    envIntensity: 0.7,
    goldRoughness: 0.4,
    goldEnvIntensity: 1,
    skin: true,
  },
];

type BackgroundId = 'dark' | 'slate';

interface BackgroundPreset {
  label: string;
  clear: number;
  fogNear: number;
  fogFar: number;
  grid: THREE.GridHelper;
}

const BACKGROUNDS: Record<BackgroundId, BackgroundPreset> = {
  dark: { label: 'Dark grid', clear: 0x0b0d11, fogNear: 9, fogFar: 22, grid: darkGrid },
  slate: { label: 'Soft slate', clear: 0x454b55, fogNear: 10, fogFar: 24, grid: slateGrid },
};

let shadingId: ShadingId = 'clay';
let backgroundId: BackgroundId = 'dark';
let uiHidden = false;

const shadingLabel = (): string =>
  (SHADING_PRESETS.find((p) => p.id === shadingId) ?? SHADING_PRESETS[0]).label;

// Procedural Skin (Lite): a small WebGL2-safe addition to MeshStandardMaterial, installed
// the first time the skin preset is picked and idle (amount 0) in other presets. It adds:
// - a skin tone from melanin and warmth, with subtle noise mottling,
// - procedural roughness breakup plus an optional age/wear amount,
// - a subtle warm rim / subsurface tint at grazing angles.
// Gold materials never get this shader, so they stay fully metallic.
interface SkinUniforms {
  uSkinAmount: { value: number };
  uSkinColor: { value: THREE.Color };
  uSkinRim: { value: THREE.Color };
  uSkinWear: { value: number };
}

const skinParams = { melanin: 0.35, warmth: 0.5, wear: 0.15 };
const SKIN_LIGHT = new THREE.Color(0xf3c9a6);
const SKIN_MID = new THREE.Color(0xc98d63);
const SKIN_DEEP = new THREE.Color(0x5f3d2a);
const SKIN_RIM_TARGET = new THREE.Color(0xff8f66);

const skinUniforms: SkinUniforms = {
  uSkinAmount: { value: 0 },
  uSkinColor: { value: new THREE.Color(0xd9a37f) },
  uSkinRim: { value: new THREE.Color(0xff9a70) },
  uSkinWear: { value: 0 },
};

/** Skin tone from melanin (light to deep) and warmth (cool to warm undertone). */
function skinToneColor(target: THREE.Color): THREE.Color {
  const m = THREE.MathUtils.clamp(skinParams.melanin, 0, 1);
  if (m <= 0.5) target.copy(SKIN_LIGHT).lerp(SKIN_MID, m * 2);
  else target.copy(SKIN_MID).lerp(SKIN_DEEP, (m - 0.5) * 2);
  const w = THREE.MathUtils.clamp(skinParams.warmth, 0, 1) - 0.5;
  target.offsetHSL(w * 0.05, w * 0.24, w * 0.06);
  return target;
}

function syncSkinUniforms(): void {
  const tone = skinToneColor(new THREE.Color());
  skinUniforms.uSkinColor.value.copy(tone);
  skinUniforms.uSkinRim.value.copy(tone).lerp(SKIN_RIM_TARGET, 0.55);
  skinUniforms.uSkinWear.value = THREE.MathUtils.clamp(skinParams.wear, 0, 1);
}

function installSkinShader(material: THREE.MeshStandardMaterial): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSkinAmount = skinUniforms.uSkinAmount;
    shader.uniforms.uSkinColor = skinUniforms.uSkinColor;
    shader.uniforms.uSkinRim = skinUniforms.uSkinRim;
    shader.uniforms.uSkinWear = skinUniforms.uSkinWear;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSkinPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvSkinPos = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vSkinPos;
uniform float uSkinAmount;
uniform vec3 uSkinColor;
uniform vec3 uSkinRim;
uniform float uSkinWear;
float skinHash(vec3 p) {
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
}
float skinNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = skinHash(i);
  float n100 = skinHash(i + vec3(1.0, 0.0, 0.0));
  float n010 = skinHash(i + vec3(0.0, 1.0, 0.0));
  float n110 = skinHash(i + vec3(1.0, 1.0, 0.0));
  float n001 = skinHash(i + vec3(0.0, 0.0, 1.0));
  float n101 = skinHash(i + vec3(1.0, 0.0, 1.0));
  float n011 = skinHash(i + vec3(0.0, 1.0, 1.0));
  float n111 = skinHash(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
    f.z
  );
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float skinN1 = skinNoise(vSkinPos * 46.0);
float skinN2 = skinNoise(vSkinPos * 150.0);
float skinMottle = skinN1 * 0.55 + skinN2 * 0.45;
diffuseColor.rgb = mix(
  diffuseColor.rgb,
  uSkinColor * (0.9 + 0.2 * skinMottle - 0.07 * uSkinWear),
  uSkinAmount
);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(
  roughnessFactor,
  clamp(
    roughnessFactor + (skinN1 * 0.6 + skinN2 * 0.4 - 0.5) * 0.4 + uSkinWear * (0.16 + 0.24 * skinMottle),
    0.12,
    1.0
  ),
  uSkinAmount
);`,
      )
      .replace(
        '#include <opaque_fragment>',
        `{
  float skinFacing = saturate(dot(normalize(normal), normalize(vViewPosition)));
  float skinRim = pow(1.0 - skinFacing, 3.0);
  outgoingLight += (uSkinRim * (0.5 + 0.4 * uSkinWear) + uSkinColor * 0.12) * skinRim * uSkinAmount;
}
#include <opaque_fragment>`,
      );
  };
  // Separate program cache key so the patched shader never reuses an unpatched program.
  material.customProgramCacheKey = () => 'procedural-skin-lite-v1';
}

/** Apply the active shading preset to every loaded material. */
function applyShading(): void {
  const preset = SHADING_PRESETS.find((p) => p.id === shadingId) ?? SHADING_PRESETS[0];
  const skin = preset.skin === true;
  if (skin) syncSkinUniforms();
  for (const snap of loaded.materialSnapshots) {
    const material = snap.material;
    if (snap.isGold) {
      material.color.copy(snap.originalColor);
      material.metalness = 1;
      material.roughness = preset.goldRoughness;
      material.envMapIntensity = preset.goldEnvIntensity;
      continue;
    }
    if (skin && !snap.skinPatched) {
      installSkinShader(material);
      snap.skinPatched = true;
      material.needsUpdate = true;
    }
    if (snap.skinPatched) skinUniforms.uSkinAmount.value = skin ? 1 : 0;
    material.color.setHex(preset.color);
    material.metalness = preset.metalness;
    material.roughness = THREE.MathUtils.clamp(
      snap.originalRoughness * preset.roughnessScale,
      preset.roughnessMin,
      preset.roughnessMax,
    );
    material.envMapIntensity = preset.envIntensity;
  }
  requestRender();
}

const lookBar = document.createElement('nav');
lookBar.className = 'lookbar';
lookBar.setAttribute('aria-label', 'Look and feel');

const shadingButtons = new Map<ShadingId, HTMLButtonElement>();
for (const preset of SHADING_PRESETS) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'look';
  btn.textContent = preset.label;
  btn.title =
    preset.id === 'warm'
      ? 'Warm sculpt / skin tint'
      : preset.id === 'skin'
        ? 'Procedural skin with melanin, warmth and age/wear sliders'
        : `${preset.label} shading`;
  const active = preset.id === shadingId;
  btn.classList.toggle('active', active);
  btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  btn.addEventListener('click', () => setShading(preset.id));
  lookBar.append(btn);
  shadingButtons.set(preset.id, btn);
}

const lookSep1 = document.createElement('span');
lookSep1.className = 'look-sep';
lookSep1.setAttribute('aria-hidden', 'true');
lookBar.append(lookSep1);

const bgButton = document.createElement('button');
bgButton.type = 'button';
bgButton.className = 'look';
bgButton.title = 'Toggle background: dark grid or soft slate';
bgButton.addEventListener('click', () => setBackground(backgroundId === 'dark' ? 'slate' : 'dark'));
lookBar.append(bgButton);

const lookSep2 = document.createElement('span');
lookSep2.className = 'look-sep';
lookSep2.setAttribute('aria-hidden', 'true');
lookBar.append(lookSep2);

const resetButton = document.createElement('button');
resetButton.type = 'button';
resetButton.className = 'look';
resetButton.textContent = 'Reset View';
resetButton.title = 'Recenter the model and fit it in view. You can also double-tap the view.';
resetButton.addEventListener('click', () => resetView());
lookBar.append(resetButton);

const drawerButton = document.createElement('button');
drawerButton.type = 'button';
drawerButton.className = 'look';
drawerButton.textContent = 'Rig & Morphs';
drawerButton.title = 'Open or close the rig playback and morph controls';
drawerButton.setAttribute('aria-pressed', 'false');
drawerButton.addEventListener('click', () => toggleDrawer());
lookBar.append(drawerButton);

const lookSep3 = document.createElement('span');
lookSep3.className = 'look-sep';
lookSep3.setAttribute('aria-hidden', 'true');
lookBar.append(lookSep3);

const hideUiButton = document.createElement('button');
hideUiButton.type = 'button';
hideUiButton.className = 'look';
hideUiButton.textContent = 'Hide UI';
hideUiButton.title = 'Hide all controls for a clean screenshot. Tap the view to show them again.';
hideUiButton.addEventListener('click', () => setUiHidden(true));
lookBar.append(hideUiButton);

// Skin sliders: shown only while the Procedural Skin (Lite) preset is active.
const skinRow = document.createElement('div');
skinRow.className = 'skin-row';
skinRow.hidden = true;
const SKIN_SLIDERS: readonly { key: 'melanin' | 'warmth' | 'wear'; label: string; title: string }[] = [
  { key: 'melanin', label: 'Melanin', title: 'Skin tone from light to deep' },
  { key: 'warmth', label: 'Warmth', title: 'Undertone from cool to warm' },
  { key: 'wear', label: 'Age / wear', title: 'Adds rougher, slightly worn skin' },
];
for (const def of SKIN_SLIDERS) {
  const label = document.createElement('label');
  label.className = 'skin-ctl';
  label.title = def.title;
  const text = document.createElement('span');
  text.textContent = def.label;
  const input = document.createElement('input');
  input.type = 'range';
  input.min = '0';
  input.max = '1';
  input.step = '0.01';
  input.value = String(skinParams[def.key]);
  input.setAttribute('aria-label', def.label);
  const out = document.createElement('output');
  out.textContent = skinParams[def.key].toFixed(2);
  input.addEventListener('input', () => {
    const raw = Number(input.value);
    skinParams[def.key] = Number.isFinite(raw) ? THREE.MathUtils.clamp(raw, 0, 1) : 0;
    out.textContent = skinParams[def.key].toFixed(2);
    if (shadingId === 'skin') applyShading();
  });
  label.append(text, input, out);
  skinRow.append(label);
}
lookBar.append(skinRow);
app.append(lookBar);

function syncBackgroundButton(): void {
  bgButton.textContent = `Background: ${BACKGROUNDS[backgroundId].label}`;
  bgButton.setAttribute('aria-pressed', backgroundId === 'slate' ? 'true' : 'false');
  bgButton.classList.toggle('active', backgroundId === 'slate');
}
syncBackgroundButton();

function setShading(id: ShadingId): void {
  shadingId = id;
  for (const [btnId, btn] of shadingButtons) {
    const active = btnId === id;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  skinRow.hidden = id !== 'skin';
  applyShading();
  diagnostics.setLook({ shading: shadingLabel(), background: BACKGROUNDS[backgroundId].label });
}

function setBackground(id: BackgroundId): void {
  backgroundId = id;
  const def = BACKGROUNDS[id];
  bgColor.setHex(def.clear);
  fog.color.setHex(def.clear);
  fog.near = def.fogNear;
  fog.far = def.fogFar;
  renderer.setClearColor(def.clear, 1);
  darkGrid.visible = id === 'dark';
  slateGrid.visible = id === 'slate';
  syncBackgroundButton();
  diagnostics.setLook({ shading: shadingLabel(), background: def.label });
  requestRender();
}

function setUiHidden(hidden: boolean): void {
  uiHidden = hidden;
  // app is checked at startup; the non-null assertion keeps the hoisted function type-safe.
  app!.classList.toggle('ui-hidden', hidden);
  requestRender();
}

// Taps on the view (no drag):
// - When the UI is hidden, a tap shows it again.
// - A double tap recenters the model and fits it in view again.
let canvasPress: { id: number; x: number; y: number; t: number; multi: boolean } | null = null;
let lastTap: { x: number; y: number; t: number } | null = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (!e.isPrimary) {
    // A second finger means pinch or two-finger pan, not a tap.
    if (canvasPress) canvasPress.multi = true;
    return;
  }
  canvasPress = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), multi: false };
});
renderer.domElement.addEventListener('pointercancel', () => {
  canvasPress = null;
});
renderer.domElement.addEventListener('pointerup', (e) => {
  const press = canvasPress;
  if (!press || press.id !== e.pointerId) return;
  canvasPress = null;
  if (press.multi) {
    lastTap = null;
    return;
  }
  const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
  const dt = performance.now() - press.t;
  if (moved >= 10 || dt >= 300) {
    lastTap = null;
    return;
  }
  // It was a tap.
  if (uiHidden) {
    setUiHidden(false);
    lastTap = null;
    return;
  }
  const now = performance.now();
  const isDoubleTap =
    lastTap !== null &&
    now - lastTap.t < 350 &&
    Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40;
  if (isDoubleTap) {
    lastTap = null;
    resetView();
  } else {
    lastTap = { x: e.clientX, y: e.clientY, t: now };
  }
});

window.addEventListener('resize', () => {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  requestRender();
});

requestRender();

// ---- Model loading ----

function modelCandidates(): ModelCandidate[] {
  const list: ModelCandidate[] = [{ url: MODEL_URL, source: 'local' }];
  if (MODEL_FALLBACK_URL && MODEL_FALLBACK_URL !== MODEL_URL) {
    list.push({ url: MODEL_FALLBACK_URL, source: 'fallback' });
  }
  return list;
}

const candidateLabel = (candidate: ModelCandidate): string =>
  candidate.source === 'local' ? 'local file' : 'VITE_MODEL_URL fallback';

/** Check a URL without downloading the whole file. Missing file or HTML fallback = not found. */
async function probeModel(url: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    const type = res.headers.get('content-type') ?? '';
    const looksLikeHtml = type.includes('text/html');
    const length = Number(res.headers.get('content-length') ?? NaN);
    // Only the headers are needed for the check; drop the body.
    void res.body?.cancel().catch(() => undefined);
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    if (looksLikeHtml) return { ok: false, reason: `HTTP ${res.status}, got HTML fallback instead of a GLB` };
    if (Number.isFinite(length) && length === 0) return { ok: false, reason: 'file is empty' };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: String(err) };
  }
}

// ---- Loaded model state and view toggles ----

interface MaterialSnapshot {
  material: THREE.MeshStandardMaterial;
  originalColor: THREE.Color;
  originalRoughness: number;
  /** True for the metallic "Gold" material; shading presets keep it metallic. */
  isGold: boolean;
  /** True after the Procedural Skin (Lite) shader hook is installed on this material. */
  skinPatched: boolean;
}

const loaded: {
  helperMeshes: THREE.Mesh[];
  variantMeshes: THREE.Mesh[];
  vertexColorMaterials: THREE.MeshStandardMaterial[];
  materialSnapshots: MaterialSnapshot[];
  ignoreVertexColors: boolean;
  showHelpers: boolean;
} = {
  helperMeshes: [],
  variantMeshes: [],
  vertexColorMaterials: [],
  materialSnapshots: [],
  ignoreVertexColors: true,
  showHelpers: false,
};

function setIgnoreVertexColors(ignore: boolean): void {
  loaded.ignoreVertexColors = ignore;
  const apply = !ignore;
  for (const material of loaded.vertexColorMaterials) {
    if (material.vertexColors === apply) continue;
    material.vertexColors = apply;
    material.needsUpdate = true;
  }
  requestRender();
}

function setShowHelpers(show: boolean): void {
  loaded.showHelpers = show;
  for (const mesh of loaded.helperMeshes) mesh.visible = show;
  requestRender();
}

// ---- Rig & Morphs drawer: Bones, Morphs and Parts ----
// The stored "Dva Rig Action" clip is hidden and not used: it sets the hip translation to
// zero and drops the hip rest rotation, so the body turns upside down. The Bones tab
// gives a small manual poser instead.

interface MorphBinding {
  mesh: THREE.Mesh;
  index: number;
}

type PartId = 'bracelets' | 'hair';
type DrawerTab = 'bones' | 'morphs' | 'parts';

/** Part groups found by mesh name. Defaults: bracelets hidden, hair shown. */
const partGroups: Record<PartId, { label: string; meshes: THREE.Mesh[] }> = {
  bracelets: { label: 'Bracelets', meshes: [] },
  hair: { label: 'Hair', meshes: [] },
};
const PART_IDS: readonly PartId[] = ['bracelets', 'hair'];
const partShown: Record<PartId, boolean> = { bracelets: false, hair: true };

// Fixed neutral matte material for the hair set (DVa_OW2_Hair, DVa_OW2_Hair_Tie, DVa_OW2_Nape).
// It is not in the shading snapshots, so presets do not recolour it and the Procedural Skin
// (Lite) shader is never installed on it.
const hairMaterial = new THREE.MeshStandardMaterial({
  name: 'Hair neutral matte',
  color: 0x514c47,
  roughness: 0.9,
  metalness: 0,
  envMapIntensity: 0.4,
  side: THREE.DoubleSide,
});

/** Major poseable joints only, out of the 499-bone skeleton. */
const BONE_SPECS: readonly { label: string; bone: string }[] = [
  { label: 'Neck', bone: 'neckLower' },
  { label: 'Head', bone: 'head' },
  { label: 'Clavicle L', bone: 'Collar_L' },
  { label: 'Clavicle R', bone: 'Collar_R' },
  { label: 'Upper arm L', bone: 'ShldrBend_L' },
  { label: 'Upper arm R', bone: 'ShldrBend_R' },
  { label: 'Lower arm L', bone: 'ForearmBend_L' },
  { label: 'Lower arm R', bone: 'ForearmBend_R' },
  { label: 'Hand L', bone: 'Hand_L' },
  { label: 'Hand R', bone: 'Hand_R' },
  { label: 'Thigh L', bone: 'ThighBend_L' },
  { label: 'Thigh R', bone: 'ThighBend_R' },
  { label: 'Shin L', bone: 'Shin_L' },
  { label: 'Shin R', bone: 'Shin_R' },
];

interface BoneRig {
  bone: THREE.Bone;
  /** Local rest rotation of the bone. */
  restLocal: THREE.Quaternion;
  /** Parent world rotation in the rest pose, and its inverse. */
  restParentWorld: THREE.Quaternion;
  restParentWorldInv: THREE.Quaternion;
  /** X, Y, Z rotation in degrees. */
  values: [number, number, number];
  sliders: HTMLInputElement[];
  outs: HTMLOutputElement[];
}

const boneRigs: BoneRig[] = [];
const poseEuler = new THREE.Euler();
const poseQuat = new THREE.Quaternion();

const morphBindings = new Map<string, MorphBinding[]>();
const morphRows: { name: string; el: HTMLElement }[] = [];
let drawerOpen = false;

const drawer = document.createElement('aside');
drawer.className = 'drawer closed';
drawer.setAttribute('aria-label', 'Rig, morphs and parts');

const drawerHead = document.createElement('div');
drawerHead.className = 'drawer-head';
const drawerTitle = document.createElement('h2');
drawerTitle.textContent = 'Rig & Morphs';
const drawerCollapse = document.createElement('button');
drawerCollapse.type = 'button';
drawerCollapse.className = 'ctl';
drawerCollapse.textContent = 'Collapse';
drawerCollapse.addEventListener('click', () => setDrawerOpen(false));
drawerHead.append(drawerTitle, drawerCollapse);

const drawerTabs = document.createElement('div');
drawerTabs.className = 'drawer-tabs';
drawerTabs.setAttribute('role', 'tablist');
drawerTabs.setAttribute('aria-label', 'Rig and morphs sections');

const tabButtons = new Map<DrawerTab, HTMLButtonElement>();
for (const def of [
  { id: 'bones', label: 'Bones' },
  { id: 'morphs', label: 'Morphs' },
  { id: 'parts', label: 'Parts' },
] as const) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ctl drawer-tab';
  btn.textContent = def.label;
  btn.setAttribute('role', 'tab');
  btn.addEventListener('click', () => setDrawerTab(def.id));
  drawerTabs.append(btn);
  tabButtons.set(def.id, btn);
}

const drawerBody = document.createElement('div');
drawerBody.className = 'drawer-body';
const sectionForTab: Partial<Record<DrawerTab, HTMLElement>> = {};

// Bones tab: a small manual poser with X/Y/Z rotation sliders in degrees.
const bonesSec = document.createElement('section');
bonesSec.className = 'drawer-sec';
const bonesHeading = document.createElement('h3');
bonesHeading.append('Bones ');
const boneCount = document.createElement('span');
boneCount.className = 'morph-count';
boneCount.textContent = '0';
bonesHeading.append(boneCount);

const boneTools = document.createElement('div');
boneTools.className = 'morph-tools';
const resetPoseButton = document.createElement('button');
resetPoseButton.type = 'button';
resetPoseButton.className = 'ctl';
resetPoseButton.textContent = 'Reset Pose';
resetPoseButton.disabled = true;
resetPoseButton.addEventListener('click', () => resetPose());
const boneHint = document.createElement('span');
boneHint.className = 'bone-hint';
boneHint.textContent = 'Degrees around the model X, Y and Z axes';
boneTools.append(resetPoseButton, boneHint);

const boneEmpty = document.createElement('div');
boneEmpty.className = 'morph-empty';
boneEmpty.textContent = 'Bones load with the model.';

const boneList = document.createElement('div');
boneList.className = 'bone-list';
boneList.addEventListener('input', (e) => {
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || !el.classList.contains('bone-slider')) return;
  const rig = boneRigs[Number(el.dataset.rig)];
  const axis = Number(el.dataset.axis);
  if (!rig || (axis !== 0 && axis !== 1 && axis !== 2)) return;
  const raw = Number(el.value);
  const value = Number.isFinite(raw) ? THREE.MathUtils.clamp(raw, -180, 180) : 0;
  rig.values[axis] = value;
  const out = rig.outs[axis];
  if (out) out.textContent = `${Math.round(value)}°`;
  applyBonePose(rig);
});

bonesSec.append(bonesHeading, boneTools, boneEmpty, boneList);

// Morph sliders with search.
const morphSec = document.createElement('section');
morphSec.className = 'drawer-sec';
const morphHeading = document.createElement('h3');
morphHeading.append('Morphs ');
const morphCount = document.createElement('span');
morphCount.className = 'morph-count';
morphCount.textContent = '0';
morphHeading.append(morphCount);

const morphTools = document.createElement('div');
morphTools.className = 'morph-tools';
const morphSearch = document.createElement('input');
morphSearch.type = 'search';
morphSearch.className = 'morph-search';
morphSearch.placeholder = 'Search morphs';
morphSearch.setAttribute('aria-label', 'Search morphs');
morphSearch.disabled = true;
morphSearch.addEventListener('input', () => filterMorphRows());
const resetMorphsButton = document.createElement('button');
resetMorphsButton.type = 'button';
resetMorphsButton.className = 'ctl';
resetMorphsButton.textContent = 'Reset Morphs';
resetMorphsButton.disabled = true;
resetMorphsButton.addEventListener('click', () => resetMorphs());
morphTools.append(morphSearch, resetMorphsButton);

const morphEmpty = document.createElement('div');
morphEmpty.className = 'morph-empty';
morphEmpty.textContent = 'Morphs load with the model.';

const morphList = document.createElement('div');
morphList.className = 'morph-list';
morphList.addEventListener('input', (e) => {
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || !el.classList.contains('morph-slider')) return;
  const name = el.dataset.morph;
  if (name === undefined) return;
  const value = Number(el.value);
  setMorph(name, value);
  const out = el.closest('.morph-row')?.querySelector('output');
  if (out) out.textContent = value.toFixed(2);
});

morphSec.append(morphHeading, morphTools, morphEmpty, morphList);

// Parts tab: show or hide the bracelet set and the hair/ponytail set.
const partsSec = document.createElement('section');
partsSec.className = 'drawer-sec';
const partsHeading = document.createElement('h3');
partsHeading.textContent = 'Parts';
const partRow = document.createElement('div');
partRow.className = 'part-row';
const partButtons = new Map<PartId, HTMLButtonElement>();
for (const id of PART_IDS) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ctl';
  btn.textContent = partGroups[id].label;
  btn.disabled = true;
  btn.setAttribute('aria-pressed', 'false');
  btn.addEventListener('click', () => setPartShown(id, !partShown[id]));
  partRow.append(btn);
  partButtons.set(id, btn);
}
const partsHint = document.createElement('div');
partsHint.className = 'part-hint';
partsHint.textContent = 'Parts load with the model.';
partsSec.append(partsHeading, partRow, partsHint);

sectionForTab.bones = bonesSec;
sectionForTab.morphs = morphSec;
sectionForTab.parts = partsSec;
drawerBody.append(bonesSec, morphSec, partsSec);
drawer.append(drawerHead, drawerTabs, drawerBody);
app.append(drawer);
setDrawerTab('bones');

function setDrawerOpen(open: boolean): void {
  drawerOpen = open;
  drawer.classList.toggle('closed', !open);
  drawerButton.classList.toggle('active', open);
  drawerButton.setAttribute('aria-pressed', open ? 'true' : 'false');
}

function toggleDrawer(): void {
  setDrawerOpen(!drawerOpen);
}

function setDrawerTab(tab: DrawerTab): void {
  for (const [id, btn] of tabButtons) {
    const active = id === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  for (const id of ['bones', 'morphs', 'parts'] as const) {
    const sec = sectionForTab[id];
    if (sec) sec.hidden = id !== tab;
  }
  drawerBody.scrollTop = 0;
}

function applyPartVisibility(id: PartId): void {
  for (const mesh of partGroups[id].meshes) mesh.visible = partShown[id];
}

function syncPartButtons(): void {
  for (const id of PART_IDS) {
    const btn = partButtons.get(id);
    if (!btn) continue;
    const group = partGroups[id];
    const found = group.meshes.length > 0;
    const shown = partShown[id];
    btn.disabled = !found;
    btn.textContent = `${group.label}: ${found ? (shown ? 'shown' : 'hidden') : 'not found'}`;
    btn.classList.toggle('active', found && shown);
    btn.setAttribute('aria-pressed', found && shown ? 'true' : 'false');
    btn.title = found
      ? `${group.label} meshes: ${group.meshes.map((m) => m.name || '(unnamed)').join(', ')}`
      : `No ${group.label.toLowerCase()} mesh found in this model`;
  }
  const lines = PART_IDS.map((id) => {
    const group = partGroups[id];
    const names =
      group.meshes.length > 0 ? group.meshes.map((m) => m.name || '(unnamed)').join(', ') : 'none found';
    return `${group.label}: ${names}`;
  });
  partsHint.textContent = `${lines.join(' · ')}. Hidden outfit variants stay hidden. Rig helper shapes keep their own toggle under "Show helper meshes" in Startup diagnostics.`;
}

function setPartShown(id: PartId, shown: boolean): void {
  partShown[id] = shown;
  applyPartVisibility(id);
  syncPartButtons();
  requestRender();
}

/** Rotate a bone around the model X/Y/Z axes as they were in the rest pose. */
function applyBonePose(rig: BoneRig): void {
  const [x, y, z] = rig.values;
  poseEuler.set(THREE.MathUtils.degToRad(x), THREE.MathUtils.degToRad(y), THREE.MathUtils.degToRad(z), 'XYZ');
  poseQuat.setFromEuler(poseEuler);
  rig.bone.quaternion
    .copy(rig.restParentWorldInv)
    .multiply(poseQuat)
    .multiply(rig.restParentWorld)
    .multiply(rig.restLocal);
  requestRender();
}

function resetPose(): void {
  for (const rig of boneRigs) {
    rig.values = [0, 0, 0];
    rig.bone.quaternion.copy(rig.restLocal);
    for (const slider of rig.sliders) slider.value = '0';
    for (const out of rig.outs) out.textContent = '0°';
  }
  requestRender();
}

function setupBones(model: THREE.Object3D): void {
  boneRigs.length = 0;
  boneList.textContent = '';
  model.updateMatrixWorld(true);
  const found = new Map<string, THREE.Bone>();
  model.traverse((obj) => {
    if (obj instanceof THREE.Bone && !found.has(obj.name)) found.set(obj.name, obj);
  });

  const fragment = document.createDocumentFragment();
  for (const spec of BONE_SPECS) {
    const bone = found.get(spec.bone);
    if (!bone || !bone.parent) continue;
    const rigIndex = boneRigs.length;
    const rig: BoneRig = {
      bone,
      restLocal: bone.quaternion.clone(),
      restParentWorld: bone.parent.getWorldQuaternion(new THREE.Quaternion()),
      restParentWorldInv: new THREE.Quaternion(),
      values: [0, 0, 0],
      sliders: [],
      outs: [],
    };
    rig.restParentWorldInv.copy(rig.restParentWorld).invert();

    const group = document.createElement('div');
    group.className = 'bone-group';
    const nameEl = document.createElement('span');
    nameEl.className = 'bone-name';
    nameEl.textContent = spec.label;
    group.append(nameEl);
    (['X', 'Y', 'Z'] as const).forEach((axis, axisIndex) => {
      const row = document.createElement('label');
      row.className = 'bone-row';
      const axisEl = document.createElement('span');
      axisEl.className = 'bone-axis';
      axisEl.textContent = axis;
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.className = 'bone-slider';
      slider.min = '-180';
      slider.max = '180';
      slider.step = '1';
      slider.value = '0';
      slider.dataset.rig = String(rigIndex);
      slider.dataset.axis = String(axisIndex);
      slider.setAttribute('aria-label', `${spec.label} ${axis} rotation in degrees`);
      const out = document.createElement('output');
      out.className = 'bone-val';
      out.textContent = '0°';
      row.append(axisEl, slider, out);
      group.append(row);
      rig.sliders.push(slider);
      rig.outs.push(out);
    });
    fragment.append(group);
    boneRigs.push(rig);
  }
  boneList.append(fragment);

  const count = boneRigs.length;
  resetPoseButton.disabled = count === 0;
  boneEmpty.hidden = count > 0;
  boneEmpty.textContent = count === 0 ? 'No major poseable joints found in this model.' : '';
  boneCount.textContent = String(count);
}

function setupMorphs(model: THREE.Object3D): void {
  morphBindings.clear();
  morphRows.length = 0;
  morphList.textContent = '';

  const add = (name: string, mesh: THREE.Mesh, index: number): void => {
    const list = morphBindings.get(name);
    if (list) list.push({ mesh, index });
    else morphBindings.set(name, [{ mesh, index }]);
  };

  // One slider per unique morph name. A name shared by several meshes moves all of them.
  model.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const dict = obj.morphTargetDictionary;
    if (dict) {
      for (const [name, index] of Object.entries(dict)) add(name, obj, index);
      return;
    }
    const count = obj.geometry.morphAttributes.position?.length ?? 0;
    for (let i = 0; i < count; i += 1) add(`(unnamed morph ${i})`, obj, i);
  });

  const fragment = document.createDocumentFragment();
  for (const name of morphBindings.keys()) {
    const row = document.createElement('label');
    row.className = 'morph-row';
    const nameEl = document.createElement('span');
    nameEl.className = 'morph-name';
    nameEl.textContent = name;
    nameEl.title = name;
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'morph-slider';
    slider.min = '0';
    slider.max = '1';
    slider.step = '0.01';
    slider.value = '0';
    slider.dataset.morph = name;
    slider.setAttribute('aria-label', `Morph ${name}`);
    const valueEl = document.createElement('output');
    valueEl.className = 'morph-val';
    valueEl.textContent = '0.00';
    row.append(nameEl, slider, valueEl);
    fragment.append(row);
    morphRows.push({ name, el: row });
  }
  morphList.append(fragment);

  const count = morphBindings.size;
  morphSearch.disabled = count === 0;
  resetMorphsButton.disabled = count === 0;
  morphSearch.value = '';
  morphEmpty.hidden = count > 0;
  morphEmpty.textContent = count === 0 ? 'This model has no morph targets.' : '';
  morphCount.textContent = String(count);
}

function filterMorphRows(): void {
  const query = morphSearch.value.trim().toLowerCase();
  let visible = 0;
  for (const row of morphRows) {
    const show = query === '' || row.name.toLowerCase().includes(query);
    row.el.hidden = !show;
    if (show) visible += 1;
  }
  const total = morphRows.length;
  morphEmpty.hidden = total > 0 && visible > 0;
  morphEmpty.textContent =
    total === 0 ? 'This model has no morph targets.' : visible === 0 ? 'No morphs match this search.' : '';
  morphCount.textContent = query === '' ? String(total) : `${visible} / ${total}`;
}

function setMorph(name: string, value: number): void {
  const list = morphBindings.get(name);
  if (!list) return;
  for (const binding of list) {
    const influences = binding.mesh.morphTargetInfluences;
    if (influences && binding.index < influences.length) influences[binding.index] = value;
  }
  requestRender();
}

function resetMorphs(): void {
  for (const list of morphBindings.values()) {
    for (const binding of list) {
      const influences = binding.mesh.morphTargetInfluences;
      if (influences && binding.index < influences.length) influences[binding.index] = 0;
    }
  }
  for (const row of morphRows) {
    const slider = row.el.querySelector<HTMLInputElement>('.morph-slider');
    if (slider) slider.value = '0';
    const out = row.el.querySelector('output');
    if (out) out.textContent = '0.00';
  }
  requestRender();
}

/** True when the glTF node asks to be hidden. GLTFLoader r188 ignores KHR_node_visibility. */
function isHiddenByGltfFlag(obj: THREE.Object3D): boolean {
  const ext = (obj.userData as { gltfExtensions?: { KHR_node_visibility?: { visible?: boolean } } })
    .gltfExtensions;
  return ext?.KHR_node_visibility?.visible === false;
}

/** World box of the drawn character meshes only: no helper shapes, no hidden parts. */
function characterBox(model: THREE.Object3D): THREE.Box3 | null {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const tmp = new THREE.Box3();
  const helpers = new Set<THREE.Object3D>(loaded.helperMeshes);
  model.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || helpers.has(obj) || !obj.visible) return;
    const geom = obj.geometry;
    if (!geom.boundingBox) geom.computeBoundingBox();
    if (!geom.boundingBox) return;
    tmp.copy(geom.boundingBox).applyMatrix4(obj.matrixWorld);
    box.union(tmp);
  });
  return box.isEmpty() ? null : box;
}

/** Scale the model to human height, put its feet at y = 0, and centre it on the grid. */
function groundModel(model: THREE.Object3D): THREE.Box3 | null {
  model.position.set(0, 0, 0);
  model.scale.setScalar(1);
  model.updateMatrixWorld(true);
  let box = characterBox(model);
  if (!box) return null;

  const size = box.getSize(new THREE.Vector3());
  if (size.y > 1e-6) model.scale.setScalar(TARGET_HEIGHT / size.y);
  model.updateMatrixWorld(true);
  box = characterBox(model);
  if (!box) return null;

  const center = box.getCenter(new THREE.Vector3());
  model.position.set(-center.x, -box.min.y, -center.z);
  model.updateMatrixWorld(true);
  return characterBox(model);
}

/** Place the camera so the whole grounded model fits the viewport, for any screen aspect. */
function frameCamera(box: THREE.Box3, azimuthDeg: number = PRESETS[1].azimuth): void {
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.length() / 2, 0.25);
  const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
  const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
  const distance = (radius * 1.15) / Math.sin(Math.min(vHalf, hHalf));
  controls.target.copy(center);
  controls.minDistance = Math.max(0.25, radius * 0.4);
  controls.maxDistance = Math.max(distance * 2.5, 9);
  applyPreset(azimuthDeg, { distance, elevationDeg: DEFAULT_ELEVATION });
}

/** Reset View and double-tap: recenter the model, fit it in view, back to 3/4 front. */
function resetView(): void {
  if (closeupView) {
    closeupView = false;
    setDiagCollapsed(false);
  }
  if (modelBounds) {
    frameCamera(modelBounds);
  } else {
    controls.target.set(0, 0.9, 0);
    applyPreset(PRESETS[1].azimuth, { distance: 3.9, elevationDeg: DEFAULT_ELEVATION });
  }
  requestRender();
}

function analyzeModel(root: THREE.Object3D): ModelStats {
  let meshes = 0;
  let triangles = 0;
  let colorVertices = 0;
  let blackVertices = 0;
  const morphTargets = new Set<string>();
  const bones: string[] = [];
  const vertexColorMeshes: string[] = [];
  const sized: { name: string; size: [number, number, number] }[] = [];
  const helpers = new Set<THREE.Object3D>(loaded.helperMeshes);
  const tmp = new THREE.Box3();
  const size = new THREE.Vector3();

  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      const geom = obj.geometry;
      const color = geom.getAttribute('color');
      if (color) {
        vertexColorMeshes.push(obj.name || '(unnamed mesh)');
        for (let i = 0; i < color.count; i += 1) {
          colorVertices += 1;
          if (Math.max(color.getX(i), color.getY(i), color.getZ(i)) < 0.05) blackVertices += 1;
        }
      }
      const dict = obj.morphTargetDictionary;
      if (dict) {
        for (const name of Object.keys(dict)) morphTargets.add(name);
      } else {
        const morphCount = geom.morphAttributes.position?.length ?? 0;
        for (let i = 0; i < morphCount; i += 1) morphTargets.add(`(unnamed morph ${i})`);
      }
      // Drawn character meshes only: skip helper shapes and hidden variant parts.
      if (helpers.has(obj) || !obj.visible) return;
      meshes += 1;
      const position = geom.getAttribute('position');
      const count = geom.index ? geom.index.count : (position?.count ?? 0);
      triangles += Math.floor(count / 3);
      if (!geom.boundingBox) geom.computeBoundingBox();
      if (geom.boundingBox) {
        tmp.copy(geom.boundingBox).applyMatrix4(obj.matrixWorld);
        tmp.getSize(size);
        sized.push({ name: obj.name || '(unnamed mesh)', size: [size.x, size.y, size.z] });
      }
    }
    if (obj instanceof THREE.Bone) {
      bones.push(obj.name || '(unnamed bone)');
    }
  });

  // Largest meshes first; merge equal sizes (for example the body split into 4 primitives).
  sized.sort((a, b) => Math.max(...b.size) - Math.max(...a.size));
  const largest: LargestMesh[] = [];
  for (const item of sized) {
    const key = item.size.map((v) => v.toFixed(2)).join('x');
    const same = largest.find((m) => m.size.map((v) => v.toFixed(2)).join('x') === key);
    if (same) {
      same.count += 1;
      continue;
    }
    if (largest.length < 6) largest.push({ name: item.name, size: item.size, count: 1 });
  }

  return {
    meshes,
    triangles,
    helperMeshes: loaded.helperMeshes.map((m) => m.name || '(unnamed mesh)'),
    variantMeshes: loaded.variantMeshes.map((m) => m.name || '(unnamed mesh)'),
    vertexColorMeshes,
    vertexColorBlackPct: colorVertices > 0 ? (blackVertices / colorVertices) * 100 : 0,
    largest,
    morphTargets: [...morphTargets],
    bones,
  };
}

async function loadModel(): Promise<void> {
  diagnostics.setModelChecking();
  const reasons: string[] = [];
  const candidates = modelCandidates();

  for (const candidate of candidates) {
    const probe = await probeModel(candidate.url);
    if (!probe.ok) {
      reasons.push(`${candidateLabel(candidate)} (${candidate.url}): ${probe.reason}`);
      continue;
    }
    diagnostics.setModelLoading(candidate);
    try {
      const gltf = await new GLTFLoader().loadAsync(candidate.url);
      const model = gltf.scene;

      // Classify helper shapes and hidden parts, find vertex-colored materials, and
      // remember the original material values so shading presets can be applied.
      loaded.helperMeshes = [];
      loaded.variantMeshes = [];
      loaded.vertexColorMaterials = [];
      loaded.materialSnapshots = [];
      for (const id of PART_IDS) partGroups[id].meshes = [];
      const seenMaterials = new Set<THREE.Material>();
      model.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        if (isHiddenByGltfFlag(obj)) {
          if (obj instanceof THREE.SkinnedMesh) loaded.variantMeshes.push(obj);
          else loaded.helperMeshes.push(obj);
        } else if (obj instanceof THREE.SkinnedMesh) {
          // Drawn skinned parts: wrist bracelets/cuffs and the hair/ponytail set.
          const meshName = obj.name || '';
          if (/braclet|bracelet|cuff|wrist/i.test(meshName)) partGroups.bracelets.meshes.push(obj);
          else if (/hair|nape/i.test(meshName)) partGroups.hair.meshes.push(obj);
        }
        for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
          if (!material || seenMaterials.has(material)) continue;
          seenMaterials.add(material);
          if ((material as THREE.MeshStandardMaterial).vertexColors) {
            loaded.vertexColorMaterials.push(material as THREE.MeshStandardMaterial);
          }
          if (material instanceof THREE.MeshStandardMaterial) {
            loaded.materialSnapshots.push({
              material,
              originalColor: material.color.clone(),
              originalRoughness: material.roughness,
              isGold: /gold/i.test(material.name) || material.metalness >= 0.8,
              skinPatched: false,
            });
          }
        }
      });
      loaded.ignoreVertexColors = true;
      loaded.showHelpers = false;
      for (const mesh of loaded.variantMeshes) mesh.visible = false;
      for (const mesh of loaded.helperMeshes) mesh.visible = false;
      // Hair meshes get their own neutral matte material so they stay out of the skin shader
      // and shading presets. The original hair materials are left untouched for other meshes.
      for (const mesh of partGroups.hair.meshes) mesh.material = hairMaterial;
      for (const id of PART_IDS) applyPartVisibility(id);
      // Ignore COLOR_0 by default: this model stores near-black and heat-map data in it.
      for (const material of loaded.vertexColorMaterials) material.vertexColors = false;
      applyShading();

      const box = groundModel(model);
      scene.add(model);
      setupBones(model);
      setupMorphs(model);
      syncPartButtons();
      modelBounds = box;
      diagnostics.setModelLoaded(candidate, analyzeModel(model));
      if (box) {
        frameCamera(box);
      } else {
        diagnostics.setError('Model loaded, but it has no mesh geometry.');
      }
      requestRender();
      return;
    } catch (err) {
      reasons.push(`${candidateLabel(candidate)} (${candidate.url}): load error: ${String(err)}`);
    }
  }

  if (!MODEL_FALLBACK_URL) {
    reasons.push('VITE_MODEL_URL is not set, so there is no fallback URL');
  } else if (MODEL_FALLBACK_URL === MODEL_URL) {
    reasons.push('VITE_MODEL_URL points to the same local URL, so there is no separate fallback');
  }
  diagnostics.setModelMissing(reasons);
}

void loadModel();
