open State

/** Host-private digital dealer state for the current hand. */
@genType.as("DealerState")
type t = {round: int, deck: array<Card.t>, hands: array<(string, array<Card.t>)>}

@genType.as("Showdown")
type showdown = {winnersByPot: array<array<string>>, revealedHands: array<revealedHand>}

@genType.as("CommunityDraw")
type draw = {cards: array<Card.t>, deck: array<Card.t>}

@genType
let dealHand = (state: State.t): t => {
  let deck = Card.createShuffledDeck()
  let size = Array.length(deck)
  let active = state.players->Array.filter(player => player.isActive)
  {
    round: state.round,
    deck: deck->Array.slice(~start=0, ~end=size - 2 * Array.length(active)),
    // Each player takes the top two remaining cards, as the deck is dealt from its end.
    hands: active->Array.mapWithIndex((player, index) => (
      player.id,
      deck->Array.slice(~start=size - 2 * (index + 1), ~end=size - 2 * index),
    )),
  }
}

@genType
let holeCardsFor = (dealer: t, playerId) =>
  dealer.hands->Array.find(((id, _)) => id == playerId)->Option.map(Pair.second)

@genType
let drawCommunityCards = (dealer: t, phase): draw => {
  let remaining = Array.length(dealer.deck) - GameLogic.communityCardsAfter(phase)
  {
    cards: dealer.deck->Array.slice(~start=remaining),
    deck: dealer.deck->Array.slice(~start=0, ~end=remaining),
  }
}

@genType
let resolveShowdown = (state: State.t, dealer: t): showdown => {
  let holeCards = playerId =>
    holeCardsFor(dealer, playerId)->Option.getOrThrow(~message=`No hole cards for ${playerId}`)
  let handOf = playerId => [...holeCards(playerId), ...state.communityCards]
  let winnersByPot = GameLogic.calculatePotAllocations(state)->Array.map(pot =>
    pot.eligiblePlayerIds->Array.reduce([], (winners, playerId) =>
      switch winners[0] {
      | None => [playerId]
      | Some(leader) =>
        switch Poker.compareHands(handOf(playerId), handOf(leader)) {
        | 0 => [...winners, playerId]
        | comparison if comparison > 0 => [playerId]
        | _ => winners
        }
      }
    )
  )
  let revealedHands =
    winnersByPot
    ->Array.flat
    ->Set.fromArray
    ->Set.values
    ->Array.fromIterator
    ->Array.map(playerId => {
      playerId,
      cards: holeCards(playerId),
      handName: Poker.evaluateHand(handOf(playerId)).name,
    })
  {winnersByPot, revealedHands}
}

/** The dealer state for a restored hand, or `undefined` when the hand has no digital dealer. */
@genType
let restoreDealer = (saved: option<t>, state: State.t): option<t> =>
  switch (state.config.mode, state.phase, saved) {
  | (Physical, _, _) | (_, Waiting, _) => None
  | (Digital, _, Some(saved)) if saved.round == state.round =>
    let activeIds =
      state.players->Array.filter(player => player.isActive)->Array.map(player => player.id)
    let allCards = [
      ...saved.deck,
      ...saved.hands->Array.flatMap(Pair.second),
      ...state.communityCards,
    ]
    let valid =
      Set.fromArray(saved.hands->Array.map(Pair.first))->Set.size == Array.length(saved.hands) &&
      Array.length(saved.hands) == Array.length(activeIds) &&
      activeIds->Array.every(id =>
        holeCardsFor(saved, id)->Option.mapOr(false, cards => Array.length(cards) == 2)
      ) &&
      Array.length(allCards) == 52 &&
      Card.areUniqueValid(allCards)
    valid ? Some(saved) : JsError.throwWithMessage("Invalid digital dealer state")
  | (Digital, _, _) => JsError.throwWithMessage("Missing digital dealer state")
  }
