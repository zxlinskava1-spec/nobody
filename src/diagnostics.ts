/** Startup diagnostic panel. It never hides a failure: missing renderer or model is shown in red. */

export const MODEL_SOURCE_PATH = 'public/assets/models/human_base_female.glb';
export const MODEL_URL = './assets/models/human_base_female.glb';
export const MODEL_FALLBACK_URL = (import.meta.env.VITE_MODEL_URL ?? '').trim();

export type ModelSource = 'local' | 'fallback';

export interface ModelCandidate {
  url: string;
  source: ModelSource;
}

export interface LargestMesh {
  name: string;
  /** World size in metres (after grounding), x × y × z. */
  size: [number, number, number];
  count: number;
}

export interface ModelStats {
  /** Character meshes only (helper/rig shapes are not counted). */
  meshes: number;
  triangles: number;
  /** Meshes flagged hidden by KHR_node_visibility that are not skinned (rig/control shapes). */
  helperMeshes: string[];
  /** Skinned meshes flagged hidden by KHR_node_visibility (alternate outfit/hair parts). */
  variantMeshes: string[];
  /** Meshes that carry a COLOR_0 vertex color attribute. */
  vertexColorMeshes: string[];
  /** Share of COLOR_0 vertices that are near black (0-100). */
  vertexColorBlackPct: number;
  largest: LargestMesh[];
  morphTargets: string[];
  bones: string[];
}

export interface DiagnosticsHandlers {
  /** Called when the user clicks the vertex color toggle. */
  onToggleVertexColors?: (ignore: boolean) => void;
  /** Called when the user clicks the helper mesh toggle. */
  onToggleHelpers?: (show: boolean) => void;
}

export interface RendererInfo {
  /** e.g. "WebGLRenderer" */
  className: string;
  /** e.g. "WebGL2" */
  contextName: string;
  threeRevision: string;
  webgl2Available: boolean;
  webgpuAvailable: boolean;
  vendor: string;
  renderer: string;
  angleBackend: string;
}

type Tone = 'ok' | 'bad' | 'warn';
type Row = [label: string, value: string, tone?: Tone, cls?: string];

function makeRow(dl: HTMLDListElement, [label, value, tone, cls]: Row): void {
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  dd.textContent = value;
  if (tone) dd.classList.add(tone);
  if (cls) for (const name of cls.split(' ')) dd.classList.add(name);
  dl.append(dt, dd);
}

export function angleBackendFromRenderer(renderer: string): string {
  if (!/ANGLE/i.test(renderer)) return 'not ANGLE (native driver or masked)';
  if (/Vulkan/i.test(renderer)) return 'ANGLE → Vulkan';
  if (/OpenGL ES|OpenGLES/i.test(renderer)) return 'ANGLE → OpenGL ES';
  if (/Direct3D|D3D/i.test(renderer)) return 'ANGLE → Direct3D';
  if (/Metal/i.test(renderer)) return 'ANGLE → Metal';
  return 'ANGLE (backend not named in string)';
}

export function readRendererInfo(
  canvas: HTMLCanvasElement,
  rendererClass: string,
  threeRevision: string,
  isWebGL2Context: boolean,
): RendererInfo {
  const gl2 = canvas.getContext('webgl2') !== null;
  const probe = document.createElement('canvas');
  const webgl2Available = gl2 || probe.getContext('webgl2') !== null;
  const webgpuAvailable = 'gpu' in navigator;

  let vendor = 'unknown';
  let renderer = 'unknown';
  let contextName = isWebGL2Context ? 'WebGL2' : 'WebGL1 (unexpected)';

  const gl = (() => {
    try {
      return canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    } catch {
      return null;
    }
  })();

  if (gl && !isWebGL2Context) {
    contextName = 'WebGL2 context requested (got ' + (gl instanceof WebGL2RenderingContext ? 'WebGL2' : 'WebGL1') + ')';
  }

  if (gl) {
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      vendor = String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL));
      renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL));
    } else {
      vendor = String(gl.getParameter(gl.VENDOR));
      renderer = String(gl.getParameter(gl.RENDERER));
    }
  }

  return {
    className: rendererClass,
    contextName,
    threeRevision,
    webgl2Available,
    webgpuAvailable,
    vendor,
    renderer,
    angleBackend: angleBackendFromRenderer(renderer),
  };
}

export interface DiagnosticsPanel {
  setRenderer(info: RendererInfo): void;
  setModelChecking(): void;
  setModelLoading(candidate: ModelCandidate): void;
  setModelLoaded(candidate: ModelCandidate, stats: ModelStats): void;
  setModelMissing(reasons: string[]): void;
  setError(message: string): void;
  setAngles(info: { angle: string; rendererString: string; vendor: string }): void;
  setLook(info: { shading: string; background: string }): void;
}

const candidateLabel = (candidate: ModelCandidate): string =>
  candidate.source === 'local' ? 'local file' : 'VITE_MODEL_URL fallback';

const listNames = (names: string[]): string => (names.length > 0 ? names.join(', ') : 'none detected');

export function createDiagnosticsPanel(
  root: HTMLElement,
  threeRevision: string,
  handlers: DiagnosticsHandlers = {},
): DiagnosticsPanel {
  const panel = document.createElement('aside');
  panel.className = 'diag';
  panel.setAttribute('role', 'status');

  const title = document.createElement('h1');
  title.textContent = 'Startup diagnostics';

  const toggle = document.createElement('button');
  toggle.className = 'diag-toggle';
  toggle.type = 'button';
  toggle.textContent = 'hide';
  toggle.addEventListener('click', () => {
    const collapsed = panel.classList.toggle('collapsed');
    toggle.textContent = collapsed ? 'show' : 'hide';
  });

  const dl = document.createElement('dl');
  const controls = document.createElement('div');
  controls.className = 'diag-controls';

  const vertexColorButton = document.createElement('button');
  vertexColorButton.type = 'button';
  vertexColorButton.className = 'diag-ctrl';
  vertexColorButton.hidden = true;
  vertexColorButton.addEventListener('click', () => {
    loadedStats.ignoreVertexColors = !loadedStats.ignoreVertexColors;
    handlers.onToggleVertexColors?.(loadedStats.ignoreVertexColors);
    refresh();
  });

  const helperButton = document.createElement('button');
  helperButton.type = 'button';
  helperButton.className = 'diag-ctrl';
  helperButton.hidden = true;
  helperButton.addEventListener('click', () => {
    loadedStats.showHelpers = !loadedStats.showHelpers;
    handlers.onToggleHelpers?.(loadedStats.showHelpers);
    refresh();
  });

  controls.append(vertexColorButton, helperButton);

  const errorBox = document.createElement('div');
  errorBox.className = 'error';
  errorBox.hidden = true;

  panel.append(title, toggle, dl, controls, errorBox);
  root.append(panel);

  // View state for the loaded model. Toggles start in the safe state:
  // ignore the broken COLOR_0 data, hide the rig helper shapes.
  const loadedStats: {
    ignoreVertexColors: boolean;
    showHelpers: boolean;
    stats: ModelStats | null;
  } = {
    ignoreVertexColors: true,
    showHelpers: false,
    stats: null,
  };

  const rows = new Map<string, Row>();
  const render = (): void => {
    dl.textContent = '';
    for (const row of rows.values()) makeRow(dl, row);
  };

  const setError = (message: string | null): void => {
    errorBox.hidden = message === null;
    errorBox.textContent = message ?? '';
  };

  const refresh = (): void => {
    const stats = loadedStats.stats;
    vertexColorButton.hidden = stats === null;
    helperButton.hidden = stats === null;

    if (stats) {
      vertexColorButton.textContent = `Ignore vertex colors: ${loadedStats.ignoreVertexColors ? 'ON' : 'OFF'}`;
      vertexColorButton.classList.toggle('active', loadedStats.ignoreVertexColors);
      vertexColorButton.setAttribute('aria-pressed', loadedStats.ignoreVertexColors ? 'true' : 'false');

      helperButton.textContent = `Show helper meshes: ${loadedStats.showHelpers ? 'ON' : 'OFF'}`;
      helperButton.classList.toggle('active', loadedStats.showHelpers);
      helperButton.setAttribute('aria-pressed', loadedStats.showHelpers ? 'true' : 'false');

      if (stats.vertexColorMeshes.length === 0) {
        rows.set('vertexColors', ['Vertex colors', 'none — no COLOR_0 in this model']);
      } else {
        const n = stats.vertexColorMeshes.length;
        const pct = Math.round(stats.vertexColorBlackPct);
        const note = `COLOR_0 in ${n} meshes, ${pct}% of those vertices are black`;
        rows.set(
          'vertexColors',
          loadedStats.ignoreVertexColors
            ? ['Vertex colors', `ignored (${note})`, 'ok']
            : ['Vertex colors', `applied (${note})`, 'warn'],
        );
      }

      if (stats.helperMeshes.length === 0) {
        rows.set('helpers', ['Helper meshes', 'none found']);
      } else {
        const names = stats.helperMeshes.join(', ');
        rows.set(
          'helpers',
          loadedStats.showHelpers
            ? ['Helper meshes', `shown: ${names}`, 'warn', 'names']
            : ['Helper meshes', `hidden: ${names}`, 'ok', 'names'],
        );
      }
    }
    render();
  };

  rows.set('three', ['Three.js', `r${threeRevision}`, 'ok']);
  rows.set('renderer', ['Renderer', 'checking…']);
  rows.set('context', ['Active context', 'checking…']);
  rows.set('webgl2', ['WebGL2 available', 'checking…']);
  rows.set('webgpu', ['WebGPU available', 'checking…']);
  rows.set('vendor', ['GPU vendor', 'checking…']);
  rows.set('gpu', ['GPU renderer', 'checking…']);
  rows.set('angle', ['ANGLE backend', 'checking…']);
  rows.set('lighting', ['Lighting', 'PMREM room environment + hemisphere, key, rim, fill', 'ok']);
  rows.set('shading', ['Shading', 'Neutral Clay', 'ok']);
  rows.set('background', ['Background', 'Dark grid', 'ok']);
  rows.set('model', ['Model', 'checking…']);
  rows.set('source', ['Model source', 'checking…']);
  rows.set('url', ['Model URL in use', MODEL_URL]);
  rows.set('path', ['Expected local path', MODEL_SOURCE_PATH]);
  rows.set('fallback', ['Fallback (VITE_MODEL_URL)', MODEL_FALLBACK_URL || 'not set', MODEL_FALLBACK_URL ? 'ok' : 'warn']);
  rows.set('meshes', ['Meshes', '—']);
  rows.set('triangles', ['Triangles', '—']);
  rows.set('morphs', ['Morph targets', '—', undefined, 'names']);
  rows.set('bones', ['Bones', '—', undefined, 'names']);
  rows.set('vertexColors', ['Vertex colors', '—']);
  rows.set('helpers', ['Helper meshes', '—', undefined, 'names']);
  rows.set('variants', ['Hidden variant parts', '—', undefined, 'names']);
  rows.set('largest', ['Largest meshes', '—', undefined, 'largest']);
  render();

  return {
    setRenderer(info) {
      rows.set('renderer', ['Renderer', info.className, info.className === 'WebGLRenderer' ? 'ok' : 'warn']);
      rows.set('context', ['Active context', info.contextName, info.contextName === 'WebGL2' ? 'ok' : 'warn']);
      rows.set('webgl2', ['WebGL2 available', info.webgl2Available ? 'yes' : 'no', info.webgl2Available ? 'ok' : 'bad']);
      rows.set('webgpu', ['WebGPU available', info.webgpuAvailable ? 'yes (not used)' : 'no', info.webgpuAvailable ? 'ok' : 'warn']);
      rows.set('vendor', ['GPU vendor', info.vendor, 'ok']);
      rows.set('gpu', ['GPU renderer', info.renderer, 'ok']);
      rows.set('angle', ['ANGLE backend', info.angleBackend, 'ok']);
      render();
    },
    setModelChecking() {
      rows.set('model', ['Model', 'checking…']);
      rows.set('source', ['Model source', 'checking…']);
      rows.set('url', ['Model URL in use', MODEL_URL]);
      render();
    },
    setModelLoading(candidate) {
      rows.set(
        'model',
        candidate.source === 'local'
          ? ['Model', 'found — loading', 'ok']
          : ['Model', 'local file missing — loading fallback', 'warn'],
      );
      rows.set('source', ['Model source', candidateLabel(candidate)]);
      rows.set('url', ['Model URL in use', candidate.url]);
      render();
    },
    setModelLoaded(candidate, stats) {
      const local = candidate.source === 'local';
      loadedStats.stats = stats;
      loadedStats.ignoreVertexColors = true;
      loadedStats.showHelpers = false;
      rows.set(
        'model',
        ['Model', local ? 'loaded from local file' : 'loaded from fallback URL (local file missing)', local ? 'ok' : 'warn'],
      );
      rows.set('source', ['Model source', candidateLabel(candidate), local ? 'ok' : 'warn']);
      rows.set('url', ['Model URL in use', candidate.url]);
      rows.set('meshes', ['Meshes', String(stats.meshes), stats.meshes > 0 ? 'ok' : 'bad']);
      rows.set('triangles', [
        'Triangles',
        stats.triangles.toLocaleString('en-US'),
        stats.triangles > 0 ? 'ok' : 'bad',
      ]);
      rows.set('morphs', [
        `Morph targets (${stats.morphTargets.length})`,
        listNames(stats.morphTargets),
        undefined,
        'names',
      ]);
      rows.set('bones', [`Bones (${stats.bones.length})`, listNames(stats.bones), undefined, 'names']);
      rows.set(
        'variants',
        stats.variantMeshes.length > 0
          ? ['Hidden variant parts', `hidden by glTF flag: ${stats.variantMeshes.join(', ')}`, 'ok', 'names']
          : ['Hidden variant parts', 'none'],
      );
      rows.set('largest', [
        'Largest meshes',
        stats.largest.length > 0
          ? stats.largest
              .map((m) => {
                const [x, y, z] = m.size.map((v) => v.toFixed(2));
                const many = m.count > 1 ? ` ×${m.count}` : '';
                return `${m.name}${many} — ${x} × ${y} × ${z} m`;
              })
              .join('\n')
          : 'none',
        undefined,
        'largest',
      ]);
      setError(null);
      refresh();
    },
    setModelMissing(reasons) {
      loadedStats.stats = null;
      rows.set('model', ['Model', 'MISSING — no model loaded', 'bad']);
      rows.set('source', ['Model source', 'none', 'bad']);
      rows.set('url', ['Model URL in use', 'none']);
      rows.set('meshes', ['Meshes', '—']);
      rows.set('triangles', ['Triangles', '—']);
      rows.set('morphs', ['Morph targets', '—', undefined, 'names']);
      rows.set('bones', ['Bones', '—', undefined, 'names']);
      rows.set('vertexColors', ['Vertex colors', '—']);
      rows.set('helpers', ['Helper meshes', '—', undefined, 'names']);
      rows.set('variants', ['Hidden variant parts', '—', undefined, 'names']);
      rows.set('largest', ['Largest meshes', '—', undefined, 'largest']);
      setError(
        [
          'Model file not found.',
          `Local path: ${MODEL_SOURCE_PATH} (served at ${MODEL_URL})`,
          `Fallback VITE_MODEL_URL: ${MODEL_FALLBACK_URL || 'not set'}`,
          ...(reasons.length > 0 ? ['Details:', ...reasons.map((reason) => `- ${reason}`)] : []),
          'The viewport shows the grid only. Add the file or set VITE_MODEL_URL, then rebuild.',
        ].join('\n'),
      );
      refresh();
    },
    setError(message) {
      setError(message);
    },
    setAngles(info) {
      rows.set('vendor', ['GPU vendor', info.vendor, 'ok']);
      rows.set('gpu', ['GPU renderer', info.rendererString, 'ok']);
      rows.set('angle', ['ANGLE backend', info.angle, 'ok']);
      render();
    },
    setLook(info) {
      rows.set('shading', ['Shading', info.shading, 'ok']);
      rows.set('background', ['Background', info.background, 'ok']);
      render();
    },
  };
}
