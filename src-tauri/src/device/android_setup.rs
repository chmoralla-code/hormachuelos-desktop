//! One-click Android for the Device tab: the app downloads what an emulator
//! needs and makes a phone, so a client does not have to install Android
//! Studio first.
//!
//! What it fetches, each only when missing, and each checked against the
//! checksum its publisher lists:
//! - Node.js (nodejs.org, latest LTS), for the device helpers, into the app's
//!   own folder.
//! - A Java runtime (Eclipse Temurin 21 from Adoptium), only to run Google's
//!   SDK tools, into the app's own folder.
//! - Google's Android command-line tools, then through them the emulator,
//!   platform-tools and an Android 15 system image, into the standard SDK
//!   folder (`%LOCALAPPDATA%\Android\Sdk`, `~/Android/Sdk`,
//!   `~/Library/Android/sdk`), where `find_android_sdk` and Android Studio both
//!   look.
//!
//! Google's SDK license is accepted only after the person pressed "Agree and
//! install" in the tab, which links to it.

use super::{device_dir, find_android_sdk, forget, LOCAL};
use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use serde_json::Value;
use sha1::Sha1;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

/// Android 15 with Google APIs: no Play Store (its images cannot be rooted
/// or driven as freely), and the newest image every emulator build runs.
const API_LEVEL: &str = "35";
const AVD_NAME: &str = "Pixel_7";
const REPOSITORY: &str = "https://dl.google.com/android/repository/";
pub const LICENSE_URL: &str = "https://developer.android.com/studio/terms";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SetupStatus {
    Idle,
    Running { percent: u8, step: String },
    /// Installed. `speedup` says what is still off, when the emulator cannot
    /// use the processor's virtualization (it would not start, or crawl).
    Done { speedup: Option<String>, can_fix_speedup: bool },
    Failed { message: String },
}

static STATUS: Mutex<SetupStatus> = Mutex::new(SetupStatus::Idle);

pub fn status() -> SetupStatus {
    STATUS.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

fn set(next: SetupStatus) {
    *STATUS.lock().unwrap_or_else(|e| e.into_inner()) = next;
}

fn step(percent: u8, text: &str) {
    set(SetupStatus::Running { percent, step: text.into() });
}

/// Start the setup in the background, unless it is already running.
pub fn start() {
    {
        let mut current = STATUS.lock().unwrap_or_else(|e| e.into_inner());
        if matches!(*current, SetupStatus::Running { .. }) {
            return;
        }
        *current = SetupStatus::Running { percent: 0, step: "Starting".into() };
    }
    std::thread::spawn(|| match install() {
        Ok(done) => {
            // A hub started before the SDK existed does not know about it.
            forget(LOCAL);
            set(done);
        }
        Err(err) => set(SetupStatus::Failed { message: format!("{err:#}") }),
    });
}

/// Where the app keeps its own Node.js; `tool()` looks here last.
pub fn node_dir() -> PathBuf {
    device_dir().join("node")
}

fn java_dir() -> PathBuf {
    device_dir().join("java")
}

/// The standard SDK folder for this system: the first place
/// `find_android_sdk` and Android Studio look without any settings.
fn default_sdk_dir() -> Result<PathBuf> {
    if cfg!(windows) {
        let local = std::env::var_os("LOCALAPPDATA").ok_or_else(|| anyhow!("LOCALAPPDATA is not set"))?;
        return Ok(PathBuf::from(local).join("Android").join("Sdk"));
    }
    let home = std::env::var_os("HOME").ok_or_else(|| anyhow!("HOME is not set"))?;
    let home = PathBuf::from(home);
    Ok(if cfg!(target_os = "macos") { home.join("Library").join("Android").join("sdk") } else { home.join("Android").join("Sdk") })
}

fn system_image() -> String {
    let abi = if std::env::consts::ARCH == "aarch64" { "arm64-v8a" } else { "x86_64" };
    format!("system-images;android-{API_LEVEL};google_apis;{abi}")
}

fn install() -> Result<SetupStatus> {
    if super::tool("node").is_err() {
        step(2, "Downloading Node.js");
        install_node().context("Could not set up Node.js")?;
    }
    let sdk = match find_android_sdk() {
        Some(sdk) => sdk,
        None => default_sdk_dir()?,
    };
    std::fs::create_dir_all(&sdk).with_context(|| format!("Could not create {}", sdk.display()))?;
    let java = java_home().map(Ok).unwrap_or_else(|| {
        step(8, "Downloading Java for Google's Android tools");
        install_java().context("Could not set up Java")
    })?;
    let sdkmanager = sdk_tool(&sdk, "sdkmanager");
    if !sdkmanager.is_file() {
        step(15, "Downloading Google's Android tools");
        install_cmdline_tools(&sdk).context("Could not set up Google's Android tools")?;
    }
    step(22, "Accepting the Android SDK license");
    run_sdk_tool(&sdk, &java, "sdkmanager", &["--licenses"], "y\n".repeat(40).as_str(), None)
        .context("Could not accept the Android SDK license")?;
    let image = system_image();
    let have = |rel: &str| sdk.join(rel).is_dir();
    let image_dir = image.replace(';', std::path::MAIN_SEPARATOR_STR);
    if !(have("platform-tools") && have("emulator") && have(&image_dir)) {
        step(25, "Downloading the Android emulator and phone image (about 2 GB)");
        run_sdk_tool(
            &sdk,
            &java,
            "sdkmanager",
            &["--install", "platform-tools", "emulator", &format!("platforms;android-{API_LEVEL}"), &image],
            "y\n".repeat(10).as_str(),
            Some((25, 90)),
        )
        .context("Could not download the emulator")?;
    }
    if !avd_exists(AVD_NAME) {
        step(92, "Making the phone");
        let args = ["create", "avd", "-n", AVD_NAME, "-k", image.as_str(), "-d", "pixel_7"];
        if run_sdk_tool(&sdk, &java, "avdmanager", &args, "no\n", None).is_err() {
            // An older device list without the Pixel 7: the default phone.
            run_sdk_tool(&sdk, &java, "avdmanager", &args[..6], "no\n", None).context("Could not make the phone")?;
        }
    }
    step(97, "Checking this computer can run it fast");
    Ok(speedup_check(&sdk))
}

// ---------------------------------------------------------------------------
// Downloads

fn client() -> Result<reqwest::blocking::Client> {
    Ok(reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(60 * 60))
        .connect_timeout(Duration::from_secs(30))
        .user_agent("HORMACHUELOS")
        .build()?)
}

/// Download to `dest`, return the file's SHA-256 and SHA-1, both lowercase hex.
fn download(url: &str, dest: &Path) -> Result<(String, String)> {
    let mut response = client()?.get(url).send().and_then(|r| r.error_for_status()).with_context(|| format!("Could not download {url}"))?;
    let mut file = std::fs::File::create(dest)?;
    let (mut sha256, mut sha1) = (Sha256::new(), Sha1::new());
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = response.read(&mut buf).with_context(|| format!("The download of {url} stopped"))?;
        if n == 0 {
            break;
        }
        sha256.update(&buf[..n]);
        sha1.update(&buf[..n]);
        file.write_all(&buf[..n])?;
    }
    file.flush()?;
    Ok((hex(&sha256.finalize()), hex(&sha1.finalize())))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn text(url: &str) -> Result<String> {
    Ok(client()?.get(url).send().and_then(|r| r.error_for_status()).with_context(|| format!("Could not read {url}"))?.text()?)
}

/// Unpack a .zip (any system) or .tar.gz into `into`, which is emptied first.
fn unpack(archive: &Path, into: &Path) -> Result<()> {
    let _ = std::fs::remove_dir_all(into);
    std::fs::create_dir_all(into)?;
    if archive.extension().is_some_and(|e| e == "zip") {
        zip::ZipArchive::new(std::fs::File::open(archive)?)?.extract(into).context("Could not unpack the download")?;
        return Ok(());
    }
    let mut command = Command::new(if cfg!(windows) { "tar.exe" } else { "/usr/bin/tar" });
    command.arg("-xzf").arg(archive).arg("-C").arg(into).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    no_window(&mut command);
    if !command.status().context("Could not run tar")?.success() {
        bail!("Could not unpack {}", archive.display());
    }
    Ok(())
}

/// Move the one folder an archive unpacked into (or the files themselves) to
/// `target`.
fn settle(unpacked: &Path, target: &Path) -> Result<()> {
    let entries: Vec<_> = std::fs::read_dir(unpacked)?.filter_map(|e| e.ok()).collect();
    let source = match entries.as_slice() {
        [only] if only.path().is_dir() => only.path(),
        _ => unpacked.to_path_buf(),
    };
    let _ = std::fs::remove_dir_all(target);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::rename(&source, target).with_context(|| format!("Could not move files into {}", target.display()))
}

fn work_dir(name: &str) -> Result<PathBuf> {
    let dir = device_dir().join("downloads").join(name);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn no_window(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = command;
}

// ---------------------------------------------------------------------------
// Node.js

fn install_node() -> Result<()> {
    let index: Value = serde_json::from_str(&text("https://nodejs.org/dist/index.json")?)?;
    let version = index
        .as_array()
        .and_then(|list| list.iter().find(|r| r["lts"].is_string()))
        .and_then(|r| r["version"].as_str())
        .ok_or_else(|| anyhow!("nodejs.org lists no LTS release"))?
        .to_string();
    let file = node_file(&version, std::env::consts::OS, std::env::consts::ARCH)?;
    let sums = text(&format!("https://nodejs.org/dist/{version}/SHASUMS256.txt"))?;
    let expected = sums
        .lines()
        .find_map(|line| line.split_once("  ").filter(|(_, name)| name.trim() == file).map(|(sum, _)| sum.to_string()))
        .ok_or_else(|| anyhow!("nodejs.org lists no checksum for {file}"))?;
    let work = work_dir("node")?;
    let saved = work.join(&file);
    let (sha256, _) = download(&format!("https://nodejs.org/dist/{version}/{file}"), &saved)?;
    if sha256 != expected {
        bail!("The Node.js download did not match its checksum");
    }
    let unpacked = work.join("unpacked");
    unpack(&saved, &unpacked)?;
    settle(&unpacked, &node_dir())?;
    let _ = std::fs::remove_dir_all(&work);
    Ok(())
}

fn node_file(version: &str, os: &str, arch: &str) -> Result<String> {
    let arch = match arch {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => bail!("Node.js has no build for {other}"),
    };
    Ok(match os {
        "windows" => format!("node-{version}-win-{arch}.zip"),
        "macos" => format!("node-{version}-darwin-{arch}.tar.gz"),
        "linux" => format!("node-{version}-linux-{arch}.tar.gz"),
        other => bail!("Node.js has no build for {other}"),
    })
}

// ---------------------------------------------------------------------------
// Java (only to run sdkmanager and avdmanager)

/// The app's own Java, once downloaded: the folder whose bin has java.
fn java_home() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "java.exe" } else { "java" };
    walkdir::WalkDir::new(java_dir())
        .max_depth(5)
        .into_iter()
        .filter_map(|e| e.ok())
        .find(|e| e.file_type().is_file() && e.file_name() == exe && e.path().parent().is_some_and(|p| p.ends_with("bin")))
        .and_then(|e| e.path().parent()?.parent().map(Path::to_path_buf))
}

fn install_java() -> Result<PathBuf> {
    let os = match std::env::consts::OS {
        "windows" => "windows",
        "macos" => "mac",
        "linux" => "linux",
        other => bail!("No Java build for {other}"),
    };
    let arch = if std::env::consts::ARCH == "aarch64" { "aarch64" } else { "x64" };
    let url = format!("https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture={arch}&image_type=jre&os={os}&vendor=eclipse");
    let assets: Value = serde_json::from_str(&text(&url)?)?;
    let package = &assets[0]["binary"]["package"];
    let (link, expected, name) = match (package["link"].as_str(), package["checksum"].as_str(), package["name"].as_str()) {
        (Some(link), Some(sum), Some(name)) => (link, sum.to_ascii_lowercase(), name),
        _ => bail!("Adoptium lists no Java 21 runtime for {os} {arch}"),
    };
    let work = work_dir("java")?;
    let saved = work.join(name);
    let (sha256, _) = download(link, &saved)?;
    if sha256 != expected {
        bail!("The Java download did not match its checksum");
    }
    let unpacked = work.join("unpacked");
    unpack(&saved, &unpacked)?;
    settle(&unpacked, &java_dir())?;
    let _ = std::fs::remove_dir_all(&work);
    java_home().ok_or_else(|| anyhow!("Java was not in its download"))
}

// ---------------------------------------------------------------------------
// Google's command-line tools

fn host_os() -> &'static str {
    match std::env::consts::OS {
        "windows" => "windows",
        "macos" => "macosx",
        _ => "linux",
    }
}

/// The `cmdline-tools;latest` archive for `host` (and `arch`, where the index
/// splits a system by processor) in Google's repository index: (file name,
/// SHA-1).
fn cmdline_tools_archive(index: &str, host: &str, arch: &str) -> Option<(String, String)> {
    let start = index.find("path=\"cmdline-tools;latest\"")?;
    let package = &index[start..];
    let package = &package[..package.find("</remotePackage>")?];
    package.split("<archive>").skip(1).find_map(|archive| {
        if !archive.contains(&format!("<host-os>{host}</host-os>"))
            || (archive.contains("<host-arch>") && !archive.contains(&format!("<host-arch>{arch}</host-arch>")))
        {
            return None;
        }
        let between = |open: &str, close: &str| -> Option<String> {
            let from = archive.find(open)? + open.len();
            let from = from + archive[from..].find('>')? + 1;
            Some(archive[from..from + archive[from..].find(close)?].trim().to_string())
        };
        Some((between("<url", "</url>")?, between("<checksum", "</checksum>")?.to_ascii_lowercase()))
    })
}

fn install_cmdline_tools(sdk: &Path) -> Result<()> {
    let index = text(&format!("{REPOSITORY}repository2-3.xml"))?;
    let (file, expected) =
        cmdline_tools_archive(&index, host_os(), if std::env::consts::ARCH == "aarch64" { "aarch64" } else { "x64" }).ok_or_else(|| anyhow!("Google's index lists no command-line tools for this system"))?;
    let work = work_dir("cmdline-tools")?;
    let saved = work.join(&file);
    let (_, sha1) = download(&format!("{REPOSITORY}{file}"), &saved)?;
    if sha1 != expected {
        bail!("The Android tools download did not match its checksum");
    }
    let unpacked = work.join("unpacked");
    unpack(&saved, &unpacked)?;
    // sdkmanager only runs from cmdline-tools/<version>/.
    settle(&unpacked, &sdk.join("cmdline-tools").join("latest"))?;
    let _ = std::fs::remove_dir_all(&work);
    Ok(())
}

fn sdk_tool(sdk: &Path, name: &str) -> PathBuf {
    let bin = sdk.join("cmdline-tools").join("latest").join("bin");
    bin.join(if cfg!(windows) { format!("{name}.bat") } else { name.to_string() })
}

/// Run sdkmanager or avdmanager with `answers` on stdin. With `span`, its
/// "NN%" progress moves the setup's percent across that range.
fn run_sdk_tool(sdk: &Path, java: &Path, name: &str, args: &[&str], answers: &str, span: Option<(u8, u8)>) -> Result<()> {
    let mut command = Command::new(sdk_tool(sdk, name));
    if name == "sdkmanager" {
        command.arg(format!("--sdk_root={}", sdk.display()));
    }
    // Java finds "home" by account, not $HOME: pin the folder `avd_exists` and
    // the emulator read.
    if let Some(avds) = avd_home().filter(|_| name == "avdmanager") {
        let _ = std::fs::create_dir_all(&avds);
        command.env("ANDROID_AVD_HOME", avds);
    }
    command
        .args(args)
        .env("JAVA_HOME", java)
        .env("ANDROID_HOME", sdk)
        .env("ANDROID_SDK_ROOT", sdk)
        .env_remove("JAVA_TOOL_OPTIONS")
        .env_remove("_JAVA_OPTIONS")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    no_window(&mut command);
    let mut child = command.spawn().with_context(|| format!("Could not start {name}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        let answers = answers.to_string();
        std::thread::spawn(move || {
            let _ = stdin.write_all(answers.as_bytes());
        });
    }
    let errors = child.stderr.take().map(|mut err| {
        std::thread::spawn(move || {
            let mut text = String::new();
            let _ = err.read_to_string(&mut text);
            text
        })
    });
    let mut out_text = String::new();
    if let Some(mut out) = child.stdout.take() {
        let mut buf = [0u8; 4096];
        let mut line = String::new();
        while let Ok(n) = out.read(&mut buf) {
            if n == 0 {
                break;
            }
            for ch in String::from_utf8_lossy(&buf[..n]).chars() {
                if ch == '\r' || ch == '\n' {
                    if let (Some((from, to)), Some(pct)) = (span, progress_percent(&line)) {
                        if let SetupStatus::Running { step: text, .. } = status() {
                            step(from + ((to - from) as u32 * pct as u32 / 100) as u8, &text);
                        }
                    }
                    if !line.trim().is_empty() {
                        out_text.push_str(&line);
                        out_text.push('\n');
                    }
                    line.clear();
                } else {
                    line.push(ch);
                }
            }
        }
    }
    let ok = child.wait()?.success();
    let err_text = errors.and_then(|t| t.join().ok()).unwrap_or_default();
    if !ok {
        let said = if err_text.trim().is_empty() { out_text } else { err_text };
        bail!("{name} failed: {}", super::tail(&said, 600));
    }
    Ok(())
}

/// The percent in a sdkmanager progress line: "[====    ] 42% Downloading".
fn progress_percent(line: &str) -> Option<u8> {
    let after = &line[line.find(']')? + 1..];
    let digits: String = after.trim_start().chars().take_while(char::is_ascii_digit).collect();
    let pct: u8 = digits.parse().ok()?;
    after.trim_start()[digits.len()..].starts_with('%').then_some(pct.min(100))
}

fn avd_home() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("ANDROID_AVD_HOME").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
    Some(PathBuf::from(home).join(".android").join("avd"))
}

fn avd_exists(name: &str) -> bool {
    avd_home().is_some_and(|dir| dir.join(format!("{name}.ini")).is_file())
}

// ---------------------------------------------------------------------------
// Hardware speed-up

fn speedup_check(sdk: &Path) -> SetupStatus {
    let exe = sdk.join("emulator").join(if cfg!(windows) { "emulator.exe" } else { "emulator" });
    let mut command = Command::new(exe);
    command.arg("-accel-check").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    no_window(&mut command);
    let usable = command
        .output()
        .map(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).contains("usable"))
        .unwrap_or(true);
    if usable {
        return SetupStatus::Done { speedup: None, can_fix_speedup: false };
    }
    let (note, fixable) = if cfg!(windows) {
        ("The phone is ready, but Windows Hypervisor Platform is off, so it cannot start. Turn it on below (Windows asks for admin), then restart your PC.", true)
    } else if cfg!(target_os = "linux") {
        ("The phone is ready, but this PC does not allow KVM, so it cannot start. Turn on virtualization in the BIOS, run `sudo usermod -aG kvm $USER`, then sign out and back in.", false)
    } else {
        ("The phone is ready, but this Mac cannot speed up the emulator.", false)
    };
    SetupStatus::Done { speedup: Some(note.into()), can_fix_speedup: fixable }
}

/// Windows only: turn on Windows Hypervisor Platform. Windows shows its own
/// admin prompt; the person still restarts the PC afterwards.
pub fn enable_speedup() -> Result<()> {
    if !cfg!(windows) {
        bail!("Only Windows can turn this on from here.");
    }
    let mut command = Command::new("powershell.exe");
    command.args([
        "-NoProfile",
        "-Command",
        "Start-Process dism.exe -Verb RunAs -Wait -ArgumentList '/online','/enable-feature','/featurename:HypervisorPlatform','/all','/norestart'",
    ]);
    no_window(&mut command);
    if !command.status().context("Could not start PowerShell")?.success() {
        bail!("Windows Hypervisor Platform was not turned on (the admin prompt was declined?).");
    }
    set(SetupStatus::Done {
        speedup: Some("Windows Hypervisor Platform is on. Restart your PC, then start the phone.".into()),
        can_fix_speedup: false,
    });
    Ok(())
}

