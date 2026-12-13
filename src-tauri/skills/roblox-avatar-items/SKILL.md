---
name: roblox-avatar-items
description: Use for Roblox avatar items - hats and accessories, layered clothing, classic shirts and pants, Marketplace (UGC) upload rules and fees, and outfits applied in a game with HumanoidDescription.
---

# Roblox avatar items

Two kinds of work: making an item to sell on the Marketplace, and dressing
players inside a game. Roblox's specs change; when a number below matters for
an upload, check the linked page first and say you checked it.

## Rigid accessories (hats, hair, back items)

Source: create.roblox.com/docs/art/accessories/specifications

- One mesh, watertight, at most 4,000 triangles.
- Texture at most 2048x2048 for the Marketplace.
- Each type has a size box in studs, centred on its attachment (a hat on the
  Normal body is about 1.87 x 2.5 x 1.87). Look up the type's row before
  modelling.
- Attachment names: `HatAttachment`, `HairAttachment`, `BodyBackAttachment`,
  `BodyFrontAttachment`, `FaceFrontAttachment`, `FaceCenterAttachment`,
  `NeckAttachment`, `LeftShoulderAttachment`, `RightShoulderAttachment`,
  `LeftCollarAttachment`, `RightCollarAttachment`, `WaistFrontAttachment`,
  `WaistCenterAttachment`, `WaistBackAttachment`.

## Layered clothing (jackets, shirts, pants that fit any body)

Source: create.roblox.com/docs/avatar/layered-accessories/specifications

- At most 4,000 triangles, texture at most 2048x2048, tops and bottoms within
  8 x 8 x 8 studs.
- Rigged to the R15 skeleton, at most 4 bone influences per vertex.
- Two cages named `<Item>_InnerCage` and `<Item>_OuterCage`. Start from
  Roblox's cage templates (in its project files). Fit only the outer cage over
  your clothing; leave the inner cage as the template made it. Never delete
  cage vertices or UVs.
- Export as one .fbx or .gltf.
- Layered tops attach at `BodyFrontAttachment`, bottoms at
  `WaistCenterAttachment`.
- Test in Studio on several body shapes, in idle, walk, run, jump and sit, and
  look for clipping before upload.

## Classic clothing (2D shirts, pants, t-shirts)

Source: create.roblox.com/docs/art/classic-clothing

- T-shirt: a square image, such as 512x512.
- Shirts and pants: Roblox's template; its pieces are 128x128 (front, back),
  64x128 (sides), 128x64 (top, bottom), 64x64 (arm and leg ends).
- PNG or JPG. Upload from Creator Dashboard > Avatar Items > Classics.

## Selling on the Marketplace

Sources: create.roblox.com/docs/art/marketplace/publishing-to-marketplace,
create.roblox.com/docs/marketplace/marketplace-fees-and-commissions

- Uploading needs a government ID check (or a linked parent's). Publishing
  also needs 2-step verification and a paid Roblox membership on the owner
  account, and keeping items on sale needs it too.
- Every upload costs a fee in Robux (80 for a standard item), not refunded if
  moderation rejects it. Publishing also takes a refundable advance that
  depends on the type (high for hats and bodies). Prices must sit inside the
  type's allowed range. Quote current numbers from the fees page, never from
  memory.
- No brand logos, real-world trademarks, copied art or text that breaks the
  rules: moderation rejects them and the fee is lost.
- You prepare the files, the checklist and the listing text. The developer
  uploads and pays; never upload to their account or spend their Robux.

Before each upload, check: triangle count, texture size, one mesh, cage names
and untouched inner cage (layered), attachment name, tested on several bodies,
no logos or copied art, item name says what it is, a clear thumbnail.

## Outfits inside a game

Dress players from a server Script with `HumanoidDescription`:

```lua
local function applyOutfit(player: Player, accessoryIds: { number })
	local character = player.Character
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	if not humanoid then
		return
	end
	local description = humanoid:GetAppliedDescription()
	local accessories = description:GetAccessories(true)
	for index, assetId in accessoryIds do
		table.insert(accessories, {
			AssetId = assetId,
			AccessoryType = Enum.AccessoryType.Hat, -- the item's real type
			IsLayered = false,
			Order = index,
		})
	end
	description:SetAccessories(accessories, true)
	local ok, err = pcall(function()
		humanoid:ApplyDescriptionAsync(description)
	end)
	if not ok then
		warn("outfit not applied:", err)
	end
end
```

- `ApplyDescription` is deprecated; use `ApplyDescriptionAsync`. It yields, so
  wrap it in `pcall` and do not call it in a tight loop.
- Take only item ids the server chose (a shop list, the player's saved
  outfit), never an id a client sends; see `roblox-security`.
- Save outfits with `roblox-data-save`; sell outfit items with
  `roblox-monetization`.
- Never invent an asset id: leave a named constant at `0` with a comment for
  the developer to fill in.
