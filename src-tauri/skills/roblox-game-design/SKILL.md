---
name: roblox-game-design
description: Use for how a Roblox game should play - the first minute, core loop, tycoon and obby pacing, badges, chat commands and messages, analytics funnels and economy events, and filtering player text.
---

# Roblox game design

A game that works but confuses players in the first minute loses them. Funnel analytics from Roblox's own guide say onboarding is likely where most users are lost. Design the first minute on purpose.

## The first minute (from Roblox's onboarding guide, plus ours)

1. Show, do not tell: in-world signs, arrows, highlights and particles show the core mechanic better than a wall of text.
2. Teach just in time: trigger a hint when the situation arises, not in a long upfront tutorial.
3. Hint the stuck: if a player has not progressed after a delay, show one hint, once, only to them. Tune the delay from playtests (Roblox suggests Experiments for A/B tests and Configs to change a value without restarting servers).
4. Keep the first session small: save non-essential systems for later sessions.
5. Give feedback for every action: a sound, a particle, a number going up. The player must know it worked.
6. One goal at a time on screen.

### Example: the first minute of a tycoon

- 0-10 s: the player spawns at their own plot. A big arrow and a sign point to the first dropper or button. One sentence of text.
- 10-25 s: the first dropper is already running and a collector is taking its output, so money rises without any work.
- 25-40 s: the first purchase is affordable at about 20 seconds of income. Its button glows (a `Highlight`), and buying it shows a sound, a particle burst and a visible change.
- 40-60 s: a second purchase is already in sight and slightly more expensive, with the next goal shown as one line ("Buy the conveyor"). Save progress from the first purchase on.
- Pace: every minute or two something new unlocks, and costs grow smoothly, not in jumps.

## Core loop

Name it in one line: action, reward, upgrade, new action ("collect, earn, upgrade, collect faster"). Every system either feeds the loop or goes. Test the loop alone before building anything around it. For an obby the loop is: try, fail, learn, reach the next checkpoint; keep respawns fast.

## Badges

`BadgeService:AwardBadgeAsync(userId, badgeId)` is the call (the old `AwardBadge` is deprecated). It runs on the server only. The player must be in the experience, must not own the badge yet, and the badge must belong to this experience and be enabled; it returns a boolean and yields. `UserHasBadgeAsync(userId, badgeId)` yields too. `GetBadgeInfoAsync(badgeId)` returns `Name`, `Description`, `IconImageId`, `IsEnabled`, `AwardCount`, `PastDayAwardCount` and `Rarity`. Calls are limited to `50 + 35 x users` per minute. Badge ids come from the Creator Hub; never invent one.

```lua
local BadgeService = game:GetService("BadgeService")
local FIRST_WIN_BADGE_ID = 0 -- paste the real id from the Creator Hub

local function award(player: Player, badgeId: number)
	local ok, owns = pcall(BadgeService.UserHasBadgeAsync, BadgeService, player.UserId, badgeId)
	if ok and not owns then
		pcall(BadgeService.AwardBadgeAsync, BadgeService, player.UserId, badgeId)
	end
end
```

## Chat

`TextChatService` creates channels when `CreateDefaultTextChannels` is true: `RBXGeneral` (player messages), `RBXSystem` (system messages), `RBXTeam<BrickColor>` for teams and `RBXWhisper:<id>_<id>` for whispers, in a `TextChannels` folder. `TextChannel:DisplaySystemMessage(message, metadata)` and `TextChannel:SendAsync(message, metadata)` run on the client only (a LocalScript); a system message shows only to that user and is not filtered or localized. To message a player from the server, fire a RemoteEvent and call `DisplaySystemMessage` in a LocalScript. Custom commands: add a `TextChatCommand` under `TextChatService` (`PrimaryAlias` such as `/hello`, optional `SecondaryAlias`, `Enabled`), and connect `Triggered(originTextSource, unfilteredText)` in a server Script; a matching message is not sent to others. New experiences use `Enum.ChatVersion.TextChatService`; `LegacyChatService` is the old system, and the property is set in Studio.

## Analytics (server only; events appear in the Creator Hub, charts can take up to 24 hours)

- Onboarding funnel: `AnalyticsService:LogOnboardingFunnelStepEvent(player, step, stepName)`, steps 1-100. Log step 1 on `PlayerAdded`, then a step at each first-minute milestone (moved, bought, finished). This shows where players quit.
- Other funnels: `LogFunnelStepEvent(player, funnelName, funnelSessionId, step, stepName)`; up to 10 funnels per experience; a repeated step is ignored.
- Economy: `LogEconomyEvent(player, flowType, currencyType, amount, endingBalance, transactionType, itemSku)`. `flowType` is `Enum.AnalyticsEconomyFlowType.Source` (currency added) or `.Sink` (removed); `amount` is positive either way; `transactionType` is a string such as `Enum.AnalyticsEconomyTransactionType.Gameplay.Name` (the enum has `IAP`, `Shop`, `Gameplay`, `ContextualPurchase`, `TimedReward`, `Onboarding`). Limits: 5 currency types, 20 transaction types, 100 SKUs.
- Progress: `LogProgressionEvent(player, progressionPathName, status, level, levelName)` with `Enum.AnalyticsProgressionType` (`Custom`, `Start`, `Fail`, `Complete`), plus `LogProgressionStartEvent`, `LogProgressionCompleteEvent` and `LogProgressionFailEvent`.
- Custom: `LogCustomEvent(player, eventName, value, customFields)`, up to 100 custom events per experience.
- Do not use the deprecated `FireEvent`, `FireCustomEvent` and their relatives.

## Filtering player text

Roblox filters ordinary chat itself, but you must filter any text a player typed that you show to others: a pet name, a sign, a custom title, a TextBox message. The docs say games that do not filter are removed. On the server, once per submission (not per keystroke): `TextService:FilterStringAsync(text, fromUserId, textContext)` inside `pcall`. Never retry (the service retries itself), and if it fails, show the text to nobody. The result is a `TextFilterResult`: use `GetNonChatStringForBroadcastAsync()` for text everyone sees, `GetNonChatStringForUserAsync(toUserId)` for text one user sees; `GetChatForUserAsync` is deprecated and returns an empty string. `fromUserId` must be a player in this server. Store the filtered result, not the raw text.

## Playtest the design

Watch a real person play the first minute without helping. Note where they stop. Fix the biggest stop, then watch again. You cannot judge fun from code: say what you could check (it runs, the steps work) and ask for a human playtest.
