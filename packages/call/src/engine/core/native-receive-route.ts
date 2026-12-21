// Set by the native receive controller. Playback and device code can observe
// the route without importing the controller and its LiveKit dependencies.
export const nativeReceiveRoute: {
  active: boolean;
  settingsChanged?: (options?: { devicesChanged?: boolean }) => void;
} = { active: false };

// A switch can complete between two browser stats polls.
let receivePathGeneration = 0;

export function advanceReceivePath(): void {
  receivePathGeneration += 1;
}

export function currentReceivePath(): number {
  return receivePathGeneration;
}

export function setNativeReceiveRouteActive(active: boolean): void {
  if (nativeReceiveRoute.active !== active) advanceReceivePath();
  nativeReceiveRoute.active = active;
}
