import { useCallback, useEffect, useState } from "react";

/**
 * Whether the desktop sidebar is folded to its icon rail (user ask 2026-12-08: "make sure it
 * remembers what state it's in across page navigation and refreshes"). Kept in this browser, not
 * the account: a narrow laptop and a wide monitor want different answers. Read once on load, so a
 * refresh paints the remembered width from the first frame, and followed across this browser's
 * other tabs through the `storage` event.
 */
export const SIDEBAR_COLLAPSED_KEY = "ts-sidebar-collapsed";

export function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    // Storage blocked (private mode, a locked-down profile): open, the default.
    return false;
  }
}

export function writeSidebarCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(SIDEBAR_COLLAPSED_KEY, "1");
    else localStorage.removeItem(SIDEBAR_COLLAPSED_KEY);
  } catch {
    // Storage blocked: the choice holds until the page reloads.
  }
}

export function useSidebarCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(readSidebarCollapsed);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === SIDEBAR_COLLAPSED_KEY || e.key === null) setCollapsed(readSidebarCollapsed());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const toggle = useCallback(() => {
    setCollapsed((was) => {
      writeSidebarCollapsed(!was);
      return !was;
    });
  }, []);
  return [collapsed, toggle];
}
