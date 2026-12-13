---
name: android-apk
description: Turn an app into a real Android APK on Windows and prove it runs - Capacitor build, Java/SDK setup, the usual build errors, signed release APK, icons, installing on an emulator or phone and checking it opens.
---

# Android APK - built, signed, installed, proven

An APK is done when it is a file the user can copy to a phone, and you have
seen it open without crashing. "Here are the build commands" is not an APK.
Every command below was run end to end on Windows (Capacitor 8.5, JDK 21,
Android SDK 36, Android 14 emulator).

For the app itself (screens, native feel, Expo route) see `mobile-app`.

## 0. Check the machine first

```
java -version                 # Capacitor 7 and 8 need Java 21 (Capacitor 6: 17)
echo %JAVA_HOME%              # Gradle uses THIS one, not the java on PATH
echo %ANDROID_HOME%           # the Android SDK folder
adb version
```

- **Wrong Java is the #1 failure** ("invalid source release: 21"). Android
  Studio and SDK installs often set `JAVA_HOME` to their bundled Java 17. Find
  a JDK 21 (`dir "C:\Program Files\Eclipse Adoptium"`, `"C:\Program Files\Java"`)
  and set it **for this build only** - do not change the user's system setting:
  PowerShell `$env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-21..."`.
  No JDK 21: `winget install EclipseAdoptium.Temurin.21.JDK` (ask first).
- **No Android SDK**: the user installs Android Studio (it brings the SDK), or
  the command-line tools; then
  `sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0"` and
  `sdkmanager --licenses`. Say plainly this is a one-time, multi-GB install.
- If the machine cannot build and the user cannot install, deliver the synced
  project and say exactly what is missing - never claim a built APK.

## 1. Wrap the web app (Capacitor)

The web app must build to static files first (`npm run build` -> `dist`/`out`;
a plain `index.html` folder also works).

```
npm i @capacitor/core @capacitor/cli @capacitor/android
npx cap init "App Name" com.yourname.appname --web-dir dist
npx cap add android
npx cap sync android          # after EVERY web rebuild
```

- `appId` (`com.yourname.appname`) is permanent once installed on phones:
  lowercase, reverse-domain, never `com.example`.
- `webDir` must point at the folder holding the built `index.html`.

## 2. Build the debug APK

```
cd android
gradlew.bat assembleDebug --console=plain
```
-> `android\app\build\outputs\apk\debug\app-debug.apk`. The first run downloads
Gradle and libraries (1-5 min); later builds take about a minute.

## 3. When the build fails - read "What went wrong"

| Message | Fix |
| --- | --- |
| `invalid source release: 21` | `JAVA_HOME` is Java 17 - point it at JDK 21 (step 0) and run `gradlew.bat --stop` first |
| `SDK location not found` | set `ANDROID_HOME`, or create `android\local.properties` with `sdk.dir=C\:\\Android-SDK` (escaped) |
| `licences ... not accepted` | `sdkmanager --licenses` |
| `Could not resolve` / timeouts | network: retry; behind a proxy set it in `gradle.properties` |
| White screen in the app | `webDir` wrong or not synced; asset paths must be relative (`./assets`), not `/assets`; check `adb logcat` for `chromium` errors |
| Requests to `http://` fail | Android blocks plain http - use https APIs |

## 4. Install and prove it runs

Emulator: `emulator -list-avds`, then start one without a window and wait:
```
emulator -avd <name> -no-window -no-audio -no-boot-anim
adb wait-for-device
adb shell getprop sys.boot_completed        # repeat until it prints 1
```
Physical phone: Developer options -> USB debugging on, plug in,
`adb devices` lists it.

```
adb install -r app-debug.apk
adb logcat -c
adb shell monkey -p com.yourname.appname -c android.intent.category.LAUNCHER 1
adb shell pidof com.yourname.appname        # a number = it is running
adb logcat -d -b crash                      # must be empty
adb exec-out screencap -p > shot.png        # then LOOK at shot.png
adb shell input tap 200 500                 # press a button (screen pixels)
```
Look at the screenshot: the real first screen, not white, text readable,
status bar readable (white clock on a light bar is a common miss - give the
page a top bar color or pad `env(safe-area-inset-top)`). Tap the main button
and screenshot again: something must visibly change.

`INSTALL_FAILED_UPDATE_INCOMPATIBLE` = the phone has the app signed with
another key (debug vs release): `adb uninstall com.yourname.appname` first.

## 5. Signed release APK (to send to customers)

A debug APK is for testing. For people to install, sign a release build.
```
gradlew.bat assembleRelease --console=plain
keytool -genkeypair -v -keystore app.keystore -alias app -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=App Name, O=Owner, C=PH"
zipalign -f -p 4 android\app\build\outputs\apk\release\app-release-unsigned.apk aligned.apk
apksigner sign --ks app.keystore --ks-key-alias app --out AppName-v1.0.apk aligned.apk
apksigner verify --print-certs AppName-v1.0.apk
```
- `zipalign` and `apksigner` are in `%ANDROID_HOME%\build-tools\<version>\`.
- keytool asks for a password - the user chooses it; never invent one and
  never write it into a file or the chat.
- **The keystore is the app's identity.** Lose it and no update can ever be
  installed over the old app. Keep it out of git (add `*.keystore` to
  `.gitignore`) and tell the user to back it up with its password.
- Next version: raise `versionCode` (+1) and `versionName` in
  `android\app\build.gradle`, sign with the same keystore.
- Play Store wants an AAB: `gradlew.bat bundleRelease`, signed with the same key.

## 6. Icon and splash

Put `assets/icon-only.png` (1024x1024), `assets/icon-foreground.png` and
`assets/icon-background.png` (1024x1024, adaptive icon), `assets/splash.png`
(2732x2732) in the project, then:
```
npx @capacitor/assets generate --android
```
(writes every size into `android\app\src\main\res`), then sync and rebuild.
Never ship the default Capacitor icon.

## 7. Deliver

Copy the final APK to the project (`release\AppName-v1.0.apk`), give the user
the path, and how to install it: send the file to the phone, open it, allow
"Install unknown apps" for that app when asked. Say what you checked (opened
on Android X, no crash, main button works) and what you could not.

## Expo apps

Expo apps take the same path after `npx expo prebuild` (it creates
`android\`). Cloud builds with `eas build -p android --profile preview` need
the user's own Expo account (`npx eas login`) - never create one for them.
