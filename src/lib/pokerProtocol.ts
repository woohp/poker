import type { GameCommand, GameCommandResult, GameEngine } from "./gameEngine";
import {
    decodeActionCommand,
    type PokerCommand,
    type PokerCommandContext,
    type PokerEvent,
    type PokerRejectionReason,
} from "./PokerGame.gen";
import type { ActionMessage, CommandResultMessage, GameState } from "./types";

export type PokerEngine = GameEngine<
    GameState,
    PokerCommand,
    PokerEvent,
    PokerCommandContext,
    PokerRejectionReason
>;

export type PokerEngineResult = GameCommandResult<GameState, PokerRejectionReason>;

/** Returns undefined when a peer sent a malformed action. */
export function toEngineCommand(message: ActionMessage): GameCommand<PokerCommand> | undefined {
    const payload = decodeActionCommand(message);
    if (
        !payload ||
        typeof message.commandId !== "string" ||
        !Number.isSafeInteger(message.expectedRevision)
    ) {
        return undefined;
    }
    return { id: message.commandId, expectedRevision: message.expectedRevision, payload };
}

export function toCommandResultMessage(result: PokerEngineResult): CommandResultMessage {
    return {
        type: "commandResult",
        commandId: result.commandId,
        accepted: result.accepted,
        revision: result.revision,
        reason: result.reason,
        snapshot: result.accepted ? undefined : result.snapshot,
    };
}
