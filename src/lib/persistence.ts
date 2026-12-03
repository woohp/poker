import type { DealerState } from "./dealer";
import type { GameHistoryEntry } from "./gameEngine";
import * as v from "valibot";
import {
    CardSchema,
    PokerEventSchema,
    PokerGameConfigSchema,
    validatePokerGameConfigError,
    type PokerEvent,
    type PokerGameConfig,
} from "./pokerGame";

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

const SavedGameSchema = v.object({
    version: v.literal(SAVED_GAME_VERSION),
    roomCode: v.pipe(
        v.string(),
        v.check((roomCode) => roomCode.trim().length > 0),
    ),
    config: v.pipe(
        PokerGameConfigSchema,
        v.check((config) => validatePokerGameConfigError(config) === null),
    ),
    history: v.array(
        v.object({
            commandId: v.string(),
            events: v.pipe(v.array(PokerEventSchema), v.minLength(1)),
        }),
    ),
    // `restoreDealer` checks that the dealer state is consistent with the game.
    dealer: v.optional(
        v.object({
            round: v.number(),
            deck: v.array(CardSchema),
            hands: v.array(v.tuple([v.string(), v.array(CardSchema)])),
        }),
    ),
});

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

    const result = v.safeParse(SavedGameSchema, JSON.parse(saved));
    if (!result.success) {
        throw new Error("Unsupported saved game format");
    }
    return result.output;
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
