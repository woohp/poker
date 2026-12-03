import type { GameConfig, GamePhase, GameState, Payout, Player, PlayerAction } from "./types";

export const MAX_PLAYERS = 10;

export interface PotAllocation {
    amount: number;
    eligiblePlayerIds: string[];
}

export interface PayoutRequest {
    playerId: string;
    amount: number;
}

export function createInitialGameState(
    config: GameConfig,
    hostPlayerName: string,
    hostPeerId: string,
): GameState {
    return {
        players: [createPlayer(hostPeerId, hostPlayerName, config.startingChips)],
        hostId: hostPeerId,
        dealerId: hostPeerId,
        smallBlindId: null,
        bigBlindId: null,
        currentPlayerId: null,
        phase: "waiting",
        pot: 0,
        currentBet: 0,
        minRaise: config.bigBlind,
        round: 0,
        communityCards: [],
        revealedHands: [],
        config,
        statusMessage: "Waiting for players",
        lastPayouts: [],
    };
}

/** Community cards dealt when betting on `phase` completes. */
export function communityCardsAfter(phase: GamePhase): number {
    if (phase === "preflop") return 3;
    return phase === "flop" || phase === "turn" ? 1 : 0;
}

export function getValidActions(state: GameState, player: Player): PlayerAction[] {
    if (!canAct(player) || player.id !== state.currentPlayerId || !isBetting(state.phase)) {
        return [];
    }

    const toCall = Math.max(0, state.currentBet - player.currentBet);
    const actions: PlayerAction[] = ["fold", toCall === 0 ? "check" : "call"];
    if (!player.hasActed && player.chips >= toCall + state.minRaise) actions.push("raise");
    if (player.chips <= toCall || !player.hasActed) actions.push("allin");
    return actions;
}

type BetChange = "unchanged" | "increased" | "reopened";

/** Returns the state after the action, or undefined when the action is not allowed. */
export function processAction(
    state: GameState,
    playerId: string,
    action: PlayerAction,
    amount?: number,
): GameState | undefined {
    const player = findPlayer(state, playerId);
    if (!player || !getValidActions(state, player).includes(action)) return undefined;

    const outcome = applyBet(state, player, action, amount);
    if (!outcome) return undefined;
    const [afterBet, change] = outcome;
    const next = updatePlayer(reopenBetting(afterBet, playerId, change), playerId, {
        actedAtBet: afterBet.currentBet,
    });

    const remaining = next.players.filter(inHand);
    if (remaining.length === 1) {
        const winner = remaining[0]!;
        return applyPayouts(next, [{ playerId: winner.id, amount: next.pot }]) ?? next;
    }
    if (remaining.length === 0) return next;
    return {
        ...next,
        currentPlayerId: isBettingRoundComplete(next)
            ? null
            : getNextPlayerId(next.players, playerId),
        statusMessage: `${player.name} ${describeAction(action, amount)}`,
    };
}

export function startNewHand(state: GameState): GameState {
    const reset: GameState = {
        ...state,
        phase: "waiting",
        pot: 0,
        currentBet: 0,
        minRaise: state.config.bigBlind,
        round: state.round + 1,
        communityCards: [],
        revealedHands: [],
        lastPayouts: [],
        currentPlayerId: null,
        players: state.players.map((player) => ({
            ...player,
            isActive: player.chips > 0 && !player.isSittingOut,
            hasFolded: false,
            hasActed: false,
            actedAtBet: 0,
            handContribution: 0,
            currentBet: 0,
        })),
    };

    const activePlayers = reset.players.filter((player) => player.isActive);
    if (activePlayers.length < 2) {
        return { ...reset, statusMessage: "Need at least 2 players with chips to start a hand" };
    }

    const withAntes = activePlayers.reduce(
        (next, player) => contribute(next, player.id, next.config.ante, false),
        reset,
    );
    const preflop: GameState = { ...postBlinds(withAntes), phase: "preflop" };
    return {
        ...preflop,
        currentPlayerId: isBettingRoundComplete(preflop)
            ? null
            : getNextPlayerId(preflop.players, preflop.bigBlindId),
        statusMessage: `Hand ${preflop.round}`,
    };
}

const NEXT_PHASE = {
    waiting: null,
    preflop: "flop",
    flop: "turn",
    turn: "river",
    river: "showdown",
    showdown: null,
} as const satisfies Record<GamePhase, GamePhase | null>;

export function advancePhase(state: GameState): GameState {
    const phase = NEXT_PHASE[state.phase];
    if (!phase) return state;

    const next: GameState = {
        ...state,
        phase,
        currentPlayerId: null,
        currentBet: 0,
        minRaise: state.config.bigBlind,
        players: state.players.map((player) => ({
            ...player,
            currentBet: 0,
            hasActed: false,
            actedAtBet: 0,
        })),
    };
    if (phase === "showdown") return { ...next, statusMessage: "Showdown" };
    return {
        ...next,
        currentPlayerId: isBettingRoundComplete(next)
            ? null
            : getNextPlayerId(next.players, next.dealerId),
        statusMessage: `${capitalize(phase)} betting`,
    };
}

export function isBettingRoundComplete(state: GameState): boolean {
    if (!isBetting(state.phase)) return false;

    const activePlayers = state.players.filter(inHand);
    const playersWhoCanAct = activePlayers.filter((player) => player.chips > 0);
    if (playersWhoCanAct.length === 0) return true;
    if (playersWhoCanAct.length === 1) {
        return playersWhoCanAct[0]!.currentBet === state.currentBet;
    }
    return activePlayers.every(
        (player) =>
            player.chips === 0 || (player.hasActed && player.currentBet === state.currentBet),
    );
}

/** Returns undefined when the table is full. */
export function addPlayer(state: GameState, name: string, peerId: string): GameState | undefined {
    if (state.players.length >= MAX_PLAYERS) return undefined;
    return {
        ...state,
        players: [...state.players, createPlayer(peerId, name, state.config.startingChips)],
    };
}

export function removePlayer(state: GameState, playerId: string): GameState {
    return { ...state, players: state.players.filter((player) => player.id !== playerId) };
}

/** Returns undefined when the player is missing or already in that state. */
export function setPlayerSittingOut(
    state: GameState,
    playerId: string,
    sittingOut: boolean,
): GameState | undefined {
    const player = findPlayer(state, playerId);
    if (!player || player.isSittingOut === sittingOut) return undefined;
    return updatePlayer(state, playerId, { isSittingOut: sittingOut });
}

/** Returns undefined unless the payouts name known players and add up to the pot. */
export function applyPayouts(
    state: GameState,
    payouts: readonly PayoutRequest[],
): GameState | undefined {
    const total = payouts.reduce((sum, payout) => sum + payout.amount, 0);
    const recorded: Payout[] = [];
    for (const { playerId, amount } of payouts) {
        const player = findPlayer(state, playerId);
        if (!player || amount < 0) return undefined;
        recorded.push({ playerId, playerName: player.name, amount });
    }
    if (recorded.length === 0 || total !== state.pot) return undefined;

    const paid = recorded.reduce(
        (next, payout) =>
            updatePlayer(next, payout.playerId, {
                chips: findPlayer(next, payout.playerId)!.chips + payout.amount,
            }),
        state,
    );
    return {
        ...paid,
        currentPlayerId: null,
        phase: "showdown",
        currentBet: 0,
        lastPayouts: recorded,
        statusMessage: recorded
            .map((payout) => `${payout.playerName} wins ${payout.amount}`)
            .join(" • "),
        pot: 0,
    };
}

export function calculatePotAllocations(state: GameState): PotAllocation[] {
    const thresholds = [
        ...new Set(
            state.players.map((player) => player.handContribution).filter((amount) => amount > 0),
        ),
    ].sort((a, b) => a - b);
    const pots: PotAllocation[] = [];
    let previous = 0;

    for (const threshold of thresholds) {
        const contributors = state.players.filter((player) => player.handContribution >= threshold);
        const amount = (threshold - previous) * contributors.length;
        if (amount > 0) {
            pots.push({
                amount,
                eligiblePlayerIds: contributors
                    .filter((player) => !player.hasFolded)
                    .map((player) => player.id),
            });
        }
        previous = threshold;
    }

    return pots;
}

/** Splits each pot among its winners in seat order after the dealer; odd chips go to the first. */
export function applyPotWinners(
    state: GameState,
    winnersByPot: readonly (readonly string[])[],
): GameState | undefined {
    const pots = calculatePotAllocations(state);
    if (pots.length === 0 || pots.length !== winnersByPot.length) return undefined;

    const seatOrder = seatsAfterDealer(state).map((player) => player.id);
    const totals = new Map<string, number>();
    for (const [index, pot] of pots.entries()) {
        const requested = winnersByPot[index]!;
        if (requested.length === 0 || requested.some((id) => !pot.eligiblePlayerIds.includes(id))) {
            return undefined;
        }
        const winners = seatOrder.filter((id) => requested.includes(id));
        const share = Math.floor(pot.amount / winners.length);
        const remainder = pot.amount % winners.length;
        for (const [seat, id] of winners.entries()) {
            totals.set(id, (totals.get(id) ?? 0) + share + (seat < remainder ? 1 : 0));
        }
    }

    return applyPayouts(
        state,
        Array.from(totals, ([playerId, amount]) => ({ playerId, amount })),
    );
}

/** Applies the chip movement of a bet and reports how it changed the bet to match. */
function applyBet(
    state: GameState,
    player: Player,
    action: PlayerAction,
    amount: number | undefined,
): [GameState, BetChange] | undefined {
    const acted = (next: GameState) => updatePlayer(next, player.id, { hasActed: true });
    switch (action) {
        case "fold":
            return [
                updatePlayer(state, player.id, { hasFolded: true, hasActed: true }),
                "unchanged",
            ];
        case "check":
            return [acted(state), "unchanged"];
        case "call": {
            const toCall = Math.max(0, state.currentBet - player.currentBet);
            return [acted(contribute(state, player.id, toCall)), "unchanged"];
        }
        case "raise": {
            if (
                amount === undefined ||
                !Number.isSafeInteger(amount) ||
                amount < state.currentBet + state.minRaise ||
                amount - player.currentBet > player.chips
            ) {
                return undefined;
            }
            const next = acted(contribute(state, player.id, amount - player.currentBet));
            return [
                { ...next, minRaise: amount - state.currentBet, currentBet: amount },
                "reopened",
            ];
        }
        case "allin": {
            const next = acted(contribute(state, player.id, player.chips));
            const bet = player.currentBet + player.chips;
            const raise = bet - state.currentBet;
            if (raise <= 0) return [next, "unchanged"];
            if (raise >= state.minRaise) {
                return [{ ...next, currentBet: bet, minRaise: raise }, "reopened"];
            }
            return [{ ...next, currentBet: bet }, "increased"];
        }
    }
}

/** After a bet increases, players who can still act must respond to it. */
function reopenBetting(state: GameState, actorId: string, change: BetChange): GameState {
    if (change === "unchanged") return state;
    return {
        ...state,
        players: state.players.map((other) =>
            other.id !== actorId &&
            canAct(other) &&
            (change === "reopened" ||
                (other.hasActed && state.currentBet - other.actedAtBet >= state.minRaise))
                ? { ...other, hasActed: false }
                : other,
        ),
    };
}

/** Moves the button to the next active seat after the previous dealer, then posts blinds. */
function postBlinds(state: GameState): GameState {
    const seats = seatsAfterDealer(state)
        .filter((player) => player.isActive)
        .map((player) => player.id);
    const headsUp = seats.length === 2;
    const dealer = seats[0]!;
    const small = headsUp ? seats[0]! : seats[1]!;
    const big = headsUp ? seats[1]! : seats[2]!;

    let next: GameState = { ...state, dealerId: dealer, smallBlindId: small, bigBlindId: big };
    next = contribute(next, small, next.config.smallBlind);
    next = contribute(next, big, next.config.bigBlind);
    return {
        ...next,
        currentBet: Math.max(
            findPlayer(next, small)!.currentBet,
            findPlayer(next, big)!.currentBet,
            next.config.bigBlind,
        ),
    };
}

/** Moves up to `limit` of a player's chips into the pot. */
function contribute(
    state: GameState,
    playerId: string,
    limit: number,
    towardBet = true,
): GameState {
    const player = findPlayer(state, playerId)!;
    const amount = Math.min(limit, player.chips);
    if (amount <= 0) return state;
    return {
        ...updatePlayer(state, playerId, {
            chips: player.chips - amount,
            currentBet: towardBet ? player.currentBet + amount : player.currentBet,
            handContribution: player.handContribution + amount,
        }),
        pot: state.pot + amount,
    };
}

function getNextPlayerId(players: readonly Player[], fromPlayerId: string | null): string | null {
    const fromIndex = players.findIndex((player) => player.id === fromPlayerId);
    for (let offset = 1; offset <= players.length; offset++) {
        const player = players[(fromIndex + offset) % players.length]!;
        if (canAct(player)) return player.id;
    }
    return null;
}

function seatsAfterDealer(state: GameState): Player[] {
    const dealerIndex = state.players.findIndex((player) => player.id === state.dealerId);
    return [...state.players.slice(dealerIndex + 1), ...state.players.slice(0, dealerIndex + 1)];
}

function findPlayer(state: GameState, playerId: string): Player | undefined {
    return state.players.find((player) => player.id === playerId);
}

function updatePlayer(state: GameState, playerId: string, changes: Partial<Player>): GameState {
    return {
        ...state,
        players: state.players.map((player) =>
            player.id === playerId ? { ...player, ...changes } : player,
        ),
    };
}

function createPlayer(id: string, name: string, chips: number): Player {
    return {
        id,
        name,
        chips,
        isActive: true,
        isSittingOut: false,
        hasFolded: false,
        hasActed: false,
        actedAtBet: 0,
        handContribution: 0,
        currentBet: 0,
    };
}

function isBetting(phase: GamePhase): boolean {
    return phase !== "waiting" && phase !== "showdown";
}

function inHand(player: Player): boolean {
    return player.isActive && !player.hasFolded;
}

function canAct(player: Player): boolean {
    return inHand(player) && player.chips > 0;
}

function describeAction(action: PlayerAction, amount?: number): string {
    return action === "raise" && amount ? `raises to ${amount}` : action;
}

function capitalize(value: string): string {
    return value.charAt(0).toUpperCase() + value.slice(1);
}
