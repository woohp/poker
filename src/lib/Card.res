/** A card such as "Th" or "As"; at runtime, the two-character string sent on the wire. */
@genType.import(("./types", "Card"))
type t

external toString: t => string = "%identity"
external unsafeFromString: string => t = "%identity"

let ranks = "23456789TJQKA"
let suits = "cdhs"

let fromString = (value: string): option<t> =>
  String.length(value) == 2 &&
  String.includes(ranks, String.charAt(value, 0)) &&
  String.includes(suits, String.charAt(value, 1))
    ? Some(unsafeFromString(value))
    : None

/** 2 through 14, where 14 is an ace. */
let rank = card => String.indexOf(ranks, String.charAt(toString(card), 0)) + 2

let suit = card => String.charAt(toString(card), 1)

@genType
let isValid = value => fromString(value)->Option.isSome

@genType
let format = (card: t): string => {
  let rank = switch String.charAt(toString(card), 0) {
  | "T" => "10"
  | rank => rank
  }
  let suit = switch suit(card) {
  | "c" => "♣"
  | "d" => "♦"
  | "h" => "♥"
  | _ => "♠"
  }
  rank ++ suit
}

/** Whether every card is valid and none repeats. */
let areUniqueValid = (cards: array<t>) =>
  cards->Array.every(card => isValid(toString(card))) &&
    Set.fromArray(cards)->Set.size == Array.length(cards)

@scope("crypto") @val
external getRandomValues: Uint32Array.t => Uint32Array.t = "getRandomValues"

@genType
let createShuffledDeck = (): array<t> => {
  let deck =
    String.split(suits, "")->Array.flatMap(suit =>
      String.split(ranks, "")->Array.map(rank => unsafeFromString(rank ++ suit))
    )
  let random = getRandomValues(Uint32Array.fromLength(Array.length(deck)))
  for index in Array.length(deck) - 1 downto 1 {
    let swapIndex = mod(random->TypedArray.get(index)->Option.getOr(0), index + 1)
    let card = deck->Array.getUnsafe(index)
    deck->Array.setUnsafe(index, deck->Array.getUnsafe(swapIndex))
    deck->Array.setUnsafe(swapIndex, card)
  }
  deck
}
