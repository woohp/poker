import type { GameSnapshot as EngineGameSnapshot } from "./gameEngine";
import type { PokerRejectionReason } from "./PokerGame.gen";
import type { GameState, PlayerAction } from "./State.gen";

export type Card =
    `${"2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "T" | "J" | "Q" | "K" | "A"}${"c" | "d" | "h" | "s"}`;
export type {
    GameConfig,
    GameMode,
    GamePhase,
    GameState,
    Payout,
    Player,
    PlayerAction,
    RevealedHand,
} from "./State.gen";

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
    cards: Card[];
}

export type CommandRejectionReason = PokerRejectionReason | "stale-state";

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
