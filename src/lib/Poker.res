type category =
  | HighCard
  | Pair
  | TwoPair
  | ThreeOfAKind
  | Straight
  | Flush
  | FullHouse
  | FourOfAKind
  | StraightFlush

@genType
type handResult = {score: array<int>, name: string}

let categoryValue = category =>
  switch category {
  | HighCard => 0
  | Pair => 1
  | TwoPair => 2
  | ThreeOfAKind => 3
  | Straight => 4
  | Flush => 5
  | FullHouse => 6
  | FourOfAKind => 7
  | StraightFlush => 8
  }

let categoryName = category =>
  switch category {
  | HighCard => "High card"
  | Pair => "Pair"
  | TwoPair => "Two pair"
  | ThreeOfAKind => "Three of a kind"
  | Straight => "Straight"
  | Flush => "Flush"
  | FullHouse => "Full house"
  | FourOfAKind => "Four of a kind"
  | StraightFlush => "Straight flush"
  }

/** Ranks grouped by how often they appear: most often first, then highest first. */
let groupRanks = (ranks: array<int>) => {
  let counts = Map.make()
  ranks->Array.forEach(rank => counts->Map.set(rank, counts->Map.get(rank)->Option.getOr(0) + 1))
  counts
  ->Map.entries
  ->Array.fromIterator
  ->Array.toSorted(((leftRank, leftCount), (rightRank, rightCount)) =>
    Int.compare(rightCount, leftCount)->Ordering.isEqual
      ? Int.compare(rightRank, leftRank)
      : Int.compare(rightCount, leftCount)
  )
}

/** The highest card of a straight among descending, distinct ranks; aces also play low. */
let straightHigh = (distinct: array<int>) => {
  let ranks = distinct[0] == Some(14) ? Array.concat(distinct, [1]) : distinct
  ranks->Array.findWithIndex((high, index) => ranks[index + 4] == Some(high - 4))
}

let evaluateFive = (cards: array<Card.t>): handResult => {
  let ranks = cards->Array.map(Card.rank)->Array.toSorted((left, right) => Int.compare(right, left))
  let groups = groupRanks(ranks)
  let groupedRanks = groups->Array.map(((rank, _)) => rank)
  let flush = cards->Array.every(card => Card.suit(card) == Card.suit(cards->Array.getUnsafe(0)))
  let (category, tiebreak) = switch (
    flush,
    straightHigh(groupedRanks),
    groups->Array.map(Pair.second),
  ) {
  | (true, Some(high), _) => (StraightFlush, [high])
  | (_, _, [4, 1]) => (FourOfAKind, groupedRanks)
  | (_, _, [3, 2]) => (FullHouse, groupedRanks)
  | (true, _, _) => (Flush, groupedRanks)
  | (_, Some(high), _) => (Straight, [high])
  | (_, _, [3, 1, 1]) => (ThreeOfAKind, groupedRanks)
  | (_, _, [2, 2, 1]) => (TwoPair, groupedRanks)
  | (_, _, [2, 1, 1, 1]) => (Pair, groupedRanks)
  | _ => (HighCard, groupedRanks)
  }
  {score: [categoryValue(category), ...tiebreak], name: categoryName(category)}
}

let rec compareScores = (left: array<int>, right: array<int>, ~index=0) =>
  switch (left[index], right[index]) {
  | (None, None) => 0
  | (left', right') =>
    switch Option.getOr(left', 0) - Option.getOr(right', 0) {
    | 0 => compareScores(left, right, ~index=index + 1)
    | difference => difference
    }
  }

let rec combinations = (items: list<'a>, size: int): list<list<'a>> =>
  switch (size, items) {
  | (0, _) => list{list{}}
  | (_, list{}) => list{}
  | (_, list{first, ...rest}) =>
    List.concat(
      combinations(rest, size - 1)->List.map(combo => list{first, ...combo}),
      combinations(rest, size),
    )
  }

@genType
let evaluateHand = (cards: array<Card.t>): handResult => {
  if Array.length(cards) < 5 || Array.length(cards) > 7 {
    JsError.throwWithMessage("A poker hand requires 5 to 7 cards")
  }
  combinations(List.fromArray(cards), 5)
  ->List.map(five => evaluateFive(List.toArray(five)))
  ->List.reduce(None, (best, hand) =>
    switch best {
    | Some(best) if compareScores(hand.score, best.score) <= 0 => Some(best)
    | _ => Some(hand)
    }
  )
  ->Option.getOrThrow
}

@genType
let compareHands = (left, right) =>
  compareScores(evaluateHand(left).score, evaluateHand(right).score)
