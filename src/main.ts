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
scene.background = new THREE.Color(0x0b0d11);
scene.fog = new THREE.Fog(0x0b0d11, 9, 22);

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

// Floor grid.
const grid = new THREE.GridHelper(12, 24, 0x3a4658, 0x232b38);
grid.material.opacity = 0.75;
grid.material.transparent = true;
scene.add(grid);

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

const loaded: {
  helperMeshes: THREE.Mesh[];
  variantMeshes: THREE.Mesh[];
  vertexColorMaterials: THREE.MeshStandardMaterial[];
  ignoreVertexColors: boolean;
  showHelpers: boolean;
} = {
  helperMeshes: [],
  variantMeshes: [],
  vertexColorMaterials: [],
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

      // Classify helper shapes and hidden parts, and find vertex-colored materials.
      loaded.helperMeshes = [];
      loaded.variantMeshes = [];
      loaded.vertexColorMaterials = [];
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
        }
      });
      loaded.ignoreVertexColors = true;
      loaded.showHelpers = false;
      for (const mesh of loaded.variantMeshes) mesh.visible = false;
      for (const mesh of loaded.helperMeshes) mesh.visible = false;
      // Ignore COLOR_0 by default: this model stores near-black and heat-map data in it.
      for (const material of loaded.vertexColorMaterials) material.vertexColors = false;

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
