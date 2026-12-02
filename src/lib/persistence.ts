import type { DealerState } from "./dealer";
import type { GameHistoryEntry } from "./gameEngine";
import type { PokerEvent, PokerGameConfig } from "./pokerGame";

const GAME_STORAGE_KEY = "poker_game_state";
const SESSION_STORAGE_KEY = "poker_session";
export const SAVED_GAME_VERSION = 3;

export interface SavedGame {
    version: typeof SAVED_GAME_VERSION;
    config: PokerGameConfig;
    history: readonly GameHistoryEntry<PokerEvent>[];
    dealer?: DealerState;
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

function isSavedGame(value: unknown): value is SavedGame {
    if (!isRecord(value) || value["version"] !== SAVED_GAME_VERSION) return false;
    if (!isRecord(value["config"]) || !Array.isArray(value["history"])) return false;

    return value["history"].every(
        (entry) =>
            isRecord(entry) &&
            typeof entry["commandId"] === "string" &&
            Array.isArray(entry["events"]),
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
