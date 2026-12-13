---
name: roblox-economy
description: Use for a Roblox game's coins, gems and prices - where money comes from and goes, upgrade costs, rebirths, caps, a 30 and 90 day balance check by player type, and fair Robux offers.
---

# Roblox game economy

A tycoon or simulator lives or dies by its numbers. Too generous and players
max out in a day and leave; too stingy and they quit in the first ten minutes;
an unchecked loop and one grinder breaks the leaderboard. Plan the numbers
before you code them, and keep them in one place.

## 1. Each currency earns its place

Use as few currencies as the game needs (often one earned, one premium). For
each, write:

```
Currency:      Coins
Why it exists: the choice it creates ("save for the big dropper or upgrade now")
Kind:          earned / premium (bought with Robux) / event
Comes from:    every source, with a rate (per minute, per kill, per stage)
Goes to:       every sink, with a cost and how often
Cap:           most a player can hold, and why
Converts to:   what it can be exchanged for, at what rate
Cheat risk:    duplication, auto-clickers, trading - and the guard
```

Rule: every currency that comes in must have somewhere to go. A source with no
sink is inflation.

## 2. Sources and sinks

- Sources: gameplay (droppers, kills, stages), timed rewards, quests, codes,
  Robux purchases.
- Sinks: upgrades, new areas, rebirth resets, cosmetics, consumables, fees on
  trades.
- Growth curves: costs rising about 1.15 to 1.5 times per level are common;
  pick one, write it down, and check it in the table below.
- Rebirth or prestige: resets coins for a lasting multiplier. It is the main
  late-game sink; make the first rebirth reachable in one or two sessions.

## 3. Check the balance before shipping

Make a table for at least four kinds of player over 30 and 90 days. Use
`docs-and-sheets` for a real spreadsheet when the user wants one.

```
Player     | Sessions/day | Earn/day | Spend/day | Net/day | Day 30   | Day 90
Casual     | 1 x 15 min   | 2,000    | 1,800     | +200    | 6,000    | 18,000
Regular    | 2 x 30 min   | 9,000    | 8,200     | +800    | 24,000   | 72,000
Grinder    | 6 x 60 min   | 60,000   | 30,000    | +30,000 | 900,000  | too much: needs a sink
Spender    | 2 x 30 min   | 9,000 + bought | 12,000 | varies | -     | how far ahead of Regular?
```

Flag any row that runs away, and fix it with a sink, a cap or a slower curve,
not by nerfing everyone. Decide up front which number you will watch after
launch and what value means "rebalance".

## 4. Put the numbers in one module

All prices, rates and curves in one ModuleScript, for example
`ReplicatedStorage/Economy`, so a balance pass is one file. The client may
read it to show prices; only the server decides what anything costs or
grants. Coins change only on the server, through the save module
(`roblox-data-save`), with remotes guarded as in `roblox-security`.

## 5. Watch it after launch

Log every coin in and out with `AnalyticsService:LogEconomyEvent` (details in
`roblox-game-design`): sources as `Source`, sinks as `Sink`. Watch the average
and the top balances by how long players have played; a top balance far above
the rest means a loop to close.

## Fair with Robux

Most players are children. Keep it fair:
- Everything that matters for progress can be earned without paying; Robux
  can make it faster or prettier.
- Show the Robux price and exactly what is received.
- Random paid rewards (crates, spins, eggs) follow the odds rules in
  `roblox-monetization`, and a pity counter is kind for worst-case luck.
- No fake timers, no "only 2 left" that is not true, no confusing exchange
  rates meant to hide a price.
