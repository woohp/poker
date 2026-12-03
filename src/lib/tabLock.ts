export type ReleaseTabLock = () => void;

export function hostLockName(roomCode: string): string {
    return `poker-host:${roomCode}`;
}

export function seatLockName(roomCode: string, peerId: string): string {
    return `poker-seat:${roomCode}:${peerId}`;
}

export function acquireTabLock(name: string): Promise<ReleaseTabLock | null> {
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (!locks) {
        return Promise.resolve(() => {});
    }

    return new Promise((resolve) => {
        void locks.request(name, { ifAvailable: true }, (lock) => {
            if (!lock) {
                resolve(null);
                return;
            }
            return new Promise<void>((release) => {
                resolve(() => release());
            });
        });
    });
}

export async function isTabLockHeld(name: string): Promise<boolean> {
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (!locks) return false;

    const release = await acquireTabLock(name);
    if (!release) return true;
    release();
    return false;
}
