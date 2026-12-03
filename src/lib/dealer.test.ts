import { describe, expect, it } from "vite-plus/test";
import { dealHand, drawCommunityCards, resolveShowdown, restoreDealer } from "./Dealer.gen";
import { addPlayer, createInitialGameState, startNewHand } from "./GameLogic.gen";
import type { Card, GameState } from "./types";

function createHand(playerCount = 3): GameState {
    let state = createInitialGameState(
        { mode: "digital", startingChips: 1000, smallBlind: 5, bigBlind: 10, ante: 0 },
        "Host",
        "host",
    );
    for (let seat = 2; seat <= playerCount; seat++) {
        state = addPlayer(state, `Player ${seat}`, `p${seat}`)!;
    }
    return startNewHand(state);
}

function cards(value: string): Card[] {
    return value.split(" ") as Card[];
}

describe("digital dealer", () => {
    it("deals two cards to each active player from one unique deck", () => {
        const dealer = dealHand(createHand());

        expect(dealer.hands.map(([playerId, hand]) => [playerId, hand.length])).toEqual([
            ["host", 2],
            ["p2", 2],
            ["p3", 2],
        ]);
        expect(new Set([...dealer.deck, ...dealer.hands.flatMap(([, hand]) => hand)]).size).toBe(
            52,
        );
    });

    it("draws three, one, one, then no community cards", () => {
        const dealer = dealHand(createHand());

        const flop = drawCommunityCards(dealer, "preflop");
        expect(flop.cards).toHaveLength(3);
        expect(flop.deck).toHaveLength(dealer.deck.length - 3);
        expect(drawCommunityCards(dealer, "turn").cards).toHaveLength(1);
        expect(drawCommunityCards(dealer, "river").cards).toHaveLength(0);
    });

    it("awards each pot to the best eligible hand and splits ties", () => {
        const hand = createHand();
        const state: GameState = {
            ...hand,
            communityCards: cards("2c 7d 9h Js Qd"),
            players: hand.players.map((player) => ({ ...player, handContribution: 100 })),
        };
        const dealer = {
            round: state.round,
            deck: [],
            hands: [
                ["host", cards("Ah Kh")],
                ["p2", cards("As Kd")],
                ["p3", cards("3c 4c")],
            ] as Array<[string, Card[]]>,
        };

        expect(resolveShowdown(state, dealer)).toEqual({
            winnersByPot: [["host", "p2"]],
            revealedHands: [
                { playerId: "host", cards: cards("Ah Kh"), handName: "High card" },
                { playerId: "p2", cards: cards("As Kd"), handName: "High card" },
            ],
        });
    });

    it("awards main and side pots independently to their best eligible hands", () => {
        const hand = createHand(3);
        const contributions = [20, 100, 100];
        const state: GameState = {
            ...hand,
            communityCards: cards("2c 7d 9h Js Qd"),
            players: hand.players.map((player, index) => ({
                ...player,
                handContribution: contributions[index]!,
            })),
        };
        const dealer = {
            round: state.round,
            deck: [],
            hands: [
                ["host", cards("Ah Ad")],
                ["p2", cards("Kh Kd")],
                ["p3", cards("3c 4c")],
            ] as Array<[string, Card[]]>,
        };

        expect(resolveShowdown(state, dealer)).toEqual({
            winnersByPot: [["host"], ["p2"]],
            revealedHands: [
                { playerId: "host", cards: cards("Ah Ad"), handName: "Pair" },
                { playerId: "p2", cards: cards("Kh Kd"), handName: "Pair" },
            ],
        });
    });

    it("restores dealer state mid-hand when community cards are already on board", () => {
        const hand = createHand(2);
        const initial = dealHand(hand);
        const flop = drawCommunityCards(initial, "preflop");
        const state: GameState = { ...hand, phase: "flop", communityCards: flop.cards };
        const midHandDealer = { ...initial, deck: flop.deck };

        expect(restoreDealer(midHandDealer, state)).toBe(midHandDealer);
        expect(() => restoreDealer({ ...midHandDealer, deck: initial.deck }, state)).toThrow(
            "Invalid digital dealer state",
        );
    });

    it("restores consistent dealer state and rejects inconsistent or stale state", () => {
        const state = createHand();
        const dealer = dealHand(state);

        expect(restoreDealer(dealer, state)).toBe(dealer);
        expect(() => restoreDealer({ ...dealer, deck: dealer.deck.slice(1) }, state)).toThrow(
            "Invalid digital dealer state",
        );
        expect(() => restoreDealer({ ...dealer, round: 0 }, state)).toThrow(
            "Missing digital dealer state",
        );
    });

    it("has no dealer state for physical games", () => {
        const hand = createHand();
        const state: GameState = { ...hand, config: { ...hand.config, mode: "physical" } };

        expect(restoreDealer(undefined, state)).toBeUndefined();
    });
});
