// Plain TypeScript (ESLint's typed rules, type-coverage) cannot read a .vue
// file, so an import of one falls back to this declaration there. vue-tsc
// resolves the component itself and checks its real props.
declare module '*.vue' {
  import type { DefineComponent } from 'vue';

  const component: DefineComponent;
  export default component;
}

interface ImportMetaEnv {
  /** Opaque web build id, also carried by /_app/version.json (vite.config.ts). */
  readonly VITE_APP_VERSION: string;
  /** The released version of the web, such as 1.13.0 (vite.config.ts). */
  readonly VITE_APP_RELEASE: string;
  /** `1` forces the New Year season on in dev builds only (shared/season/new-year.ts). */
  readonly VITE_NEW_YEAR_FORCE?: string;
}
