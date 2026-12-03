import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
    getStablePeerId,
    loadStablePeerId,
    resetStablePeerId,
    setStablePeerId,
} from "./peerIdentity";
import { installMemoryStorage } from "./testStorage";

describe("peer identity", () => {
    beforeEach(() => {
        installMemoryStorage("sessionStorage");
    });

    it("reuses a stable peer id from session storage", () => {
        const peerId = getStablePeerId();

        expect(peerId).toHaveLength(20);
        expect(getStablePeerId()).toBe(peerId);
        expect(loadStablePeerId()).toBe(peerId);
    });

    it("ignores invalid cached peer ids", () => {
        sessionStorage.setItem("poker-peer-id", "too-short");

        expect(getStablePeerId()).toHaveLength(20);
    });

    it("can reset the stable peer id", () => {
        const firstPeerId = getStablePeerId();
        const nextPeerId = resetStablePeerId();

        expect(nextPeerId).not.toBe(firstPeerId);
        expect(loadStablePeerId()).toBe(nextPeerId);
    });

    it("can restore a specific valid peer id", () => {
        const peerId = "AbCdEfGh23456789JKLM";
        setStablePeerId(peerId);
        expect(loadStablePeerId()).toBe(peerId);

        setStablePeerId("too-short");
        expect(loadStablePeerId()).toBe(peerId);
    });
});
