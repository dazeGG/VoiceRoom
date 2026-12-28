// What this computer is, as far as the page can tell, for the application to the
// test. Read on the computer and shown in the form; it leaves only as part of the
// message the person sends.

import { isRecord } from '@voiceroom/shared/guards';
import { t } from '@/shared/i18n';
import { isWindows } from './r-beta';

/**
 * The model name out of what WebGL calls the renderer, such as
 * «ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 (0x00002184) Direct3D11 vs_5_0 ps_5_0, D3D11)».
 * Null for a software renderer and for a browser that only names a similar card.
 */
export function graphicsName(renderer: string): string | null {
  if (/swiftshader|llvmpipe|basic render|or similar/i.test(renderer)) return null;
  const inside = /^ANGLE \((.*)\)$/.exec(renderer.trim())?.[1];
  const parts = inside?.split(', ');
  const device = parts ? (parts.length > 2 ? parts.slice(1, -1).join(', ') : parts.at(-1)) : renderer;
  const name = (device ?? '')
    .replace(/^ANGLE [\w ]*Renderer: /, '')
    .replace(/\s*(Direct3D|OpenGL|vs_\d).*$/, '')
    .replace(/\s*\(0x[0-9a-f]+\)/gi, '')
    .replace(/\((R|TM)\)/gi, '')
    .trim();
  return name || null;
}

function graphics(): string | null {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return null;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer: unknown = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return typeof renderer === 'string' ? graphicsName(renderer) : null;
  } catch {
    return null;
  }
}

// Read through a guard: the site declares these Client Hints with other values, in the same program.
interface ClientHints {
  getHighEntropyValues: (hints: string[]) => Promise<unknown>;
}

function hasClientHints(value: unknown): value is ClientHints {
  return isRecord(value) && typeof value.getHighEntropyValues === 'function';
}

/** Windows 11 reports platform version 13 and above, Windows 10 below it; 0 is an older Windows. */
async function windows(): Promise<string | null> {
  // Other systems report a platform version of their own.
  if (!isWindows(navigator.userAgent)) return null;
  try {
    const data: unknown = navigator.userAgentData;
    if (!hasClientHints(data)) return null;
    const values = await data.getHighEntropyValues(['platformVersion']);
    const major = isRecord(values) ? Number.parseInt(String(values.platformVersion), 10) : Number.NaN;
    if (!(major > 0)) return null;
    return major >= 13 ? 'Windows 11' : 'Windows 10';
  } catch {
    return null;
  }
}

/** The processor and memory, which only the Windows app can tell (desktop 1.15+). */
async function hardware(): Promise<{ cpu: string | null; memoryGb: number | null }> {
  try {
    const value: unknown = await window.voiceRoomDesktopLoad?.hardware?.();
    if (isRecord(value)) {
      const { cpu, memoryGb } = value;
      return {
        cpu: typeof cpu === 'string' && cpu.trim() ? cpu.trim() : null,
        memoryGb: typeof memoryGb === 'number' && memoryGb > 0 ? memoryGb : null
      };
    }
  } catch {
    // An older app: the two stay unknown.
  }
  return { cpu: null, memoryGb: null };
}

/** One line of what is known, such as «…, NVIDIA GeForce GTX 1660, 16 ГБ, Windows 11»; empty when nothing is. */
export async function describeComputer(): Promise<string> {
  const [{ cpu, memoryGb }, system] = await Promise.all([hardware(), windows()]);
  const memory = memoryGb === null ? null : t('{p0} ГБ', { p0: memoryGb });
  return [cpu, graphics(), memory, system].filter(Boolean).join(', ');
}
