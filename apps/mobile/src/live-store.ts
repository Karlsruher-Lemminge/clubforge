/** Merkt je Person, in welchen Chats dieses Gerät teilt (Live-Standort); nativ: live-store.native.ts. */
export function readShares(me: string): string | null {
  try {
    return window.localStorage.getItem(`cf-live.${me}`);
  } catch {
    return null;
  }
}

export function writeShares(me: string, value: string | null): void {
  try {
    if (value) window.localStorage.setItem(`cf-live.${me}`, value);
    else window.localStorage.removeItem(`cf-live.${me}`);
  } catch {
    // gesperrter Speicher: dann übersteht es das Neuladen nicht
  }
}
