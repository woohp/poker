open State

@genType.as("MAX_PLAYERS")
let maxPlayers = 10

@genType.as("PotAllocation")
type potAllocation = {amount: int, eligiblePlayerIds: array<string>}

@genType.as("PayoutRequest")
type payoutRequest = {playerId: string, amount: int}

let createPlayer = (id, name, chips): player => {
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
}

@genType
let createInitialGameState = (config: config, hostPlayerName, hostPeerId): State.t => {
  players: [createPlayer(hostPeerId, hostPlayerName, config.startingChips)],
  hostId: hostPeerId,
  dealerId: hostPeerId,
  smallBlindId: None,
  bigBlindId: None,
  currentPlayerId: None,
  phase: Waiting,
  pot: 0,
  currentBet: 0,
  minRaise: config.bigBlind,
  round: 0,
  communityCards: [],
  revealedHands: [],
  config,
  statusMessage: "Waiting for players",
  lastPayouts: [],
}

/** Community cards dealt when betting on `phase` completes. */
@genType
let communityCardsAfter = phase =>
  switch phase {
  | Preflop => 3
  | Flop | Turn => 1
  | Waiting | River | Showdown => 0
  }

let isBetting = phase =>
  switch phase {
  | Preflop | Flop | Turn | River => true
  | Waiting | Showdown => false
  }

let inHand = (player: player) => player.isActive && !player.hasFolded
let canAct = (player: player) => inHand(player) && player.chips > 0

let findPlayer = (state: State.t, playerId) =>
  state.players->Array.find(player => player.id == playerId)

let updatePlayer = (state: State.t, playerId, update) => {
  ...state,
  players: state.players->Array.map(player => player.id == playerId ? update(player) : player),
}

/** Moves up to `limit` of a player's chips into the pot. */
let contribute = (state: State.t, playerId, limit, ~towardBet=true) => {
  let amount =
    findPlayer(state, playerId)->Option.mapOr(0, player => Math.Int.min(limit, player.chips))
  amount <= 0
    ? state
    : {
        ...updatePlayer(state, playerId, player => {
          ...player,
          chips: player.chips - amount,
          currentBet: towardBet ? player.currentBet + amount : player.currentBet,
          handContribution: player.handContribution + amount,
        }),
        pot: state.pot + amount,
      }
}

let nextPlayerId = (players: array<player>, from: option<string>) => {
  let fromIndex = players->Array.findIndex(player => Some(player.id) == from)
  let count = Array.length(players)
  Array.fromInitializer(~length=count, offset =>
    players->Array.getUnsafe(mod(fromIndex + offset + 1, count))
  )
  ->Array.find(canAct)
  ->Option.map(player => player.id)
}

let seatsAfterDealer = (state: State.t) => {
  let dealer = state.players->Array.findIndex(player => player.id == state.dealerId)
  Array.concat(
    state.players->Array.slice(~start=dealer + 1),
    state.players->Array.slice(~start=0, ~end=dealer + 1),
  )
}

@genType
let getValidActions = (state: State.t, player: player): array<action> =>
  !canAct(player) || Some(player.id) != state.currentPlayerId || !isBetting(state.phase)
    ? []
    : {
        let toCall = Math.Int.max(0, state.currentBet - player.currentBet)
        [
          Some(Fold),
          Some(toCall == 0 ? Check : Call),
          !player.hasActed && player.chips >= toCall + state.minRaise ? Some(Raise) : None,
          player.chips <= toCall || !player.hasActed ? Some(AllIn) : None,
        ]->Array.keepSome
      }

@genType
let isBettingRoundComplete = (state: State.t) =>
  isBetting(state.phase) && {
    let active = state.players->Array.filter(inHand)
    switch active->Array.filter(player => player.chips > 0) {
    | [] => true
    | [only] => only.currentBet == state.currentBet
    | _ =>
      active->Array.every(player =>
        player.chips == 0 || (player.hasActed && player.currentBet == state.currentBet)
      )
    }
  }

@genType
let applyPayouts = (state: State.t, payouts: array<payoutRequest>): option<State.t> => {
  let total = payouts->Array.reduce(0, (sum, payout) => sum + payout.amount)
  let recorded = payouts->Array.filterMap(({playerId, amount}) =>
    amount < 0
      ? None
      : findPlayer(state, playerId)->Option.map((player): payout => {
          playerId,
          playerName: player.name,
          amount,
        })
  )
  if payouts == [] || total != state.pot || Array.length(recorded) != Array.length(payouts) {
    None
  } else {
    let state = recorded->Array.reduce(state, (state, payout) =>
      updatePlayer(state, payout.playerId, player => {
        ...player,
        chips: player.chips + payout.amount,
      })
    )
    Some({
      ...state,
      currentPlayerId: None,
      phase: Showdown,
      currentBet: 0,
      lastPayouts: recorded,
      statusMessage: recorded
      ->Array.map(payout => `${payout.playerName} wins ${Int.toString(payout.amount)}`)
      ->Array.join(" • "),
      pot: 0,
    })
  }
}

type betChange = Unchanged | Increased | Reopened

/** After a bet increases, players who can still act must respond to it. */
let reopenBetting = (state: State.t, actorId, change) =>
  switch change {
  | Unchanged => state
  | Increased | Reopened => {
      ...state,
      players: state.players->Array.map(other =>
        other.id != actorId &&
        canAct(other) &&
        (change == Reopened ||
          (other.hasActed && state.currentBet - other.actedAtBet >= state.minRaise))
          ? {...other, hasActed: false}
          : other
      ),
    }
  }

let describeAction = (action: action, amount) =>
  switch (action, amount) {
  | (Raise, Some(amount)) if amount != 0 => `raises to ${Int.toString(amount)}`
  | _ => (action :> string)
  }

@genType
let processAction = (state: State.t, playerId, action: action, amount: option<int>): option<
  State.t,
> =>
  switch findPlayer(state, playerId) {
  | Some(player) if getValidActions(state, player)->Array.includes(action) =>
    let toCall = Math.Int.max(0, state.currentBet - player.currentBet)
    let acted = state => updatePlayer(state, playerId, player => {...player, hasActed: true})
    let outcome = switch (action, amount) {
    | (Fold, _) =>
      Some(
        updatePlayer(state, playerId, player => {...player, hasFolded: true, hasActed: true}),
        Unchanged,
      )
    | (Check, _) => Some(acted(state), Unchanged)
    | (Call, _) => Some(state->contribute(playerId, toCall)->acted, Unchanged)
    | (Raise, Some(target))
      if target >= state.currentBet + state.minRaise &&
        target - player.currentBet <= player.chips =>
      let next = state->contribute(playerId, target - player.currentBet)->acted
      Some({...next, minRaise: target - state.currentBet, currentBet: target}, Reopened)
    | (Raise, _) => None
    | (AllIn, _) =>
      let next = state->contribute(playerId, player.chips)->acted
      let bet = player.currentBet + player.chips
      let raise = bet - state.currentBet
      if raise <= 0 {
        Some(next, Unchanged)
      } else if raise >= state.minRaise {
        Some({...next, currentBet: bet, minRaise: raise}, Reopened)
      } else {
        Some({...next, currentBet: bet}, Increased)
      }
    }
    outcome->Option.map(((state, change)) => {
      let state =
        state
        ->reopenBetting(playerId, change)
        ->updatePlayer(playerId, player => {...player, actedAtBet: state.currentBet})
      switch state.players->Array.filter(inHand) {
      | [winner] =>
        applyPayouts(state, [{playerId: winner.id, amount: state.pot}])->Option.getOr(state)
      | [] => state
      | _ => {
          ...state,
          currentPlayerId: isBettingRoundComplete(state)
            ? None
            : nextPlayerId(state.players, Some(playerId)),
          statusMessage: `${player.name} ${describeAction(action, amount)}`,
        }
      }
    })
  | _ => None
  }

/** Moves the button to the next active seat after the previous dealer, then posts blinds. */
let postBlinds = (state: State.t) => {
  let seats =
    seatsAfterDealer(state)->Array.filter(player => player.isActive)->Array.map(player => player.id)
  let (dealer, small, big) = switch seats {
  | [dealer, big] => (dealer, dealer, big)
  | _ => (seats->Array.getUnsafe(0), seats->Array.getUnsafe(1), seats->Array.getUnsafe(2))
  }
  let state =
    {...state, dealerId: dealer, smallBlindId: Some(small), bigBlindId: Some(big)}
    ->contribute(small, state.config.smallBlind)
    ->contribute(big, state.config.bigBlind)
  let betOf = id => findPlayer(state, id)->Option.mapOr(0, player => player.currentBet)
  {...state, currentBet: Math.Int.maxMany([betOf(small), betOf(big), state.config.bigBlind])}
}

@genType
let startNewHand = (state: State.t): State.t => {
  let state = {
    ...state,
    phase: Waiting,
    pot: 0,
    currentBet: 0,
    minRaise: state.config.bigBlind,
    round: state.round + 1,
    communityCards: [],
    revealedHands: [],
    lastPayouts: [],
    currentPlayerId: None,
    players: state.players->Array.map(player => {
      ...player,
      isActive: player.chips > 0 && !player.isSittingOut,
      hasFolded: false,
      hasActed: false,
      actedAtBet: 0,
      handContribution: 0,
      currentBet: 0,
    }),
  }
  let active = state.players->Array.filter(player => player.isActive)
  if Array.length(active) < 2 {
    {...state, statusMessage: "Need at least 2 players with chips to start a hand"}
  } else {
    let state =
      active
      ->Array.reduce(state, (state, player) =>
        contribute(state, player.id, state.config.ante, ~towardBet=false)
      )
      ->postBlinds
    let state = {...state, phase: Preflop}
    {
      ...state,
      currentPlayerId: isBettingRoundComplete(state)
        ? None
        : nextPlayerId(state.players, state.bigBlindId),
      statusMessage: `Hand ${Int.toString(state.round)}`,
    }
  }
}

let capitalize = value =>
  String.toUpperCase(String.charAt(value, 0)) ++ String.slice(value, ~start=1)

@genType
let advancePhase = (state: State.t): State.t => {
  let next = switch state.phase {
  | Waiting | Showdown => None
  | Preflop => Some(Flop)
  | Flop => Some(Turn)
  | Turn => Some(River)
  | River => Some(Showdown)
  }
  switch next {
  | None => state
  | Some(phase) =>
    let state = {
      ...state,
      phase,
      currentPlayerId: None,
      currentBet: 0,
      minRaise: state.config.bigBlind,
      players: state.players->Array.map(player => {
        ...player,
        currentBet: 0,
        hasActed: false,
        actedAtBet: 0,
      }),
    }
    switch phase {
    | Showdown => {...state, statusMessage: "Showdown"}
    | _ => {
        ...state,
        currentPlayerId: isBettingRoundComplete(state)
          ? None
          : nextPlayerId(state.players, Some(state.dealerId)),
        statusMessage: `${capitalize((phase :> string))} betting`,
      }
    }
  }
}

@genType
let addPlayer = (state: State.t, name, peerId): option<State.t> =>
  Array.length(state.players) >= maxPlayers
    ? None
    : Some({
        ...state,
        players: [...state.players, createPlayer(peerId, name, state.config.startingChips)],
      })

@genType
let removePlayer = (state: State.t, playerId): State.t => {
  ...state,
  players: state.players->Array.filter(player => player.id != playerId),
}

@genType
let setPlayerSittingOut = (state: State.t, playerId, sittingOut): option<State.t> =>
  switch findPlayer(state, playerId) {
  | Some(player) if player.isSittingOut != sittingOut =>
    Some(updatePlayer(state, playerId, player => {...player, isSittingOut: sittingOut}))
  | _ => None
  }

@genType
let calculatePotAllocations = (state: State.t): array<potAllocation> => {
  let thresholds =
    state.players
    ->Array.map(player => player.handContribution)
    ->Array.filter(amount => amount > 0)
    ->Set.fromArray
    ->Set.values
    ->Array.fromIterator
    ->Array.toSorted(Int.compare)
  let (pots, _) = thresholds->Array.reduce(([], 0), ((pots, previous), threshold) => {
    let contributors = state.players->Array.filter(player => player.handContribution >= threshold)
    let amount = (threshold - previous) * Array.length(contributors)
    let eligiblePlayerIds =
      contributors->Array.filter(player => !player.hasFolded)->Array.map(player => player.id)
    (amount > 0 ? [...pots, {amount, eligiblePlayerIds}] : pots, threshold)
  })
  pots
}

let addTotal = (totals: array<payoutRequest>, playerId, amount) =>
  totals->Array.some(total => total.playerId == playerId)
    ? totals->Array.map(total =>
        total.playerId == playerId ? {...total, amount: total.amount + amount} : total
      )
    : [...totals, {playerId, amount}]

/** Splits each pot among its winners in seat order after the dealer; odd chips go to the first. */
@genType
let applyPotWinners = (state: State.t, winnersByPot: array<array<string>>): option<State.t> => {
  let pots = calculatePotAllocations(state)
  let seatOrder = seatsAfterDealer(state)->Array.map(player => player.id)
  if pots == [] || Array.length(pots) != Array.length(winnersByPot) {
    None
  } else {
    pots
    ->Array.reduceWithIndex(Some([]), (totals, pot, index) =>
      totals->Option.flatMap(totals => {
        let requested = winnersByPot->Array.getUnsafe(index)
        if (
          requested == [] ||
            requested->Array.some(id => !(pot.eligiblePlayerIds->Array.includes(id)))
        ) {
          None
        } else {
          let winners = seatOrder->Array.filter(id => requested->Array.includes(id))
          let share = pot.amount / Array.length(winners)
          let remainder = mod(pot.amount, Array.length(winners))
          Some(
            winners->Array.reduceWithIndex(
              totals,
              (totals, id, index) => addTotal(totals, id, share + (index < remainder ? 1 : 0)),
            ),
          )
        }
      })
    )
    ->Option.flatMap(totals => applyPayouts(state, totals))
  }
}
