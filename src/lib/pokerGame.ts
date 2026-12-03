import * as v from "valibot";
import type { Game, GameExecutionResult } from "./gameEngine";
import {
    addPlayer,
    advancePhase,
    applyPotWinners,
    communityCardsAfter,
    createInitialGameState,
    isBettingRoundComplete,
    processAction,
    removePlayer,
    setPlayerSittingOut,
    startNewHand,
} from "./gameLogic";
import { isValidCard } from "./poker";
import type { Card, GameConfig, GameState, PlayerAction, RevealedHand } from "./types";

export interface PokerGameConfig {
    game: GameConfig;
    hostPlayerName: string;
    hostPeerId: string;
}

export type PokerCommand =
    | {
          type: "player-action";
          playerId: string;
          round: number;
          action: PlayerAction;
          amount?: number;
      }
    | { type: "add-player"; playerId: string; playerName: string }
    | { type: "remove-player"; playerId: string }
    | { type: "set-sitting-out"; playerId: string; sittingOut: boolean }
    | { type: "start-hand" }
    | {
          type: "advance-phase";
          cards: readonly Card[];
          winnersByPot?: readonly (readonly string[])[];
          revealedHands?: readonly RevealedHand[];
      }
    | { type: "record-outcome"; winnersByPot: readonly (readonly string[])[] };

export interface PokerCommandContext {
    actorId: string;
    trusted?: boolean;
}

export interface PokerEvent {
    type: "command-executed";
    command: PokerCommand;
    context: PokerCommandContext;
}

export type PokerRejectionReason =
    | "invalid-action"
    | "unauthorized"
    | "wrong-hand"
    | "wrong-player";

export class PokerGame implements Game<
    GameState,
    PokerCommand,
    PokerEvent,
    PokerCommandContext,
    PokerRejectionReason
> {
    private state: GameState;

    constructor(config: PokerGameConfig) {
        validatePokerGameConfig(config);
        this.state = createInitialGameState(
            config.game,
            config.hostPlayerName.trim(),
            config.hostPeerId,
        );
    }

    snapshot(): GameState {
        return this.state;
    }

    decide(
        command: PokerCommand,
        context: PokerCommandContext,
    ): GameExecutionResult<PokerEvent, PokerRejectionReason> {
        return decidePokerCommand(this.state, command, context);
    }

    apply(events: readonly PokerEvent[]): void {
        this.state = events.reduce(evolvePokerState, this.state);
    }
}

export type PokerDecision = GameExecutionResult<PokerEvent, PokerRejectionReason>;
export type PokerTransition =
    | { accepted: true; state: GameState }
    | { accepted: false; reason: PokerRejectionReason };

export function decidePokerCommand(
    state: GameState,
    command: PokerCommand,
    context: PokerCommandContext,
): PokerDecision {
    const transition = transitionPokerState(state, command, context);
    if (!transition.accepted) return transition;
    return {
        accepted: true,
        events: [{ type: "command-executed", command, context }],
    };
}

export function evolvePokerState(state: GameState, event: PokerEvent): GameState {
    const transition = transitionPokerState(state, event.command, event.context);
    if (!transition.accepted) {
        throw new Error(`Invalid poker history: ${transition.reason}`);
    }
    return transition.state;
}

function transitionPokerState(
    state: GameState,
    command: PokerCommand,
    context: PokerCommandContext,
): PokerTransition {
    const next = nextPokerState(state, command, context);
    return typeof next === "string"
        ? { accepted: false, reason: next }
        : { accepted: true, state: next };
}

/** The state after the command, or why the command is rejected. */
function nextPokerState(
    state: GameState,
    command: PokerCommand,
    context: PokerCommandContext,
): GameState | PokerRejectionReason {
    if (command.type === "player-action") {
        const hostForcedFold = context.trusted === true && command.action === "fold";
        if (command.playerId !== context.actorId && !hostForcedFold) return "wrong-player";
        if (command.round !== state.round) return "wrong-hand";
        return (
            processAction(state, command.playerId, command.action, command.amount) ??
            "invalid-action"
        );
    }
    if (!context.trusted) return "unauthorized";

    const betweenHands =
        state.phase === "waiting" || (state.phase === "showdown" && state.pot === 0);
    switch (command.type) {
        case "add-player": {
            const name = command.playerName.trim();
            if (
                state.phase !== "waiting" ||
                !command.playerId ||
                !name ||
                state.players.some((player) => player.id === command.playerId)
            ) {
                return "invalid-action";
            }
            return addPlayer(state, name, command.playerId) ?? "invalid-action";
        }
        case "remove-player": {
            const player = state.players.find((entry) => entry.id === command.playerId);
            if (state.phase !== "waiting" || !player || player.id === state.hostId) {
                return "invalid-action";
            }
            return removePlayer(state, command.playerId);
        }
        case "set-sitting-out":
            if (!betweenHands) return "invalid-action";
            return (
                setPlayerSittingOut(state, command.playerId, command.sittingOut) ?? "invalid-action"
            );
        case "start-hand": {
            if (!betweenHands) return "invalid-action";
            const next = startNewHand(state);
            return next.phase === "waiting" ? "invalid-action" : next;
        }
        case "advance-phase": {
            if (!isValidPhaseAdvance(state, command)) return "invalid-action";
            const advanced = advancePhase(state);
            const next: GameState = {
                ...advanced,
                communityCards: [...advanced.communityCards, ...command.cards],
                revealedHands: command.revealedHands ?? advanced.revealedHands,
            };
            if (!command.winnersByPot) return next;
            return applyPotWinners(next, command.winnersByPot) ?? "invalid-action";
        }
        case "record-outcome":
            if (state.config.mode !== "physical" || state.phase !== "showdown" || state.pot <= 0) {
                return "invalid-action";
            }
            return applyPotWinners(state, command.winnersByPot) ?? "invalid-action";
    }
}

function isValidPhaseAdvance(
    state: GameState,
    command: Extract<PokerCommand, { type: "advance-phase" }>,
): boolean {
    if (state.phase === "waiting" || state.phase === "showdown" || !isBettingRoundComplete(state)) {
        return false;
    }

    if (state.config.mode === "physical") {
        return (
            command.cards.length === 0 &&
            command.winnersByPot === undefined &&
            command.revealedHands === undefined
        );
    }

    const expectedCommunityCards = {
        preflop: 0,
        flop: 3,
        turn: 4,
        river: 5,
    }[state.phase];
    if (
        state.communityCards.length !== expectedCommunityCards ||
        command.cards.length !== communityCardsAfter(state.phase) ||
        !hasUniqueValidCards([...state.communityCards, ...command.cards])
    ) {
        return false;
    }

    if (state.phase !== "river") {
        return command.winnersByPot === undefined && command.revealedHands === undefined;
    }

    return (
        command.winnersByPot !== undefined &&
        command.revealedHands !== undefined &&
        hasValidRevealedHands(state, command.revealedHands)
    );
}

function hasValidRevealedHands(state: GameState, hands: readonly RevealedHand[]): boolean {
    const playerIds = new Set<string>();
    const cards = [...state.communityCards];
    for (const hand of hands) {
        if (
            playerIds.has(hand.playerId) ||
            !state.players.some(
                (player) => player.id === hand.playerId && player.isActive && !player.hasFolded,
            ) ||
            hand.cards.length !== 2 ||
            !hand.handName.trim()
        ) {
            return false;
        }
        playerIds.add(hand.playerId);
        cards.push(...hand.cards);
    }
    return hasUniqueValidCards(cards);
}

function hasUniqueValidCards(cards: readonly Card[]): boolean {
    return cards.every(isValidCard) && new Set(cards).size === cards.length;
}

export function validatePokerGameConfigError(config: PokerGameConfig): string | null {
    const { startingChips, smallBlind, bigBlind, ante } = config.game;
    if (!config.hostPeerId) return "Missing host identity";
    if (!config.hostPlayerName.trim()) {
        return "Please enter your name";
    }
    if (!Number.isSafeInteger(startingChips) || startingChips <= 0) {
        return "Starting chips must be a positive whole number";
    }
    if (!Number.isSafeInteger(smallBlind) || smallBlind <= 0) {
        return "Small blind must be a positive whole number";
    }
    if (!Number.isSafeInteger(bigBlind) || bigBlind <= smallBlind) {
        return "Big blind must be a whole number greater than small blind";
    }
    if (!Number.isSafeInteger(ante) || ante < 0) {
        return "Ante must be zero or a positive whole number";
    }
    return null;
}

function validatePokerGameConfig(config: PokerGameConfig): void {
    if (validatePokerGameConfigError(config)) {
        throw new Error("Invalid poker game configuration");
    }
}

const IntegerSchema = v.pipe(v.number(), v.safeInteger());
const CardSchema = v.custom<Card>((value) => typeof value === "string" && isValidCard(value));
const WinnersByPotSchema = v.array(v.array(v.string()));

const PlayerActionCommandSchema = v.object({
    type: v.literal("player-action"),
    playerId: v.string(),
    round: IntegerSchema,
    action: v.picklist(["fold", "check", "call", "raise", "allin"]),
    amount: v.optional(IntegerSchema),
});

const PokerCommandSchema = v.variant("type", [
    PlayerActionCommandSchema,
    v.object({ type: v.literal("add-player"), playerId: v.string(), playerName: v.string() }),
    v.object({ type: v.literal("remove-player"), playerId: v.string() }),
    v.object({
        type: v.literal("set-sitting-out"),
        playerId: v.string(),
        sittingOut: v.boolean(),
    }),
    v.object({ type: v.literal("start-hand") }),
    v.object({
        type: v.literal("advance-phase"),
        cards: v.array(CardSchema),
        winnersByPot: v.optional(WinnersByPotSchema),
        revealedHands: v.optional(
            v.array(
                v.object({
                    playerId: v.string(),
                    cards: v.array(CardSchema),
                    handName: v.string(),
                }),
            ),
        ),
    }),
    v.object({ type: v.literal("record-outcome"), winnersByPot: WinnersByPotSchema }),
]);

const PokerEventSchema = v.object({
    type: v.literal("command-executed"),
    command: PokerCommandSchema,
    context: v.object({ actorId: v.string(), trusted: v.optional(v.boolean()) }),
});

const PokerGameConfigSchema = v.object({
    game: v.object({
        mode: v.picklist(["physical", "digital"]),
        startingChips: v.number(),
        smallBlind: v.number(),
        bigBlind: v.number(),
        ante: v.number(),
    }),
    hostPlayerName: v.string(),
    hostPeerId: v.string(),
});

/** Decodes a persisted history event; unknown or malformed events give undefined. */
export function decodeEvent(value: unknown): PokerEvent | undefined {
    const result = v.safeParse(PokerEventSchema, value);
    return result.success ? result.output : undefined;
}

/** Decodes the command in a peer's action message, which the peer may have malformed. */
export function decodeActionCommand(message: object): PokerCommand | undefined {
    const result = v.safeParse(PlayerActionCommandSchema, { ...message, type: "player-action" });
    return result.success ? result.output : undefined;
}

/** Decodes a persisted configuration, which may still violate `validatePokerGameConfigError`. */
export function decodeGameConfig(value: unknown): PokerGameConfig | undefined {
    const result = v.safeParse(PokerGameConfigSchema, value);
    return result.success ? result.output : undefined;
}
