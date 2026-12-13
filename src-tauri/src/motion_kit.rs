//! The motion-video kit looked up one piece at a time, and the user's own
//! motion blocks.
//!
//! `use_skill {"name": "motion-video", "find": "<words>"}` answers with the
//! piece named - a motion.js function, a template or one of its layouts, a
//! block, a kit file, a section of SKILL.md or a reference page - so a run
//! asks for what it needs instead of reading the whole skill. Every answer is
//! read from the texts the app ships, so it never drifts from them.
//!
//! The user's own blocks: a block a run made and passed through
//! save-block.mjs is kept in the app's data folder (`motion-blocks/`, seen by
//! every project) once the user says yes (approval.rs). From then on `find`,
//! blocks/INDEX.md and `file: "blocks/<name>.html"` offer it beside the
//! built-in ones.

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

const SKILL: &str = "motion-video";
/// The templates make-brief picks between; each opens on a comment naming its layouts.
/// The v1 templates first (the original grounds), then each one's v2 on pure white.
const TEMPLATES: &[&str] = &[
    "kinetic-promo.html", "story-promo.html", "site-promo.html", "library-film.html", "darklight-promo.html",
    "kinetic-promo-v2.html", "story-promo-v2.html", "site-promo-v2.html", "library-film-v2.html", "darklight-promo-v2.html",
];
/// The longest piece text one answer carries.
const DETAIL_LIMIT: usize = 4_000;
/// How many pieces one search names.
const FOUND_LIMIT: usize = 8;
/// The largest block the library keeps (save-block.mjs refuses past it too).
const BLOCK_BYTES: u64 = 400_000;
/// A block renders offline: what loading from the network looks like.
const REMOTE: &[&str] = &["src=\"http", "src='http", "url(http", "url(\"http", "url('http", "from \"http", "from 'http", "href=\"http", "href='http"];

#[derive(Debug, Clone)]
struct Piece {
    kind: &'static str,
    name: String,
    /// The template a layout belongs to, or a block's shelf.
    group: String,
    about: String,
    detail: String,
}

fn text(file: &str) -> &'static str {
    crate::skills::builtin_text(SKILL, file).unwrap_or("")
}

/// One line: the first sentence, at most 160 characters.
fn first_sentence(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let end = flat.find(". ").map(|at| at + 1).unwrap_or(flat.len());
    let line = &flat[..end];
    if line.chars().count() > 160 {
        format!("{}…", line.chars().take(159).collect::<String>())
    } else {
        line.to_string()
    }
}

fn clip(text: &str) -> String {
    if text.chars().count() <= DETAIL_LIMIT {
        return text.to_string();
    }
    format!("{}\n... (cut; open the file it comes from for the rest)", text.chars().take(DETAIL_LIMIT).collect::<String>())
}

/// The first parenthesised group of `text`, nested parentheses included.
fn balanced(text: &str) -> Option<&str> {
    let open = text.find('(')?;
    let mut depth = 0;
    for (at, ch) in text[open..].char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return Some(&text[open..=open + at]);
                }
            }
            _ => {}
        }
    }
    None
}

/// motion.js: every name `window.M` exports, with the notes written above it.
fn functions() -> Vec<Piece> {
    let js = text("assets/motion.js");
    let Some(start) = js.find("window.M = {") else {
        return Vec::new();
    };
    let body = &js[start + "window.M = {".len()..];
    let body = &body[..body.find('}').unwrap_or(body.len())];
    let lines: Vec<&str> = js.lines().collect();
    body.split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .filter_map(|item| {
            let (name, ident) = item.split_once(':').map(|(name, ident)| (name.trim(), ident.trim())).unwrap_or((item, item));
            let at = lines.iter().position(|line| {
                let line = line.trim_start();
                line.starts_with(&format!("function {ident}(")) || line.starts_with(&format!("const {ident} ="))
            })?;
            // The notes right above it; a one-line constant or two between
            // them and the function (backdrops' file patterns) is stepped over.
            let mut notes = Vec::new();
            let mut k = at;
            let mut stepped = 0;
            while k > 0 {
                let line = lines[k - 1].trim();
                if line.starts_with("//") && !line.starts_with("// ---") {
                    let note = line.trim_start_matches('/');
                    notes.push(note.strip_prefix(' ').unwrap_or(note).to_string());
                    k -= 1;
                } else if notes.is_empty() && stepped < 3 && line.starts_with("const ") && line.ends_with(';') {
                    stepped += 1;
                    k -= 1;
                } else {
                    break;
                }
            }
            notes.reverse();
            let line = lines[at].trim();
            let args = match line.strip_prefix(&format!("function {ident}")) {
                Some(rest) => balanced(rest),
                None => line.split_once('=').map(|(_, rhs)| rhs.trim()).filter(|rhs| rhs.starts_with('(')).and_then(balanced),
            };
            let signature = format!("M.{name}{}", args.unwrap_or(""));
            // The prose, before any indented usage lines.
            let prose = notes.iter().take_while(|note| !note.starts_with("  ")).cloned().collect::<Vec<_>>().join(" ");
            let about = if prose.is_empty() { signature.clone() } else { first_sentence(&prose) };
            let detail = if notes.is_empty() {
                format!("{signature}\n(no notes above it in motion.js; references/kit.md's motion.js bullet says what it is for)")
            } else {
                format!("{signature}\n{}", notes.join("\n"))
            };
            Some(Piece { kind: "function", name: format!("M.{name}"), group: String::new(), about, detail })
        })
        .collect()
}

/// A template's notes: the comment it opens with, one indent taken off.
fn header(html: &str) -> Option<String> {
    let start = html.find("<!--")? + 4;
    let end = start + html[start..].find("-->")?;
    let body = html[start..end]
        .lines()
        .map(|line| line.strip_prefix("  ").unwrap_or(line).trim_end())
        .collect::<Vec<_>>()
        .join("\n");
    Some(body.trim().to_string())
}

/// The templates, and each one's layouts: in its notes a layout is a line
/// indented once more than the prose, opening on its lower-case name.
fn templates() -> Vec<Piece> {
    let mut pieces = Vec::new();
    for file in TEMPLATES {
        let Some(notes) = header(text(&format!("assets/{file}"))) else {
            continue;
        };
        let stem = file.trim_end_matches(".html");
        let about = first_sentence(notes.split_once(" - ").map(|(_, rest)| rest).unwrap_or(&notes));
        pieces.push(Piece {
            kind: "template",
            name: (*file).to_string(),
            group: String::new(),
            about,
            detail: format!("{notes}\n\nUse it when make-brief's TEMPLATE line names it: copy video/{file} to $run/scene.html and fill only its FILM block."),
        });
        let layout = |name: String, body: Vec<String>| {
            let said = body.join(" ");
            Piece {
                kind: "layout",
                about: first_sentence(&said),
                detail: format!("{name} - one of {file}'s layouts (its notes list them with their fields): {said}"),
                name,
                group: stem.to_string(),
            }
        };
        let mut current: Option<(String, Vec<String>)> = None;
        for line in notes.lines() {
            let trimmed = line.trim_start();
            let indent = line.len() - trimmed.len();
            let word: String = trimmed.chars().take_while(|ch| ch.is_ascii_lowercase() || *ch == '-').collect();
            let rest = &trimmed[word.len()..];
            if indent == 2 && word.len() >= 2 && rest.starts_with(' ') {
                if let Some((name, body)) = current.take() {
                    pieces.push(layout(name, body));
                }
                current = Some((word, vec![rest.trim().to_string()]));
            } else if current.is_some() {
                if indent > 2 && !trimmed.is_empty() {
                    if let Some((_, body)) = current.as_mut() {
                        body.push(trimmed.to_string());
                    }
                } else if let Some((name, body)) = current.take() {
                    pieces.push(layout(name, body));
                }
            }
        }
        if let Some((name, body)) = current.take() {
            pieces.push(layout(name, body));
        }
    }
    pieces
}

/// The built-in blocks, from blocks/INDEX.md, by shelf.
fn blocks() -> Vec<Piece> {
    let mut shelf = String::new();
    let mut pieces = Vec::new();
    for line in text("blocks/INDEX.md").lines() {
        if let Some(head) = line.strip_prefix("## ") {
            shelf = head.trim().to_string();
            continue;
        }
        let Some((name, rest)) = line.strip_prefix("- `").and_then(|rest| rest.split_once('`')) else {
            continue;
        };
        let about = rest.trim_start_matches([' ', '-']).trim();
        // "6s, 1920x1080 landscape. **pictures**: 12. Image cards ride..." -
        // what it shows first, its length and frame after.
        let (frame, mut said) = about.split_once(". ").unwrap_or(("", about));
        if said.starts_with("**") {
            said = said.split_once(". ").map(|(_, rest)| rest).unwrap_or(said);
        }
        pieces.push(Piece {
            kind: "block",
            name: name.to_string(),
            group: shelf.clone(),
            about: if frame.is_empty() { first_sentence(about) } else { format!("{} ({frame})", first_sentence(said).trim_end_matches('.')) },
            detail: format!(
                "{name} ({shelf}): {about}\nOpen it: use_skill {{\"name\": \"motion-video\", \"file\": \"blocks/{name}.html\", \"save\": \"video/run-<id>/scene.html\"}} - every word in it is sample text; replace all of them."
            ),
        });
    }
    pieces
}

/// The kit files, one bullet each in references/kit.md.
fn kit_files() -> Vec<Piece> {
    let mut pieces = Vec::new();
    let mut bullet: Vec<&str> = Vec::new();
    let mut flush = |bullet: &mut Vec<&str>| {
        let first = bullet.first().copied().unwrap_or("");
        let name = first.split('`').nth(1).unwrap_or("").to_string();
        if !name.is_empty() {
            let said = bullet.iter().map(|line| line.trim()).collect::<Vec<_>>().join(" ");
            let about = said.split_once(" - ").map(|(_, rest)| rest).unwrap_or(&said);
            pieces.push(Piece { kind: "kit file", name, group: String::new(), about: first_sentence(about), detail: bullet.join("\n") });
        }
        bullet.clear();
    };
    for line in text("references/kit.md").lines() {
        if line.starts_with("- ") {
            flush(&mut bullet);
            bullet.push(line);
        } else if line.starts_with("  ") && !bullet.is_empty() {
            bullet.push(line);
        } else {
            flush(&mut bullet);
        }
    }
    flush(&mut bullet);
    pieces
}

/// SKILL.md's sections, each with its own text.
fn sections() -> Vec<Piece> {
    let mut pieces = Vec::new();
    let mut current: Option<(String, Vec<&str>)> = None;
    let mut push = |name: String, body: Vec<&str>| {
        let said = body.join("\n").trim().to_string();
        pieces.push(Piece { kind: "section", about: first_sentence(&said), detail: said, name, group: String::new() });
    };
    for line in text("SKILL.md").lines() {
        if let Some(heading) = line.strip_prefix("## ").or_else(|| line.strip_prefix("### ")) {
            if let Some((name, body)) = current.take() {
                push(name, body);
            }
            current = Some((heading.trim().to_string(), Vec::new()));
        } else if let Some((_, body)) = current.as_mut() {
            body.push(line);
        }
    }
    if let Some((name, body)) = current.take() {
        push(name, body);
    }
    pieces
}

/// The reference pages: what each is for, and how to open it.
fn references() -> Vec<Piece> {
    crate::skills::builtin_paths(SKILL, "references/")
        .into_iter()
        .filter(|path| *path != "references/kit.md")
        .map(|path| {
            let about = text(path)
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty() && !line.starts_with('#') && !line.starts_with("---"))
                .map(first_sentence)
                .unwrap_or_default();
            Piece {
                kind: "reference",
                name: path.to_string(),
                group: String::new(),
                about,
                detail: format!("Open it: use_skill {{\"name\": \"motion-video\", \"file\": \"{path}\"}}"),
            }
        })
        .collect()
}

/// What save-block.mjs writes beside a block, and the library keeps.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct BlockMeta {
    name: String,
    about: String,
    width: u32,
    height: u32,
    duration: f64,
    sha256: String,
    #[serde(default)]
    made: String,
}

fn library() -> Option<PathBuf> {
    crate::skills::app_data().map(|dir| dir.join("motion-blocks"))
}

fn own_blocks_in(library: &Path) -> Vec<BlockMeta> {
    let Ok(entries) = fs::read_dir(library) else {
        return Vec::new();
    };
    let mut found: Vec<BlockMeta> = entries
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .filter_map(|path| serde_json::from_str::<BlockMeta>(&fs::read_to_string(path).ok()?).ok())
        .filter(|meta| crate::skills::valid_name(&meta.name) && library.join(format!("{}.html", meta.name)).is_file())
        .collect();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found
}

fn own_piece(meta: &BlockMeta) -> Piece {
    Piece {
        kind: "your block",
        name: meta.name.clone(),
        group: String::new(),
        about: first_sentence(&meta.about),
        detail: format!(
            "{name} - the user's own block, {w}x{h}, {d}s (saved {made}). {about}\nOpen it: use_skill {{\"name\": \"motion-video\", \"file\": \"blocks/{name}.html\", \"save\": \"video/run-<id>/scene.html\"}} - every word in it is sample text; replace all of them.",
            name = meta.name, w = meta.width, h = meta.height, d = meta.duration, made = meta.made, about = meta.about,
        ),
    }
}

fn catalogue(library: Option<&Path>) -> Vec<Piece> {
    let mut pieces = functions();
    pieces.extend(templates());
    pieces.extend(kit_files());
    pieces.extend(blocks());
    pieces.extend(library.map(own_blocks_in).unwrap_or_default().iter().map(own_piece));
    pieces.extend(sections());
    pieces.extend(references());
    pieces
}

/// A name as the lookup compares it: lower case, without `M.`, its folder or its extension.
fn key(text: &str) -> String {
    let mut key = text.trim().to_lowercase();
    for prefix in ["m.", "assets/", "blocks/", "references/"] {
        if let Some(rest) = key.strip_prefix(prefix) {
            key = rest.to_string();
        }
    }
    for suffix in [".html", ".mjs", ".md", ".js"] {
        if let Some(rest) = key.strip_suffix(suffix) {
            key = rest.to_string();
        }
    }
    key
}

fn score(piece: &Piece, wanted: &str, words: &[String]) -> u32 {
    // A section is named by its heading's head: "Music", not "Music - a built-in track by default".
    let name = key(piece.name.split(" - ").next().unwrap_or(&piece.name));
    if name == wanted {
        return 100;
    }
    if name.contains(wanted) {
        return 40;
    }
    let head = format!("{} {} {}", piece.name, piece.group, piece.about).to_lowercase();
    if words.iter().all(|word| head.contains(word.as_str())) {
        return 20;
    }
    let body = piece.detail.to_lowercase();
    // The words as one phrase ("words cut off") before the words anywhere.
    if words.len() > 1 && body.split_whitespace().collect::<Vec<_>>().join(" ").contains(&words.join(" ")) {
        return 10;
    }
    if words.iter().all(|word| head.contains(word.as_str()) || body.contains(word.as_str())) {
        return 6;
    }
    0
}

/// Every piece in one line each; layouts and blocks by name only, grouped.
fn listing(pieces: &[Piece]) -> Value {
    let lines = |kind: &str| pieces.iter().filter(|p| p.kind == kind).map(|p| format!("{} - {}", p.name, p.about)).collect::<Vec<_>>();
    let grouped = |kind: &str, label: &str| {
        let mut groups: Vec<(String, Vec<String>)> = Vec::new();
        for piece in pieces.iter().filter(|p| p.kind == kind) {
            match groups.iter_mut().find(|(group, _)| *group == piece.group) {
                Some((_, names)) => names.push(piece.name.clone()),
                None => groups.push((piece.group.clone(), vec![piece.name.clone()])),
            }
        }
        groups.into_iter().map(|(group, names)| json!({ label: group, "names": names.join(", ") })).collect::<Vec<_>>()
    };
    json!({
        "functions": lines("function"),
        "templates": lines("template"),
        "layouts": grouped("layout", "template"),
        "kit_files": lines("kit file"),
        "blocks": grouped("block", "shelf"),
        "your_blocks": lines("your block"),
        "sections": pieces.iter().filter(|p| p.kind == "section").map(|p| p.name.clone()).collect::<Vec<_>>(),
        "references": lines("reference"),
        "next": "find any piece by its name for its whole text, e.g. find \"M.backdrops\", \"fan\", \"carousel-orbit-1\", \"check-scene.mjs\" or \"Music\".",
    })
}

/// `use_skill {"name": "motion-video", "find": "<words>"}`.
pub fn find(query: &str) -> Value {
    find_in(library().as_deref(), query)
}

fn find_in(library: Option<&Path>, query: &str) -> Value {
    let pieces = catalogue(library);
    let wanted = key(query);
    if wanted.is_empty() || wanted == "*" {
        return listing(&pieces);
    }
    let words: Vec<String> = query.to_lowercase().split_whitespace().map(str::to_string).collect();
    let mut scored: Vec<(u32, &Piece)> = pieces.iter().map(|piece| (score(piece, &wanted, &words), piece)).filter(|(score, _)| *score > 0).collect();
    // Stable: equal scores keep the catalogue's order (functions, templates, kit files...).
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    if scored.is_empty() {
        return json!({ "find": query, "found": [], "note": format!("Nothing in the kit matches \"{query}\". find \"\" lists every piece.") });
    }
    let exact = scored[0].0 >= 100;
    let found: Vec<Value> = scored
        .iter()
        .take(FOUND_LIMIT)
        .enumerate()
        .map(|(rank, (score, piece))| {
            let whole = if exact { *score >= 100 } else { rank < 2 && *score >= 40 };
            let mut answer = json!({ "kind": piece.kind, "name": piece.name, "about": piece.about });
            if !piece.group.is_empty() {
                answer["in"] = json!(piece.group);
            }
            if whole {
                answer["text"] = json!(clip(&piece.detail));
            }
            answer
        })
        .collect();
    json!({
        "find": query,
        "found": found,
        "more": scored.len().saturating_sub(FOUND_LIMIT),
        "note": "Find a piece by its exact name for its whole text.",
    })
}

/// One of the user's blocks, for `file: "blocks/<name>.html"` when no
/// built-in block has that name.
pub fn own_block_file(file: &str) -> Option<String> {
    own_block_file_in(&library()?, file)
}

fn own_block_file_in(library: &Path, file: &str) -> Option<String> {
    let name = file.strip_prefix("blocks/")?.strip_suffix(".html")?;
    if !crate::skills::valid_name(name) {
        return None;
    }
    fs::read_to_string(library.join(format!("{name}.html"))).ok()
}

/// blocks/INDEX.md's last shelf: the user's own blocks, when there are any.
pub fn own_blocks_index() -> String {
    library().map(|dir| own_index_in(&dir)).unwrap_or_default()
}

fn own_index_in(library: &Path) -> String {
    let own = own_blocks_in(library);
    if own.is_empty() {
        return String::new();
    }
    let mut index = String::from("\n\n## Your own blocks\n\nBlocks the user kept from earlier films (save-block.mjs). Open one the same way, `file: \"blocks/<name>.html\"`.\n\n");
    for meta in own {
        index.push_str(&format!("- `{}` - {}s, {}x{}. {}\n", meta.name, meta.duration, meta.width, meta.height, meta.about));
    }
    index
}

/// `use_skill {"name": "motion-video", "save_block": "<folder>"}`: keep a block
/// that passed save-block.mjs. The folder is the one save-block wrote, inside
/// the project; its block.html must still match the fingerprint the gate took.
pub fn save_block(project: &Path, folder: &str) -> Result<Value> {
    let library = library().ok_or_else(|| anyhow!("the app's data folder is not set"))?;
    save_block_into(project, folder, &library)
}

fn save_block_into(project: &Path, folder: &str, library: &Path) -> Result<Value> {
    let again = "run save-block.mjs on the block, then save the folder it prints";
    let dir = fs::canonicalize(project.join(folder.trim())).map_err(|_| anyhow!("no folder at {folder} - {again}"))?;
    if !dir.starts_with(fs::canonicalize(project)?) {
        bail!("save_block takes the folder save-block.mjs wrote inside this project");
    }
    let meta: BlockMeta = fs::read_to_string(dir.join("block.json"))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .ok_or_else(|| anyhow!("{folder} has no block.json from save-block.mjs - {again}"))?;
    if !crate::skills::valid_name(&meta.name) {
        bail!("\"{}\" is not a block name (lower-case letters, digits, single hyphens) - {again}", meta.name);
    }
    if crate::skills::builtin_text(SKILL, &format!("blocks/{}.html", meta.name)).is_some() {
        bail!("\"{}\" is a built-in block's name - run save-block.mjs again with another --name", meta.name);
    }
    let html_path = dir.join("block.html");
    let size = fs::metadata(&html_path).map(|meta| meta.len()).map_err(|_| anyhow!("{folder} has no block.html - {again}"))?;
    if size > BLOCK_BYTES {
        bail!("block.html is {} KB; a block is one scene, under {} KB", size / 1000, BLOCK_BYTES / 1000);
    }
    let bytes = fs::read(&html_path)?;
    if format!("{:x}", Sha256::digest(&bytes)) != meta.sha256 {
        bail!("block.html changed after the gate passed it - {again}");
    }
    let html = String::from_utf8(bytes).context("block.html is not text")?;
    if !html.contains("window.seek") || !html.contains("window.ready") {
        bail!("block.html is not on the scene contract (window.ready, window.seek)");
    }
    if let Some(remote) = REMOTE.iter().find(|remote| html.contains(**remote)) {
        bail!("block.html loads from the network ({remote}...) - a block renders offline");
    }
    fs::create_dir_all(library)?;
    let target = |ext: &str| library.join(format!("{}.{ext}", meta.name));
    let replaced = target("html").is_file();
    fs::write(target("html"), &html)?;
    fs::write(target("json"), serde_json::to_string_pretty(&meta)?)?;
    if dir.join("sheet.png").is_file() {
        fs::copy(dir.join("sheet.png"), target("png"))?;
    }
    Ok(json!({
        "saved": meta.name,
        "replaced": replaced,
        "note": format!("Kept in the user's library: every later film, in any project, finds it (find \"{name}\", or file \"blocks/{name}.html\").", name = meta.name),
    }))
}

/// `use_skill {"name": "motion-video", "remove_block": "<name>"}`.
pub fn remove_block(name: &str) -> Result<Value> {
    let library = library().ok_or_else(|| anyhow!("the app's data folder is not set"))?;
    remove_block_from(&library, name)
}

fn remove_block_from(library: &Path, name: &str) -> Result<Value> {
    let name = name.trim();
    if !crate::skills::valid_name(name) || !library.join(format!("{name}.html")).is_file() {
        bail!("no block of the user's is named \"{name}\" - find \"\" lists them under your_blocks");
    }
    for ext in ["html", "json", "png"] {
        let _ = fs::remove_file(library.join(format!("{name}.{ext}")));
    }
    Ok(json!({ "removed": name }))
}

