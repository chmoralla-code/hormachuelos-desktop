---
name: roblox-monetization
description: Use for Roblox game passes, developer products, subscriptions and Robux shops - safe purchase handling with ProcessReceipt, ownership checks, and the paid random item (odds) rules.
---

# Roblox monetization

Money code must be boring and correct. Grant only on the server, only after the grant is safely saved, and never twice.

## Pick the right product

- Game pass: bought once, owned forever (a VIP area, a double-coins perk). Check with `MarketplaceService:UserOwnsGamePassAsync(userId, gamePassId)`; ask with `PromptGamePassPurchase(player, gamePassId)`.
- Developer product: bought many times (a coin pack, a revive). Ask with `PromptProductPurchase(player, productId)`; grant in `ProcessReceipt`.
- Subscription: `PromptSubscriptionPurchase(player, subscriptionId)`.
- Premium and Roblox subscription prompts: `PromptPremiumPurchase` is deprecated; its replacement is `PromptRobloxSubscriptionPurchase(player)`.

Product ids come from the Creator Hub. Never invent one: leave a named constant at `0` with a comment for the developer to fill in.

## Game passes

`UserOwnsGamePassAsync` works on client and server and is cached. A purchase made outside the game can take a few minutes to show. Right after the player joins following a purchase it returns true. Check on the server when the pass unlocks anything that matters, and cache the answer per player for the session. The `gamePassId` is the pass's id on its Creator Hub page; only passes belonging to this game can be prompted.

## Developer products: ProcessReceipt

Set `MarketplaceService.ProcessReceipt` once, in one server Script, and handle every product there. Return `Enum.ProductPurchaseDecision.PurchaseGranted` only after the grant is saved, and `NotProcessedYet` when it is not (Roblox will call it again when the player starts another purchase or rejoins). The receipt carries `PurchaseId`, `PlayerId`, `ProductId`, `PlaceIdWherePurchased`, `CurrencySpent`, `CurrencyType` and `ProductPurchaseChannel`. A receipt you acknowledged cannot be fetched again, so record `PurchaseId` in the player's saved data and return `PurchaseGranted` at once if you have seen it (the call can arrive twice).

```lua
local MarketplaceService = game:GetService("MarketplaceService")
local Players = game:GetService("Players")

local COINS_PACK_PRODUCT_ID = 0 -- paste the real id from the Creator Hub

local grants = {
	[COINS_PACK_PRODUCT_ID] = function(player: Player): boolean
		-- add the coins through the save module, then return true only once it is recorded
		return true
	end,
}

MarketplaceService.ProcessReceipt = function(receipt)
	local player = Players:GetPlayerByUserId(receipt.PlayerId)
	if not player then
		return Enum.ProductPurchaseDecision.NotProcessedYet
	end
	-- if receipt.PurchaseId is already in the player's saved receipts: return PurchaseGranted
	local grant = grants[receipt.ProductId]
	if not grant then
		warn("no grant for product", receipt.ProductId)
		return Enum.ProductPurchaseDecision.NotProcessedYet
	end
	local ok, done = pcall(grant, player)
	if ok and done then
		return Enum.ProductPurchaseDecision.PurchaseGranted
	end
	return Enum.ProductPurchaseDecision.NotProcessedYet
end
```

ProcessReceipt runs only while the buyer is in the server. Never grant on a client signal or on `PromptProductPurchaseFinished` alone: a prompt closing does not prove a purchase.

## Paid random items (loot boxes, gacha, spin wheels)

Roblox requires, for anything random bought with Robux or with currency bought with Robux (including keys and spin tickets): show every possible outcome with its numeric odds as percentages that add up to 100% (rounding is allowed with a note); a long list can sit behind a clearly labelled "Info" or "Details" button, not a bare icon; equal odds may be stated once; one-time outcomes must update the remaining odds; a luck boost must show its effect. Random rewards for free actions need no odds. Check per player with `PolicyService:GetPolicyInfoForPlayerAsync()`: `ArePaidRandomItemsRestricted` and `IsPaidItemTradingAllowed`. For a restricted player give a free path or a direct purchase, and block trading where trading is not allowed. Source: create.roblox.com/docs/production/monetization/paid-random-items.

## Do not

- Take a price or an amount from the client.
- Sell an advantage with a hidden or misleading cost; show the Robux price clearly and what the player gets.
- Pressure players with fake timers or guilt for a purchase. Most players are children.
- Promise earnings. Say only what the Creator Hub reports.
