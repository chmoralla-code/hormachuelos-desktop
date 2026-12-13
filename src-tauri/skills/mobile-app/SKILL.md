---
name: mobile-app
description: Build a mobile app and deliver an installable Android APK - Expo/React Native or wrap an existing web app with Capacitor. Use for "mobile app", "Android app", "APK", phone apps with tabs, lists, camera, offline use.
---

# Mobile app → APK

To turn the finished app into a real APK - Java/SDK setup, build errors,
signing, installing it on an emulator or phone and proving it opens - follow
the `android-apk` skill: its commands were run end to end on Windows.

Two routes to an APK; pick by what exists:

- **Wrap a web app → Capacitor** when the user already has (or wants) a
  web build. Fastest path: the web-design/app-ui skills produce the UI,
  Capacitor packages it as a native shell.
- **Native app → Expo (React Native)** when it needs device APIs
  (camera, GPS, notifications, offline storage) or a real app feel.

## Capacitor path (web → APK)

```bash
npm i @capacitor/core @capacitor/cli && npx cap init <AppName> com.user.appname
npm run build && npx cap add android && npx cap sync
npx cap open android   # or build from CLI:
cd android && gradlew.bat assembleDebug   # → android/app/build/outputs/apk/debug/app-debug.apk
```
- `capacitor.config.ts`: `webDir` = the built output (`dist`/`out`), appId is
  reverse-domain (`com.user.appname`), `appName` is what shows on the phone.
- Debug APK installs directly. Release needs a signed AAB (`bundleRelease`)
  + keystore: `keytool -genkey -v -keystore app.keystore -alias app -keyalg
  RSA -keysize 2048 -validity 10000`, then wire it in `android/app/build.gradle`.
- Needs Android SDK + JDK 21 (Capacitor 7/8). If the machine lacks them, deliver the synced
  `android/` project + exact build commands instead of claiming a built APK.

## Expo path (native → APK)

```bash
npx create-expo-app appname && cd appname
eas build --platform android --profile preview   # → downloadable .apk
```
- For live preview while building, the `expo-mobile-app` skill's flow applies:
  the user clicks **Run on phone** in the top bar and scans with Expo Go -
  never run `npx expo start` headless for the QR (it can't be shown).
- `eas.json` preview profile: `{ "preview": { "android": { "buildType": "apk" } } }`
  - production builds give `.aab` for Play Store, preview gives `.apk` for
    sideload. EAS builds in the cloud - no local Android SDK needed, but the
    user needs a free Expo account (`npx eas login`); never create one for
    them silently.
- Local build alternative: `npx expo prebuild` then `cd android && gradlew
  assembleDebug` (needs Android SDK).
- Navigation: `expo-router` file-based (`app/(tabs)/index.tsx`) or React
  Navigation; never roll manual screen switching.

## Mobile patterns that make it feel native

- **Tabs for 3-5 top destinations** (Home/Search/Orders/Profile), stack
  navigation for detail screens, bottom sheet for pickers/filters.
- **Touch targets ≥ 44px**, inputs `font-size ≥ 16px` (stops iOS/Android
  zoom-on-focus), visible focus/active states.
- **Safe areas**: pad notches/home indicator (`SafeAreaView` or
  `env(safe-area-inset-*)` for Capacitor); content must not hide under the
  status bar or gesture bar.
- **Back behavior**: Android hardware back must go up one screen, then
  confirm-exit at root - not quit instantly.
- **States everywhere**: skeleton loading (not spinners), empty state with
  one action, offline banner, error with retry. Lists use `FlatList`/
  virtualization, never `.map` over hundreds of rows.
- **Real-feel details**: `expo-haptics` light impact on primary actions,
  pull-to-refresh on feeds, keyboard pushing content up
  (`KeyboardAvoidingView`), splash + icon that aren't the default white box.

## App icon & splash (required for a real APK)

- Icon: 1024px square, brand color bg + simple mark, no text under 40px.
  `expo prebuild` regenerates all sizes from `assets/icon.png`/`adaptive-icon`.
- Splash: same brand color + centered logo, `resizeMode:"contain"`.
- `app.json`: real `name`, `slug`, `android.package` matching the keystore.

## Ship checklist before calling it done

- The APK exists at a real path the user can copy to a phone - "build
  commands provided" is not an APK. If the environment can't build (no SDK,
  no Expo login), say exactly what's missing and give the one command that
  unblocks it.
- App doesn't crash on first open; first screen renders real seeded content.
- Every interactive element does something visible - dead buttons are the
  top "fake app" tell.
- Status bar styled to match (`expo-status-bar` or
  `StatusBar.setBackgroundColor`), not clashing default.
