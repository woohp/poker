open State

@genType.as("PokerGameConfig")
type gameConfig = {game: config, hostPlayerName: string, hostPeerId: string}

@genType.as("PokerCommand") @tag("type")
type command =
  | @as("player-action") PlayerAction({playerId: string, round: int, action: action, amount?: int})
  | @as("add-player") AddPlayer({playerId: string, playerName: string})
  | @as("remove-player") RemovePlayer({playerId: string})
  | @as("set-sitting-out") SetSittingOut({playerId: string, sittingOut: bool})
  | @as("start-hand") StartHand({})
  | @as("advance-phase")
  AdvancePhase({
      cards: array<Card.t>,
      winnersByPot?: array<array<string>>,
      revealedHands?: array<revealedHand>,
    })
  | @as("record-outcome") RecordOutcome({winnersByPot: array<array<string>>})

@genType.as("PokerCommandContext")
type context = {actorId: string, trusted?: bool}

@genType.as("PokerEvent") @tag("type")
type event = | @as("command-executed") CommandExecuted({command: command, context: context})

@genType.as("PokerRejectionReason")
type rejection =
  | @as("invalid-action") InvalidAction
  | @as("unauthorized") Unauthorized
  | @as("wrong-hand") WrongHand
  | @as("wrong-player") WrongPlayer

@genType.as("PokerDecision") @tag("accepted")
type decision =
  | @as(true) Accepted({events: array<event>})
  | @as(false) Rejected({reason: rejection})

/** Community cards on the table while betting on `phase`. */
let cardsDuring = phase =>
  switch phase {
  | Waiting | Preflop => 0
  | Flop => 3
  | Turn => 4
  | River | Showdown => 5
  }

let hasValidRevealedHands = (state: State.t, hands: array<revealedHand>) =>
  Set.fromArray(hands->Array.map(hand => hand.playerId))->Set.size == Array.length(hands) &&
  hands->Array.every(hand =>
    GameLogic.findPlayer(state, hand.playerId)->Option.mapOr(false, GameLogic.inHand) &&
    Array.length(hand.cards) == 2 &&
    String.trim(hand.handName) != ""
  ) &&
  Card.areUniqueValid([...state.communityCards, ...hands->Array.flatMap(hand => hand.cards)])

let isValidPhaseAdvance = (state: State.t, cards, winnersByPot, revealedHands) =>
  GameLogic.isBettingRoundComplete(state) &&
  switch (state.config.mode, winnersByPot, revealedHands) {
  | (Physical, None, None) => cards == []
  | (Physical, _, _) => false
  | (Digital, winners, hands) =>
    Array.length(state.communityCards) == cardsDuring(state.phase) &&
    Array.length(cards) == GameLogic.communityCardsAfter(state.phase) &&
    Card.areUniqueValid([...state.communityCards, ...cards]) &&
    switch (state.phase, winners, hands) {
    | (River, Some(_), Some(hands)) => hasValidRevealedHands(state, hands)
    | (River, _, _) => false
    | (_, None, None) => true
    | _ => false
    }
  }

let transition = (state: State.t, command, context): result<State.t, rejection> => {
  let trusted = context.trusted == Some(true)
  let betweenHands = state.phase == Waiting || (state.phase == Showdown && state.pot == 0)
  let orInvalid = next => next->Option.mapOr(Error(InvalidAction), next => Ok(next))
  switch command {
  | PlayerAction({playerId, round, action, ?amount}) =>
    if playerId != context.actorId && !(trusted && action == Fold) {
      Error(WrongPlayer)
    } else if round != state.round {
      Error(WrongHand)
    } else {
      GameLogic.processAction(state, playerId, action, amount)->orInvalid
    }
  | _ if !trusted => Error(Unauthorized)
  | AddPlayer({playerId, playerName}) =>
    let name = String.trim(playerName)
    state.phase == Waiting &&
    playerId != "" &&
    name != "" &&
    GameLogic.findPlayer(state, playerId)->Option.isNone
      ? GameLogic.addPlayer(state, name, playerId)->orInvalid
      : Error(InvalidAction)
  | RemovePlayer({playerId}) =>
    state.phase == Waiting &&
    playerId != state.hostId &&
    GameLogic.findPlayer(state, playerId)->Option.isSome
      ? Ok(GameLogic.removePlayer(state, playerId))
      : Error(InvalidAction)
  | SetSittingOut({playerId, sittingOut}) =>
    betweenHands
      ? GameLogic.setPlayerSittingOut(state, playerId, sittingOut)->orInvalid
      : Error(InvalidAction)
  | StartHand(_) =>
    switch GameLogic.startNewHand(state) {
    | {phase: Preflop} as next if betweenHands => Ok(next)
    | _ => Error(InvalidAction)
    }
  | AdvancePhase({cards, ?winnersByPot, ?revealedHands}) =>
    if !isValidPhaseAdvance(state, cards, winnersByPot, revealedHands) {
      Error(InvalidAction)
    } else {
      let next = GameLogic.advancePhase(state)
      let next = {
        ...next,
        communityCards: [...next.communityCards, ...cards],
        revealedHands: revealedHands->Option.getOr(next.revealedHands),
      }
      switch winnersByPot {
      | None => Ok(next)
      | Some(winners) => GameLogic.applyPotWinners(next, winners)->orInvalid
      }
    }
  | RecordOutcome({winnersByPot}) =>
    state.config.mode == Physical && state.phase == Showdown && state.pot > 0
      ? GameLogic.applyPotWinners(state, winnersByPot)->orInvalid
      : Error(InvalidAction)
  }
}

@genType.as("decidePokerCommand")
let decide = (state, command, context): decision =>
  switch transition(state, command, context) {
  | Ok(_) => Accepted({events: [CommandExecuted({command, context})]})
  | Error(reason) => Rejected({reason: reason})
  }

@genType.as("evolvePokerState")
let evolve = (state, CommandExecuted({command, context}): event) =>
  switch transition(state, command, context) {
  | Ok(state) => state
  | Error(reason) => JsError.throwWithMessage(`Invalid poker history: ${(reason :> string)}`)
  }

/** Largest starting stack that keeps a full table's chips within ReScript's 32-bit ints. */
let maxStartingChips = 100_000_000

@scope("Number") @val external isInteger: float => bool = "isInteger"

/** TypeScript callers and storage can pass any number where the type says int. */
let isWhole = (value: int) =>
  isInteger(Int.toFloat(value)) && Math.abs(Int.toFloat(value)) <= Int.toFloat(maxStartingChips)

@genType.as("validatePokerGameConfigError")
let configError = ({game: {startingChips, smallBlind, bigBlind, ante}} as config: gameConfig) =>
  if config.hostPeerId == "" {
    Some("Missing host identity")
  } else if String.trim(config.hostPlayerName) == "" {
    Some("Please enter your name")
  } else if !isWhole(startingChips) || startingChips <= 0 {
    Some("Starting chips must be a whole number from 1 to 100,000,000")
  } else if !isWhole(smallBlind) || smallBlind <= 0 {
    Some("Small blind must be a positive whole number")
  } else if !isWhole(bigBlind) || bigBlind <= smallBlind {
    Some("Big blind must be a whole number greater than small blind")
  } else if !isWhole(ante) || ante < 0 {
    Some("Ante must be zero or a positive whole number")
  } else {
    None
  }

/** The `Game` the generic engine drives. */
@genType.as("PokerGame")
type game = {
  snapshot: unit => State.t,
  decide: (command, context) => decision,
  apply: array<event> => unit,
}

@genType.as("createPokerGame")
let make = (config: gameConfig): game => {
  if configError(config)->Option.isSome {
    JsError.throwWithMessage("Invalid poker game configuration")
  }
  let state = ref(
    GameLogic.createInitialGameState(
      config.game,
      String.trim(config.hostPlayerName),
      config.hostPeerId,
    ),
  )
  {
    snapshot: () => state.contents,
    decide: (command, context) => decide(state.contents, command, context),
    apply: events => state := events->Array.reduce(state.contents, evolve),
  }
}

module Decode = {
  let int = (json: JSON.t) =>
    switch json {
    | Number(value) if isInteger(value) && Math.abs(value) <= 2147483647. =>
      Some(Float.toInt(value))
    | _ => None
    }

  let string = (json: JSON.t) =>
    switch json {
    | String(value) => Some(value)
    | _ => None
    }

  let card = json => json->string->Option.flatMap(Card.fromString)

  let array = (json: JSON.t, decode) =>
    switch json {
    | Array(items) =>
      let decoded = items->Array.filterMap(decode)
      Array.length(decoded) == Array.length(items) ? Some(decoded) : None
    | _ => None
    }

  /** `Some(None)` when the field is absent; `None` when it is present but invalid. */
  let optional = (fields: dict<JSON.t>, key, decode) =>
    switch fields->Dict.get(key) {
    | None => Some(None)
    | Some(json) => decode(json)->Option.map(value => Some(value))
    }

  let action = (json: JSON.t) =>
    switch json {
    | String("fold") => Some(Fold)
    | String("check") => Some(Check)
    | String("call") => Some(Call)
    | String("raise") => Some(Raise)
    | String("allin") => Some(AllIn)
    | _ => None
    }

  let winnersByPot = json => json->array(pot => pot->array(string))

  let revealedHand = (json: JSON.t) =>
    switch json {
    | Object(dict{
        "playerId": JSON.String(playerId),
        "cards": cards,
        "handName": JSON.String(handName),
      }) =>
      cards->array(card)->Option.map(cards => {playerId, cards, handName})
    | _ => None
    }

  let playerAction = (fields: dict<JSON.t>) =>
    switch fields {
    | dict{"playerId": JSON.String(playerId), "round": round, "action": action'} =>
      switch (int(round), action(action'), fields->optional("amount", int)) {
      | (Some(round), Some(action), Some(amount)) =>
        Some(PlayerAction({playerId, round, action, ?amount}))
      | _ => None
      }
    | _ => None
    }

  let command = (json: JSON.t) =>
    switch json {
    | Object(dict{"type": JSON.String("player-action")} as fields) => playerAction(fields)
    | Object(dict{
        "type": JSON.String("add-player"),
        "playerId": JSON.String(playerId),
        "playerName": JSON.String(playerName),
      }) =>
      Some(AddPlayer({playerId, playerName}))
    | Object(dict{"type": JSON.String("remove-player"), "playerId": JSON.String(playerId)}) =>
      Some(RemovePlayer({playerId: playerId}))
    | Object(dict{
        "type": JSON.String("set-sitting-out"),
        "playerId": JSON.String(playerId),
        "sittingOut": JSON.Boolean(sittingOut),
      }) =>
      Some(SetSittingOut({playerId, sittingOut}))
    | Object(dict{"type": JSON.String("start-hand")}) => Some(StartHand({}))
    | Object(dict{"type": JSON.String("advance-phase"), "cards": cards} as fields) =>
      switch (
        cards->array(card),
        fields->optional("winnersByPot", winnersByPot),
        fields->optional("revealedHands", hands => hands->array(revealedHand)),
      ) {
      | (Some(cards), Some(winnersByPot), Some(revealedHands)) =>
        Some(AdvancePhase({cards, ?winnersByPot, ?revealedHands}))
      | _ => None
      }
    | Object(dict{"type": JSON.String("record-outcome"), "winnersByPot": winners}) =>
      winners->winnersByPot->Option.map(winnersByPot => RecordOutcome({winnersByPot: winnersByPot}))
    | _ => None
    }

  let gameConfig = (json: JSON.t) =>
    switch json {
    | Object(dict{
        "game": JSON.Object(dict{
          "mode": JSON.String(("physical" | "digital") as mode),
          "startingChips": JSON.Number(_) as startingChips,
          "smallBlind": JSON.Number(_) as smallBlind,
          "bigBlind": JSON.Number(_) as bigBlind,
          "ante": JSON.Number(_) as ante,
        }),
        "hostPlayerName": JSON.String(hostPlayerName),
        "hostPeerId": JSON.String(hostPeerId),
      }) =>
      switch (int(startingChips), int(smallBlind), int(bigBlind), int(ante)) {
      | (Some(startingChips), Some(smallBlind), Some(bigBlind), Some(ante)) =>
        Some({
          game: {
            mode: mode == "physical" ? Physical : Digital,
            startingChips,
            smallBlind,
            bigBlind,
            ante,
          },
          hostPlayerName,
          hostPeerId,
        })
      | _ => None
      }
    | _ => None
    }

  let context = (json: JSON.t) =>
    switch json {
    | Object(dict{"actorId": JSON.String(actorId)} as fields) =>
      fields
      ->optional("trusted", json =>
        switch json {
        | Boolean(trusted) => Some(trusted)
        | _ => None
        }
      )
      ->Option.map(trusted => {actorId, ?trusted})
    | _ => None
    }
}

/** Decodes a persisted configuration, which may still violate `validatePokerGameConfigError`. */
@genType
let decodeGameConfig = (json: JSON.t): option<gameConfig> => Decode.gameConfig(json)

/** Decodes a persisted history event; unknown or malformed events give `undefined`. */
@genType
let decodeEvent = (json: JSON.t): option<event> =>
  switch json {
  | Object(dict{"type": JSON.String("command-executed"), "command": command, "context": context}) =>
    switch (Decode.command(command), Decode.context(context)) {
    | (Some(command), Some(context)) => Some(CommandExecuted({command, context}))
    | _ => None
    }
  | _ => None
  }

/** Decodes the command in a peer's action message, which the peer may have malformed. */
@genType
let decodeActionCommand = (json: JSON.t): option<command> =>
  switch json {
  | Object(fields) => Decode.playerAction(fields)
  | _ => None
  }
