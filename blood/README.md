# DynastyReader on Blood

This folder is the app's backend and window written in [Blood](https://github.com/anomalyco/blood).
The interface is the same SolidJS code in `src/`, unchanged. The Rust build in `src-tauri/` still
works and shares no files with this one.

| Platform | State |
|---|---|
| Linux x64 | Built and run, against a local copy of the site's pages. Compared command by command with the Rust build. |
| Windows x64 | Written, **not yet run on a real Windows machine**. Under Wine, with a stand-in for WebView2, every kind of command answered as on Linux. The page itself has not been seen in WebView2. |
| Android arm64 | Written, **not yet built into an app or run on a device**. |

Blood itself is pre-alpha, and its Windows support is experimental. The version is pinned to
0.0.30 in `workspace.blood`.

## Build and run

You need Node.js 22.12 or newer and Blood 0.0.30 on every platform. Run these from the repository root
first. They build the interface and pack it into one C file, so the result is a single program:

```sh
npm ci
npm run build
node scripts/pack-web.mjs
```

Run them again after any change in `src/`.

A plain `blood build` on x64 makes a program that needs a CPU with AVX2. For a build that runs on any
x64 computer, set `BLOOD_CPU=generic` first, as the GitHub workflow does.

### Linux

Needs Clang 18 and the WebKitGTK 4.1 development package:

```sh
sudo apt install clang-18 lld-18 libwebkit2gtk-4.1-dev
cd blood
mkdir -p out
blood build app.main -o out/DynastyReader
./out/DynastyReader
```

`scripts/package-linux.sh` then makes `blood/out/DynastyReader-blood-<version>-linux-x86_64.tar.gz`.
It holds the program, its icon and `add-to-menu.sh`, which adds it to the applications menu
(`--remove` takes it out). The computer that runs it needs WebKitGTK 4.1, which the archive does not
include (`libwebkit2gtk-4.1-0` on Debian and Ubuntu), and at least the glibc of the one that built it.

### Windows

Needs the Visual Studio C++ build tools with a Windows SDK, and LLVM (`winget install LLVM.LLVM`).
In the x64 Native Tools prompt:

```bat
node scripts\fetch-webview2.mjs
cd blood
mkdir out
blood build app.main -o out\DynastyReader.exe
```

`fetch-webview2.mjs` downloads Microsoft's static WebView2 loader and checks its hash. To give the
program its icon and version details:

```bat
npm install --no-save resedit@3.1.1
node scripts\set-exe-info.mjs blood\out\DynastyReader.exe
```

### Android

Needs JDK 17, the Android SDK (platform 35) and its NDK. Set `ANDROID_HOME` and `ANDROID_NDK_HOME`, then:

```sh
cd blood
mkdir -p android/app/src/main/jniLibs/arm64-v8a
blood build app --emit cdylib --target android-arm64 -o android/app/src/main/jniLibs/arm64-v8a/libdynasty_reader.so
cd android
./gradlew assembleDebug
```

The APK is in `android/app/build/outputs/apk/debug/`. It has the same app id as the normal app but a
debug signature, so Android will not install it over that one. Removing the normal app first also
removes its library, so back that up. For a build that can update the normal app, run
`./gradlew assembleRelease` with the release key in the variables the Tauri build uses:
`TAURI_STORE_FILE`, `TAURI_STORE_PASSWORD`, `TAURI_KEY_ALIAS` and `TAURI_KEY_PASSWORD`.

### On GitHub

The **Blood Build** workflow (`.github/workflows/blood.yml`) does all of this. It runs only when you
start it: put the label `blood-build` on a pull request, or use the Actions tab once the file is on
`main`. It leaves the builds as artifacts of the run. It publishes nothing.

## Test

```sh
cd blood
blood check
blood test
```

The tests use a stand-in for the window and the network (`core/fake_host_tests.blood`), so they need
neither.

## Settings

| Variable | Effect |
|---|---|
| `DSREADER_DATA_DIR` | The data folder. Without it, `.data` beside the program. |
| `DR_DEVTOOLS=1` | Turns on the page's developer tools, and on Linux prints its console. |

The data folder, databases and page settings are the ones the Rust build uses, so either build can
open the other's library. On Linux, one folder was passed back and forth between the two with no loss.
Do not run both on one folder at once. Logs are in `logs/dynasty-reader.log`.

## How it fits together

- **`core/`** holds the commands the page calls. `dispatch.blood` reads each call and hands it on. It
  knows nothing about windows: everything it needs from the platform goes through the `Host` service in
  `host.blood`.
- **`app/`** is the program. `main.blood` starts the workers, `sys.blood` connects `Host` to C, and
  `native/` has one C file per platform plus `shared.c`.
- **The window** runs on the main thread in the platform's own webview: WebKitGTK, WebView2 or Android
  WebView. It only adds work to a queue. Eight Blood workers take from that queue, so C never calls into
  Blood.
- **The bridge** (`native/bridge.js`) gives the page the functions the Tauri packages call, which is why
  the interface did not change. Page addresses are also the same as Tauri's, which keeps saved settings.
- **The database** has one connection per file behind a lock. `sql_guard.blood` refuses statements the
  page has no need for, such as `ATTACH` and `DROP`.
- **Network** requests use the platform's own stack: libsoup, WinHTTP or Android's client. Blood decides
  what is allowed: public addresses only, at most 5 redirects, and a size limit.
- **Downloads** have one worker of their own, and an unfinished queue picks up again after a restart.

## Differences from the Rust build

- **Updates:** the update check looks at the normal releases, which are Rust builds. Installing one
  replaces this version.
- **Archives:** CBZ and ZIP files must use plain or deflate storage, which nearly all do. bzip2, deflate64
  and encrypted ones are refused.
- **Covers:** the WebP encoder is our own, and its files are about 15–20% larger than before at the same
  quality. Covers with transparency are stored without loss, which is larger still.
- **AVIF:** the integrity check reads only the header of an AVIF page, not the whole picture.
- **Private addresses:** the check that blocks them happens before connecting, and the connection looks the
  name up again. A hostile DNS server could answer differently the second time.
- **Backups:** making a backup holds the whole database in memory.
- **Android:** arm64 and Android 9 (API 28) or newer only. The Rust build also covers x86_64 and Android 7.
- **Windows:** the program needs the Visual C++ runtime (`vcruntime140.dll`), which most computers have
  but a fresh Windows may not.
- **Linux:** there is no AppImage or `.deb`, only the archive above.
- Some error messages are worded differently.
