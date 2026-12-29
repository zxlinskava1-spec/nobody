/** Startup diagnostic panel. It never hides a failure: missing renderer or model is shown in red. */

export const MODEL_SOURCE_PATH = 'public/assets/models/human_base_female.glb';
export const MODEL_URL = './assets/models/human_base_female.glb';
export const MODEL_FALLBACK_URL = (import.meta.env.VITE_MODEL_URL ?? '').trim();

export type ModelSource = 'local' | 'fallback';

export interface ModelCandidate {
  url: string;
  source: ModelSource;
}

export interface ModelStats {
  meshes: number;
  triangles: number;
  morphTargets: string[];
  bones: string[];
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
  if (cls) dd.classList.add(cls);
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
}

const candidateLabel = (candidate: ModelCandidate): string =>
  candidate.source === 'local' ? 'local file' : 'VITE_MODEL_URL fallback';

const listNames = (names: string[]): string => (names.length > 0 ? names.join(', ') : 'none detected');

export function createDiagnosticsPanel(root: HTMLElement, threeRevision: string): DiagnosticsPanel {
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
  const errorBox = document.createElement('div');
  errorBox.className = 'error';
  errorBox.hidden = true;

  panel.append(title, toggle, dl, errorBox);
  root.append(panel);

  const rows = new Map<string, Row>();
  const render = (): void => {
    dl.textContent = '';
    for (const row of rows.values()) makeRow(dl, row);
  };

  const setError = (message: string | null): void => {
    errorBox.hidden = message === null;
    errorBox.textContent = message ?? '';
  };

  rows.set('three', ['Three.js', `r${threeRevision}`, 'ok']);
  rows.set('renderer', ['Renderer', 'checking…']);
  rows.set('context', ['Active context', 'checking…']);
  rows.set('webgl2', ['WebGL2 available', 'checking…']);
  rows.set('webgpu', ['WebGPU available', 'checking…']);
  rows.set('vendor', ['GPU vendor', 'checking…']);
  rows.set('gpu', ['GPU renderer', 'checking…']);
  rows.set('angle', ['ANGLE backend', 'checking…']);
  rows.set('model', ['Model', 'checking…']);
  rows.set('source', ['Model source', 'checking…']);
  rows.set('url', ['Model URL in use', MODEL_URL]);
  rows.set('path', ['Expected local path', MODEL_SOURCE_PATH]);
  rows.set('fallback', ['Fallback (VITE_MODEL_URL)', MODEL_FALLBACK_URL || 'not set', MODEL_FALLBACK_URL ? 'ok' : 'warn']);
  rows.set('meshes', ['Meshes', '—']);
  rows.set('triangles', ['Triangles', '—']);
  rows.set('morphs', ['Morph targets', '—', undefined, 'names']);
  rows.set('bones', ['Bones', '—', undefined, 'names']);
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
      setError(null);
      render();
    },
    setModelMissing(reasons) {
      rows.set('model', ['Model', 'MISSING — no model loaded', 'bad']);
      rows.set('source', ['Model source', 'none', 'bad']);
      rows.set('url', ['Model URL in use', 'none']);
      rows.set('meshes', ['Meshes', '—']);
      rows.set('triangles', ['Triangles', '—']);
      rows.set('morphs', ['Morph targets', '—', undefined, 'names']);
      rows.set('bones', ['Bones', '—', undefined, 'names']);
      setError(
        [
          'Model file not found.',
          `Local path: ${MODEL_SOURCE_PATH} (served at ${MODEL_URL})`,
          `Fallback VITE_MODEL_URL: ${MODEL_FALLBACK_URL || 'not set'}`,
          ...(reasons.length > 0 ? ['Details:', ...reasons.map((reason) => `- ${reason}`)] : []),
          'The viewport shows the grid only. Add the file or set VITE_MODEL_URL, then rebuild.',
        ].join('\n'),
      );
      render();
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
  };
}
