import { describe, expect, it } from "vite-plus/test";
import {
    addPlayer,
    advancePhase,
    applyPayouts,
    applyPotWinners,
    calculatePotAllocations,
    createInitialGameState,
    getValidActions,
    isBettingRoundComplete,
    processAction,
    removePlayer,
    setPlayerSittingOut,
    startNewHand,
} from "./gameLogic";
import type { GameConfig, GameState, Player, PlayerAction } from "./types";

const config: GameConfig = {
    mode: "physical",
    startingChips: 1000,
    smallBlind: 5,
    bigBlind: 10,
    ante: 0,
};

/** Seats the host plus players p2..pN; p2 is named "Guest". */
function createState(playerCount = 2, overrides: Partial<GameConfig> = {}): GameState {
    let state = createInitialGameState({ ...config, ...overrides }, "Host", "host");
    for (let seat = 2; seat <= playerCount; seat++) {
        state = addPlayer(state, seat === 2 ? "Guest" : `Player ${seat}`, `p${seat}`)!;
    }
    return state;
}

/** Applies an action that must be accepted. */
function act(state: GameState, playerId: string, action: PlayerAction, amount?: number): GameState {
    const next = processAction(state, playerId, action, amount);
    if (!next) throw new Error(`Rejected ${action} by ${playerId}`);
    return next;
}

function withPlayer(state: GameState, id: string, changes: Partial<Player>): GameState {
    return {
        ...state,
        players: state.players.map((entry) => (entry.id === id ? { ...entry, ...changes } : entry)),
    };
}

function player(state: GameState, id: string): Player {
    return state.players.find((entry) => entry.id === id)!;
}

describe("player management", () => {
    it("adds up to 10 players and rejects the 11th", () => {
        let state = createState(10);
        expect(state.players).toHaveLength(10);
        expect(addPlayer(state, "Overflow", "overflow")).toBeUndefined();
    });

    it("removes a player by id", () => {
        let state = createState(3);
        state = removePlayer(state, "p2");
        expect(state.players.map((entry) => entry.id)).toEqual(["host", "p3"]);
    });
});

describe("hand setup", () => {
    it("assigns heads-up blinds correctly and makes the dealer act first preflop", () => {
        let state = createState(2);

        state = startNewHand(state);

        expect(state.dealerId).toBe("p2");
        expect(state.smallBlindId).toBe("p2");
        expect(state.bigBlindId).toBe("host");
        expect(state.currentPlayerId).toBe("p2");
        expect(state.pot).toBe(15);
        expect(state.currentBet).toBe(10);
    });

    it("rotates the button and blinds each hand", () => {
        let state = createState(3);

        state = startNewHand(state);
        expect([state.dealerId, state.smallBlindId, state.bigBlindId]).toEqual([
            "p2",
            "p3",
            "host",
        ]);
        state = startNewHand(state);
        expect([state.dealerId, state.smallBlindId, state.bigBlindId]).toEqual([
            "p3",
            "host",
            "p2",
        ]);
    });

    it("moves the button to the next active seat when the dealer busts", () => {
        let state = createState(4);
        state = { ...state, dealerId: "p3" };
        state = withPlayer(state, "p3", { chips: 0 });

        state = startNewHand(state);

        expect([state.dealerId, state.smallBlindId, state.bigBlindId]).toEqual([
            "p4",
            "host",
            "p2",
        ]);
    });

    it("applies antes to the pot before blinds", () => {
        let state = createState(3, { ante: 2 });

        state = startNewHand(state);

        expect(state.pot).toBe(21);
        expect(state.players.map((entry) => entry.chips)).toEqual([988, 998, 993]);
    });

    it("does not count antes toward currentBet when blinds are short or all-in", () => {
        let state = createState(3, { ante: 5, smallBlind: 5, bigBlind: 10 });
        state = withPlayer(state, "host", { chips: 8 }); // big blind on hand 1

        state = startNewHand(state);

        expect(state.bigBlindId).toBe("host");
        expect(state.currentBet).toBe(10);
        expect(player(state, "p2").currentBet).toBe(0);
        expect(player(state, "p3").currentBet).toBe(5);
        expect(player(state, "host").currentBet).toBe(3);

        state = act(state, "p2", "call");
        expect(player(state, "p2").currentBet).toBe(10);
        state = act(state, "p3", "call");
        expect(player(state, "p3").currentBet).toBe(10);
        expect(isBettingRoundComplete(state)).toBe(true);
        expect(state.currentPlayerId).toBeNull();
    });

    it("does not soft-lock when ante exceeds big blind and blinds bust on the ante", () => {
        let state = createState(4, { ante: 20, smallBlind: 5, bigBlind: 10 });
        state = withPlayer(state, "p3", { chips: 5 });
        state = withPlayer(state, "p4", { chips: 5 });

        state = startNewHand(state);

        expect(state.currentBet).toBe(10);
        state = act(state, "host", "call");
        state = act(state, "p2", "call");
        expect(isBettingRoundComplete(state)).toBe(true);
        expect(state.currentPlayerId).toBeNull();
    });

    it("skips sitting-out players when dealing blinds and starting a hand", () => {
        const seated = setPlayerSittingOut(createState(3), "p2", true);
        expect(seated).toBeDefined();

        const state = startNewHand(seated!);

        expect(player(state, "p2").isActive).toBe(false);
        expect(player(state, "p2").chips).toBe(1000);
        expect([state.dealerId, state.smallBlindId, state.bigBlindId]).toEqual([
            "p3",
            "p3",
            "host",
        ]);
        expect(state.currentPlayerId).toBe("p3");
    });

    it("does not start a hand when fewer than two players have chips", () => {
        let state = createState(2);
        state = withPlayer(state, "p2", { chips: 0 });

        state = startNewHand(state);

        expect(state.phase).toBe("waiting");
        expect(state.statusMessage).toContain("Need at least 2 players");
    });
});

describe("valid actions", () => {
    it("returns no actions when it is not the player turn", () => {
        let state = createState(2);
        state = startNewHand(state);

        expect(getValidActions(state, player(state, "host"))).toEqual([]);
    });

    it("offers call and raise when facing a bet, and check when not", () => {
        let state = createState(2);
        state = startNewHand(state);

        expect(getValidActions(state, player(state, "p2"))).toEqual([
            "fold",
            "call",
            "raise",
            "allin",
        ]);

        state = act(state, "p2", "call");
        expect(getValidActions(state, player(state, "host"))).toEqual([
            "fold",
            "check",
            "raise",
            "allin",
        ]);
    });
});

describe("betting actions", () => {
    it("rejects out-of-turn actions, short, fractional, and unfunded raises", () => {
        let state = createState(2);
        state = startNewHand(state);

        expect(processAction(state, "host", "call", undefined)).toBeUndefined();
        expect(processAction(state, "p2", "raise", 15)).toBeUndefined();
        expect(processAction(state, "p2", "raise", 20.5)).toBeUndefined();
        state = withPlayer(state, "p2", { chips: 10 });
        expect(processAction(state, "p2", "raise", 30)).toBeUndefined();
    });

    it("processes call and keeps the round open until the other player acts", () => {
        let state = createState(2);
        state = startNewHand(state);

        state = act(state, "p2", "call");
        expect(player(state, "p2")).toMatchObject({ currentBet: 10, chips: 990 });
        expect(state.pot).toBe(20);
        expect(state.currentPlayerId).toBe("host");
        expect(isBettingRoundComplete(state)).toBe(false);
    });

    it("processes raise and resets other active players to needing action", () => {
        let state = createState(3);
        state = startNewHand(state);

        state = act(state, "p2", "call");
        state = act(state, "p3", "raise", 30);

        expect(state.currentBet).toBe(30);
        expect(state.minRaise).toBe(20);
        expect(player(state, "p2").hasActed).toBe(false);
        expect(player(state, "host").hasActed).toBe(false);
        expect(state.currentPlayerId).toBe("host");
        expect(isBettingRoundComplete(state)).toBe(false);
    });

    it("processes a full all-in raise and reopens betting", () => {
        let state = createState(2);
        state = startNewHand(state);
        state = withPlayer(state, "p2", { chips: 40 });

        state = act(state, "p2", "allin");
        expect(player(state, "p2")).toMatchObject({ chips: 0, currentBet: 45 });
        expect(state.currentBet).toBe(45);
        expect(state.minRaise).toBe(35);
        expect(state.currentPlayerId).toBe("host");
    });

    it("does not reopen betting or reduce the minimum raise after a short all-in", () => {
        let state = createState(3);
        state = startNewHand(state);
        state = act(state, "p2", "call");

        state = withPlayer(state, "p3", { chips: 10 });
        state = act(state, "p3", "allin");

        expect(state.currentBet).toBe(15);
        expect(state.minRaise).toBe(10);
        expect(player(state, "p2").hasActed).toBe(true);
        state = act(state, "host", "call");
        expect(getValidActions(state, player(state, "p2"))).toEqual(["fold", "call"]);
        state = act(state, "p2", "call");
        expect(isBettingRoundComplete(state)).toBe(true);
    });

    it("reopens raising after cumulative short all-ins reach a full raise", () => {
        let state = createState(4);
        state = { ...state, phase: "preflop", currentBet: 100, minRaise: 100 };
        state = withPlayer(state, "host", { currentBet: 100, hasActed: true, actedAtBet: 100 });
        state = { ...state, currentPlayerId: "p2" };

        state = withPlayer(state, "p2", { chips: 150 });
        state = act(state, "p2", "allin");
        expect(player(state, "host").hasActed).toBe(true);

        state = act(state, "p3", "call");
        expect(player(state, "p3").actedAtBet).toBe(150);

        state = withPlayer(state, "p4", { chips: 200 });
        state = act(state, "p4", "allin");

        expect(player(state, "host").hasActed).toBe(false);
        expect(getValidActions(state, player(state, "host"))).toContain("raise");
        expect(player(state, "p3").hasActed).toBe(true);
    });

    it("auto-awards the pot when only one player remains", () => {
        let state = createState(2);
        state = startNewHand(state);

        state = act(state, "p2", "fold");
        expect(state.phase).toBe("showdown");
        expect(state.currentPlayerId).toBeNull();
        expect(state.lastPayouts).toEqual([{ playerId: "host", playerName: "Host", amount: 15 }]);
        expect(player(state, "host").chips).toBe(1005);
        expect(state.pot).toBe(0);
    });
});

describe("betting round completion and phase progression", () => {
    it("completes immediately when no more than one player can still act", () => {
        let state = createState(3);
        state = startNewHand(state);
        state = withPlayer(state, "p2", { chips: 0 });
        state = withPlayer(state, "p3", { chips: 0 });

        expect(isBettingRoundComplete(state)).toBe(true);
    });

    it("waits for the sole remaining actor when they still owe chips", () => {
        let state = createState(3);
        state = startNewHand(state);
        state = withPlayer(state, "p2", { chips: 0 });
        state = withPlayer(state, "p3", { chips: 0 });
        state = { ...state, currentBet: 20 };

        expect(isBettingRoundComplete(state)).toBe(false);
    });

    it("requires all active non-all-in players to act and match the current bet", () => {
        let state = createState(3);
        state = startNewHand(state);

        expect(isBettingRoundComplete(state)).toBe(false);
        state = act(state, "p2", "call");
        expect(isBettingRoundComplete(state)).toBe(false);
        state = act(state, "p3", "call");
        expect(isBettingRoundComplete(state)).toBe(false);
        state = act(state, "host", "check");
        expect(isBettingRoundComplete(state)).toBe(true);
        expect(state.currentPlayerId).toBeNull();
    });

    it("advances phases with the first player after the dealer acting", () => {
        let state = createState(3);
        state = startNewHand(state);
        state = act(state, "p2", "call");
        state = act(state, "p3", "call");
        state = act(state, "host", "check");

        state = advancePhase(state);
        expect(state.phase).toBe("flop");
        expect(state.currentBet).toBe(0);
        expect(state.players.every((entry) => !entry.hasActed && entry.currentBet === 0)).toBe(
            true,
        );
        expect(state.currentPlayerId).toBe("p3");

        state = advancePhase(state);
        expect(state.phase).toBe("turn");
        state = advancePhase(state);
        expect(state.phase).toBe("river");
        state = advancePhase(state);
        expect(state.phase).toBe("showdown");
        expect(state.currentPlayerId).toBeNull();
    });

    it("clears currentPlayerId when all-in runouts leave no betting to do", () => {
        let state = createState(2);
        state = withPlayer(state, "p2", { chips: 5 });

        state = startNewHand(state);
        expect(isBettingRoundComplete(state)).toBe(true);
        expect(state.currentPlayerId).toBeNull();

        state = advancePhase(state);
        expect(state.phase).toBe("flop");
        expect(state.currentPlayerId).toBeNull();
    });
});

describe("outcome recording", () => {
    it("splits a pot between winners and clears it", () => {
        let state = createState(3);
        state = { ...state, phase: "showdown", pot: 90 };

        state = applyPayouts(state, [
            { playerId: "host", amount: 45 },
            { playerId: "p2", amount: 45 },
        ])!;

        expect(player(state, "host").chips).toBe(1045);
        expect(player(state, "p2").chips).toBe(1045);
        expect(state.pot).toBe(0);
        expect(state.lastPayouts).toEqual([
            { playerId: "host", playerName: "Host", amount: 45 },
            { playerId: "p2", playerName: "Guest", amount: 45 },
        ]);
    });

    it("rejects invalid payouts without changing chip balances", () => {
        let state = createState(2);
        state = { ...state, phase: "showdown", pot: 50 };

        expect(applyPayouts(state, [{ playerId: "host", amount: 40 }])).toBeUndefined();
        expect(
            applyPayouts(state, [
                { playerId: "host", amount: 25 },
                { playerId: "missing", amount: 25 },
            ]),
        ).toBeUndefined();
    });

    it("calculates side pots and applies winners by pot", () => {
        let state = createState(3);
        state = { ...state, phase: "showdown", pot: 120 };
        state = withPlayer(state, "host", { handContribution: 20 });
        state = withPlayer(state, "p2", { handContribution: 50 });
        state = withPlayer(state, "p3", { handContribution: 50 });

        expect(calculatePotAllocations(state)).toEqual([
            { amount: 60, eligiblePlayerIds: ["host", "p2", "p3"] },
            { amount: 60, eligiblePlayerIds: ["p2", "p3"] },
        ]);
        expect(applyPotWinners(state, [[], ["p3"]])).toBeUndefined();
        expect(applyPotWinners(state, [["host"], ["host"]])).toBeUndefined();

        state = applyPotWinners(state, [["host"], ["p3"]])!;
        expect(player(state, "host").chips).toBe(1060);
        expect(player(state, "p3").chips).toBe(1060);
    });

    it("awards odd split-pot chips clockwise starting left of the dealer", () => {
        let state = createState(3);
        state = { ...state, dealerId: "host", phase: "showdown", pot: 101 };
        state = withPlayer(state, "host", { handContribution: 50 });
        state = withPlayer(state, "p2", { handContribution: 1, hasFolded: true });
        state = withPlayer(state, "p3", { handContribution: 50 });

        // Winner input order puts host first, but p3 sits left of dealer host and gets the odd chip.
        state = applyPotWinners(state, [
            ["host", "p3"],
            ["host", "p3"],
        ])!;
        expect(player(state, "p3").chips).toBe(1051);
        expect(player(state, "host").chips).toBe(1050);
    });
});
