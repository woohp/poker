import type { GameSnapshot as EngineGameSnapshot } from "./gameEngine";

/**
 * Poker Game Types
 */

export type Card =
    `${"2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "T" | "J" | "Q" | "K" | "A"}${"c" | "d" | "h" | "s"}`;
export const GAME_MODES = ["physical", "digital"] as const;
export type GameMode = (typeof GAME_MODES)[number];

export interface RevealedHand {
    readonly playerId: string;
    readonly cards: readonly Card[];
    readonly handName: string;
}

export interface Payout {
    readonly playerId: string;
    readonly playerName: string;
    readonly amount: number;
}

export interface Player {
    readonly id: string;
    readonly name: string;
    readonly chips: number;
    readonly isActive: boolean;
    readonly isSittingOut: boolean;
    readonly hasFolded: boolean;
    readonly hasActed: boolean;
    readonly actedAtBet: number;
    readonly handContribution: number;
    readonly currentBet: number;
}

export type GamePhase = "waiting" | "preflop" | "flop" | "turn" | "river" | "showdown";

export interface GameConfig {
    readonly mode: GameMode;
    readonly startingChips: number;
    readonly smallBlind: number;
    readonly bigBlind: number;
    readonly ante: number;
}

export interface GameState {
    readonly players: readonly Player[];
    readonly hostId: string;
    readonly dealerId: string;
    readonly smallBlindId: string | null;
    readonly bigBlindId: string | null;
    readonly currentPlayerId: string | null;
    readonly phase: GamePhase;
    readonly pot: number;
    readonly currentBet: number;
    readonly minRaise: number;
    readonly round: number;
    readonly communityCards: readonly Card[];
    readonly revealedHands: readonly RevealedHand[];
    readonly config: GameConfig;
    readonly statusMessage: string;
    readonly lastPayouts: readonly Payout[];
}

export const PLAYER_ACTIONS = ["fold", "check", "call", "raise", "allin"] as const;
export type PlayerAction = (typeof PLAYER_ACTIONS)[number];

export interface ActionMessage {
    type: "action";
    commandId: string;
    playerId: string;
    round: number;
    expectedRevision: number;
    action: PlayerAction;
    amount?: number;
}

export interface HoleCardsRequestMessage {
    type: "requestHoleCards";
    playerId: string;
    round: number;
}

export interface HoleCardsMessage {
    type: "holeCards";
    round: number;
    cards: readonly Card[];
}

export type CommandRejectionReason =
    | "invalid-action"
    | "stale-state"
    | "unauthorized"
    | "wrong-hand"
    | "wrong-player";

export type GameSnapshot = EngineGameSnapshot<GameState>;

export interface CommandResultMessage {
    type: "commandResult";
    commandId: string;
    accepted: boolean;
    revision: number;
    reason?: CommandRejectionReason;
    snapshot?: GameSnapshot;
}

export interface StateUpdateMessage {
    type: "state";
    snapshot: GameSnapshot;
}

export interface JoinRequestMessage {
    type: "join";
    requestId: string;
    playerName: string;
    peerId: string;
}

export interface JoinResponseMessage {
    type: "joinResponse";
    requestId: string;
    accepted: boolean;
    playerId?: string;
    snapshot?: GameSnapshot;
    message?: string;
}

export interface TableClosedMessage {
    type: "tableClosed";
}

export type PeerMessage =
    | ActionMessage
    | CommandResultMessage
    | HoleCardsRequestMessage
    | HoleCardsMessage
    | StateUpdateMessage
    | JoinRequestMessage
    | JoinResponseMessage
    | TableClosedMessage;
