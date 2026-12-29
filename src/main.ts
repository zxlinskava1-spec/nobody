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
  const g = new THREE.GridHelper(12, 24, center, lines);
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
controls.update();

// Render on demand: only draw when something changed. With damping, OrbitControls
// fires 'change' while it settles, so the loop stops by itself at rest.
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
  btn.addEventListener('click', () => applyPreset(preset.azimuth));
  presetBar.append(btn);
  presetButtons.set(preset.id, btn);
}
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
    const active = angular <= 2;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

controls.addEventListener('change', updatePresetHighlight);

// Start at a 3/4 front view, framed for a human-height model.
applyPreset(PRESETS[1].azimuth, { distance: 3.9, elevationDeg: DEFAULT_ELEVATION });

// ---- Look and feel: shading presets, background toggle, Hide UI ----

type ShadingId = 'clay' | 'warm' | 'matte';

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

/** Apply the active shading preset to every loaded material. No shader rebuild is needed. */
function applyShading(): void {
  const preset = SHADING_PRESETS.find((p) => p.id === shadingId) ?? SHADING_PRESETS[0];
  for (const snap of loaded.materialSnapshots) {
    const material = snap.material;
    if (snap.isGold) {
      material.color.copy(snap.originalColor);
      material.metalness = 1;
      material.roughness = preset.goldRoughness;
      material.envMapIntensity = preset.goldEnvIntensity;
    } else {
      material.color.setHex(preset.color);
      material.metalness = preset.metalness;
      material.roughness = THREE.MathUtils.clamp(
        snap.originalRoughness * preset.roughnessScale,
        preset.roughnessMin,
        preset.roughnessMax,
      );
      material.envMapIntensity = preset.envIntensity;
    }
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
  btn.title = preset.id === 'warm' ? 'Warm sculpt / skin tint' : `${preset.label} shading`;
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

const hideUiButton = document.createElement('button');
hideUiButton.type = 'button';
hideUiButton.className = 'look';
hideUiButton.textContent = 'Hide UI';
hideUiButton.title = 'Hide all controls for a clean screenshot. Tap the view to show them again.';
hideUiButton.addEventListener('click', () => setUiHidden(true));
lookBar.append(hideUiButton);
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

// When the UI is hidden, a tap on the view (no drag) brings it back.
let revealTap: { id: number; x: number; y: number; t: number } | null = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (!uiHidden) return;
  revealTap = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() };
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!uiHidden || !revealTap || revealTap.id !== e.pointerId) return;
  const moved = Math.hypot(e.clientX - revealTap.x, e.clientY - revealTap.y);
  const dt = performance.now() - revealTap.t;
  revealTap = null;
  if (moved < 10 && dt < 400) setUiHidden(false);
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
function frameCamera(box: THREE.Box3): void {
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.length() / 2, 0.25);
  const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
  const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
  const distance = (radius * 1.15) / Math.sin(Math.min(vHalf, hHalf));
  controls.target.copy(center);
  controls.minDistance = Math.max(0.25, radius * 0.4);
  controls.maxDistance = Math.max(distance * 2.5, 9);
  applyPreset(PRESETS[1].azimuth, { distance, elevationDeg: DEFAULT_ELEVATION });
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
      const seenMaterials = new Set<THREE.Material>();
      model.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        if (isHiddenByGltfFlag(obj)) {
          if (obj instanceof THREE.SkinnedMesh) loaded.variantMeshes.push(obj);
          else loaded.helperMeshes.push(obj);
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
            });
          }
        }
      });
      loaded.ignoreVertexColors = true;
      loaded.showHelpers = false;
      for (const mesh of loaded.variantMeshes) mesh.visible = false;
      for (const mesh of loaded.helperMeshes) mesh.visible = false;
      // Ignore COLOR_0 by default: this model stores near-black and heat-map data in it.
      for (const material of loaded.vertexColorMaterials) material.vertexColors = false;
      applyShading();

      const box = groundModel(model);
      scene.add(model);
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
