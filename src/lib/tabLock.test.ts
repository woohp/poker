import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { acquireTabLock, hostLockName, isTabLockHeld, seatLockName } from "./tabLock";

function installMemoryLocks() {
    const held = new Set<string>();
    const request = async (
        name: string,
        options: { ifAvailable?: boolean },
        callback: (lock: { name: string } | null) => Promise<void> | void,
    ) => {
        if (options.ifAvailable && held.has(name)) {
            await callback(null);
            return;
        }
        held.add(name);
        try {
            await callback({ name });
        } finally {
            held.delete(name);
        }
    };
    vi.stubGlobal("navigator", { locks: { request } });
}

describe("tabLock", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("prevents a second acquisition until released", async () => {
        installMemoryLocks();
        const name = hostLockName("ROOM1");

        expect(await isTabLockHeld(name)).toBe(false);
        const release = await acquireTabLock(name);
        expect(release).not.toBeNull();
        expect(await isTabLockHeld(name)).toBe(true);
        expect(await acquireTabLock(name)).toBeNull();

        release!();
        await Promise.resolve();
        expect(await isTabLockHeld(name)).toBe(false);
    });

    it("scopes seat locks by room and peer id", async () => {
        installMemoryLocks();
        const seatA = await acquireTabLock(seatLockName("ROOM1", "peer-a"));
        const seatB = await acquireTabLock(seatLockName("ROOM1", "peer-b"));

        expect(seatA).not.toBeNull();
        expect(seatB).not.toBeNull();
        expect(await isTabLockHeld(seatLockName("ROOM1", "peer-a"))).toBe(true);
        expect(await isTabLockHeld(seatLockName("ROOM2", "peer-a"))).toBe(false);

        seatA!();
        seatB!();
    });
});
