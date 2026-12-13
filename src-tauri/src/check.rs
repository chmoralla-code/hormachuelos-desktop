//! `check_project`: the fastest honest "does it still build" for a project.
//!
//! Debugging used to mean a full build, 16 KB of log, and a guess. This finds
//! the project's own quickest checker - a type check, `cargo check`, a Gradle
//! compile, `flutter analyze` - runs it, and hands back only the lines that
//! name a problem, as `file:line: message`, so the next step is an edit on the
//! right line rather than another read of the log.

use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

/// How many problem lines one check reports. The first errors are the ones
/// worth fixing; later ones are often the same mistake echoed.
const MAX_PROBLEMS: usize = 40;

#[derive(Debug, PartialEq, Eq)]
pub struct Checker {
    pub name: &'static str,
    pub command: String,
}

fn has(dir: &Path, file: &str) -> bool {
    dir.join(file).exists()
}

fn package_scripts(dir: &Path) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(dir.join("package.json")) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return Vec::new();
    };
    value
        .get("scripts")
        .and_then(Value::as_object)
        .map(|scripts| scripts.keys().cloned().collect())
        .unwrap_or_default()
}

/// The checkers that fit the project in `dir`, quickest and most telling
/// first. A Tauri or Capacitor project is both a web app and a native one, so
/// more than one can apply.
pub fn detect(dir: &Path) -> Vec<Checker> {
    let mut found = Vec::new();
    if has(dir, "Cargo.toml") {
        found.push(Checker {
            name: "Rust",
            command: "cargo check --quiet --message-format short".into(),
        });
    } else if has(dir, "src-tauri/Cargo.toml") {
        found.push(Checker {
            name: "Rust",
            command: "cargo check --quiet --message-format short --manifest-path src-tauri/Cargo.toml"
                .into(),
        });
    }
    if has(dir, "package.json") {
        let scripts = package_scripts(dir);
        if let Some(script) = ["typecheck", "type-check", "check-types", "tsc"]
            .iter()
            .find(|name| scripts.iter().any(|script| script == *name))
        {
            found.push(Checker {
                name: "TypeScript",
                command: format!("npm run --silent {script}"),
            });
        } else if has(dir, "tsconfig.json") {
            found.push(Checker {
                name: "TypeScript",
                command: "npx --no-install tsc --noEmit --pretty false".into(),
            });
        } else if scripts.iter().any(|script| script == "lint") {
            found.push(Checker {
                name: "Lint",
                command: "npm run --silent lint".into(),
            });
        }
    }
    if has(dir, "pubspec.yaml") {
        found.push(Checker {
            name: "Flutter",
            command: "flutter analyze --no-pub --no-fatal-infos".into(),
        });
    }
    // An Android project, on its own or inside Capacitor / React Native.
    for android in [".", "android"] {
        let base = dir.join(android);
        if has(&base, "gradlew.bat") || has(&base, "gradlew") {
            let prefix = if android == "." { String::new() } else { "cd android; ".into() };
            found.push(Checker {
                name: "Android",
                command: format!(
                    "{prefix}.\\gradlew.bat compileDebugSources --console=plain --quiet"
                ),
            });
            break;
        }
    }
    if has(dir, "go.mod") {
        found.push(Checker {
            name: "Go",
            command: "go vet ./...".into(),
        });
    }
    let dotnet = std::fs::read_dir(dir).ok().and_then(|entries| {
        entries.flatten().find(|entry| {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            name.ends_with(".sln") || name.ends_with(".csproj")
        })
    });
    if dotnet.is_some() {
        found.push(Checker {
            name: ".NET",
            command: "dotnet build --nologo -clp:ErrorsOnly -v:q".into(),
        });
    }
    if has(dir, "pyproject.toml") || has(dir, "requirements.txt") || has(dir, "main.py") {
        found.push(Checker {
            name: "Python",
            command: "python -m compileall -q -x \"(\\\\|/)(\\.?venv|env|node_modules|\\.git|build|dist)(\\\\|/)\" ."
                .into(),
        });
    }
    found
}

/// Whether a line of checker output names a problem worth fixing.
fn is_problem(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_lowercase();
    // Summary lines say how many, not where.
    if lower.starts_with("found ") && lower.contains(" error")
        || lower.starts_with("error: could not compile")
        || lower.starts_with("error: aborting")
        || lower.starts_with("failure: build failed")
        || lower.contains("warnings emitted")
    {
        return false;
    }
    trimmed.starts_with("e: ")
        || lower.starts_with("error")
        || lower.contains(": error")
        || lower.contains(" error ts")
        || lower.contains("): error")
        || lower.contains("error •")
        || lower.starts_with("syntaxerror")
        || lower.contains("syntaxerror:")
        || (lower.contains(".go:") && lower.contains(": "))
}

fn is_warning(line: &str) -> bool {
    let lower = line.trim().to_lowercase();
    lower.starts_with("w: ") || lower.contains(": warning") || lower.starts_with("warning")
}

/// The lines naming problems, in order, without repeats.
pub fn problems(output: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    output
        .lines()
        .filter(|line| is_problem(line))
        .map(|line| line.trim().chars().take(400).collect::<String>())
        .filter(|line| seen.insert(line.clone()))
        .take(MAX_PROBLEMS)
        .collect()
}

fn warning_count(output: &str) -> usize {
    output.lines().filter(|line| is_warning(line)).count()
}

/// Run the project's checkers and report what they found.
pub fn run(
    root: &Path,
    folder: Option<PathBuf>,
    cancel: &Arc<AtomicBool>,
) -> Result<Value> {
    let dir = folder.unwrap_or_else(|| root.to_path_buf());
    let checkers = detect(&dir);
    if checkers.is_empty() {
        return Ok(json!({
            "ok": true,
            "passed": null,
            "checked": [],
            "note": "No compiler or type checker fits this folder (a plain HTML/CSS/JS site, most \
                     likely). Open the page with browser_open and read it with browser_read: the \
                     page's console errors are the check here. For a project in a subfolder, pass \
                     path.",
        }));
    }
    let mut results = Vec::new();
    let mut all_passed = true;
    for checker in &checkers {
        if cancel.load(std::sync::atomic::Ordering::SeqCst) {
            bail!("cancelled");
        }
        let run = crate::tools::run_shell_raw(&dir, cancel, &checker.command)?;
        let combined = format!("{}\n{}", run.stdout, run.stderr);
        let found = problems(&combined);
        let passed = run.exit_code == Some(0);
        all_passed &= passed;
        let mut entry = json!({
            "checker": checker.name,
            "command": checker.command,
            "passed": passed,
            "errors": found,
            "warnings": warning_count(&combined),
        });
        if run.timed_out {
            entry["note"] = json!("The check ran past five minutes and was stopped. Start the \
                                   build in the background with run_command background: true \
                                   instead.");
        } else if !passed && found.is_empty() {
            // It failed without a line that reads like an error: the tail of
            // the log is the best evidence there is (a missing tool, most often).
            let lines: Vec<&str> = combined.lines().filter(|l| !l.trim().is_empty()).collect();
            entry["tail"] = json!(lines[lines.len().saturating_sub(15)..].join("\n"));
        }
        results.push(entry);
    }
    Ok(json!({
        "ok": true,
        "passed": all_passed,
        "checked": results,
        "note": if all_passed {
            "Everything compiles. That is not the same as the feature working, but it is enough to finish unless the user asked for a real test."
        } else {
            "Fix the errors listed, starting with the first one in each file, then run check_project once more."
        },
    }))
}

