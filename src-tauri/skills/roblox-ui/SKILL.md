---
name: roblox-ui
description: Use for Roblox menus, HUDs, shops and any ScreenGui - phone-first layout, safe areas, scaling, and mouse, touch and gamepad input with Activated. Includes how to build a menu that works on a phone.
---

# Roblox UI: phone first

Most Roblox players are on phones. Design for a phone in landscape first, then check portrait, tablet and desktop. Rules are ours unless a source is named.

## Layout rules

- Size and place with Scale (`UDim2.fromScale`). Use Offset only for padding and borders.
- One `UIScale` per ScreenGui, driven by the viewport height (snippet below), so a layout built at 1080 high holds on a small phone.
- Safe areas: `ScreenGui.ScreenInsets` defaults to `CoreUISafeInsets`, which keeps clear of device cutouts and Roblox's own top bar. Keep it for anything the player touches. `DeviceSafeInsets` avoids cutouts but not the top bar. `None` is only for non-interactive backgrounds. `IgnoreGuiInset` (false by default) forces `CoreUISafeInsets`. `GuiService.TopbarInset` is a read-only Rect for where the top bar sits.
- Touch targets: at least 44 pixels each way after scaling (our rule of thumb; Roblox's docs give no minimum), with gaps so a thumb does not hit two buttons. Put primary actions in the bottom corners and along the sides, not at the top centre.
- Do not cover the thumbstick (bottom left) or the jump button (bottom right) with permanent UI, or the middle of the screen.
- Text: `TextScaled` with a `UITextSizeConstraint` (`MinTextSize` 14), or a fixed `TextSize` inside a scaling layout. No text under 14 pixels on a phone. Long text: `TextWrapped = true`.
- Layout objects: `UIListLayout` or `UIGridLayout` with `UIPadding`; `AutomaticSize` (`None`, `X`, `Y`, `XY`; text grows on Y only with `TextWrapped`); `UIAspectRatioConstraint` to keep squares square (`AspectRatio` is width over height; `AspectType` is `FitWithinMaxSize` or `ScaleWithParentSize`; when a layout and this constraint both apply, the constraint wins); `UISizeConstraint` for a panel's min and max size.
- Input: connect buttons with `Activated`. It fires on a mouse click, a touch release and the gamepad's A or cross in UI navigation, on the client only. `MouseButton1Click` is mouse-only.
- `ResetOnSpawn = false` on menus and HUDs, or they vanish at every respawn.

## Scale with the screen

```lua
-- LocalScript in StarterGui > the ScreenGui
local screenGui = script.Parent
local scale = Instance.new("UIScale")
scale.Parent = screenGui

local camera = workspace.CurrentCamera
local function fit()
	scale.Scale = math.clamp(camera.ViewportSize.Y / 1080, 0.5, 1.5)
end
fit()
camera:GetPropertyChangedSignal("ViewportSize"):Connect(fit)
```

## A menu that works on a phone

1. A ScreenGui `Menu` in `StarterGui`, `ResetOnSpawn = false`, default `ScreenInsets`.
2. A round `TextButton` "Menu", about 56 x 56 pixels, `AnchorPoint = Vector2.new(0, 0.5)`, at the left edge (`UDim2.new(0, 12, 0.5, 0)`), clear of the top bar.
3. A hidden Frame panel (`Visible = false`): `AnchorPoint = Vector2.new(0.5, 0.5)`, `Position = UDim2.fromScale(0.5, 0.5)`, `Size = UDim2.fromScale(0.6, 0.8)`, a `UISizeConstraint` (`MaxSize` 520 x 420), a `UICorner`, a `UIListLayout` with `Padding`. Each row is a TextButton at least 48 pixels high (`UDim2.new(1, 0, 0, 48)`).
4. The Menu button toggles `panel.Visible` on `Activated`. Add a Close button and a dark backdrop button that also close it. Tween the panel in with `TweenService` for polish.
5. Anything that matters (buy, equip, join) fires a RemoteEvent and the server decides (`roblox-security`). The UI only shows state: read values from `ReplicatedStorage` values or attributes.
6. Check in Studio's device emulator (Test tab): a small phone and a tablet, portrait and landscape. Nothing under the top bar, every button reachable with a thumb, no clipped label, and the menu closes.

```lua
-- LocalScript in the ScreenGui
local gui = script.Parent
local button = gui:WaitForChild("MenuButton")
local panel = gui:WaitForChild("Panel")
local close = panel:WaitForChild("Close")

button.Activated:Connect(function()
	panel.Visible = not panel.Visible
end)
close.Activated:Connect(function()
	panel.Visible = false
end)
```

## Newer input system

`ContextActionService:BindAction` can create touch buttons (up to 7, in a ScreenGui named `ContextActionGui`), but the docs mark it "not recommended for new work and planned for deprecation" and point to the Input Action System: an `InputContext` (`Enabled`, `Priority`, `Sink`) holds `InputAction` objects (`Type`, `Enabled`, events `Pressed`, `Released`, `StateChanged`), and each action has `InputBinding` objects (`KeyCode`, `Type`, thresholds). For a plain HUD button, a GUI button with `Activated` is enough.

## Check yourself

Screenshot the UI at phone size and at desktop size. Say what you saw. If you could not run Studio, say the layout is unchecked on a real screen.
