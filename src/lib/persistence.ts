import type { DealerState } from "./dealer";
import type { GameHistoryEntry } from "./gameEngine";
import { validatePokerGameConfigError, type PokerEvent, type PokerGameConfig } from "./pokerGame";

const GAME_STORAGE_KEY = "poker_game_state";
const SESSION_STORAGE_KEY = "poker_session";
const GUEST_SEATS_STORAGE_KEY = "poker_guest_seats";
const MAX_SAVED_GUEST_SEATS = 10;
export const SAVED_GAME_VERSION = 4;

export interface SavedGame {
    version: typeof SAVED_GAME_VERSION;
    roomCode: string;
    config: PokerGameConfig;
    history: readonly GameHistoryEntry<PokerEvent>[];
    dealer?: DealerState;
}

export interface SavedGuestSeat {
    roomCode: string;
    peerId: string;
    playerName: string;
}

export interface SessionData {
    isHost: boolean;
    roomCode: string;
    playerName: string;
}

export function saveSession(data: SessionData): void {
    try {
        sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(data));
    } catch (error) {
        console.error("Failed to save session:", error);
    }
}

export function loadSession(): SessionData | null {
    try {
        const saved = sessionStorage.getItem(SESSION_STORAGE_KEY);
        if (!saved) return null;
        const parsed: unknown = JSON.parse(saved);
        return isSessionData(parsed) ? parsed : null;
    } catch (error) {
        console.error("Failed to load session:", error);
        return null;
    }
}

export function clearSession(): void {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
}

export function saveGame(savedGame: SavedGame): void {
    localStorage.setItem(GAME_STORAGE_KEY, JSON.stringify(savedGame));
}

export function loadGame(): SavedGame | null {
    const saved = localStorage.getItem(GAME_STORAGE_KEY);
    if (!saved) return null;

    const parsed = JSON.parse(saved) as unknown;
    if (!isSavedGame(parsed)) {
        throw new Error("Unsupported saved game format");
    }
    return parsed;
}

export function clearGame(): void {
    localStorage.removeItem(GAME_STORAGE_KEY);
}

export function saveGuestSeat(seat: SavedGuestSeat): SavedGuestSeat[] {
    const seats = [
        seat,
        ...loadGuestSeats().filter((entry) => entry.roomCode !== seat.roomCode),
    ].slice(0, MAX_SAVED_GUEST_SEATS);
    try {
        localStorage.setItem(GUEST_SEATS_STORAGE_KEY, JSON.stringify(seats));
    } catch (error) {
        console.error("Failed to save guest seat:", error);
    }
    return seats;
}

export function clearGuestSeat(roomCode: string, peerId?: string): SavedGuestSeat[] {
    const seats = loadGuestSeats().filter(
        (entry) => entry.roomCode !== roomCode || (peerId !== undefined && entry.peerId !== peerId),
    );
    try {
        if (seats.length === 0) {
            localStorage.removeItem(GUEST_SEATS_STORAGE_KEY);
        } else {
            localStorage.setItem(GUEST_SEATS_STORAGE_KEY, JSON.stringify(seats));
        }
    } catch (error) {
        console.error("Failed to clear guest seat:", error);
    }
    return seats;
}

export function loadGuestSeats(): SavedGuestSeat[] {
    try {
        const raw = localStorage.getItem(GUEST_SEATS_STORAGE_KEY);
        if (!raw) return [];
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(isSavedGuestSeat);
    } catch (error) {
        console.error("Failed to load guest seats:", error);
        return [];
    }
}

function isSavedGame(value: unknown): value is SavedGame {
    if (!isRecord(value) || value["version"] !== SAVED_GAME_VERSION) return false;
    if (typeof value["roomCode"] !== "string" || !value["roomCode"].trim()) return false;
    if (!isValidPokerGameConfig(value["config"]) || !Array.isArray(value["history"])) return false;

    return value["history"].every(
        (entry) =>
            isRecord(entry) &&
            typeof entry["commandId"] === "string" &&
            Array.isArray(entry["events"]),
    );
}

function isValidPokerGameConfig(value: unknown): value is PokerGameConfig {
    if (!isRecord(value) || !isRecord(value["game"])) return false;
    if (typeof value["hostPeerId"] !== "string") return false;
    const mode = value["game"]["mode"];
    if (mode !== "physical" && mode !== "digital") return false;
    return validatePokerGameConfigError(value as unknown as PokerGameConfig) === null;
}

function isSavedGuestSeat(value: unknown): value is SavedGuestSeat {
    return (
        isRecord(value) &&
        typeof value["roomCode"] === "string" &&
        value["roomCode"].trim().length > 0 &&
        typeof value["peerId"] === "string" &&
        value["peerId"].length > 0 &&
        typeof value["playerName"] === "string" &&
        value["playerName"].trim().length > 0
    );
}

function isSessionData(value: unknown): value is SessionData {
    return (
        isRecord(value) &&
        typeof value["isHost"] === "boolean" &&
        typeof value["roomCode"] === "string" &&
        typeof value["playerName"] === "string"
    );
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}
