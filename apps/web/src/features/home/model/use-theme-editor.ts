// The draft of one theme while the editor is open. Every change is shown by the
// whole app at once; leaving the editor any way but saving takes it back.
import {
  GRAPHITE_BACKGROUND,
  THEME_COLOR_KEYS,
  themeColors,
  tintBackground,
  type ThemeColorKey,
  type ThemeSeed
} from '@voiceroom/ui-kit/theme-colors';
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { t } from '@/shared/i18n';
import { compileCustomCss, customCssFits } from '@/shared/theme/custom-css';
import { decodeTheme, encodeTheme } from '@/shared/theme/theme-code';
import { useThemeStore, type Theme } from '@/shared/theme/theme.store';

export type CodeState = 'idle' | 'applied' | 'invalid' | 'newer';
/** `code` and `css` name the field that blocks saving; `unstored` themes live until the app closes. */
export type SaveResult = 'saved' | 'unstored' | 'code' | 'css';

/** The kit draws lines as white at 7%; the swatch shows what that looks like on a panel. */
function lineSwatch(surface: string): string {
  const mixed = [1, 3, 5].map((start) => {
    const channel = Number.parseInt(surface.slice(start, start + 2), 16);
    return Math.round(channel + (255 - channel) * 0.07)
      .toString(16)
      .padStart(2, '0');
  });
  return `#${mixed.join('')}`;
}

/** `source` is the theme being edited; without one the draft is a new theme. */
export function useThemeEditor(source: Theme | undefined) {
  const store = useThemeStore();
  const initial: ThemeSeed = source?.seed ?? {
    accent: store.active.seed.accent,
    background: GRAPHITE_BACKGROUND,
    radius: store.active.seed.radius,
    overrides: {}
  };

  const name = ref(source?.name ?? '');
  const seed = shallowRef(initial);
  const css = ref(source?.css ?? '');
  const code = ref('');
  const codeState = ref<CodeState>('idle');
  // The background to return to when the tint is switched off.
  let plainBackground: string | undefined;

  const tinted = computed(() => seed.value.background === tintBackground(seed.value.accent));
  const changedColors = computed(
    () => THEME_COLOR_KEYS.filter((key) => seed.value.overrides[key] !== undefined).length
  );
  const colors = computed(() => {
    const all = themeColors(seed.value);
    return seed.value.overrides.line ? all : { ...all, line: lineSwatch(all.surface) };
  });
  // Whether this browser can apply custom CSS at all; it does not depend on the text.
  const cssSupported = compileCustomCss('').ok;
  /** Too large blocks saving; an unsupported browser keeps the text without applying it. */
  const cssProblem = computed<'too-large' | 'unsupported' | undefined>(() => {
    if (!customCssFits(css.value)) return 'too-large';
    return css.value && !cssSupported ? 'unsupported' : undefined;
  });

  function paint(): void {
    // An untouched theme keeps its own look: a standard one is painted by its
    // class, which differs slightly from colours generated from the same seed.
    if (source && css.value === source.css && encodeTheme(seed.value) === encodeTheme(source.seed))
      store.clearPreview();
    else store.preview(seed.value, css.value);
  }

  function setSeed(patch: Partial<ThemeSeed>): void {
    seed.value = { ...seed.value, ...patch };
    paint();
  }

  function setAccent(accent: string): void {
    setSeed(tinted.value ? { accent, background: tintBackground(accent) } : { accent });
  }

  function setTinted(on: boolean): void {
    const tint = tintBackground(seed.value.accent);
    if (on) {
      plainBackground = seed.value.background;
      setSeed({ background: tint });
    } else {
      setSeed({ background: plainBackground && plainBackground !== tint ? plainBackground : GRAPHITE_BACKGROUND });
    }
  }

  function setColor(key: ThemeColorKey, color: string): void {
    setSeed({ overrides: { ...seed.value.overrides, [key]: color } });
  }

  function resetColor(key: ThemeColorKey): void {
    const overrides: ThemeSeed['overrides'] = {};
    for (const other of THEME_COLOR_KEYS) {
      const color = seed.value.overrides[other];
      if (color && other !== key) overrides[other] = color;
    }
    setSeed({ overrides });
  }

  function setCss(value: string): void {
    css.value = value;
    paint();
  }

  function setCode(value: string): void {
    code.value = value;
    codeState.value = 'idle';
  }

  /** Takes colours and radius from the typed code; the name and the CSS stay. */
  function applyCode(): boolean {
    const text = code.value.trim();
    if (!text) return true;
    const result = decodeTheme(text);
    if (!result.ok) {
      codeState.value = result.reason;
      return false;
    }
    plainBackground = undefined;
    code.value = encodeTheme(result.seed);
    codeState.value = 'applied';
    setSeed(result.seed);
    return true;
  }

  function save(): SaveResult {
    // A code that was typed and not applied is what the user means to save.
    if (codeState.value !== 'applied' && !applyCode()) return 'code';
    if (cssProblem.value === 'too-large') return 'css';
    const draft = { name: name.value.trim() || t('Моя тема'), seed: seed.value, css: css.value };
    const stored = source ? store.update(source.id, draft) : store.add(draft);
    return stored ? 'saved' : 'unstored';
  }

  paint();
  onBeforeUnmount(() => store.clearPreview());

  return {
    name,
    seed,
    css,
    code,
    codeState,
    colors,
    tinted,
    changedColors,
    cssProblem,
    setSeed,
    setAccent,
    setTinted,
    setColor,
    resetColor,
    setCss,
    setCode,
    applyCode,
    save
  };
}
