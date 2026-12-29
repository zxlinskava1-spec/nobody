import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import './style.css';
import {
  createDiagnosticsPanel,
  MODEL_SOURCE_PATH,
  MODEL_URL,
  readRendererInfo,
  type DiagnosticsPanel,
} from './diagnostics';

const app = document.getElementById('app');
if (!app) throw new Error('#app not found');

const diagnostics: DiagnosticsPanel = createDiagnosticsPanel(app, THREE.REVISION);

let renderer: THREE.WebGLRenderer;
try {
  // WebGL2 only. No WebGPU renderer in Step 1.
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
  renderer.constructor.name,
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

/** Check whether the model file exists. Missing file is reported, never hidden. */
async function checkModel(): Promise<boolean> {
  try {
    const res = await fetch(MODEL_URL, { cache: 'no-store' });
    const type = res.headers.get('content-type') ?? '';
    const looksLikeHtml = type.includes('text/html');
    if (!res.ok || looksLikeHtml) {
      diagnostics.setModel('missing', `HTTP ${res.status}${looksLikeHtml ? ', got HTML fallback' : ''}`);
      return false;
    }
    const blob = await res.blob();
    if (blob.size === 0) {
      diagnostics.setModel('missing', 'file is empty');
      return false;
    }
    diagnostics.setModel('found');
    return true;
  } catch (err) {
    diagnostics.setModel('missing', String(err));
    return false;
  }
}

async function loadModel(): Promise<void> {
  const found = await checkModel();
  if (!found) return;
  try {
    const gltf = await new GLTFLoader().loadAsync(MODEL_URL);
    const model = gltf.scene;
    // Place the model on the floor and frame it at human height.
    const box = new THREE.Box3().setFromObject(model);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    if (size.y > 0) {
      const scale = 1.7 / size.y;
      model.scale.setScalar(scale);
    }
    box.setFromObject(model);
    box.getCenter(center);
    model.position.x -= center.x;
    model.position.z -= center.z;
    model.position.y -= box.min.y;
    scene.add(model);
    requestRender();
  } catch (err) {
    diagnostics.setModel('missing', `file exists at ${MODEL_SOURCE_PATH} but failed to load: ${String(err)}`);
  }
}

void loadModel();
