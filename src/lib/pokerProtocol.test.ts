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

    it("rejects malformed fields from a peer", () => {
        const malformed = [
            { amount: 30.5 },
            { amount: "30" },
            { action: "bet" },
            { round: "1" },
            { commandId: 7 },
        ];
        for (const fields of malformed) {
            expect(toEngineCommand({ ...message, ...fields } as ActionMessage)).toBeUndefined();
        }
    });
});
