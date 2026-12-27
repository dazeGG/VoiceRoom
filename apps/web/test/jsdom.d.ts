// jsdom ships no types. The part of it the splash test uses: a window of its
// own that can run a script the way a browser would.
declare module 'jsdom' {
  export class JSDOM {
    constructor(html: string, options: { url: string; runScripts: 'outside-only' });
    readonly window: Window & {
      eval(code: string): unknown;
      readonly Storage: typeof Storage;
      readonly DOMException: typeof DOMException;
    };
  }
}
