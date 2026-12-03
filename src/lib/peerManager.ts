import * as Y from "yjs";
import { NostrProvider } from "y-nostr";
import { createPeerId, WebtorrentProvider } from "y-webtorrent";
import { MultiProvider } from "y-multiprovider";
import { randomId } from "./peerIdentity";
import type { GameSnapshot, PeerMessage } from "./types";

type MessageHandler = (message: PeerMessage, fromPeerId: string) => void;
type ConnectionChangeHandler = (peerId: string, connected: boolean) => void;
type RoomMessage = Exclude<PeerMessage, { type: "state" }>;
interface MessageEnvelope {
    id: string;
    from: string;
    to: string | null;
    message: RoomMessage;
}

const TRACKER_URLS = import.meta.env.VITE_TRACKER_URLS
    ? import.meta.env.VITE_TRACKER_URLS.split(",").map((url: string) => url.trim())
    : null;
const RELAY_URLS = import.meta.env.VITE_RELAY_URLS
    ? import.meta.env.VITE_RELAY_URLS.split(",").map((url: string) => url.trim())
    : null;
const WEBRTC_DEBUG_STORAGE_KEY = "poker-webrtc-debug";
const RTC_CONFIG: RTCConfiguration = {
    iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun.cloudflare.com:3478" },
    ],
};

export class PeerManager {
    private provider: MultiProvider | null = null;
    private doc: Y.Doc | null = null;
    private messages: Y.Array<string> | null = null;
    private stateMap: Y.Map<string> | null = null;
    private onMessage: MessageHandler;
    private onConnectionChange: ConnectionChangeHandler;
    private localPeerId = "";
    private roomCode = "";
    private isHost = false;
    private processedMessageIds: Set<string> = new Set();
    private pendingJoinRequestId: string | null = null;
    private readonly debugEnabled = isWebrtcDebugEnabled();
    private debugStartedAt = 0;

    constructor(onMessage: MessageHandler, onConnectionChange: ConnectionChangeHandler) {
        this.onMessage = onMessage;
        this.onConnectionChange = onConnectionChange;
    }

    /** Hosts a room and returns its room code. */
    async createHost(peerId: string, roomCode = randomId(10)): Promise<string> {
        this.isHost = true;
        this.localPeerId = peerId;
        this.roomCode = roomCode;
        await this.initializeProvider();
        return roomCode;
    }

    async joinGame(roomCode: string, playerName: string, peerId: string): Promise<void> {
        this.isHost = false;
        this.localPeerId = peerId;
        this.roomCode = roomCode;
        await this.initializeProvider();

        this.rejoin(playerName, peerId);
    }

    rejoin(playerName: string, peerId: string): void {
        if (this.isHost || !this.messages) return;
        this.pendingJoinRequestId = randomId(16);
        this.pushMessage(null, {
            type: "join",
            requestId: this.pendingJoinRequestId,
            playerName,
            peerId,
        });
    }

    private async initializeProvider(): Promise<void> {
        this.disconnect();
        this.debugStartedAt = performance.now();
        this.logDebug("provider-start", {
            relays: RELAY_URLS ?? "room defaults",
            trackers: TRACKER_URLS ?? "provider defaults",
        });

        this.doc = new Y.Doc();
        this.messages = this.doc.getArray<string>("messages");
        this.stateMap = this.doc.getMap<string>("state");
        this.processedMessageIds.clear();

        this.messages.observe((event) => {
            this.handleMessageUpdates(event);
        });

        this.stateMap.observe((event) => {
            if (this.isHost) return;

            if (event.keysChanged.has("game")) {
                const rawState = this.stateMap?.get("game");
                if (rawState) {
                    try {
                        const snapshot: unknown = JSON.parse(rawState);
                        if (isGameSnapshot(snapshot)) {
                            this.onMessage({ type: "state", snapshot }, "host");
                        }
                    } catch (error) {
                        console.error("Failed to parse shared game state:", error);
                    }
                }
            }

            if (event.keysChanged.has("closed")) {
                const closedBy = this.stateMap?.get("closed");
                if (typeof closedBy === "string" && closedBy !== this.localPeerId) {
                    this.onMessage({ type: "tableClosed" }, closedBy);
                }
            }
        });

        this.provider = new MultiProvider(this.roomCode, this.doc, {
            providers: [
                {
                    name: "nostr",
                    create: ({ doc, awareness }) =>
                        new NostrProvider(this.roomCode, doc, {
                            awareness,
                            ...(RELAY_URLS ? { relays: RELAY_URLS } : {}),
                            rtcConfig: RTC_CONFIG,
                            debug: this.debugEnabled,
                        }),
                },
                {
                    name: "webtorrent",
                    create: ({ doc, awareness }) =>
                        new WebtorrentProvider(this.roomCode, doc, {
                            awareness,
                            peerId: createPeerId(),
                            ...(TRACKER_URLS ? { trackers: TRACKER_URLS } : {}),
                            rtcConfig: RTC_CONFIG,
                            debug: this.debugEnabled,
                        }),
                },
            ],
        });

        this.provider.on("direct-message", (peerId: unknown, payload: unknown) => {
            if (typeof peerId !== "string" || !(payload instanceof Uint8Array)) return;
            try {
                const message: unknown = JSON.parse(new TextDecoder().decode(payload));
                if (!isPeerMessage(message)) return;
                this.onMessage(message, peerId);
            } catch (error) {
                console.error("Failed to parse private peer message:", error);
            }
        });

        this.provider.awareness.setLocalState({ peerId: this.localPeerId });
        this.provider.on("peer-change", ({ peerId, connected }) => {
            this.onConnectionChange(peerId, connected);
        });

        this.provider.on("status", (status: unknown) => {
            this.logDebug("relay-status", status);
        });

        this.provider.on("debug", (event: unknown) => {
            this.logDebug("provider", event);
        });

        this.provider.on("connection-error", (error: unknown) => {
            this.logDebug("connection-error", formatError(error));
            console.error("Provider connection error:", error);
        });

        this.provider.on("peer-error", (error: unknown) => {
            this.logDebug("peer-error", formatError(error));
            console.error("Provider peer error:", error);
        });

        await this.provider.ready;
    }

    private logDebug(event: string, details: unknown): void {
        if (!this.debugEnabled) return;
        const elapsedMs = Math.round(performance.now() - this.debugStartedAt);
        console.debug(`[WebRTC +${elapsedMs}ms] ${event}`, details);
    }

    private handleMessageUpdates(event: Y.YArrayEvent<string>): void {
        if (!this.messages) {
            return;
        }

        const added: string[] = [];
        for (const change of event.changes.delta) {
            if (Array.isArray(change.insert)) {
                for (const item of change.insert) {
                    if (typeof item === "string") added.push(item);
                }
            }
        }

        for (const rawEnvelope of added) {
            try {
                const envelope: unknown = JSON.parse(rawEnvelope);
                if (!isMessageEnvelope(envelope)) {
                    continue;
                }
                if (this.processedMessageIds.has(envelope.id)) {
                    continue;
                }
                this.processedMessageIds.add(envelope.id);

                if (envelope.from === this.localPeerId) {
                    continue;
                }

                if (envelope.to && envelope.to !== this.localPeerId) {
                    continue;
                }

                if (envelope.to === null && !this.isHost) {
                    continue;
                }

                if (envelope.message.type === "joinResponse") {
                    if (envelope.message.requestId !== this.pendingJoinRequestId) {
                        continue;
                    }
                    this.pendingJoinRequestId = null;
                }

                this.onMessage(envelope.message, envelope.from);
            } catch (error) {
                console.error("Failed to parse room message:", error);
            }
        }
    }

    private getAwarenessPeerIds(): string[] {
        if (!this.provider) {
            return [];
        }

        return [
            ...new Set(
                Array.from(this.provider.awareness.getStates().values())
                    .map((state) => state["peerId"])
                    .filter(
                        (peerId): peerId is string =>
                            typeof peerId === "string" && peerId !== this.localPeerId,
                    ),
            ),
        ];
    }

    sendPrivateToPeer(peerId: string, message: PeerMessage): boolean {
        const payload = new TextEncoder().encode(JSON.stringify(message));
        return this.provider?.sendToPeer(peerId, payload) || false;
    }

    sendToPeer(peerId: string, message: RoomMessage): void {
        this.pushMessage(peerId, message);
    }

    private pushMessage(to: string | null, message: RoomMessage): void {
        this.messages?.push([
            JSON.stringify({
                id: randomId(16),
                from: this.localPeerId,
                to,
                message,
            } satisfies MessageEnvelope),
        ]);
    }

    broadcastState(snapshot: GameSnapshot): void {
        this.stateMap?.set("game", JSON.stringify(snapshot));
        for (const peerId of this.getAwarenessPeerIds()) {
            this.sendPrivateToPeer(peerId, { type: "state", snapshot });
        }
    }
    broadcastTableClosed(): void {
        this.stateMap?.set("closed", this.localPeerId);
        for (const peerId of this.getAwarenessPeerIds()) {
            this.sendPrivateToPeer(peerId, { type: "tableClosed" });
        }
    }

    announceDeparture(): void {
        this.provider?.awareness.setLocalState(null);
    }

    disconnect(): void {
        this.announceDeparture();
        this.provider?.destroy();
        this.provider = null;
        this.doc?.destroy();
        this.doc = null;
        this.messages = null;
        this.stateMap = null;
        this.processedMessageIds.clear();
        this.pendingJoinRequestId = null;
    }
}

function isWebrtcDebugEnabled(): boolean {
    if (typeof window === "undefined") return false;

    try {
        const params = new URLSearchParams(window.location.search);
        if (params.get("debugWebrtc") === "1") {
            localStorage.setItem(WEBRTC_DEBUG_STORAGE_KEY, "1");
            return true;
        }
        if (params.get("debugWebrtc") === "0") {
            localStorage.removeItem(WEBRTC_DEBUG_STORAGE_KEY);
            return false;
        }
        return localStorage.getItem(WEBRTC_DEBUG_STORAGE_KEY) === "1";
    } catch {
        return false;
    }
}

function formatError(error: unknown): unknown {
    if (!(error instanceof Error)) return error;
    return { name: error.name, message: error.message, stack: error.stack };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function isGameSnapshot(value: unknown): value is GameSnapshot {
    return (
        isRecord(value) &&
        typeof value["revision"] === "number" &&
        isRecord(value["state"]) &&
        Array.isArray(value["state"]["players"])
    );
}

function isPeerMessage(value: unknown): value is PeerMessage {
    return isRecord(value) && typeof value["type"] === "string";
}

function isMessageEnvelope(value: unknown): value is MessageEnvelope {
    return (
        isRecord(value) &&
        typeof value["id"] === "string" &&
        typeof value["from"] === "string" &&
        (value["to"] === null || typeof value["to"] === "string") &&
        isPeerMessage(value["message"])
    );
}
