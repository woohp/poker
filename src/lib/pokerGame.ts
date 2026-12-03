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
          cards: Card[];
          winnersByPot?: string[][];
          revealedHands?: RevealedHand[];
      }
    | { type: "record-outcome"; winnersByPot: string[][] };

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
        return cloneState(this.state);
    }

    decide(
        command: PokerCommand,
        context: PokerCommandContext,
    ): GameExecutionResult<PokerEvent, PokerRejectionReason> {
        return decidePokerCommand(this.state, command, context);
    }

    apply(events: readonly PokerEvent[]): void {
        let nextState = this.state;
        for (const event of events) nextState = evolvePokerState(nextState, event);
        this.state = nextState;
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
    if (event.type !== "command-executed") {
        throw new Error("Invalid poker history: unknown event type");
    }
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
    const nextState = cloneState(state);

    switch (command.type) {
        case "player-action": {
            const hostForcedFold = Boolean(context.trusted && command.action === "fold");
            if (command.playerId !== context.actorId && !hostForcedFold) {
                return { accepted: false, reason: "wrong-player" };
            }
            if (command.round !== state.round) {
                return { accepted: false, reason: "wrong-hand" };
            }
            if (!processAction(nextState, command.playerId, command.action, command.amount)) {
                return { accepted: false, reason: "invalid-action" };
            }
            break;
        }

        case "add-player":
            if (!context.trusted) return { accepted: false, reason: "unauthorized" };
            if (
                state.phase !== "waiting" ||
                !command.playerId ||
                typeof command.playerName !== "string" ||
                !command.playerName.trim() ||
                state.players.some((player) => player.id === command.playerId) ||
                !addPlayer(nextState, command.playerName.trim(), command.playerId)
            ) {
                return { accepted: false, reason: "invalid-action" };
            }
            break;

        case "remove-player": {
            if (!context.trusted) return { accepted: false, reason: "unauthorized" };
            const player = state.players.find((entry) => entry.id === command.playerId);
            if (state.phase !== "waiting" || !player || player.id === state.hostId) {
                return { accepted: false, reason: "invalid-action" };
            }
            removePlayer(nextState, command.playerId);
            break;
        }

        case "set-sitting-out":
            if (!context.trusted) return { accepted: false, reason: "unauthorized" };
            if (
                (state.phase !== "waiting" && !(state.phase === "showdown" && state.pot === 0)) ||
                typeof command.sittingOut !== "boolean" ||
                !setPlayerSittingOut(nextState, command.playerId, command.sittingOut)
            ) {
                return { accepted: false, reason: "invalid-action" };
            }
            break;

        case "start-hand":
            if (!context.trusted) return { accepted: false, reason: "unauthorized" };
            if (state.phase !== "waiting" && !(state.phase === "showdown" && state.pot === 0)) {
                return { accepted: false, reason: "invalid-action" };
            }
            startNewHand(nextState);
            if (nextState.phase === "waiting") {
                return { accepted: false, reason: "invalid-action" };
            }
            break;

        case "advance-phase":
            if (!context.trusted) return { accepted: false, reason: "unauthorized" };
            if (!isValidPhaseAdvance(state, command)) {
                return { accepted: false, reason: "invalid-action" };
            }
            advancePhase(nextState);
            nextState.communityCards.push(...command.cards);
            if (command.revealedHands) nextState.revealedHands = command.revealedHands;
            if (command.winnersByPot && !applyPotWinners(nextState, command.winnersByPot)) {
                return { accepted: false, reason: "invalid-action" };
            }
            break;

        case "record-outcome":
            if (!context.trusted) return { accepted: false, reason: "unauthorized" };
            if (
                state.config.mode !== "physical" ||
                state.phase !== "showdown" ||
                state.pot <= 0 ||
                !applyPotWinners(nextState, command.winnersByPot)
            ) {
                return { accepted: false, reason: "invalid-action" };
            }
            break;

        default:
            return rejectUnknownCommand(command);
    }

    return { accepted: true, state: nextState };
}

function rejectUnknownCommand(_command: never): PokerTransition {
    return { accepted: false, reason: "invalid-action" };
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
    if (typeof config.hostPlayerName !== "string" || !config.hostPlayerName.trim()) {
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

function cloneState(state: GameState): GameState {
    return JSON.parse(JSON.stringify(state)) as GameState;
}
