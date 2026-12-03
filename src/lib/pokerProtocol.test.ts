import { describe, expect, it } from "vite-plus/test";
import { toEngineCommand } from "./pokerProtocol";
import type { ActionMessage } from "./types";

describe("toEngineCommand", () => {
    const message: ActionMessage = {
        type: "action",
        commandId: "command-1",
        playerId: "guest",
        round: 1,
        expectedRevision: 4,
        action: "raise",
        amount: 30,
    };

    it("translates a well-formed action message", () => {
        expect(toEngineCommand(message)).toEqual({
            id: "command-1",
            expectedRevision: 4,
            payload: {
                type: "player-action",
                playerId: "guest",
                round: 1,
                action: "raise",
                amount: 30,
            },
        });
    });

    it.each([
        ["a fractional amount", { amount: 30.5 }],
        ["a string amount", { amount: "30" }],
        ["an unknown action", { action: "bet" }],
        ["a string round", { round: "1" }],
        ["a non-string command ID", { commandId: 7 }],
        ["a fractional revision", { expectedRevision: 1.5 }],
    ])("rejects %s from a peer", (_case, fields) => {
        expect(toEngineCommand({ ...message, ...fields } as ActionMessage)).toBeUndefined();
    });
});
