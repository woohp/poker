@genType.as("GameMode")
type mode = | @as("physical") Physical | @as("digital") Digital

@genType.as("GamePhase")
type phase =
  | @as("waiting") Waiting
  | @as("preflop") Preflop
  | @as("flop") Flop
  | @as("turn") Turn
  | @as("river") River
  | @as("showdown") Showdown

@genType.as("PlayerAction")
type action =
  | @as("fold") Fold
  | @as("check") Check
  | @as("call") Call
  | @as("raise") Raise
  | @as("allin") AllIn

@genType.as("Player")
type player = {
  id: string,
  name: string,
  chips: int,
  isActive: bool,
  isSittingOut: bool,
  hasFolded: bool,
  hasActed: bool,
  actedAtBet: int,
  handContribution: int,
  currentBet: int,
}

@genType.as("GameConfig")
type config = {
  mode: mode,
  startingChips: int,
  smallBlind: int,
  bigBlind: int,
  ante: int,
}

@genType.as("RevealedHand")
type revealedHand = {playerId: string, cards: array<Card.t>, handName: string}

@genType.as("Payout")
type payout = {playerId: string, playerName: string, amount: int}

@genType.as("GameState")
type t = {
  players: array<player>,
  hostId: string,
  dealerId: string,
  smallBlindId: option<string>,
  bigBlindId: option<string>,
  currentPlayerId: option<string>,
  phase: phase,
  pot: int,
  currentBet: int,
  minRaise: int,
  round: int,
  communityCards: array<Card.t>,
  revealedHands: array<revealedHand>,
  config: config,
  statusMessage: string,
  lastPayouts: array<payout>,
}
