import type { GameCommand, GameCommandResult, GameEngine } from "./gameEngine";
import * as v from "valibot";
import {
    PlayerActionCommandSchema,
    type PokerCommand,
    type PokerCommandContext,
    type PokerEvent,
    type PokerRejectionReason,
} from "./pokerGame";
import type { CommandResultMessage, GameState } from "./types";

export type PokerEngine = GameEngine<
    GameState,
    PokerCommand,
    PokerEvent,
    PokerCommandContext,
    PokerRejectionReason
>;

export type PokerEngineResult = GameCommandResult<GameState, PokerRejectionReason>;

const ActionMessageSchema = v.object({
    ...PlayerActionCommandSchema.entries,
    type: v.literal("action"),
    commandId: v.string(),
    expectedRevision: v.pipe(v.number(), v.safeInteger()),
});

export type ActionMessage = v.InferOutput<typeof ActionMessageSchema>;

/** Returns undefined when a peer sent a malformed action. */
export function toEngineCommand(message: ActionMessage): GameCommand<PokerCommand> | undefined {
    const result = v.safeParse(ActionMessageSchema, message);
    if (!result.success) return undefined;
    const { commandId, expectedRevision, ...action } = result.output;
    return {
        id: commandId,
        expectedRevision,
        payload: { ...action, type: "player-action" },
    };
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
