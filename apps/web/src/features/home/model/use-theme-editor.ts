// The draft of one theme while the editor is open. Every change is shown by the
// whole app at once; leaving the editor any way but saving takes it back.
import {
  GRAPHITE_BACKGROUND,
  THEME_COLOR_KEYS,
  tintBackground,
  type ThemeColorKey,
  type ThemeSeed
} from '@voiceroom/ui-kit/theme-colors';
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { t } from '@/shared/i18n';
import { loadCustomCssCompiler } from '@/shared/theme/custom-css-sheets';
import { customCssFits, customCssSupported } from '@/shared/theme/custom-css-support';
import { seenColors } from '@/shared/theme/theme-changes';
import { decodeTheme, encodeTheme } from '@/shared/theme/theme-code';
import { hasCode } from '@/shared/theme/theme-match';
import { useThemeStore, type Theme } from '@/shared/theme/theme.store';
import { useUnsavedDraft } from './use-leave-guard';

export type CodeState = 'idle' | 'applied' | 'invalid' | 'newer';
/** `code` and `css` name the field that blocks saving; `unstored` themes live until the app closes. */
export type SaveResult = 'saved' | 'unstored' | 'code' | 'css';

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
  const colors = computed(() => seenColors(seed.value));
  // Whether this browser can apply custom CSS at all; it does not depend on the text.
  const cssSupported = customCssSupported();
  /** Too large blocks saving; an unsupported browser keeps the text without applying it. */
  const cssProblem = computed<'too-large' | 'unsupported' | undefined>(() => {
    if (!customCssFits(css.value)) return 'too-large';
    return css.value && !cssSupported ? 'unsupported' : undefined;
  });

  /** Whether closing now would lose something the user did. */
  const changed = computed(
    () =>
      name.value.trim() !== (source?.name ?? '') ||
      css.value !== (source?.css ?? '') ||
      encodeTheme(seed.value) !== encodeTheme(initial) ||
      (code.value.trim() !== '' && codeState.value !== 'applied')
  );
  const release = useUnsavedDraft(() => changed.value);

  function paint(): void {
    // An untouched draft is the theme as it is on screen. In safe mode that is the
    // standard look, which must stay until something is changed: the theme's own
    // colours may be what needs repair.
    if (source && css.value === source.css && hasCode(source, seed.value)) store.clearPreview();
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
    // Another tab may have deleted the theme meanwhile: the draft is then kept as a new one.
    const stored = source && store.has(source.id) ? store.update(source.id, draft) : store.add(draft);
    // A saved theme is meant to be seen, even when safe mode was hiding the broken one.
    store.leaveSafeMode();
    return stored ? 'saved' : 'unstored';
  }

  // Ready before anything is typed, so the preview never waits for it.
  if (cssSupported) void loadCustomCssCompiler();
  paint();
  onBeforeUnmount(() => {
    release();
    store.clearPreview();
  });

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
    changed,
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
