import { afterEach, describe, expect, it, vi } from "vitest";
import { readSidebarCollapsed, SIDEBAR_COLLAPSED_KEY, writeSidebarCollapsed } from "./sidebarPref";

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    store,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("sidebar collapsed preference", () => {
  it("defaults to open and remembers a fold across reads", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    expect(readSidebarCollapsed()).toBe(false);
    writeSidebarCollapsed(true);
    expect(storage.store.get(SIDEBAR_COLLAPSED_KEY)).toBe("1");
    expect(readSidebarCollapsed()).toBe(true);
    writeSidebarCollapsed(false);
    expect(storage.store.has(SIDEBAR_COLLAPSED_KEY)).toBe(false);
    expect(readSidebarCollapsed()).toBe(false);
  });

  it("falls back to open when storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => writeSidebarCollapsed(true)).not.toThrow();
    expect(readSidebarCollapsed()).toBe(false);
  });
});
