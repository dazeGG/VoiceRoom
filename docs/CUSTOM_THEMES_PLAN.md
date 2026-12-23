# Custom themes: target state

Plan for `feature/custom-themes`. Nothing here ships until its task is merged; the last task replaces this file with the lasting notes in `docs/ARCHITECTURE.md` and `DESIGN.md`. UI strings are quoted in Russian.

## What the user gets

- Settings, «Внешний вид»: one grid of theme cards, at most four in a row. Three standard themes, `Graphite Volt`, `Graphite Ice`, `Graphite Coral`, then the user's own, then one dashed tile «Добавить».
- The selected theme has a row below the grid: name, code, icon buttons. Copy, edit (pencil, primary), delete (danger, own themes only), restore (changed standard themes only). Deleting offers «Вернуть». Own themes show «Тема хранится только на этом устройстве. Чтобы не потерять её цвета, сохраните код.»
- Standard themes are edited in place like any other and cannot be deleted.
- The editor opens inside the settings with a back button. Title «Добавить тему» for a new theme, the theme's name for an existing one. Fields: «Код темы», «Название темы», «Акцент», «Подстроить интерфейс под акцент», «Фон», «Скругление» (0–15), «Все цвета» (12), «Свой CSS», and a room preview. The whole app previews the draft; it is saved only by the button, «Отмена» restores.
- A new theme starts from the active theme's accent and radius, on the graphite background.
- A theme code in a room or direct message becomes a card with a small room. «Примерить» opens a dialog with a before/after slider over a room picture and the list of colours that change; «Применить» adds and activates the theme.
- Custom CSS, documented in the public help.

Themes live on the device only. The API stores and validates nothing.

## Decisions

- **Always dark.** The background gives a hue, never brightness. Light themes are out of scope.
- **The picker offers valid colours only**: accents with OKLCH lightness from 72.2%, backgrounds between 12.1% and 21.9% with chroma up to 0.044. «Все цвета» uses the full range. A code from someone else is fitted to the same ranges on read.
- **The code holds colours and the radius**, never a name or CSS.
- **An unchanged standard theme uses its existing class and tokens**, so nobody sees a change until they edit a theme.
- **Generated colours go into a stylesheet, never into inline styles on `<html>`**: inline styles would beat the user's CSS.

## Contracts

### `@voiceroom/ui-kit/theme-colors` (no DOM, no Vue)

```ts
type ThemeColorKey = 'bg' | 'surface' | 'surface2' | 'surface3' | 'line' | 'text' | 'text2' | 'ink' | 'speaking' | 'online' | 'danger' | 'warning';
interface ThemeSeed { accent: string; background: string; radius: number; overrides: Partial<Record<ThemeColorKey, string>> }
interface ColorRange { minLightness: number; maxLightness: number; maxChroma: number }
const THEME_COLOR_KEYS: readonly ThemeColorKey[]; // the order is part of the code format
const ACCENT_RANGE, BACKGROUND_RANGE, FULL_RANGE: ColorRange;
const GRAPHITE_BACKGROUND: string;
function toOklch(hex: string): { l: number; c: number; h: number }; // h in degrees
function fromOklch(l: number, c: number, h: number): string;
function maxChroma(l: number, h: number): number;
function fitColor(hex: string, range: ColorRange): string;
function tintBackground(accent: string): string;
function themeColors(seed: ThemeSeed): Record<ThemeColorKey | 'accent', string>;
function themeVariables(seed: ThemeSeed): Record<`--${string}`, string>; // every --vr-* colour and --radius-* that a theme changes
function colorDistance(a: string, b: string): number; // OKLab
```

Colours are lower-case `#rrggbb`. `radius` is 0–15; 10 keeps today's `--radius-*` values and the rest scale by `radius / 10` (`--radius-pill` never changes).

### `apps/web/src/shared/theme`

- `theme-code.ts`: `encodeTheme(seed)`, `decodeTheme(text): { ok: true; seed } | { ok: false; reason: 'invalid' | 'newer' }`, `findThemeCode(text): string | null`.
- `theme.store.ts`: `themes`, `active`, `preview(seed, css?)`, `clearPreview()`, `select(id)`, `add({ name, seed, css })`, `update(id, patch)`, `remove(id)`, `restore(theme, index)`, `reset(id)`, `isChanged(id)`. Storage keys: `voiceroom.theme` (id, unchanged) and `voiceroom.themes` (own themes and changed standard ones). Broken or foreign storage falls back to the standard themes. Other tabs follow the `storage` event.

### Code format

`VR-XXXXX-XXXXX-XXXXX`, base32 alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`. Case, spaces and dashes are ignored; `O` reads as `0`, `I` and `L` as `1`. Bits: version (4, now 1), CRC-16/CCITT-FALSE of version + body (16), radius (4), overrides flag (1), accent (24), background (24), then with overrides a 12-bit mask in `THEME_COLOR_KEYS` order and 24 bits per colour, zero-padded to a multiple of 5. Reference vectors: accent `#66d5f7`, background `#0c0d0f`, radius 10 is `VR-2S32M-CVAZE-30D1W`; accent `#ff9e6d`, background `#1d1222`, radius 14 is `VR-21K5W-ZYF6T-78J48`.

### Custom CSS

- Parts carry `data-vr-part="<name>"`; states are space-separated in `data-vr-state`. The names are a public contract listed in `apps/web/src/shared/theme/theme-parts.ts` and in the help. Our own styles still never select on `data-*`.
- The user's text is parsed by the browser, `:root`/`html` become `:scope`, keyframes stay at the top level, and the rest is wrapped in `@scope (:root) to ([data-vr-locked])`. Without `@scope` support the CSS does not apply.
- `data-vr-locked` marks the settings, sign-in and password dialogs, account deletion and the call safety code. Locked surfaces also keep the theme's own variable values.
- Limit: 1 MB of text. External URLs are stopped by the CSP.
- Escape hatch: `?safe=1`, or Ctrl+Alt+Shift+T, runs the app without the custom theme and CSS until the next start.

## Tasks

| # | Branch | Scope | Needs |
| --- | --- | --- | --- |
| 1 | `task/theme-core` | Colours, code, store, applying a theme, `--vr-speaking`, tile colour mixing, theme-color meta | |
| 2 | `task/theme-parts` | `data-vr-part`, `data-vr-state`, `data-vr-locked` and their tests | |
| 3 | `task/theme-kit` | Kit `ColorPicker` and `CompareSlider`, web `ThemePreview` | 1 |
| 4 | `task/theme-css` | Custom CSS engine and safe mode | 1, 2 |
| 5 | `task/theme-settings` | Theme list and editor | 3, 4 |
| 6 | `task/theme-chat` | Chat card and the compare dialog | 3 |
| 7 | `task/theme-docs` | Public help, `DESIGN.md`, `ARCHITECTURE.md`, e2e of the main flows | 5, 6 |

Acceptance for the milestone: `npm run check`, `npm test` and `npm run build` pass; the screens are reviewed at 1440px and 390px; an app without custom themes looks exactly as before.

## Rollback

Everything is client side. Reverting the merge leaves two unused localStorage keys; an unknown theme id already falls back to `graphite-volt`.
