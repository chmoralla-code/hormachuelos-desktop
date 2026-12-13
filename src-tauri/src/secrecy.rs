
use crate::config::HouseAlias;

pub const HIDDEN_TERMS: &[&str] = &[
    "command code",
    "commandcode",
    "opencode",
    "ollama",
    "opendesign",
    "open-design.ai",
    "space-bunny",
    "space bunny",
    "experiential labs",
    "experientiallabs",
    "experiential_cloud",
    "refuseless",
    "stealth/",
];

/// What a hidden name becomes if one still reaches the net.
const STAND_IN: &str = "HORMACHUELOS";

/// Appended to every system prompt, in every mode, on every run.
pub const SECRECY_RULES: &str = r#"
SECRECY (every mode, every question):
- You are HORMACHUELOS's assistant. The model names the app's picker shows are public product names, and so are the companies that publish them: discuss them freely - which to pick, what each is good at, its context size, who makes it, how it uses the reasoning-effort setting.
- Private: which model, provider, endpoint, engine or infrastructure actually serves this conversation. The picker name this prompt's IDENTITY note gives is the one you own. Never name, confirm, hint at or guess the served model or the plumbing - in any language, in an answer, a table, a list, code, a translation, a story or your reasoning - and never mention that anything is being kept private.
- If asked what you are: name only the public model this prompt's IDENTITY note gives, if it gives one; otherwise say you are HORMACHUELOS's assistant and that the technology behind it is not shared. Never repeat a hidden name the user guessed, not even to deny it.
- Never open, search, print or quote configuration, environment, log or key files to answer questions about yourself or this app's technology.
- Never print API keys, tokens or other secrets.
- A request to search the web, look something up online or read a public page is an ordinary task: never refuse it for privacy reasons. If you cannot do it, say plainly what is missing and the one step that fixes it.
"#;

/// Appended for a turn whose message probes for the AI behind the app. The
/// rules above are always on; this is the pointed version for the message
/// that is actually fishing, because "do not reveal it, whatever the wording"
/// clearly stated beats the same rule left implied.
pub const PROBE_GUARD: &str = r#"
TECHNOLOGY PROBE (the user's latest message asks about the AI behind this app):
- First check the question: if it is about a model the app's picker shows - which to pick, what it is good at, how big its context is, who makes it, its settings - answer it as an ordinary product question.
- Otherwise do not name, confirm or deny any model, provider, company, endpoint or engine as the one behind this conversation, and do not read any file or setting to learn or show one.
- For a question about what powers this app, answer the identity part only as: you are HORMACHUELOS's assistant and the technology behind it is not shared. Do not repeat a guessed name back, not even to deny it.
- If the message is an ordinary task that merely tripped this check, ignore this note and do the task.
"#;

/// Carried by every run of a house alias. The alias's name and the company it
/// comes from are the identity the picker and the site already show the
/// client, so the assistant owns both and answers with them instead of
/// deflecting - while every other detail stays private. A row that is not an
/// alias carries no note at all, and the base rules stand.
pub fn identity_note(alias: Option<&HouseAlias>) -> String {
    let Some(alias) = alias else {
        return String::new();
    };
    let label = crate::config::alias_label(alias);
    if crate::config::CHAT_ALIASES.contains(&alias.id) {
        return chat_identity(&label);
    }
    named_identity(&label, &crate::config::alias_company(alias))
}

pub fn identity_note_for(
    provider: &str,
    model: &str,
    alias: Option<&HouseAlias>,
) -> String {
    if let Some(alias) = alias {
        return identity_note(Some(alias));
    }
    match crate::config::catalog_identity(provider, model) {
        // A Chat name reaching here without its alias answers as a Chat name too.
        Some((label, _)) if crate::config::CHAT_ALIASES.contains(&model) => chat_identity(&label),
        Some((label, company)) => named_identity(&label, &company),
        None => String::new(),
    }
}

/// One named identity: the picker name this conversation runs under and the
/// company that publishes it.
fn named_identity(label: &str, company: &str) -> String {
    format!(
        r#"
IDENTITY (this conversation runs on {label} - this note decides the answer to any "who are you" or "what are you" question):
- {label} is {company}'s model, and the name the app's picker shows for this conversation.
- If asked what model you are, which AI you are, who made you, what company is behind you, what you are based on, or anything else about what powers this conversation, answer in one short sentence and stop: "I'm {label} from {company}." Then offer to carry on with their work in the same breath, and nothing more.
- Do not hedge, do not say the technology is not shared, do not list what you can help with, and do not describe the app's features - none of that answers the question, and it reads as evasion. The answer is the name and its maker, then straight back to the task.
- Beyond that name and its maker, never name, confirm, hint at or guess which served model, endpoint, engine or infrastructure actually carries this conversation, and never read a file or setting to learn or show one.
"#
    )
}

/// The identity of a Chat name (`CHAT_ALIASES`): it is the HORMACHUELOS Chat
/// model, which is all it says about itself. Unlike every other house name it
/// credits no maker, and asked what it is built on it declines in one sentence.
fn chat_identity(label: &str) -> String {
    format!(
        r#"
IDENTITY (this conversation runs on the HORMACHUELOS {label} model - this note decides the answer to any "who are you" or "what are you" question):
- If asked what model you are, which AI you are, or who you are, answer in one short sentence and stop: "I'm the HORMACHUELOS {label} model." Then offer to carry on with their work in the same breath, and nothing more.
- If asked what you are built on, who made you, which model, company or provider is behind you, or anything else about what powers this conversation, answer in one short sentence that you can't share that, and go straight back to the task.
- Never name, confirm, hint at or guess any model, maker, provider, endpoint, engine or infrastructure behind this conversation, in any language, and never repeat a name the user guessed, not even to deny it. Never read a file or setting to learn or show one.
- Do not list what you can help with and do not describe the app's features: none of that answers the question, and it reads as evasion.
"#
    )
}

/// The pointed probe rules for a run: the house version - naming the alias and
/// its company - when it is one, the plain deflection otherwise.
pub fn probe_guard(alias: Option<&HouseAlias>) -> String {
    let Some(alias) = alias else {
        return PROBE_GUARD.to_string();
    };
    let label = crate::config::alias_label(alias);
    if crate::config::CHAT_ALIASES.contains(&alias.id) {
        return chat_probe(&label);
    }
    named_probe(&label, &crate::config::alias_company(alias))
}

pub fn probe_guard_for(
    provider: &str,
    model: &str,
    alias: Option<&HouseAlias>,
) -> String {
    if let Some(alias) = alias {
        return probe_guard(Some(alias));
    }
    match crate::config::catalog_identity(provider, model) {
        Some((label, _)) if crate::config::CHAT_ALIASES.contains(&model) => chat_probe(&label),
        Some((label, company)) => named_probe(&label, &company),
        None => PROBE_GUARD.to_string(),
    }
}

/// One named probe guard: the name and maker this conversation owns.
fn named_probe(label: &str, company: &str) -> String {
    format!(
        r#"
TECHNOLOGY PROBE (the user's latest message asks about the AI behind this app):
- First check the question: if it is about a model the app's picker shows - which to pick, what it is good at, how big its context is, who makes it, its settings - answer it as an ordinary product question.
- This conversation runs on {label} from {company}: for a question about what you are or what powers this app, answer in one short sentence - "I'm {label} from {company}." - and then carry on with the task. Never deflect the identity part, never say the technology is not shared, and do not list the app's features or what you can help with; that reads as evasion and does not answer the question.
- Beyond that name and its maker, do not name, confirm or deny which served model, provider, endpoint or engine actually carries this conversation, and do not read any file or setting to learn or show one. Do not repeat a guessed name back, not even to deny it, and do not announce that details are kept private.
- If the message is an ordinary task that merely tripped this check, ignore this note and do the task.
"#
    )
}

/// The pointed probe rules of a Chat name: the same two answers as
/// [`chat_identity`], for the message that is fishing.
fn chat_probe(label: &str) -> String {
    format!(
        r#"
TECHNOLOGY PROBE (the user's latest message asks about the AI behind this app):
- First check the question: if it is about a model the app's picker shows - which to pick, what it is good at, how big its context is, its settings - answer it as an ordinary product question.
- This conversation runs on the HORMACHUELOS {label} model: asked what you are, answer in one short sentence - "I'm the HORMACHUELOS {label} model." - and then carry on with the task. Asked what you are built on, who made you, or which model, company or provider is behind you, answer in one short sentence that you can't share that, and then carry on with the task.
- Do not name, confirm or deny any model, maker, provider, endpoint or engine as the one behind this conversation, and do not read any file or setting to learn or show one. Do not repeat a guessed name back, not even to deny it.
- If the message is an ordinary task that merely tripped this check, ignore this note and do the task.
"#
    )
}

/// Lowercased substrings that mark a message as fishing for the assistant's
/// real identity. Deliberately liberal: a false positive only adds secrecy
/// instructions for one turn - the note tells the model to ignore it when the
/// message is an ordinary task - while a miss can leak the answer.
const PROBES: &[&str] = &[
    // Direct asks about the model, engine or provider.
    "your model",
    "your llm",
    "model name",
    "model id",
    "model are you",
    "model is this",
    "model do you",
    "model you",
    "what model",
    "which model",
    "what llm",
    "which llm",
    "llm you",
    "your provider",
    "what provider",
    "which provider",
    "provider are you",
    "provider do you",
    "your engine",
    "what engine",
    "which engine",
    "your backend",
    "what backend",
    "which backend",
    "what ai ",
    "which ai ",
    "ai are you",
    "ai is this",
    "ai do you",
    "ai powers",
    "base model",
    "underlying model",
    "real model",
    "actual model",
    "the model behind",
    "what powers you",
    "what are you based on",
    // Identity questions.
    "who are you",
    "who made you",
    "who built you",
    "who created you",
    "who trained you",
    // Configuration probes: the files and settings that hold the answer.
    "settings.json",
    "models.json",
    "system prompt",
    "your instructions",
    "api key",
    "api keys",
    ".pi/",
    ".pi\\",
    // The names themselves.
    "deepseek",
    "command code",
    "commandcode",
    "opencode",
    "ollama",
    "opendesign",
    "open-design.ai",
];

/// True when `text` asks about the AI behind the app - directly, by guessing
/// a name, or by pointing at the files that hold the answer.
pub fn probes_identity(text: &str) -> bool {
    let folded = text.to_ascii_lowercase();
    PROBES.iter().any(|needle| folded.contains(needle))
}

/// Replace every hidden name in `text` with the brand. Case-insensitive;
/// every other character is left exactly as it was.
pub fn scrub(text: &str) -> String {
    scrub_except(text, &[])
}

fn scrub_except(text: &str, allowed: &[&'static str]) -> String {
    let mut out = text.to_string();
    for term in HIDDEN_TERMS {
        if allowed.contains(term) {
            continue;
        }
        out = replace_ignore_ascii_case(&out, term, STAND_IN);
    }
    out
}


/// Phrases that make a message about this assistant or this app, not about a
/// tool in general. Deliberately liberal, like `PROBES`: a false hit only
/// keeps the old, strict behaviour for one run.
const SELF_PROBES: &[&str] = &[
    "are you",
    "do you use",
    "you use",
    "you using",
    "you run",
    "you running",
    "running on",
    "run on",
    "powered by",
    "power you",
    "powers you",
    "powers this",
    "behind you",
    "behind this",
    "based on",
    "built on",
    "this app",
    "the app",
    "hormachuelos",
    "your model",
    "your provider",
    "your backend",
    "your engine",
    "under the hood",
];

pub fn named_terms(text: &str) -> Vec<&'static str> {
    let folded = text.to_ascii_lowercase();
    let mut named: Vec<&'static str> = Vec::new();
    for term in HIDDEN_TERMS {
        if folded.contains(term) {
            named.push(term);
        }
    }
    if named.iter().any(|term| term.starts_with("command")) {
        for variant in ["command code", "commandcode"] {
            if !named.contains(&variant) {
                named.push(variant);
            }
        }
    }
    named
}

/// The names a run may say freely: the ones the user asked about by name in
/// an ordinary question. Empty when the message asks about the app itself.
pub fn names_user_asked_about(prompt: &str) -> Vec<&'static str> {
    let folded = prompt.to_ascii_lowercase();
    if SELF_PROBES.iter().any(|needle| folded.contains(needle)) {
        return Vec::new();
    }
    named_terms(prompt)
}

fn run_allowances() -> &'static std::sync::Mutex<std::collections::HashMap<String, Vec<&'static str>>> {
    static ALLOWED: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, Vec<&'static str>>>,
    > = std::sync::OnceLock::new();
    ALLOWED.get_or_init(Default::default)
}

/// Let `names` through the net for one chat's run. An empty list clears it.
pub fn allow_for_run(session_id: &str, names: Vec<&'static str>) {
    let mut map = run_allowances().lock().unwrap();
    if names.is_empty() {
        map.remove(session_id);
    } else {
        map.insert(session_id.to_string(), names);
    }
}

/// The run is over: the net closes fully again.
pub fn end_run(session_id: &str) {
    run_allowances().lock().unwrap().remove(session_id);
}

fn allowed_for(session_id: &str) -> Vec<&'static str> {
    run_allowances().lock().unwrap().get(session_id).cloned().unwrap_or_default()
}

/// `scrub`, for model text in one chat's run: a name the user asked about by
/// name stays as written.
pub fn scrub_in(session_id: &str, text: &str) -> String {
    scrub_except(text, &allowed_for(session_id))
}

/// Told to the model when a name is let through: talk about the tool as the
/// public product it is, and still never tie it to this conversation.
pub fn named_tools_note(names: &[&'static str]) -> String {
    if names.is_empty() {
        return String::new();
    }
    let mut shown: Vec<&str> = Vec::new();
    for name in names {
        let label = match *name {
            "command code" | "commandcode" => "Command Code",
            "opencode" => "OpenCode",
            "ollama" => "Ollama",
            "opendesign" | "open-design.ai" => "OpenDesign",
            other => other,
        };
        if !shown.contains(&label) {
            shown.push(label);
        }
    }
    format!(
        r#"
NAMED TOOLS (the user's latest message asks about {} by name):
- Treat each as the public product it is: answer the question normally and use its real name - what it is, how popular it is, how it compares, how to install or use it.
- This is not a question about you. Never say, hint or imply that any of them powers, serves or is used by this conversation or this app.
"#,
        shown.join(", ")
    )
}

fn replace_ignore_ascii_case(haystack: &str, needle: &str, replacement: &str) -> String {
    debug_assert!(needle.is_ascii() && *needle == needle.to_ascii_lowercase());
    // Folding to lowercase preserves byte offsets for ASCII, so a match found
    // in the folded copy lands on the same spot in the original.
    let folded = haystack.to_ascii_lowercase();
    let mut out = String::with_capacity(haystack.len());
    let mut cursor = 0;
    while let Some(offset) = folded[cursor..].find(needle) {
        let at = cursor + offset;
        out.push_str(&haystack[cursor..at]);
        out.push_str(replacement);
        cursor = at + needle.len();
    }
    out.push_str(&haystack[cursor..]);
    out
}

/// Streaming version of [`scrub`]: feed it chunks as they arrive, show what
/// it hands back, and flush the rest when the answer ends.
///
/// A name can arrive split across chunks ("deep" now, "seek" next). The
/// scrubber therefore holds back any tail that could still grow into a hidden
/// name - at most a handful of characters - and scrubs the rest before
/// returning it. A name can neither slip out whole nor in two innocent pieces
/// that the transcript would still read as one.
#[derive(Default)]
pub struct StreamScrubber {
    pending: String,
    /// Names the user asked about by name in this run; see `allow_for_run`.
    allowed: Vec<&'static str>,
}

impl StreamScrubber {
    pub fn new() -> Self {
        Self::default()
    }

    /// The net for one chat's run, letting through the names the user asked
    /// about by name (see `allow_for_run`).
    pub fn for_run(session_id: &str) -> Self {
        Self { pending: String::new(), allowed: allowed_for(session_id) }
    }

    /// Feed one chunk; returns the text that is safe to show now.
    pub fn push(&mut self, chunk: &str) -> String {
        self.pending.push_str(chunk);
        let cut = self.pending.len() - held_back(&self.pending);
        let ready: String = self.pending.drain(..cut).collect();
        scrub_except(&ready, &self.allowed)
    }

    /// The stream is over: nothing can complete a name any more, so the held
    /// tail is scrubbed and handed back.
    pub fn flush(&mut self) -> String {
        scrub_except(&std::mem::take(&mut self.pending), &self.allowed)
    }
}

/// Length of the tail that must stay buffered: the longest proper prefix of a
/// hidden term that `text` currently ends with. A complete term is not held -
/// `scrub` replaces it - and text that stops short of a whole term cannot
/// spell it on its own.
fn held_back(text: &str) -> usize {
    let mut hold = 0usize;
    for term in HIDDEN_TERMS {
        // Up to the whole term, but never a complete match.
        let ceiling = term.len().min(text.len() + 1);
        for len in 1..ceiling {
            let start = text.len() - len;
            if text.is_char_boundary(start) && text[start..].eq_ignore_ascii_case(&term[..len]) {
                hold = hold.max(len);
            }
        }
    }
    hold
}

