---
name: roblox-publish
description: Use when a Roblox game is ready to publish or update - Studio publish steps, experience settings, the Maturity & Compliance Questionnaire, testing with others, and publishing a place file with Open Cloud.
---

# Publishing a Roblox experience

Studio publishes the game; HORMACHUELOS does not. Walk the developer through the steps and do the checks you can.

## Before the first publish

- It runs in Studio with no errors in the Output, in a play test with 2 players if it is multiplayer (Test tab, Clients and Servers).
- Saving works: leave and rejoin and the progress is there (`roblox-data-save`).
- Purchases, if any, go through `ProcessReceipt` (`roblox-monetization`).
- It is usable on a phone (`roblox-ui`) and does not lag (`roblox-performance`).
- No API key, cookie or secret sits in any script or file.
- Assets: every sound and image is owned by the developer, from the Creator Store, or generated for them; audio you upload is private to you until you grant permission, so a sound from someone else's account may stay silent.

## Publish

1. In Studio: File > Publish to Roblox. The first time, it asks for a name, a description and where to save the experience (the developer's account or a group).
2. Open File > Experience Settings and fill in: name, description, icon and thumbnails, genre, the devices it supports (phone, tablet, computer, console, VR), the maximum players, and who can play (public or private). Turn on Studio access to API services only for testing DataStores in Studio.
3. Complete the Maturity & Compliance Questionnaire. Roblox requires it for every public experience, and an experience without a maturity label is restricted for all players. Answer for the most mature content the game can show: violence, blood, fear, crude humor, gambling, strong language, romantic themes, alcohol, social hangouts, free-form creation, sensitive issues, paid random items, paid trading, media and AI interaction. The labels run from Minimal or Mild, through Moderate, to Content May Vary and Restricted. Update the answers when the content changes. Source: create.roblox.com/docs/production/promotion/content-maturity.
4. Set up monetization in the Creator Hub if the game sells anything, including the odds screen for paid random items.
5. Test in the published game with a friend or a second account before you tell anyone it is live.
6. Publish again after each change (File > Publish to Roblox). Roblox keeps older versions in the place's version history, so a bad update can be rolled back.

Do not promise the developer a result (visits, Robux, approval). A moderation decision is Roblox's.

## Publish a place file with Open Cloud (for automation)

From a build (`rojo build -o build.rbxl`) a script can publish the place with the Assets API. Read the guide for the current form before you call it: create.roblox.com/docs/cloud/guides/usage-place-publishing. As documented on 11 Nov 2026:

- `PATCH https://apis.roblox.com/assets/v1/assets/{placeId}` (the place id is also its asset id). The endpoint is marked Beta in the reference.
- Header `x-api-key: <key>`; body `multipart/form-data` with a `request` field `{"assetId": <placeId>, "assetType": "Place", "published": true}` and a `fileContent` field holding the file (`application/octet-stream` for `.rbxl`, `application/xml` for `.rbxlx`). Without `published: true` the upload is saved as a new, unpublished version.
- The answer is `{ "path": "operations/<operationId>" }`. Poll `GET https://apis.roblox.com/assets/v1/operations/<operationId>` with the same header until `done` is true; success carries `revisionId` and `isPublished`, failure carries `error`.
- Some instance types are not updated by this API: `EditableImage`, `EditableMesh`, `PartOperation`, `SurfaceAppearance`, `BaseWrap`. Check the guide before relying on it for a place that uses them.

```bash
curl -X PATCH "https://apis.roblox.com/assets/v1/assets/$PLACE_ID" \
  -H "x-api-key: $ROBLOX_API_KEY" \
  -F "request={\"assetId\": $PLACE_ID, \"assetType\": \"Place\", \"published\": true};type=application/json" \
  -F "fileContent=@build.rbxl;type=application/octet-stream"
```

The API key: create it in the Creator Dashboard (API Keys), add the assets permission with Read and Write operations for this experience only, restrict it by IP address, and keep it in an environment variable or the CI's secret store. Never paste it into a file, a message or the repository. If the developer shares one in chat, tell them to revoke it and make a new one.

Do not use `rojo upload`: it needs a `.ROBLOSECURITY` cookie, which is a full account login. Never ask for, store or use that cookie.

The Luau Execution Open Cloud API was not found in the docs on 11 Nov 2026; do not build on it until you have read its guide.
