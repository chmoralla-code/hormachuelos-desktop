---
name: expo-mobile-app
description: Build a React Native mobile app with Expo - project setup, screens and navigation, styling, device features - that the user tries on their own phone with Expo Go. For delivering an installable APK/AAB use mobile-app.
---

# Mobile app with Expo

## Starting a new app
1. Create it with `npx create-expo-app@latest <name> --template blank --yes`
   (or `--template tabs` when the app needs tab navigation). Run it in the
   background only if it takes long; it installs dependencies itself.
2. Work inside the new folder. Keep `App.js` (or `app/` with Expo Router)
   as the entry point the template made.

## Seeing it on a phone
Never run `npx expo start` yourself - its QR code cannot be shown from here.
Tell the user to click **Run on phone** in the top bar and scan the code with
Expo Go (Android) or the Camera app (iPhone). Every file you save reloads on
their phone by itself.

## Building screens
- Use core components: `View`, `Text`, `Pressable`, `ScrollView`,
  `FlatList` for lists, `Image`, `TextInput`, `SafeAreaView`.
- Style with `StyleSheet.create`; use flexbox; test at small phone sizes.
- Navigation: Expo Router (file-based) for multi-screen apps; keep it simple
  for one or two screens.
- Device features: install with `npx expo install <package>` (never plain
  `npm install`) so versions match the Expo SDK - e.g. `expo-image-picker`,
  `expo-location`, `expo-camera`, `expo-notifications`,
  `@react-native-async-storage/async-storage`.
- Ask for permissions right before the feature is used, and handle "denied".

## Rules
- Match the Expo SDK already in `package.json`; do not upgrade it unasked.
- Keep secrets out of the app bundle - anything in the app can be read.
- Use `expo-constants`/`app.json` `extra` for public config only.
- After adding a package, tell the user to reload in Expo Go if the app does
  not pick it up.

## Publishing (only when asked)
Explain EAS Build (`npx eas build -p android`) needs a free Expo account and
produces an APK/AAB; iPhone builds need an Apple Developer account.
