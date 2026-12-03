import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
    clearGame,
    clearGuestSeat,
    clearSession,
    loadGame,
    loadGuestSeats,
    loadSession,
    SAVED_GAME_VERSION,
    saveGame,
    saveGuestSeat,
    saveSession,
    type SavedGame,
} from "./persistence";
import { installMemoryStorage } from "./testStorage";

describe("session and game persistence", () => {
    beforeEach(() => {
        installMemoryStorage("localStorage");
        installMemoryStorage("sessionStorage");
    });

    it("saves and clears session data", () => {
        const session = { isHost: true, roomCode: "ROOM123", playerName: "Host" };
        saveSession(session);
        expect(loadSession()).toEqual(session);

        clearSession();
        expect(loadSession()).toBeNull();
    });

    it("ignores malformed session data", () => {
        sessionStorage.setItem("poker_session", JSON.stringify({ roomCode: "ROOM123" }));
        expect(loadSession()).toBeNull();
    });

    it("saves and clears game history", () => {
        const savedGame: SavedGame = {
            version: SAVED_GAME_VERSION,
            roomCode: "ROOM123",
            config: {
                game: {
                    mode: "physical",
                    startingChips: 1000,
                    smallBlind: 5,
                    bigBlind: 10,
                    ante: 0,
                },
                hostPlayerName: "Host",
                hostPeerId: "host",
            },
            history: [
                {
                    commandId: "command-1",
                    events: [
                        {
                            type: "command-executed",
                            command: { type: "add-player", playerId: "guest", playerName: "Guest" },
                            context: { actorId: "host", trusted: true },
                        },
                    ],
                },
            ],
        };
        saveGame(savedGame);
        expect(loadGame()).toEqual(savedGame);

        clearGame();
        expect(loadGame()).toBeNull();
    });

    it("rejects an unsupported persistence envelope", () => {
        localStorage.setItem("poker_game_state", JSON.stringify({ history: [] }));

        expect(() => loadGame()).toThrow("Unsupported saved game format");
    });

    it("rejects saved games with a malformed config", () => {
        localStorage.setItem(
            "poker_game_state",
            JSON.stringify({
                version: SAVED_GAME_VERSION,
                roomCode: "ROOM123",
                config: {},
                history: [],
            }),
        );

        expect(() => loadGame()).toThrow("Unsupported saved game format");

        localStorage.setItem(
            "poker_game_state",
            JSON.stringify({
                version: SAVED_GAME_VERSION,
                roomCode: "ROOM123",
                config: {
                    hostPeerId: 42,
                    hostPlayerName: "Host",
                    game: {
                        mode: "physical",
                        startingChips: 1000,
                        smallBlind: 5,
                        bigBlind: 10,
                        ante: 0,
                    },
                },
                history: [],
            }),
        );
        expect(() => loadGame()).toThrow("Unsupported saved game format");
    });

    it.each([
        ["an empty history entry", { history: [{ commandId: "command-1", events: [] }] }],
        [
            "an unknown command",
            {
                history: [
                    {
                        commandId: "command-1",
                        events: [
                            {
                                type: "command-executed",
                                command: { type: "unknown" },
                                context: { actorId: "host", trusted: true },
                            },
                        ],
                    },
                ],
            },
        ],
        ["a malformed dealer", { dealer: { round: 1, deck: ["1x"], hands: [] } }],
    ])("rejects saved games with %s", (_case, fields) => {
        localStorage.setItem(
            "poker_game_state",
            JSON.stringify({
                version: SAVED_GAME_VERSION,
                roomCode: "ROOM123",
                config: {
                    game: {
                        mode: "physical",
                        startingChips: 1000,
                        smallBlind: 5,
                        bigBlind: 10,
                        ante: 0,
                    },
                    hostPlayerName: "Host",
                    hostPeerId: "host",
                },
                history: [],
                ...fields,
            }),
        );

        expect(() => loadGame()).toThrow("Unsupported saved game format");
    });

    it("saves, loads, and clears guest seats by room code", () => {
        saveGuestSeat({ roomCode: "ROOM1", peerId: "peer-1", playerName: "Alice" });
        const afterSecond = saveGuestSeat({
            roomCode: "ROOM2",
            peerId: "peer-2",
            playerName: "Bob",
        });

        expect(afterSecond).toEqual([
            { roomCode: "ROOM2", peerId: "peer-2", playerName: "Bob" },
            { roomCode: "ROOM1", peerId: "peer-1", playerName: "Alice" },
        ]);
        expect(loadGuestSeats()).toEqual(afterSecond);

        const afterClear = clearGuestSeat("ROOM1");
        expect(afterClear).toEqual([{ roomCode: "ROOM2", peerId: "peer-2", playerName: "Bob" }]);
        expect(loadGuestSeats()).toEqual(afterClear);

        // Clearing with a non-matching peerId preserves the current saved seat for that room.
        expect(clearGuestSeat("ROOM2", "other-peer")).toEqual([
            { roomCode: "ROOM2", peerId: "peer-2", playerName: "Bob" },
        ]);
        expect(clearGuestSeat("ROOM2", "peer-2")).toEqual([]);
    });

    it("ignores malformed saved guest seats", () => {
        localStorage.setItem("poker_guest_seats", JSON.stringify([{ roomCode: "ROOM1" }]));
        expect(loadGuestSeats()).toEqual([]);
    });
});
