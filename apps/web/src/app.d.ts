// Globals of the desktop shell and Client Hints, as in apps/web/src/app.d.ts.
declare global {
  namespace App {}

  /** Present only when a Node host (SSR, tests) runs the code; `typeof process` guards every use. */
  var process: { env: Record<string, string | undefined> } | undefined;

  /** Chromium's User-Agent Client Hints; other browsers have none. */
  interface NavigatorUAData {
    mobile?: boolean;
  }
  interface Navigator {
    userAgentData?: NavigatorUAData;
  }
  interface WorkerNavigator {
    userAgentData?: NavigatorUAData;
  }

  interface Window {
    voiceRoomLocale?: {
      get: () => Promise<unknown>;
      set: (locale: 'ru' | 'en' | 'fr') => Promise<unknown>;
      subscribe: (listener: (locale: unknown) => void) => () => void;
    };
    voiceRoomDesktopAppIcon?: {
      getTheme: () => Promise<unknown>;
      setTheme: (theme: string) => Promise<unknown>;
    };
    voiceRoomDesktopAttention?: {
      requestAttention: (options?: { critical?: boolean }) => Promise<unknown>;
      setBadgeCount: (count: number) => Promise<unknown>;
    };
    voiceRoomDesktopAutostart?: {
      getSettings: () => Promise<unknown>;
      setSettings: (settings: { openAtLogin?: boolean; startMinimized?: boolean }) => Promise<unknown>;
    };
    voiceRoomDesktopCall?: {
      onAction: (handler: (payload: unknown) => void) => () => void;
      setState: (state: {
        active: boolean;
        roomId?: string;
        roomName?: string;
        micMuted?: boolean;
        outputMuted?: boolean;
      }) => Promise<unknown>;
    };
    voiceRoomDesktopDiagnostics?: {
      copyInfo: () => Promise<unknown>;
      getInfo: () => Promise<unknown>;
      openLogsFolder: () => Promise<unknown>;
      setContext: (context: { userId: string; roomId: string }) => Promise<unknown>;
    };
    voiceRoomDesktopIdle?: {
      getSystemIdleTime: () => Promise<number>;
    };
    /** Cumulative CPU time (desktop 1.4.9+), with memory and startup marks on desktop 1.9.0+. */
    voiceRoomDesktopLoad?: {
      read: () => Promise<unknown>;
      /** Desktop 1.15.0+: `{ cpu, memoryGb }` of this computer, or null. */
      hardware?: () => Promise<unknown>;
    };
    voiceRoomDesktopLinks?: {
      onOpen: (handler: (payload: unknown) => void) => () => void;
    };
    voiceRoomDesktopNotifications?: {
      /** Answers `{ ok: false }` when the page should show the notification itself. */
      show: (payload: { title: string; body: string; tag: string; dedupeKey: string; route?: string }) => unknown;
    };
    voiceRoomDesktopOverlay?: {
      addGame: (exe?: string) => Promise<unknown>;
      getForeground: () => Promise<unknown>;
      getSettings: () => Promise<unknown>;
      preview: () => Promise<unknown>;
      removeGame: (exe: string) => Promise<unknown>;
      /**
       * Besides enabled, anchor, avatarSize, allowedExecutables and showNames, a newer shell takes `nameMode`
       * ('always' | 'speaking' | 'never'), `participants` ('all' | 'speaking'), `nameBackground` (integer
       * 20..80) and `showViewers` (boolean). An older one ignores them and does not return them.
       */
      setSettings: (settings: Record<string, unknown>) => Promise<unknown>;
      setSnapshot: (snapshot: { participants?: unknown[] }) => Promise<unknown>;
      setSuspended: (suspended: boolean) => Promise<unknown>;
    };
    voiceRoomDesktopSystem?: {
      getState: () => Promise<unknown>;
      onState: (handler: (payload: unknown) => void) => () => void;
      onWake: (handler: (payload: unknown) => void) => () => void;
    };
    voiceRoomDesktopUpdate?: {
      /** Absent on older shells. `ok: false`: the check failed or this build cannot check. */
      check?: () => Promise<{ status: 'none' | 'downloading' | 'ready'; version: string; ok: boolean }>;
      getState: () => Promise<unknown>;
      onState: (handler: (payload: unknown) => void) => () => void;
      install: () => Promise<unknown>;
    };
    voiceRoomRuntime?: {
      isDesktop?: boolean;
      platform?: string;
      version?: string;
      buildHash?: string | null;
    };
    voiceRoomDesktop?: Window['voiceRoomRuntime'];
  }
}

export {};
