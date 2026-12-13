//! Research reports on the Chat side: the list of pages the helpers read, and
//! the APA 7 web-page citations the report cites them by.
//!
//! Every page a helper reads is recorded once and handed back with a tag
//! (`S1`, `S2`, ...). The writer cites by tag; the app turns a tag into an
//! in-text citation and adds the References list, so the student never sees a
//! tag. Pages from hosts that make poor sources (forums, homework sites, social
//! media, Wikipedia) get no tag and are marked as leads only.
//!
//! APA's own labels (`n.d.`, `et al.`, `&`) stay in English in every report
//! language.

use crate::link_guard::normal;
use crate::page_reader::{cut_chars, META_CHARS};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};
use url::Url;

/// How long the report should be.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Length {
    Short,
    Standard,
    Long,
}

/// How in-text citations and the source list at the end of a report are formatted.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CitationStyle {
    #[default]
    Apa,
    Mla,
    Chicago,
    Ieee,
}

impl CitationStyle {
    pub fn from_wire(raw: Option<&str>) -> Self {
        match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
            Some("mla") => Self::Mla,
            Some("chicago") => Self::Chicago,
            Some("ieee") => Self::Ieee,
            _ => Self::Apa,
        }
    }

    /// Heading printed above the final source list.
    pub fn heading(self) -> &'static str {
        match self {
            Self::Mla => "Works Cited",
            Self::Chicago => "Bibliography",
            Self::Apa | Self::Ieee => "References",
        }
    }
}

impl Length {
    /// The word the app sends for a length.
    pub fn from_wire(value: &str) -> Option<Length> {
        match value {
            "short" => Some(Length::Short),
            "standard" => Some(Length::Standard),
            "long" => Some(Length::Long),
            _ => None,
        }
    }

    /// About how many words the report runs.
    pub fn words(self) -> u32 {
        match self {
            Length::Short => 1000,
            Length::Standard => 1500,
            Length::Long => 2000,
        }
    }
}

/// A page a helper read.
#[derive(Clone, Debug, Default)]
pub struct Source {
    /// `S1`, `S2`, ... over citable pages; empty for a page that is never cited.
    pub tag: String,
    /// The address after redirects.
    pub url: String,
    pub title: Option<String>,
    pub site: Option<String>,
    /// As the page wrote them.
    pub authors: Vec<String>,
    /// As the page wrote it.
    pub date: Option<String>,
    pub citable: bool,
    /// `a`, `b`, ... when another citable source has the same in-text author
    /// and year. Only `ResearchRun::lettered` sets it: which sources are twins
    /// is known only once every page has been read.
    pub year_letter: Option<char>,
}

/// Hosts that are never cited: a host matches when it equals one of these or
/// ends with `.` and one of these. Their pages still help as leads.
pub const NEVER_CITED: &[&str] = &[
    "wikipedia.org",
    "brainly.com",
    "brainly.ph",
    "brainly.in",
    "quora.com",
    "reddit.com",
    "coursehero.com",
    "studocu.com",
    "scribd.com",
    "slideshare.net",
    "pinterest.com",
    "pinterest.ph",
    "facebook.com",
    "fb.com",
    "tiktok.com",
    "x.com",
    "twitter.com",
    "youtube.com",
    "youtu.be",
];

const LEADS_ONLY: &str = "For leads only: do not cite this page.";

/// Whether a page at this address may be cited.
pub fn citable(url: &str) -> bool {
    let url = url.trim();
    let parsed = Url::parse(url).or_else(|_| Url::parse(&format!("https://{url}")));
    let Some(host) = parsed.ok().and_then(|u| u.host_str().map(|h| h.trim_end_matches('.').to_string())) else {
        return true;
    };
    !NEVER_CITED.iter().any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

/// The pages one research run has read. Helpers running at the same time share
/// one run.
pub struct ResearchRun {
    length: Length,
    style: CitationStyle,
    sources: Mutex<Vec<Source>>,
    cites: Mutex<CiteStream>,
    /// The stream as `mark` last saw it, for `rewind`.
    marked: Mutex<Option<CiteStream>>,
}

impl ResearchRun {
    pub fn new(length: Length) -> Self {
        Self::new_with_style(length, CitationStyle::Apa)
    }

    pub fn new_with_style(length: Length, style: CitationStyle) -> Self {
        ResearchRun {
            length,
            style,
            sources: Mutex::new(Vec::new()),
            cites: Mutex::new(CiteStream::default()),
            marked: Mutex::new(None),
        }
    }

    pub fn length(&self) -> Length {
        self.length
    }

    fn sources(&self) -> MutexGuard<'_, Vec<Source>> {
        self.sources.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Records the page a successful `read_page` returned, once (the same page
    /// keeps its first tag), and returns the same JSON with `"source"` added:
    /// the tag, or `null` and a note for a page that is never cited. Content
    /// that is not a page comes back unchanged.
    pub fn tag_page(&self, content: &str) -> String {
        let Ok(Value::Object(mut page)) = serde_json::from_str::<Value>(content) else {
            return content.to_string();
        };
        let Some(url) = text(&page, "url") else { return content.to_string() };
        let key = address_key(&url);
        let (tag, cited) = {
            let mut list = self.sources();
            match list.iter().position(|s| address_key(&s.url) == key) {
                Some(i) => (list[i].tag.clone(), list[i].citable),
                None => {
                    let cited = citable(&url);
                    let tag = if cited { format!("S{}", list.iter().filter(|s| s.citable).count() + 1) } else { String::new() };
                    list.push(Source {
                        tag: tag.clone(),
                        url,
                        title: short_text(&page, "title"),
                        site: short_text(&page, "site"),
                        authors: page
                            .get("authors")
                            .and_then(Value::as_array)
                            .into_iter()
                            .flatten()
                            .filter_map(Value::as_str)
                            .map(str::trim)
                            .filter(|a| !a.is_empty())
                            .map(str::to_string)
                            .collect(),
                        date: text(&page, "date"),
                        citable: cited,
                        year_letter: None,
                    });
                    (tag, cited)
                }
            }
        };
        if cited {
            page.insert("source".into(), Value::String(tag));
        } else {
            page.insert("source".into(), Value::Null);
            page.insert("note".into(), Value::String(LEADS_ONLY.into()));
        }
        Value::Object(page).to_string()
    }

    /// How many pages can be cited so far.
    pub fn citable_count(&self) -> usize {
        self.sources().iter().filter(|s| s.citable).count()
    }

    /// The citable sources in References order, each carrying the letter that
    /// tells it from a twin (the same in-text author and year). Twins are
    /// counted among the `noted` tags only (`None`: every citable page): the
    /// lead sees the helpers' notes and no more, so a page they do not carry is
    /// never cited, and must not leave its twin a lone `-b`.
    fn lettered(&self, noted: Option<&HashSet<String>>) -> Vec<Source> {
        let mut list: Vec<Source> = self.sources().iter().filter(|s| s.citable).cloned().collect();
        // The first element, then year (undated first), then title, so ties are APA-correct and the same every run.
        list.sort_by_cached_key(|s| {
            let shown = shown(s);
            (sort_key(&lead(&shown).reference()), s.date.as_deref().and_then(year_of), sort_key(shown.title.as_deref().unwrap_or_default()))
        });
        // shortcut: a suffix is kept even when its twin is cited in no sentence; upgrade if teachers complain.
        let twins: Vec<Option<(String, String)>> = (list.iter())
            .map(|s| noted.map_or(true, |tags| tags.contains(&s.tag)).then(|| (lead(&shown(s)).cite(), year_label(s))))
            .collect();
        let mut placed: HashMap<&(String, String), usize> = HashMap::new();
        for (source, key) in list.iter_mut().zip(&twins) {
            let Some(key) = key else { continue };
            let n = placed.entry(key).or_insert(0);
            if twins.iter().flatten().filter(|k| *k == key).count() > 1 {
                source.year_letter = Some((b'a' + (*n % 26) as u8) as char);
            }
            *n += 1;
        }
        list
    }

    fn cites(&self) -> MutexGuard<'_, CiteStream> {
        self.cites.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Ends the research: the source list is fixed from here, and `stream`
    /// turns tags into citations. `notes` are the helpers' notes the lead is
    /// given (heading, whether it found anything, the notes).
    pub fn start_writing(&self, notes: &[(String, bool, String)]) {
        let noted: HashSet<String> = notes.iter().flat_map(|(_, _, text)| tags_noted(text)).collect();
        let sources = self.lettered(Some(&noted));
        *self.cites() = CiteStream { writing: true, style: self.style, sources, at_line_start: true, ..CiteStream::default() };
    }

    /// One chunk of the report. Before `start_writing` it comes back as it is;
    /// after, closed tags become citations, and what may still become a tag
    /// (a `[`) or end the report (a heading) is held back until a later chunk
    /// settles it. The spaces and newlines a chunk ends with are held back too,
    /// and come out first in the next chunk: a tag dropped there takes the
    /// spaces before it with it.
    pub fn stream(&self, text: &str) -> String {
        let mut cites = self.cites();
        if !cites.writing {
            return text.to_string();
        }
        let mut out = std::mem::take(&mut cites.held);
        for c in text.chars() {
            cites.feed(c, &mut out);
        }
        cites.held = out.split_off(out.trim_end().len());
        cites.shown.push_str(&out);
        out
    }

    /// The report as `stream` has sent it so far, None before
    /// `start_writing`; with what `finish` then returns, it is the whole
    /// report the student saw. Read it before `finish`, which clears it.
    pub fn shown(&self) -> Option<String> {
        let cites = self.cites();
        cites.writing.then(|| cites.shown.clone())
    }

    /// Remembers where the stream stands, for `rewind`. A new reply starts here
    /// (the first, or the one made again after a cut stream), and no reply
    /// finishes a tag an earlier one was cut inside: that `[S1` goes, so it can
    /// never show.
    pub fn mark(&self) {
        let mut cites = self.cites();
        cites.bracket.clear();
        *self.marked.lock().unwrap_or_else(|e| e.into_inner()) = Some(cites.clone());
    }

    /// Puts the stream back where `mark` left it, for a reply the app threw
    /// away: what it showed, cited or held is gone. Without a mark, nothing.
    pub fn rewind(&self) {
        let mark = self.marked.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(mark) = mark {
            *self.cites() = mark;
        }
    }

    /// Notes as the student sees them: each tag a link to its page, a tag
    /// that names no page gone.
    pub fn linked(&self, notes: &str) -> String {
        link_tags(notes, &self.sources())
    }

    /// What the stream still holds (its trailing whitespace goes), then the
    /// References list of the sources the report cited (nothing, if it cited
    /// none). The writing is over after it: a second call gives nothing.
    pub fn finish(&self) -> String {
        let mut cites = self.cites();
        let mut out = std::mem::take(&mut cites.held);
        if is_own_list(&cites.head) {
            cites.head.clear();
        }
        cites.release_head(&mut out);
        cites.flush_group(&mut out);
        cites.bracket.clear(); // an unclosed tag is dropped
        out.truncate(out.trim_end().len());
        let style = cites.style;
        let cited: Vec<String> = if style == CitationStyle::Ieee {
            (cites.cite_order.iter().enumerate())
                .filter_map(|(i, tag)| {
                    cites.sources.iter().find(|s| &s.tag == tag).map(|s| format!("[{}] {}", i + 1, reference_in(s, style)))
                })
                .collect()
        } else {
            cites.sources.iter().filter(|s| cites.cited.contains(&s.tag)).map(|s| reference_in(s, style)).collect()
        };
        if !cited.is_empty() {
            out.push_str("\n\n## ");
            out.push_str(style.heading());
            out.push_str("\n\n");
            out.push_str(&cited.join("\n\n"));
        }
        *cites = CiteStream::default();
        out
    }

    /// What the helpers found, as markdown for a report that stopped before it
    /// was written: a section per heading, each tag a link to its page. Empty
    /// when there are no notes.
    pub fn notes_on_stop(&self, notes: &[(String, String)]) -> String {
        let sources = self.sources();
        let parts: Vec<String> = notes
            .iter()
            .filter(|(_, text)| !text.trim().is_empty())
            .map(|(heading, text)| format!("### {heading}\n\n{}", link_tags(text.trim(), &sources)))
            .collect();
        if parts.is_empty() {
            return String::new();
        }
        format!("Notes gathered before the report stopped:\n\n{}", parts.join("\n\n"))
    }
}

/// A non-empty, trimmed string field of a page.
fn text(page: &Map<String, Value>, key: &str) -> Option<String> {
    page.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// A title or site name of a page, cut to `META_CHARS`. A hostile page's is as long as it likes, and
/// cleaning one for the References costs more than its length (quadratic: hours at 5 MB, under the
/// lock Stop waits on).
fn short_text(page: &Map<String, Value>, key: &str) -> Option<String> {
    text(page, key).map(|name| cut_chars(&name, META_CHARS).trim_end().to_string())
}

/// What decides that two addresses are the same page.
fn address_key(url: &str) -> String {
    normal(url).unwrap_or_else(|| url.to_string())
}

// ---------------------------------------------------------------------------
// Authors

/// Words a name may start with that belong to the surname.
const PARTICLES: &[&str] = &["de", "del", "dela", "delos", "la", "las", "san", "santa", "sta.", "van", "von", "da", "dos", "di", "du", "le"];

/// Words that mark an author as an organization.
const ORG_WORDS: &[&str] = &[
    "department", "agency", "authority", "administration", "office", "bureau", "commission", "council", "institute",
    "university", "college", "school", "association", "foundation", "organization", "organisation", "ministry",
    "company", "corporation", "inc", "ltd", "news", "network", "team", "staff", "editors", "editorial", "group",
    "center", "centre", "society", "service", "daily", "times", "post", "star", "journal", "gazette", "herald", "tribune",
    "bulletin", "inquirer", "magazine", "press", "media", "online", "nations", "bank", "fund", "program", "programme",
    "project", "unit", "division", "board", "coalition", "alliance", "federation", "union", "party", "club", "hospital",
    "library", "museum", "church", "province", "city", "municipality", "government", "republic", "senate", "congress",
    "court", "corp", "llc", "health", "public", "services", "survey", "archive",
];

/// Degrees and titles written after a name; compared exactly, with dots left out
/// (`Ph.D.` is `PhD`; `Ma.` is Maria, not `MA`).
const CREDENTIALS: &[&str] = &["PhD", "MD", "MA", "MS", "MBA", "RN", "Esq", "PI"];

/// Leading words that say who wrote a page, not who the author is.
const LEAD_INS: &[&str] = &["written by ", "compiled by ", "reported by ", "edited by ", "posted by ", "by ", "ni "];

/// Titles and roles in front of a name, compared in any case and without their dot.
const HONORIFICS: &[&str] = &["dr", "prof", "professor", "atty", "engr", "hon", "mr", "mrs", "ms", "sir"];

/// One author: a person by surname, given name, and initials, or an organization as written.
#[derive(Debug, PartialEq)]
enum Author {
    Person { surname: String, given: String, initials: String, suffix: Option<String> },
    Org(String),
}

impl Author {
    /// How APA's References list writes the author (`Surname, I.`).
    fn reference(&self) -> String {
        match self {
            Author::Person { surname, initials, suffix: None, .. } => format!("{surname}, {initials}"),
            Author::Person { surname, initials, suffix: Some(suffix), .. } => format!("{surname}, {initials}, {suffix}"),
            Author::Org(name) => name.clone(),
        }
    }

    /// Inverted with full given name, for MLA and Chicago first authors (`Surname, Given`).
    fn inverted_full(&self) -> String {
        match self {
            Author::Person { surname, given, suffix: None, .. } => format!("{surname}, {given}"),
            Author::Person { surname, given, suffix: Some(suffix), .. } => format!("{surname}, {given}, {suffix}"),
            Author::Org(name) => name.clone(),
        }
    }

    /// Forward with full given name, for MLA/Chicago subsequent authors (`Given Surname`).
    fn forward_full(&self) -> String {
        match self {
            Author::Person { surname, given, suffix: None, .. } => format!("{given} {surname}"),
            Author::Person { surname, given, suffix: Some(suffix), .. } => format!("{given} {surname}, {suffix}"),
            Author::Org(name) => name.clone(),
        }
    }

    /// Initials before surname, for IEEE (`I. Surname`).
    fn forward_initial(&self) -> String {
        match self {
            Author::Person { surname, initials, suffix: None, .. } => format!("{initials} {surname}"),
            Author::Person { surname, initials, suffix: Some(suffix), .. } => format!("{initials} {surname}, {suffix}"),
            Author::Org(name) => name.clone(),
        }
    }

    /// How an in-text citation names the author.
    fn cite(&self) -> String {
        match self {
            Author::Person { surname, .. } => surname.clone(),
            Author::Org(name) => name.clone(),
        }
    }
}

/// `Jr.`, `Sr.`, `II`, `III` or `IV` in the form APA prints it.
fn suffix_of(word: &str) -> Option<String> {
    match word.trim_end_matches('.').to_lowercase().as_str() {
        "jr" => Some("Jr.".into()),
        "sr" => Some("Sr.".into()),
        s @ ("ii" | "iii" | "iv") => Some(s.to_uppercase()),
        _ => None,
    }
}

fn is_particle(words: &[&str], i: usize) -> bool {
    let w = words[i].to_lowercase();
    PARTICLES.contains(&w.as_str()) || (w == "los" && i > 0 && words[i - 1].eq_ignore_ascii_case("de"))
}

fn is_org_word(word: &str) -> bool {
    let w = word.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
    ORG_WORDS.contains(&w.as_str())
}

/// Given names as initials: `Juan Miguel` is `J. M.`, `Jean-Paul` is `J.-P.`,
/// `J.K.` is `J. K.`, and two capitals such as `JC` are two initials, `J. C.`.
fn initials(given: &[&str]) -> String {
    let word = |w: &str| {
        let parts = w.split('-').map(|part| {
            let letters: Vec<char> = if part.chars().count() == 2 && part.chars().all(char::is_uppercase) {
                part.chars().collect()
            } else {
                part.split('.').filter_map(|p| p.chars().next()).collect()
            };
            letters.iter().map(|c| format!("{}.", c.to_uppercase())).collect::<Vec<_>>().join(" ")
        });
        parts.collect::<Vec<_>>().join("-")
    };
    given.iter().map(|w| word(w)).collect::<Vec<_>>().join(" ")
}

fn is_credential(word: &str) -> bool {
    CREDENTIALS.contains(&word.replace('.', "").as_str())
}

/// An author as the page wrote it, spaces collapsed, a leading byline (`By `, `Written by `,
/// `Compiled by `, the Filipino `Ni `, any case; and the `the` after it) and the honorifics
/// (`Dr.`, `Prof`, `Atty.`) in front of a name taken off.
fn clean_name(raw: &str) -> String {
    let raw = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut name = raw.as_str();
    if let Some(lead) = LEAD_INS.iter().find(|&&lead| name.get(..lead.len()).is_some_and(|start| start.eq_ignore_ascii_case(lead))) {
        name = &name[lead.len()..];
        if name.get(..4).is_some_and(|start| start.eq_ignore_ascii_case("the ")) {
            name = &name[4..];
        }
    }
    while let Some((first, rest)) = name.split_once(' ') {
        if !HONORIFICS.contains(&first.trim_end_matches('.').to_lowercase().as_str()) {
            break;
        }
        name = rest;
    }
    name.to_string()
}

/// Each word with a capital first letter and the rest lowercase (`DELA CRUZ` is `Dela Cruz`,
/// `SMITH-JONES` is `Smith-Jones`).
fn title_case(text: &str) -> String {
    let mut start = true;
    text.chars()
        .map(|c| {
            let cased = if start { c.to_uppercase().collect::<String>() } else { c.to_lowercase().collect() };
            start = !c.is_alphanumeric();
            cased
        })
        .collect()
}

/// A surname written in capitals (`FINEMAN`) as APA prints it (`Fineman`): only when every word of the
/// name is in capitals and the surname has more than 2 letters. A particle or a word in mixed case
/// leaves it as written.
fn unshout(surname: String, words: &[&str]) -> String {
    let shouted = words.iter().all(|w| !w.chars().any(char::is_lowercase)) && surname.chars().filter(|c| c.is_alphabetic()).count() > 2;
    if shouted {
        title_case(&surname)
    } else {
        surname
    }
}

/// An acronym: 3 or more letters, all uppercase, no dots. Two capitals are
/// usually initials (`JC Gotinga`).
fn is_acronym(word: &str) -> bool {
    word.chars().filter(|c| c.is_alphabetic()).count() >= 3 && !word.contains('.') && !word.chars().any(char::is_lowercase)
}

/// Given names kept readable alongside initials (`MARIA` in an all-caps byline
/// unshouts to `Maria`, while short initials like `JC` or `J. M.` stay as written).
fn given_name(parts: &[&str], whole: &[&str]) -> String {
    let all_caps = whole.iter().all(|w| !w.chars().any(char::is_lowercase));
    parts
        .iter()
        .map(|w| {
            if all_caps && !w.contains('.') && w.chars().filter(|c| c.is_alphabetic()).count() > 2 {
                title_case(w)
            } else {
                (*w).to_string()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn parse_author(raw: &str) -> Author {
    let raw = clean_name(raw);
    let (head, tail) = raw.split_once(',').unwrap_or((raw.as_str(), ""));
    let parts: Vec<Vec<&str>> = tail.split(',').map(|part| part.split_whitespace().collect()).collect();
    // `Rappler, Inc.`: the comma sets off a company form.
    if parts.iter().flatten().any(|w| is_org_word(w)) {
        return Author::Org(raw);
    }
    // After a one-word surname the first part is the given name or initials (`Cruz, M.D.`), never
    // a degree; elsewhere a degree (`Jane Doe, PhD`, `Doe, Jane, MD`) is dropped.
    let one_word_head = head.split_whitespace().count() < 2;
    let tail: Vec<&str> = (parts.iter().enumerate())
        .flat_map(|(i, part)| part.iter().copied().filter(move |w| !is_credential(w) || (one_word_head && i == 0)))
        .collect();
    let mut suffix = tail.iter().find_map(|w| suffix_of(w));
    let given: Vec<&str> = tail.into_iter().filter(|w| suffix_of(w).is_none()).collect();
    // Already written `Surname, Given`.
    // shortcut: any `A, B` name is a person, so an organization written with a comma
    // ("Statistics Authority, Manila") is misread; upgrade if that shows up.
    if !given.is_empty() && !head.trim().is_empty() {
        let name: Vec<&str> = head.split_whitespace().chain(given.iter().copied()).collect();
        return Author::Person {
            surname: unshout(head.trim().to_string(), &name),
            given: given_name(&given, &name),
            initials: initials(&given),
            suffix,
        };
    }
    // `Juan Dela Cruz`, or `John Smith, Jr.` where the comma only sets off the suffix.
    let mut words: Vec<&str> = head.split(' ').collect();
    if words.len() > 1 {
        if let Some(s) = words.last().and_then(|w| suffix_of(w)) {
            suffix = Some(s);
            words.pop();
        }
    }
    let last = words.len() - 1;
    let particle = |i: usize| i < last && is_particle(&words, i);
    let names = (0..words.len()).filter(|&i| !particle(i)).count();
    // An acronym (`UNICEF Philippines`) beside an ordinary lowercase word is an organization. Not a
    // shouted surname at the end (`Maria SANTOS`), a particle, or all capitals alone.
    let ordinary = |j: usize| !particle(j) && words[j].chars().any(char::is_lowercase);
    let acronym = (0..last).any(|i| !particle(i) && is_acronym(words[i]) && (0..words.len()).any(|j| j != i && ordinary(j)));
    let person = (2..=4).contains(&names)
        && words.iter().enumerate().all(|(i, w)| particle(i) || (w.starts_with(char::is_uppercase) && !w.chars().any(|c| c.is_ascii_digit())))
        && !words.iter().any(|w| is_org_word(w))
        && !acronym;
    if !person {
        return Author::Org(raw);
    }
    let mut start = last;
    while start > 0 && particle(start - 1) {
        start -= 1;
    }
    Author::Person {
        surname: unshout(words[start..].join(" "), &words),
        given: given_name(&words[..start], &words),
        initials: initials(&words[..start]),
        suffix,
    }
}

/// Author list formatted according to the requested citation style.
fn author_list_in(authors: &[Author], style: CitationStyle) -> String {
    match style {
        CitationStyle::Apa => {
            let names: Vec<String> = authors.iter().map(Author::reference).collect();
            match names.as_slice() {
                [] => String::new(),
                [a] => a.clone(),
                [a, b] => format!("{a}, & {b}"),
                [rest @ .., last] if names.len() <= 20 => format!("{}, & {last}", rest.join(", ")),
                [.., last] => format!("{}, . . . {last}", names[..19].join(", ")),
            }
        }
        CitationStyle::Mla => match authors {
            [] => String::new(),
            [a] => a.inverted_full(),
            [a, b] => format!("{}, and {}", a.inverted_full(), b.forward_full()),
            [a, ..] => format!("{}, et al.", a.inverted_full()),
        },
        CitationStyle::Chicago => match authors {
            [] => String::new(),
            [a] => a.inverted_full(),
            [a, b] => format!("{}, and {}", a.inverted_full(), b.forward_full()),
            [a, rest @ .., last] if authors.len() <= 10 => {
                let middle: Vec<String> = rest.iter().map(Author::forward_full).collect();
                format!("{}, {}, and {}", a.inverted_full(), middle.join(", "), last.forward_full())
            }
            [a, rest @ ..] => {
                let first_six: Vec<String> = rest.iter().take(6).map(Author::forward_full).collect();
                format!("{}, {}, et al.", a.inverted_full(), first_six.join(", "))
            }
        },
        CitationStyle::Ieee => {
            let names: Vec<String> = authors.iter().map(Author::forward_initial).collect();
            match names.as_slice() {
                [] => String::new(),
                [a] => a.clone(),
                [a, b] => format!("{a} and {b}"),
                [rest @ .., last] if names.len() <= 6 => format!("{}, and {last}", rest.join(", ")),
                [first, ..] => format!("{first} et al."),
            }
        }
    }
}

// ---------------------------------------------------------------------------
// What a page shows

/// What a reference shows of a page once its title, site name and authors are cleaned.
struct Shown {
    /// The page title without the site's name; `None` when no title worth printing is left.
    title: Option<String>,
    /// The site name the page gave, or the one its title ended with; never a host.
    site: Option<String>,
    /// The authors that are people or organizations, not site accounts or file-name junk.
    authors: Vec<String>,
    /// APA's bracketed description, which stands where a missing title would.
    kind: &'static str,
    /// The host without `www.`.
    host: String,
}

/// What sets a part off in a title or a site name: these, or a run of 3 or more `-`.
const SEPARATORS: [&str; 5] = [" | ", " - ", " \u{2013} ", " \u{2014} ", "\u{ff5c}"];

/// File extensions a title or an address may end in.
const EXTENSIONS: [&str; 15] = ["pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "txt", "htm", "html", "php", "asp", "aspx", "xml", "odt"];

/// Titles that name no page, as lowercase words.
const GENERIC_TITLES: [&str; 7] = ["document", "world bank document", "untitled", "powerpoint presentation", "pdf", "home", "index"];

/// Organizations whose names are two letters, which the short-author rule must not drop.
const SHORT_ORGS: [&str; 5] = ["UN", "EU", "DA", "UP", "AP"];

/// Wire services and publishers known by one word, which stay authors wherever the page is hosted (lowercase).
const ONE_WORD_ORGS: [&str; 20] = [
    "reuters", "bloomberg", "xinhua", "afp", "ap", "kyodo", "bernama", "yonhap", "eurostat", "elsevier", "springer", "wiley", "oxfam", "greenpeace",
    "rappler", "pew", "gallup", "statista", "unesco", "unicef",
];

/// Authors that are the site's own account.
const SITE_ACCOUNTS: [&str; 5] = ["admin", "administrator", "webmaster", "user", "editor"];

fn same(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// Lowercase letters and digits only: what "equal, ignoring case and punctuation" compares.
fn squash(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// The lowercase words of a text, punctuation gone.
fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect()
}

/// Whether the words of `part` stand in a row in `text`.
fn holds(text: &[String], part: &[String]) -> bool {
    !part.is_empty() && text.windows(part.len()).any(|run| run == part)
}

/// The byte span of every separator in a title or a site name.
fn separators(text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut at = 0;
    while at < text.len() {
        let rest = &text[at..];
        let dashes = rest.len() - rest.trim_start_matches('-').len();
        match SEPARATORS.iter().find(|s| rest.starts_with(**s)).map(|s| s.len()).or((dashes >= 3).then_some(dashes)) {
            Some(len) => {
                spans.push((at, at + len));
                at += len;
            }
            None => at += rest.chars().next().map_or(1, char::len_utf8),
        }
    }
    spans
}

/// The text up to its first separator.
fn first_part(text: &str) -> &str {
    separators(text).first().map_or(text, |&(start, _)| &text[..start]).trim()
}

/// A site name as a reference prints it: its tagline cut off, and none at all when a host is what is left.
fn clean_site(site: &str) -> Option<String> {
    let site = first_part(site);
    (!site.is_empty() && (site.contains(char::is_whitespace) || !site.contains('.'))).then(|| site.to_string())
}

/// What a part of a title may be called to be the site's.
struct SiteNames {
    /// Squashed: the host, its first label, the site name, each part of it, the acronyms in its brackets.
    exact: Vec<String>,
    /// The words of the site name up to its first separator.
    words: Vec<String>,
}

fn site_names(site: Option<&str>, host: &str) -> SiteNames {
    let label = squash(host.split('.').next().unwrap_or(host));
    let mut exact = vec![squash(host)];
    if label.chars().count() > 1 {
        exact.push(label);
    }
    // `CDC` in `Myths | CDC` on archive.cdc.gov.
    exact.extend(host_labels(host));
    let mut site_words = Vec::new();
    if let Some(site) = site {
        exact.push(squash(site));
        let mut start = 0;
        for (from, to) in separators(site) {
            exact.push(squash(&site[start..from]));
            start = to;
        }
        exact.push(squash(&site[start..]));
        // `PMC` in `PubMed Central (PMC)`.
        exact.extend(site.split('(').skip(1).filter_map(|rest| rest.split_once(')')).map(|(acronym, _)| squash(acronym)));
        site_words = clean_site(site).map(|s| words(&s)).unwrap_or_default();
    }
    exact.retain(|s| !s.is_empty());
    SiteNames { exact, words: site_words }
}

/// Whether a part of a title is the site: its name as it stands, or at the end of a title a longer
/// form of a name of two words or more (`Institute of Atmospheric Physics, Chinese Academy of
/// Sciences` for `Institute of Atmospheric Physics`).
fn names_site(part: &str, names: &SiteNames, at_end: bool) -> bool {
    let part = part.trim();
    let part = if part.get(..4).is_some_and(|start| start.eq_ignore_ascii_case("www.")) { &part[4..] } else { part };
    let squashed = squash(part);
    if squashed.is_empty() {
        return false;
    }
    if names.exact.contains(&squashed) {
        return true;
    }
    let part = words(part);
    at_end && names.words.len() >= 2 && part.len() <= names.words.len() + 8 && holds(&part, &names.words)
}

/// The title without the leading and trailing parts that name the site, however many there are. A
/// title is never stripped to nothing.
fn strip_site(title: &str, names: &SiteNames) -> String {
    let mut title = title.trim();
    loop {
        let spans = separators(title);
        let (Some(&(first, after_first)), Some(&(before_last, last))) = (spans.first(), spans.last()) else { break };
        let (without_head, without_tail) = (title[after_first..].trim(), title[..before_last].trim());
        if !without_tail.is_empty() && names_site(&title[last..], names, true) {
            title = without_tail;
        } else if !without_head.is_empty() && names_site(&title[..first], names, false) {
            title = without_head;
        } else {
            break;
        }
    }
    title.to_string()
}

/// A ` in: ` tail is the journal the page is in (it has a volume or an issue, or names the site): cut.
fn cut_in(title: &str, names: &SiteNames) -> String {
    if let Some((head, tail)) = title.split_once(" in: ") {
        let tail = words(tail);
        let issue = tail.iter().any(|w| w == "volume" || w == "issue");
        if !head.trim().is_empty() && (issue || holds(&tail, &names.words)) {
            return head.trim().to_string();
        }
    }
    title.to_string()
}

/// A name without the file extension it ends in.
fn without_extension(name: &str) -> &str {
    name.rsplit_once('.').filter(|(_, ext)| EXTENSIONS.contains(&ext.to_lowercase().as_str())).map_or(name, |(stem, _)| stem)
}

/// A title without a `Microsoft Word - ` or `Microsoft PowerPoint - ` start and a file extension at its end.
fn file_title(title: &str) -> String {
    let mut title = title.trim();
    for prefix in ["microsoft word - ", "microsoft powerpoint - "] {
        if title.get(..prefix.len()).is_some_and(|start| start.eq_ignore_ascii_case(prefix)) {
            title = title[prefix.len()..].trim_start();
        }
    }
    without_extension(title).trim().to_string()
}

/// A title that is a generic word, alone or with the site's name.
fn generic(title: &str, names: &SiteNames) -> bool {
    let title = words(title).join(" ");
    let site = names.words.join(" ");
    let is = |text: &str| GENERIC_TITLES.contains(&text.trim());
    is(&title) || (!site.is_empty() && [title.strip_prefix(&site), title.strip_suffix(&site)].into_iter().flatten().any(is))
}

/// A title worth printing: more than one word (one is a file name, an id or a host), not the
/// site's name, not a generic one.
fn usable(title: &str, names: &SiteNames) -> bool {
    title.split_whitespace().count() > 1 && !names.exact.contains(&squash(title)) && !generic(title, names)
}

/// One ordinary word, which still beats a bracketed description when the address gives no title.
fn lone_word(title: &str, names: &SiteNames) -> bool {
    title.chars().all(char::is_alphabetic)
        && title.starts_with(char::is_uppercase)
        && !names.exact.contains(&squash(title))
        && !generic(title, names)
}

/// One pass of decoding: `%20` and `+` become spaces, other escapes the characters they stand for.
fn decode_once(text: &str) -> String {
    let one_piece = text.replace('&', "%26").replace('=', "%3D");
    url::form_urlencoded::parse(one_piece.as_bytes()).map(|(key, value)| format!("{key}{value}")).collect()
}

/// Decoded again while a `%XX` is left (an address encoded twice), up to 2 more passes.
fn decode_more(mut text: String) -> String {
    for _ in 0..2 {
        if !text.as_bytes().windows(3).any(|w| w[0] == b'%' && w[1].is_ascii_hexdigit() && w[2].is_ascii_hexdigit()) {
            break;
        }
        text = decode_once(&text);
    }
    text
}

/// A path segment as text, however many times it was encoded (up to 3).
fn decoded(segment: &str) -> String {
    decode_more(decode_once(segment))
}

/// A title from the address: the `filename=` value or the last path segment, as words. `None` unless
/// it is 3 words or more and not an id (mostly digits, or hexadecimal).
fn address_title(address: &str) -> Option<String> {
    let url = Url::parse(address).ok()?;
    let name = match url.query_pairs().find(|(key, _)| key == "filename") {
        Some((_, value)) => decode_more(value.into_owned()),
        None => decoded(url.path_segments()?.filter(|s| !s.is_empty()).last()?),
    };
    let title = without_extension(&name).replace(['_', '-'], " ").split_whitespace().collect::<Vec<_>>().join(" ");
    let digits = title.chars().filter(char::is_ascii_digit).count();
    let letters = title.chars().filter(|c| c.is_alphabetic()).count();
    let hex_id = digits > 0 && title.split(' ').all(|w| w.chars().all(|c| c.is_ascii_hexdigit()));
    (title.split(' ').count() >= 3 && digits <= letters && !hex_id).then_some(title)
}

/// What stands where a missing title would: a PDF by its address, else a web page.
/// shortcut: a PDF behind a download link with no `.pdf` in it reads as a web page; upgrade by
/// carrying a flag from the page reader if that shows up.
fn kind_of(address: &str) -> &'static str {
    let pdf = Url::parse(address)
        .is_ok_and(|u| u.path().to_lowercase().ends_with(".pdf") || u.query_pairs().any(|(_, v)| v.to_lowercase().ends_with(".pdf")));
    if pdf {
        "[PDF document]"
    } else {
        "[Web page]"
    }
}

/// An author without an unbalanced `(` and what follows it, and without a trailing parenthetical.
fn cut_parens(name: &str) -> String {
    let mut name = name.trim();
    while let Some(open) = name.rfind('(') {
        if name[open..].find(')').is_some_and(|close| !name[open + close + 1..].trim().is_empty()) {
            break;
        }
        name = name[..open].trim_end_matches([' ', '\t', ',']);
    }
    name.to_string()
}

/// A lone word that is the host's or the site's own name (`Reuters` on reuters.com, `Greenpeace` on a page of
/// Greenpeace International): an author, not a first name.
fn is_own_name(name: &str, host: &str, site: Option<&str>) -> bool {
    let word = squash(name);
    host.split('.').any(|label| label.len() > 2 && squash(label) == word) || site.is_some_and(|site| words(site).contains(&word))
}

/// Software that wrote the file (`Soda PDF Online`, `Microsoft Word`, `Adobe Acrobat`). Microsoft or Adobe alone
/// is a publisher, not a program.
fn is_producer(name: &str) -> bool {
    let w = words(name);
    let has = |word: &str| w.iter().any(|x| x == word);
    let program = ["word", "office", "powerpoint", "excel", "acrobat", "photoshop", "illustrator", "indesign", "reader", "creator", "pdf"];
    has("pdf") || has("acrobat") || has("distiller") || ((has("microsoft") || has("adobe") || has("ms")) && program.iter().any(|p| has(p))) || w == ["word"]
}

/// A headline written as the author: it has a colon and a space, or it runs over 8 words and names no organization.
fn is_headline(name: &str) -> bool {
    name.contains(": ") || (name.split_whitespace().count() > 8 && !name.split_whitespace().any(is_org_word))
}

/// Only initials (`G, H.`, `G. H.`, `J.K.`).
fn initials_only(name: &str) -> bool {
    let parts: Vec<&str> = name.split(|c: char| c.is_whitespace() || c == '.' || c == ',').filter(|p| !p.is_empty()).collect();
    !parts.is_empty() && parts.iter().all(|p| p.len() == 1 && p.bytes().all(|b| b.is_ascii_alphabetic()))
}

/// `Job Manahan, ABS-CBN News`: a person, a comma, and the outlet they write for (an organization, or the
/// site) is the person. A company form (`Acme Holdings, Corp.`) is no outlet, and nor is a part with an
/// `and` in it, which is the rest of an agency's name (`Philippine Atmospheric, Geophysical and Astronomical
/// Services Administration`).
fn outlet_cut(name: &str, site: Option<&str>) -> String {
    let Some((head, tail)) = name.split_once(',') else { return name.to_string() };
    let (head, tail) = (head.trim(), tail.trim());
    let (person, outlet): (Vec<&str>, Vec<&str>) = (head.split_whitespace().collect(), tail.split_whitespace().collect());
    let company = |w: &&str| matches!(w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase().as_str(), "inc" | "ltd" | "corp" | "corporation" | "llc" | "co" | "company");
    let is_outlet = site.is_some_and(|site| !tail.is_empty() && squash(site) == squash(tail))
        || (outlet.iter().any(|w| is_org_word(w)) && !outlet.iter().any(company) && !outlet.contains(&"and"));
    let is_person = (2..=4).contains(&person.len())
        && person.iter().enumerate().all(|(i, w)| w.starts_with(char::is_uppercase) || is_particle(&person, i))
        && matches!(parse_author(head), Author::Person { .. });
    if is_outlet && is_person {
        head.to_string()
    } else {
        name.to_string()
    }
}

/// Whether an author string is no author: nothing, a site account, a program, a headline, initials, an id,
/// a lone word that names nothing (`Jonel`, `jcteamjoy`), a name made of the page's own address. That
/// last one goes only when a real site name can take over as the group author: without one, a
/// publisher named like its host (`FAO` on fao.org) is the author. A one-word name equal to a path
/// segment goes; a longer one (a person's page at `/people/maria-santos`) stays. The lone-word rules
/// leave a name in another script alone.
fn junk_author(name: &str, host: &str, segments: &[String], site: Option<&str>) -> bool {
    let squashed = squash(name);
    let one_word = !name.contains(char::is_whitespace);
    let letters = name.chars().filter(|c| c.is_alphabetic()).count();
    let inner_capitals = name.chars().skip(1).filter(|c| c.is_uppercase()).count();
    let (lowercase, uppercase) = (name.chars().any(char::is_lowercase), name.chars().any(char::is_uppercase));
    squashed.is_empty()
        || SITE_ACCOUNTS.contains(&name.to_lowercase().as_str())
        || words(name).last().is_some_and(|w| matches!(w.as_str(), "administrator" | "admin" | "webmaster"))
        || is_producer(name)
        || is_headline(name)
        || initials_only(name)
        || (site.is_some() && (names_address(name, host) || (one_word && segments.contains(&squashed))))
        || (one_word
            && (name.contains('_')
                || name.chars().any(|c| c.is_ascii_digit())
                // One or two ASCII letters; a name of two characters in another script is a name.
                || (name.is_ascii() && letters <= 2 && !SHORT_ORGS.contains(&name))
                || (name.is_ascii() && lowercase && !uppercase)
                // A lone word that is no known publisher; one capital inside (`DepEd`, `McDonald`) is a name.
                || (name.is_ascii()
                    && name.chars().all(char::is_alphabetic)
                    && name.starts_with(char::is_uppercase)
                    && lowercase
                    && inner_capitals != 1
                    && !ONE_WORD_ORGS.contains(&name.to_lowercase().as_str())
                    && !is_own_name(name, host, site))
                // `McDonald` has one capital inside, `CEDTyClea` has more.
                || (name.chars().all(char::is_alphabetic) && lowercase && inner_capitals > 1)))
}

/// Whether a name is the host or its first label, ignoring case and punctuation.
fn names_address(name: &str, host: &str) -> bool {
    let squashed = squash(name);
    squashed == squash(host) || squashed == squash(host.split('.').next().unwrap_or(host))
}

/// Labels of a host that are no name: the top level, or only a kind of site.
const GENERIC_LABELS: [&str; 20] = [
    "www", "com", "org", "net", "edu", "gov", "int", "mil", "info", "biz", "news", "blog", "docs", "data", "web", "apps", "app", "portal", "files", "media",
];

/// What a host is called: its first label and its registrable one (`archive` and `cdc` in archive.cdc.gov,
/// `elibrary` and `judiciary` in elibrary.judiciary.gov.ph), squashed, of 3 letters or more.
fn host_labels(host: &str) -> Vec<String> {
    let labels: Vec<&str> = host.split('.').collect();
    let registrable = labels.iter().rev().find(|l| l.len() > 2 && !GENERIC_LABELS.contains(*l));
    let first = labels.first().filter(|l| !GENERIC_LABELS.contains(*l));
    first.into_iter().chain(registrable).map(|l| squash(l)).filter(|l| l.chars().count() >= 3).collect()
}

/// With no site name: a last part of the title (after ` - `, ` | `, ...) of 6 words or fewer that holds the host's
/// name (`IRRI Rice Knowledge Bank` on knowledgebank.irri.org) is the site. Returns the rest of the title and the site.
fn host_part(title: &str, host: &str) -> Option<(String, String)> {
    let &(from, to) = separators(title).last()?;
    let (head, tail) = (title[..from].trim(), title[to..].trim());
    let squashed = squash(tail);
    let names_host = tail.split_whitespace().count() <= 6 && host_labels(host).iter().any(|label| squashed.contains(label.as_str()));
    if head.is_empty() || !names_host {
        return None;
    }
    Some((head.to_string(), clean_site(tail)?))
}

/// A part that repeats the one before it (`A - A - Site`) is printed once.
fn dedupe_parts(title: &str) -> String {
    let (mut out, mut start, mut previous, mut before) = (String::new(), 0, String::new(), "");
    for (from, to) in separators(title).into_iter().chain(std::iter::once((title.len(), title.len()))) {
        let part = &title[start..from];
        let key = squash(part);
        if key.is_empty() || key != previous {
            out.push_str(before);
            out.push_str(part);
            previous = key;
        }
        before = &title[from..to];
        start = to;
    }
    out
}

/// File extensions of documents, whose names often start with a sequence number.
const DOCUMENTS: [&str; 7] = ["pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx"];

/// `202007` or `20240305`: a year 19xx or 20xx, a month and, with 8 digits, a day.
fn is_date_digits(word: &str) -> bool {
    let part = |from: usize, to: usize| word.get(from..to).and_then(|s| s.parse::<u32>().ok());
    word.bytes().all(|b| b.is_ascii_digit())
        && matches!(word.len(), 6 | 8)
        && matches!(part(0, 2), Some(19 | 20))
        && part(4, 6).is_some_and(|month| (1..=12).contains(&month))
        && (word.len() == 6 || part(6, 8).is_some_and(|day| (1..=31).contains(&day)))
}

/// `2022.11.16`: digits with dots, dashes or slashes, 6 digits or more.
fn is_date_token(word: &str) -> bool {
    word.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'/')) && word.bytes().filter(u8::is_ascii_digit).count() >= 6
}

/// A title that is a file name, cleaned. Off the start: a bracketed date (`[July 2023]`), `PI` and a date, a
/// number of 5 digits or more, and the zero-padded sequence number (`07`) a document's own file name starts
/// with. Off the end: `v2`, `mod 1`, a date (`202007`, `20240305`; never a number after `No.` or `#`), and `FINAL` or `Draft` (an uppercase one, one after a
/// dash, or any on a document). A title never goes below 2 words: it stays as it was.
fn unfile_title(title: &str, address: &str) -> String {
    let file = Url::parse(address).ok().and_then(|u| u.path_segments().and_then(|segments| segments.filter(|s| !s.is_empty()).last().map(decoded)));
    let document = file.as_deref().is_some_and(|f| f.rsplit_once('.').is_some_and(|(_, ext)| DOCUMENTS.contains(&ext.to_lowercase().as_str())));
    let digits = |w: &str| !w.is_empty() && w.bytes().all(|b| b.is_ascii_digit());
    let separator = |w: &str| matches!(w, "-" | "\u{2013}" | "\u{2014}" | "|");
    let mut words: Vec<&str> = title.split_whitespace().collect();
    while let Some(&first) = words.first() {
        let cut = if first.starts_with('[') {
            // The bracket must hold a digit: a date.
            words.iter().position(|w| w.ends_with(']')).filter(|&i| words[..=i].iter().any(|w| w.bytes().any(|b| b.is_ascii_digit()))).map_or(0, |i| i + 1)
        } else if first == "PI" && words.get(1).is_some_and(|w| is_date_token(w)) {
            2
        } else if digits(first) && first.len() >= 5 {
            1
        } else if document && digits(first) && first.len() <= 3 && first.starts_with('0') && file.as_deref().is_some_and(|f| f.starts_with(first) && !f[first.len()..].starts_with(|c: char| c.is_ascii_digit())) {
            1
        } else {
            0
        };
        if cut == 0 {
            break;
        }
        words.drain(..cut);
    }
    while let Some(&last) = words.last() {
        let lower = last.to_lowercase();
        let before = words.len().checked_sub(2).map(|i| words[i]);
        let cut = if lower.len() > 1 && lower.starts_with('v') && digits(&lower[1..]) {
            1
        } else if lower.len() > 3 && lower.starts_with("mod") && digits(&lower[3..]) {
            1
        } else if digits(last) && last.len() <= 3 && before.is_some_and(|b| b.eq_ignore_ascii_case("mod")) {
            2
        } else if is_date_digits(last) && !before.is_some_and(|b| matches!(b.to_lowercase().as_str(), "no" | "no." | "nos" | "nos." | "#")) {
            1
        } else if matches!(lower.as_str(), "final" | "draft") && (last == last.to_uppercase() || before.is_some_and(separator) || document) {
            1
        } else {
            0
        };
        if cut == 0 {
            break;
        }
        words.truncate(words.len() - cut);
        while words.last().is_some_and(|w| separator(w)) {
            words.pop();
        }
    }
    if words.len() < 2 || words.len() == title.split_whitespace().count() {
        return title.to_string();
    }
    words.join(" ")
}

/// A site name with a capital first letter (`the Guardian` is `The Guardian`). A brand that starts in lowercase on
/// purpose and has a capital inside (`arXiv`, `eLife`) stays.
fn capitalized(site: &str) -> String {
    let first = site.split_whitespace().next().unwrap_or_default();
    let mut chars = site.chars();
    match chars.next() {
        Some(c) if first.starts_with(char::is_lowercase) && !first.chars().any(char::is_uppercase) => c.to_uppercase().chain(chars).collect(),
        _ => site.to_string(),
    }
}

/// An author written `A and B`: two people when both halves parse as people, else the one name as
/// written (`Department of Science and Technology` is one agency).
fn split_and(author: &str) -> Vec<&str> {
    let halves: Vec<&str> = author.split(" and ").collect();
    if halves.len() > 1 && halves.iter().all(|half| matches!(parse_author(half), Author::Person { .. })) {
        halves
    } else {
        vec![author]
    }
}

/// Organizations that publish under their own host, for a page left with neither a site nor an author.
/// A host matches a key when it equals it or ends with `.` and it; the longest key wins.
const HOST_ORGS: [(&str, &str); 16] = [
    ("who.int", "World Health Organization"),
    ("cdc.gov", "Centers for Disease Control and Prevention"),
    ("nih.gov", "National Institutes of Health"),
    ("medlineplus.gov", "MedlinePlus"),
    ("pagasa.dost.gov.ph", "Philippine Atmospheric, Geophysical and Astronomical Services Administration"),
    ("dost.gov.ph", "Department of Science and Technology"),
    ("da.gov.ph", "Department of Agriculture"),
    ("doh.gov.ph", "Department of Health"),
    ("deped.gov.ph", "Department of Education"),
    ("denr.gov.ph", "Department of Environment and Natural Resources"),
    ("psa.gov.ph", "Philippine Statistics Authority"),
    ("worldbank.org", "World Bank"),
    ("adb.org", "Asian Development Bank"),
    ("fao.org", "Food and Agriculture Organization of the United Nations"),
    ("irri.org", "International Rice Research Institute"),
    ("unicef.org", "UNICEF"),
];

fn org_of(host: &str) -> Option<&'static str> {
    let matches = |key: &str| host == key || host.strip_suffix(key).is_some_and(|rest| rest.ends_with('.'));
    HOST_ORGS.iter().filter(|(key, _)| matches(key)).max_by_key(|(key, _)| key.len()).map(|&(_, org)| org)
}

/// What a page shows in a reference: the title, site name and authors once the junk is off them.
/// Both the reference and the in-text citation read the page through this.
fn shown(source: &Source) -> Shown {
    let shown = shown_with(source, None);
    // No author and no site name left, and a host we know: its organization stands as the group author.
    match org_of(&shown.host) {
        Some(org) if shown.authors.is_empty() && shown.site.is_none() => shown_with(source, Some(org)),
        _ => shown,
    }
}

/// `shown`, with the host's organization (`known`) as the site name where the page gives none.
fn shown_with(source: &Source, known: Option<&str>) -> Shown {
    let url = Url::parse(&source.url).ok();
    let host = (url.as_ref())
        .and_then(|u| u.host_str().map(|h| h.strip_prefix("www.").unwrap_or(h).to_string()))
        .unwrap_or_else(|| source.url.clone());
    let named = source.site.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let mut site = named.and_then(clean_site);
    let mut title = source.title.as_deref().map(file_title);
    // With no site name, a last part that holds the host's name is the site.
    if site.is_none() {
        if let Some((head, found)) = title.as_deref().and_then(|t| host_part(t, &host)) {
            (title, site) = (Some(head), Some(found));
        }
    }
    let names = site_names(named.or(site.as_deref()).or(known), &host);
    let mut title = title.map(|t| strip_site(&cut_in(&t, &names), &names)).filter(|t| !t.is_empty());
    // Still no site name: what follows the last `|`, `｜` or run of dashes is the site.
    if site.is_none() {
        let found = title.as_deref().and_then(|t| {
            let strong = |&&(from, to): &&(usize, usize)| matches!(t[from..to].trim(), "|" | "\u{ff5c}") || t[from..to].trim().starts_with("---");
            let &(from, to) = separators(t).iter().rev().find(strong)?;
            Some((t[..from].trim().to_string(), clean_site(&t[to..])?)).filter(|(head, _)| !head.is_empty())
        });
        if let Some((head, found)) = found {
            (title, site) = (Some(head), Some(found));
        }
    }
    let site = site.or_else(|| known.map(String::from));
    let title = title.map(|t| unfile_title(&dedupe_parts(&t), &source.url));
    let title = match title {
        Some(t) if usable(&t, &names) => Some(t),
        other => address_title(&source.url).or(other.filter(|t| lone_word(t, &names))),
    };
    let segments: Vec<String> = (url.as_ref()).and_then(|u| u.path_segments()).into_iter().flatten().map(|s| squash(&decoded(s))).collect();
    let authors = (source.authors.iter())
        .flat_map(|a| split_and(a))
        .map(|a| outlet_cut(&cut_parens(&clean_name(a)), site.as_deref()))
        .filter(|a| !junk_author(a, &host, &segments, site.as_deref()))
        .collect();
    Shown { title, site: site.map(|s| capitalized(&s)), authors, kind: kind_of(&source.url), host }
}

/// What stands first in a reference.
enum Lead {
    Authors(Vec<Author>),
    /// The site name, standing as the group author.
    Site(String),
    /// The title, in the author position.
    Title(String),
    /// The bracketed description of a page with no title, in the author position.
    Described(&'static str),
}

fn lead(shown: &Shown) -> Lead {
    if !shown.authors.is_empty() {
        // An author named like the site or the host (`UN Women` on unwomen.org) is that organization, not a person.
        let author = |a: &String| {
            let name = clean_name(a);
            if shown.site.as_deref().is_some_and(|site| same(&name, site)) || names_address(&name, &shown.host) {
                Author::Org(name)
            } else {
                parse_author(a)
            }
        };
        Lead::Authors(shown.authors.iter().map(author).collect())
    } else if let Some(site) = &shown.site {
        Lead::Site(site.clone())
    } else if let Some(title) = &shown.title {
        Lead::Title(title.clone())
    } else {
        Lead::Described(shown.kind)
    }
}

impl Lead {
    /// The first element of a reference, without its closing stop.
    fn reference(&self) -> String {
        self.reference_in(CitationStyle::Apa)
    }

    /// The name in an APA in-text citation.
    fn cite(&self) -> String {
        self.cite_in(CitationStyle::Apa)
    }

    /// The first element of a reference in the requested citation style.
    fn reference_in(&self, style: CitationStyle) -> String {
        match self {
            Lead::Authors(authors) => author_list_in(authors, style),
            Lead::Site(site) => site.clone(),
            Lead::Title(title) => match style {
                CitationStyle::Apa => format!("*{title}*"),
                CitationStyle::Mla | CitationStyle::Chicago | CitationStyle::Ieee => format!("\"{title}\""),
            },
            Lead::Described(kind) => kind.to_string(),
        }
    }

    /// The name in an in-text citation in the requested style.
    fn cite_in(&self, style: CitationStyle) -> String {
        match self {
            Lead::Authors(authors) => match authors.as_slice() {
                [] => String::new(),
                [a] => a.cite(),
                [a, b] => {
                    let join = if style == CitationStyle::Apa { " & " } else { " and " };
                    format!("{}{join}{}", a.cite(), b.cite())
                }
                [a, ..] => format!("{} et al.", a.cite()),
            },
            Lead::Site(site) => site.clone(),
            // The first 5 words, without the dash or comma the cut may leave at the end.
            Lead::Title(title) => {
                let words = title.split_whitespace().take(5).collect::<Vec<_>>().join(" ");
                let short = words.trim_end_matches([' ', ',', ';', ':', '-', '\u{2013}', '\u{2014}']);
                match style {
                    CitationStyle::Apa => format!("*{short}*"),
                    CitationStyle::Mla | CitationStyle::Chicago | CitationStyle::Ieee => format!("\"{short}\""),
                }
            }
            Lead::Described(kind) => kind.to_string(),
        }
    }
}

/// Orders names for a References list and a bracket of citations: ignoring
/// case, italics, quotes, brackets and a leading `The `, `A ` or `An `.
fn sort_key(name: &str) -> String {
    let name = name.trim_start_matches(['*', '[', '"']).to_lowercase();
    ["the ", "a ", "an "].iter().find_map(|article| name.strip_prefix(article)).map_or_else(|| name.clone(), str::to_string)
}

// ---------------------------------------------------------------------------
// Dates

const MONTHS: [&str; 12] =
    ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/// The first 4-digit number from 1900 to 2099 in a date, however it is written.
fn year_of(date: &str) -> Option<u32> {
    date.split(|c: char| !c.is_ascii_digit()).filter(|run| run.len() == 4).filter_map(|run| run.parse().ok()).find(|y| (1900..=2099).contains(y))
}

/// A `-` or `/`, then exactly two digits.
fn two_digits(s: &str) -> Option<(u32, &str)> {
    let s = s.strip_prefix(['-', '/'])?;
    let b = s.as_bytes();
    let ok = b.len() >= 2 && b[0].is_ascii_digit() && b[1].is_ascii_digit() && !b.get(2).is_some_and(u8::is_ascii_digit);
    ok.then(|| (u32::from(b[0] - b'0') * 10 + u32::from(b[1] - b'0'), &s[2..]))
}

/// The month and day of a date that starts `YYYY-MM-DD` or `YYYY/MM/DD`
/// (anything may follow the day); either may be missing.
fn month_day(date: &str) -> (Option<u32>, Option<u32>) {
    let date = date.trim();
    let Some(rest) = date.get(4..).filter(|rest| year_of(&date[..4]).is_some() && !rest.starts_with(|c: char| c.is_ascii_digit())) else {
        return (None, None);
    };
    let Some((month, rest)) = two_digits(rest).filter(|(m, _)| (1..=12).contains(m)) else { return (None, None) };
    (Some(month), two_digits(rest).map(|(d, _)| d).filter(|d| (1..=31).contains(d)))
}

/// The year as a citation shows it: `2024`, `2024a`, `n.d.` or `n.d.-a`.
fn year_label(source: &Source) -> String {
    match (source.date.as_deref().and_then(year_of), source.year_letter) {
        (Some(year), Some(letter)) => format!("{year}{letter}"),
        (Some(year), None) => year.to_string(),
        (None, Some(letter)) => format!("n.d.-{letter}"),
        (None, None) => "n.d.".to_string(),
    }
}

/// The date in a reference: `(2024, March 5)`, `(2024, March)`, `(2024)` or `(n.d.)`.
fn date_label(source: &Source) -> String {
    let year = year_label(source);
    match source.date.as_deref().map_or((None, None), month_day) {
        (Some(m), Some(d)) => format!("({year}, {} {d})", MONTHS[m as usize - 1]),
        (Some(m), None) => format!("({year}, {})", MONTHS[m as usize - 1]),
        _ => format!("({year})"),
    }
}

// ---------------------------------------------------------------------------
// Citations and references

/// The closing stop a sentence element takes: none after `.`, `?` or `!`.
fn stop(text: &str) -> &'static str {
    if text.ends_with(['.', '?', '!']) {
        ""
    } else {
        "."
    }
}

/// The address a reference prints: the page's own, without a `#fragment`.
fn printed(url: &str) -> &str {
    url.split_once('#').map_or(url, |(address, _)| address)
}

/// The element followed by its stop.
fn stopped(text: &str) -> String {
    format!("{text}{}", stop(text))
}

/// `*Title*.`, with the title's own stop, if any, left to stand.
fn italic_stopped(title: &str) -> String {
    format!("*{title}*{}", stop(title))
}

const SHORT_MONTHS: [&str; 12] =
    ["Jan.", "Feb.", "Mar.", "Apr.", "May", "June", "July", "Aug.", "Sept.", "Oct.", "Nov.", "Dec."];

/// `"Title."`, keeping `?` or `!` intact inside the closing quote.
fn quoted_stopped(title: &str) -> String {
    format!("\"{title}{}\"", stop(title))
}

/// `"Title,"`, for IEEE titles before a site name or date (leaving `?` or `!` as-is).
fn quoted_comma(title: &str) -> String {
    if title.ends_with(['?', '!']) {
        format!("\"{title}\"")
    } else {
        format!("\"{},\"", title.trim_end_matches('.'))
    }
}

/// MLA date (`5 Mar. 2024`, `Mar. 2024`, or `2024`), omitted when undated.
fn date_mla(source: &Source) -> Option<String> {
    let year = source.date.as_deref().and_then(year_of)?;
    Some(match source.date.as_deref().map_or((None, None), month_day) {
        (Some(m), Some(d)) => format!("{d} {} {year}", SHORT_MONTHS[m as usize - 1]),
        (Some(m), None) => format!("{} {year}", SHORT_MONTHS[m as usize - 1]),
        _ => year.to_string(),
    })
}

/// IEEE date (`Mar. 5, 2024`, `Mar. 2024`, or `2024`), omitted when undated.
fn date_ieee(source: &Source) -> Option<String> {
    let year = source.date.as_deref().and_then(year_of)?;
    Some(match source.date.as_deref().map_or((None, None), month_day) {
        (Some(m), Some(d)) => format!("{} {d}, {year}", SHORT_MONTHS[m as usize - 1]),
        (Some(m), None) => format!("{} {year}", SHORT_MONTHS[m as usize - 1]),
        _ => year.to_string(),
    })
}

/// Full calendar date for Chicago when month/day detail adds to the year already shown.
fn date_chicago_full(source: &Source) -> Option<String> {
    let year = source.date.as_deref().and_then(year_of)?;
    match source.date.as_deref().map_or((None, None), month_day) {
        (Some(m), Some(d)) => Some(format!("{} {d}, {year}", MONTHS[m as usize - 1])),
        (Some(m), None) => Some(format!("{} {year}", MONTHS[m as usize - 1])),
        _ => None,
    }
}

/// Format sorted 1-based IEEE numbers (`[1]`, `[1], [2]`, `[1]–[3]`).
fn format_ieee_nums(nums: &[usize]) -> String {
    let mut out = Vec::new();
    let mut i = 0;
    while i < nums.len() {
        let start = nums[i];
        let mut end = start;
        while i + 1 < nums.len() && nums[i + 1] == end + 1 {
            i += 1;
            end = nums[i];
        }
        if end - start >= 2 {
            out.push(format!("[{start}]\u{2013}[{end}]"));
        } else if end > start {
            out.push(format!("[{start}]"));
            out.push(format!("[{end}]"));
        } else {
            out.push(format!("[{start}]"));
        }
        i += 1;
    }
    out.join(", ")
}

/// An in-text citation in APA 7 form.
fn in_text(sources: &[&Source]) -> String {
    in_text_in(sources, CitationStyle::Apa)
}

/// An in-text citation of one or more sources in the requested style (except IEEE numbering,
/// which is stateful over citation order inside `CiteStream`).
fn in_text_in(sources: &[&Source], style: CitationStyle) -> String {
    if sources.is_empty() {
        return String::new();
    }
    match style {
        CitationStyle::Apa => {
            let mut cites: Vec<(String, String)> = sources.iter().map(|s| (lead(&shown(s)).cite_in(style), year_label(s))).collect();
            cites.sort_by_cached_key(|(author, year)| (sort_key(author), year.clone()));
            format!("({})", cites.iter().map(|(author, year)| format!("{author}, {year}")).collect::<Vec<_>>().join("; "))
        }
        CitationStyle::Mla => {
            let mut cites: Vec<String> = sources.iter().map(|s| lead(&shown(s)).cite_in(style)).collect();
            cites.sort_by_cached_key(|author| sort_key(author));
            cites.dedup();
            format!("({})", cites.join("; "))
        }
        CitationStyle::Chicago => {
            let mut cites: Vec<(String, String)> = sources.iter().map(|s| (lead(&shown(s)).cite_in(style), year_label(s))).collect();
            cites.sort_by_cached_key(|(author, year)| (sort_key(author), year.clone()));
            format!(
                "({})",
                cites
                    .iter()
                    .map(|(author, year)| if year.starts_with("n.d.") { format!("{author}, {year}") } else { format!("{author} {year}") })
                    .collect::<Vec<_>>()
                    .join("; ")
            )
        }
        CitationStyle::Ieee => String::new(),
    }
}

/// One entry of the References list, in APA 7 web-page form.
fn reference(source: &Source) -> String {
    reference_in(source, CitationStyle::Apa)
}

/// One bibliography entry formatted for a web source in the requested style.
fn reference_in(source: &Source, style: CitationStyle) -> String {
    let shown = shown(source);
    let lead = lead(&shown);
    let address = printed(&source.url);
    match style {
        CitationStyle::Apa => {
            let date = date_label(source);
            let title = match &shown.title {
                Some(title) => italic_stopped(title),
                None => stopped(shown.kind),
            };
            // A title or a description in the author position has no site name after it: a host is no site name.
            if matches!(lead, Lead::Title(_) | Lead::Described(_)) {
                return format!("{title} {date}. {address}");
            }
            let first = lead.reference_in(style);
            let site = shown.site.filter(|s| !same(s, &first)).map(|s| format!("{} ", stopped(&s))).unwrap_or_default();
            format!("{} {date}. {title} {site}{address}", stopped(&first))
        }
        CitationStyle::Mla => {
            let title_part = shown.title.as_deref().map(quoted_stopped).unwrap_or_else(|| stopped(shown.kind));
            let mut tail = Vec::new();
            let title_lead = matches!(lead, Lead::Title(_) | Lead::Described(_));
            if !title_lead {
                let first = lead.reference_in(style);
                if let Some(site) = shown.site.filter(|s| !same(s, &first)) {
                    tail.push(format!("*{site}*"));
                }
            }
            if let Some(date) = date_mla(source) {
                tail.push(date);
            }
            tail.push(address.to_string());
            if title_lead {
                format!("{title_part} {}.", tail.join(", "))
            } else {
                let first = lead.reference_in(style);
                format!("{} {title_part} {}.", stopped(&first), tail.join(", "))
            }
        }
        CitationStyle::Chicago => {
            let year = year_label(source);
            let title_part = shown.title.as_deref().map(quoted_stopped).unwrap_or_else(|| stopped(shown.kind));
            let full_date = date_chicago_full(source);
            if matches!(lead, Lead::Title(_) | Lead::Described(_)) {
                let tail = match full_date {
                    Some(d) => format!("{} {d}. ", stopped(&year)),
                    None => format!("{} ", stopped(&year)),
                };
                return format!("{title_part} {tail}{address}.");
            }
            let first = lead.reference_in(style);
            let site = shown.site.filter(|s| !same(s, &first));
            let pub_tail = match (site.as_deref(), full_date.as_deref()) {
                (Some(s), Some(d)) => format!("{}, {d}. ", s.trim_end_matches('.')),
                (Some(s), None) => format!("{} ", stopped(s)),
                (None, Some(d)) => format!("{d}. "),
                (None, None) => String::new(),
            };
            format!("{} {} {title_part} {pub_tail}{address}.", stopped(&first), stopped(&year))
        }
        CitationStyle::Ieee => {
            let title_lead = matches!(lead, Lead::Title(_) | Lead::Described(_));
            let date = date_ieee(source);
            let site = if title_lead {
                None
            } else {
                let first = lead.reference_in(style);
                shown.site.filter(|s| !same(s, &first)).map(|s| format!("*{s}*"))
            };
            let mut pub_parts = Vec::new();
            if let Some(s) = site {
                pub_parts.push(s);
            }
            if let Some(d) = date {
                pub_parts.push(d);
            }
            let body = if pub_parts.is_empty() {
                let t = shown.title.as_deref().map(quoted_stopped).unwrap_or_else(|| stopped(shown.kind));
                format!("{t} [Online]. Available: {address}")
            } else {
                let t = shown.title.as_deref().map(quoted_comma).unwrap_or_else(|| format!("{},", shown.kind));
                format!("{t} {}. [Online]. Available: {address}", pub_parts.join(", "))
            };
            if title_lead {
                body
            } else {
                format!("{}, {body}", lead.reference_in(style))
            }
        }
    }
}

// ---------------------------------------------------------------------------
// The citation stream

/// What the writer may call its own source list (lowercase). The app writes
/// the References list itself, so that line and everything after it goes.
const OWN_LISTS: &[&str] = &[
    "references", "reference list", "sources", "bibliography", "works cited", "sanggunian", "mga sanggunian",
    "talasanggunian", "mga pinagkunan",
];

/// Most of a line start held back while it could still become one of them.
const HEAD_MAX: usize = 64;

/// Most characters a `[` is held back while all it holds is tags and what
/// stands between them.
const GROUP_MAX: usize = 96;

/// Most characters a `[` is held back after a tag, once it holds something
/// else too (a page number, a note), while it waits for its `]`.
const BRACKET_MAX: usize = 24;

/// What may stand between two tags in one bracket.
const TAG_SEPARATORS: [char; 4] = [',', ';', ' ', '\t'];

/// A character that may stand inside a bracket of tags.
fn in_grammar(c: char) -> bool {
    matches!(c, 'S' | 's') || c.is_ascii_digit() || TAG_SEPARATORS.contains(&c)
}

/// What may follow or surround the name of a list heading on its line.
const AROUND_HEADING: [char; 5] = ['*', ':', ' ', '\t', '\r'];

/// Whether a whole line is the writer's own list heading.
fn is_own_list(line: &str) -> bool {
    let core = line.trim_start_matches(['#', '*', ' ', '\t']).trim_end_matches(['*', ' ', '\t', '\r']);
    let core = core.strip_suffix(':').unwrap_or(core).trim_end_matches(['*', ' ', '\t']);
    OWN_LISTS.contains(&core.to_lowercase().as_str())
}

/// Whether the start of a line, so far, may still turn out to be that heading.
fn could_be_own_list(head: &str) -> bool {
    let head = head.trim_start_matches(['#', '*', ' ', '\t']).to_lowercase();
    OWN_LISTS.iter().any(|name| {
        name.starts_with(&head) || head.strip_prefix(name).is_some_and(|rest| rest.chars().all(|c| AROUND_HEADING.contains(&c)))
    })
}

/// `S3` or `s3` as the tag `S3`; `None` for anything else.
fn tag_of(item: &str) -> Option<String> {
    (item.len() > 1 && item.starts_with(['S', 's']) && item[1..].bytes().all(|b| b.is_ascii_digit())).then(|| format!("S{}", &item[1..]))
}

/// The tags a text carries in its brackets (`[S3]`, `[S3, S7]`).
fn tags_noted(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split('[').skip(1).filter_map(|rest| tags_in(rest.split_once(']')?.0)).flatten()
}

/// The tags in the inside of a bracket (`S3, S7`; commas, semicolons or
/// spaces between, `s` as good as `S`). When the first item is a tag, the items
/// that are not (`p. 4`, a note) are dropped; when it is not, `None`.
fn tags_in(inner: &str) -> Option<Vec<String>> {
    let mut items = inner.split(TAG_SEPARATORS).filter(|t| !t.is_empty());
    let first = tag_of(items.next()?)?;
    Some(std::iter::once(first).chain(items.filter_map(tag_of)).collect())
}

/// The report as it streams out of the writer, a character at a time:
/// `[S#]` tags become citations, a line that starts the writer's own source
/// list ends the report, and whatever might still become a tag or that heading
/// is held until it is settled.
#[derive(Clone, Default)]
struct CiteStream {
    writing: bool,
    style: CitationStyle,
    /// The citable sources in alphabetical order, as they were when writing began.
    sources: Vec<Source>,
    /// The tags of the sources the report has cited.
    cited: HashSet<String>,
    /// Tags in order of first citation (used for numbered styles such as IEEE).
    cite_order: Vec<String>,
    at_line_start: bool,
    /// The line so far, held while it could still be a list heading.
    head: String,
    swallowing: bool,
    /// A `[` and what follows it, held while it could still be a tag; empty when none.
    bracket: String,
    /// The tags of the brackets just closed, held in case another touches them.
    group: Vec<String>,
    /// The spaces and newlines the last chunk ended with, sent first in the next.
    held: String,
    /// Everything `stream` has sent while writing.
    shown: String,
}

impl CiteStream {
    fn feed(&mut self, c: char, out: &mut String) {
        if self.swallowing {
            return;
        }
        if !self.at_line_start {
            self.tag(c, out);
            self.at_line_start = c == '\n';
            return;
        }
        if c == '\n' {
            if is_own_list(&self.head) {
                self.swallowing = true;
                self.head.clear();
                out.truncate(out.trim_end().len()); // the blank lines before the heading go too
                return;
            }
            self.release_head(out);
            self.tag(c, out);
            return;
        }
        self.head.push(c);
        if self.head.len() > HEAD_MAX || !could_be_own_list(&self.head) {
            self.at_line_start = false;
            self.release_head(out);
        }
    }

    /// Lets the held line start go on as text.
    fn release_head(&mut self, out: &mut String) {
        for c in std::mem::take(&mut self.head).chars() {
            self.tag(c, out);
        }
    }

    /// One character of the text, through the tag grammar.
    fn tag(&mut self, c: char, out: &mut String) {
        if self.bracket.is_empty() {
            if c == '[' {
                self.bracket.push('[');
            } else {
                self.flush_group(out);
                out.push(c);
            }
        } else if c == ']' {
            let held = std::mem::take(&mut self.bracket);
            match tags_in(&held[1..]) {
                Some(tags) => self.group.extend(tags),
                None => {
                    self.flush_group(out);
                    out.push_str(&held);
                    out.push(']');
                }
            }
        } else if self.keeps_holding(c) {
            self.bracket.push(c);
        } else {
            self.let_go(out);
            self.tag(c, out);
        }
    }

    /// Whether the held `[` goes on waiting for its `]` with `c` added: while it
    /// holds only tags (up to `GROUP_MAX`), and once it holds a page number or a
    /// note after a first tag (up to `BRACKET_MAX` of those). Not past a line end
    /// or another `[`.
    fn keeps_holding(&self, c: char) -> bool {
        let note = self.bracket.chars().skip(1).skip_while(|&h| in_grammar(h)).count();
        if note > 0 {
            return note < BRACKET_MAX && !matches!(c, '[' | '\n');
        }
        if self.bracket.len() == 1 {
            return matches!(c, 'S' | 's');
        }
        if in_grammar(c) {
            return self.bracket.len() < GROUP_MAX;
        }
        let leads_with_tag = self.bracket[1..].split_once(TAG_SEPARATORS).is_some_and(|(first, _)| tag_of(first).is_some());
        leads_with_tag && !matches!(c, '[' | '\n')
    }

    /// The held `[` cannot be a tag: it is plain text after all.
    fn let_go(&mut self, out: &mut String) {
        self.flush_group(out);
        out.push_str(&std::mem::take(&mut self.bracket));
    }

    /// Writes the closed tags held as one citation, or drops them (and the
    /// space before them) when none names a citable source.
    fn flush_group(&mut self, out: &mut String) {
        if self.group.is_empty() {
            return;
        }
        let tags = std::mem::take(&mut self.group);
        if self.style == CitationStyle::Ieee {
            let mut nums = Vec::new();
            for tag in &tags {
                if let Some(source) = self.sources.iter().find(|s| &s.tag == tag) {
                    self.cited.insert(source.tag.clone());
                    let num = match self.cite_order.iter().position(|t| t == &source.tag) {
                        Some(pos) => pos + 1,
                        None => {
                            self.cite_order.push(source.tag.clone());
                            self.cite_order.len()
                        }
                    };
                    if !nums.contains(&num) {
                        nums.push(num);
                    }
                }
            }
            if nums.is_empty() {
                out.truncate(out.trim_end_matches([' ', '\t']).len()); // newlines stay
            } else {
                nums.sort_unstable();
                out.push_str(&format_ieee_nums(&nums));
            }
            return;
        }
        let known: Vec<&Source> = self.sources.iter().filter(|s| tags.contains(&s.tag)).collect();
        if known.is_empty() {
            out.truncate(out.trim_end_matches([' ', '\t']).len()); // newlines stay
        } else {
            self.cited.extend(known.iter().map(|s| s.tag.clone()));
            out.push_str(&in_text_in(&known, self.style));
        }
    }
}

// ---------------------------------------------------------------------------
// The outline, the prompts and the tool lists

/// Most characters of helper notes the lead is shown in one tool result.
pub const NOTES_LIMIT: usize = 32_000;

/// The steps one helper may take.
pub const HELPER_STEPS: u32 = 10;

/// Most characters of one helper's notes that are kept.
pub const HELPER_NOTES_MAX: usize = 6_000;

/// The fewest steps a research run gets, so its helpers and its report fit.
pub const RUN_STEPS_FLOOR: u32 = 60;

const MIN_SECTIONS: usize = 3;
const MAX_SECTIONS: usize = 5;

/// One section of the outline.
#[derive(Clone, Debug)]
pub struct Section {
    pub heading: String,
    /// What the section covers: the helper's task.
    pub brief: String,
}

/// The outline the lead plans, with the report's title.
#[derive(Clone, Debug)]
pub struct Plan {
    pub title: String,
    pub sections: Vec<Section>,
}

/// A non-empty, trimmed string field of a JSON object.
fn field(value: &Value, key: &str) -> Option<String> {
    value.as_object().and_then(|o| text(o, key))
}

/// The outline the model gave `research_plan`, or a plain sentence telling it
/// what to fix.
pub fn parse_plan(arguments: &Value) -> Result<Plan, String> {
    let Some(title) = field(arguments, "title") else {
        return Err("The plan needs a title for the report. Call research_plan again with a title.".into());
    };
    let items = arguments.get("sections").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    if !(MIN_SECTIONS..=MAX_SECTIONS).contains(&items.len()) {
        return Err(format!(
            "The plan needs {MIN_SECTIONS} to {MAX_SECTIONS} sections; you gave {}. Call research_plan again with {MIN_SECTIONS} to {MAX_SECTIONS}.",
            items.len()
        ));
    }
    let mut sections = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let (Some(heading), Some(brief)) = (field(item, "heading"), field(item, "brief")) else {
            return Err(format!(
                "Section {} needs both a heading and a brief. Call research_plan again with a heading and a brief for every section.",
                i + 1
            ));
        };
        sections.push(Section { heading, brief });
    }
    Ok(Plan { title, sections })
}

/// The `research_plan` tool.
pub fn plan_schema() -> Value {
    json!({
        "type": "function",
        "function": {
            "name": "research_plan",
            "description": format!("Plan the research report: its title and {MIN_SECTIONS} to {MAX_SECTIONS} sections. Call it once, when you know what the report is about. Helpers then research each section, and their notes come back as the result. The introduction and the conclusion are not sections."),
            "parameters": {
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "The report's title" },
                    "sections": {
                        "type": "array",
                        "description": format!("{MIN_SECTIONS} to {MAX_SECTIONS} sections, in the order they are written"),
                        "items": {
                            "type": "object",
                            "properties": {
                                "heading": { "type": "string", "description": "The section's heading" },
                                "brief": { "type": "string", "description": "What the section covers and what a helper should look for" }
                            },
                            "required": ["heading", "brief"]
                        }
                    }
                },
                "required": ["title", "sections"]
            }
        }
    })
}

/// Told to the lead of a research run, after `CHAT_SIDE_PROMPT`.
pub fn lead_prompt(length: Length) -> String {
    format!(
        r#"
RESEARCH REPORT:
- The student asked for a research report of about {words} words, written from pages on the web.
- If the student attached files, read them first with `read_document`.
- Use `ask_user` once, and only when the topic is too vague to plan, such as a single word like "history". Otherwise ask nothing.
- Then call `research_plan` once, with a title for the report and {MIN_SECTIONS} to {MAX_SECTIONS} sections. Each section has a heading and a brief that says what it covers. The introduction and the conclusion are not sections.
- Say nothing before you call `research_plan`. No lead-in such as "I will plan the sections first": your whole reply is the call.
- Follow the student's own wishes: the grade level, the focus, the number of sections.
- Helpers then research the sections, and their notes come back as the result of `research_plan`. Write none of the report before they do. Then write it as the notes tell you.
"#,
        words = length.words()
    )
}

/// Told to each helper: one section of the report to research.
pub const HELPER_PROMPT: &str = r#"You are a research helper. A student is writing a report, and you research one section of it and hand back notes. Your tools: `web_search` finds pages and `read_page` reads one.

- Your brief names the report, your section and the other sections. Research only your section: other helpers have the rest.
- Search, then read pages that are actually about your section. Prefer school, government, encyclopedia, journal and established news sites.
- Read at least 2 and at most 6 pages that have a source tag: the `source` of what `read_page` returns, such as "S3". Never cite a page whose `source` is null; it is for leads only.
- Return notes, not prose: short facts, numbers, dates and names, only what the page says. End each note with its page's tag in square brackets, like [S3]. Up to about 600 words.
- If you found fewer than 2 pages with a source tag, say so at the top of your notes.
"#;

/// What one helper is asked: the report, its own section, and the others it
/// should leave alone.
pub fn helper_brief(plan: &Plan, section: &Section) -> String {
    let others: Vec<String> = plan.sections.iter().filter(|s| s.heading != section.heading).map(|s| format!("- {}", s.heading)).collect();
    format!(
        "Report title: {}\n\nYour section: {}\nWhat it covers: {}\n\nOther sections, covered by other helpers (stay out of their way):\n{}",
        plan.title,
        section.heading,
        section.brief,
        others.join("\n")
    )
}

/// The schema of a tool the app already has, from either list.
fn tool_named(name: &str) -> Option<Value> {
    crate::tools::schema_for(name).or_else(|| {
        crate::tools::chat_schemas().into_iter().find(|t| t.pointer("/function/name").and_then(Value::as_str) == Some(name))
    })
}

/// What a helper may call: search, and read a page.
pub fn helper_tools() -> Value {
    Value::Array(["web_search", "read_page"].into_iter().filter_map(tool_named).collect())
}

/// What the lead may call: plan, ask, and read an attached file.
pub fn lead_tools() -> Value {
    let mut tools = vec![plan_schema()];
    tools.extend(["ask_user", "read_document"].into_iter().filter_map(tool_named));
    Value::Array(tools)
}

/// What the writer is told once the notes are in.
fn writer_instruction(sources: usize, length: Length, sections: usize) -> String {
    let language = "Write in the student's language, and never switch languages part way.";
    if sources == 0 {
        return format!("Write no report. In one short paragraph, say that the topic found no usable sources and suggest a clearer topic. {language}");
    }
    let few = match sources {
        1..=3 => format!(
            " Start with one short italic line, in the report's language, saying only that {sources} {} found and that the student should add more.",
            if sources == 1 { "source was" } else { "sources were" }
        ),
        _ => String::new(),
    };
    // A model told only a total runs long, so each part gets its own budget, in tens of words.
    // Live runs came in about a quarter over on the sections and conclusion (the introduction held), so those two are capped at 85% of their share.
    let tens = |words: u32| (words + 5) / 10 * 10;
    let total = length.words();
    let intro = tens(total / 8);
    let conclusion = tens(total * 85 / 800);
    let each = tens(total * 3 * 85 / 400 / sections.max(1) as u32);
    format!(
        "Write the report now, from these notes only. Write `# ` and the title, then an introduction, \
         then one `##` section for each section above in the same order, then a conclusion. \
         A section marked ok false has no notes: keep it short and make nothing up. \
         Aim for about {total} words in all: about {intro} words for the introduction, \
         no more than {each} words for each `##` section, and no more than {conclusion} words for the conclusion. \
         Stop before {} words; the References the app adds do not count. \
         Put a tag after every fact taken from the notes, and cite only tags that appear in the notes. \
         Write tags only as [S3] or [S3, S7]: no page numbers, at most 5 tags in one bracket. \
         Write no References or source list: the app adds it. {language}{few}",
        total * 115 / 100
    )
}

/// The result of `research_plan`: every helper's notes, how many pages can be
/// cited, and what the writer does next.
pub fn notes_content(plan: &Plan, notes: &[(String, bool, String)], sources: usize, length: Length) -> String {
    let sections: Vec<Value> = notes.iter().map(|(heading, ok, notes)| json!({ "heading": heading, "ok": ok, "notes": notes })).collect();
    json!({ "title": plan.title, "sections": sections, "sources": sources, "next": writer_instruction(sources, length, plan.sections.len()) }).to_string()
}

/// A source as a markdown link: its title, else its site, else its address.
fn link(source: &Source) -> String {
    let name = [&source.title, &source.site].into_iter().flatten().map(|s| s.trim()).find(|s| !s.is_empty()).unwrap_or(&source.url);
    format!("[{}]({})", name.replace('[', "\\[").replace(']', "\\]"), source.url.replace('(', "%28").replace(')', "%29"))
}

/// Each `[S3]` or `[S3, S7]` in the text as links to those pages, side by side.
/// A tag that names no source goes, and the spaces before it; so does a tag
/// the text is cut off inside.
fn link_tags(text: &str, sources: &[Source]) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(close) = rest.find(']') {
        let Some(open) = rest[..close].rfind('[') else {
            out.push_str(&rest[..=close]);
            rest = &rest[close + 1..];
            continue;
        };
        out.push_str(&rest[..open]);
        match tags_in(&rest[open + 1..close]) {
            Some(tags) => {
                let links: Vec<String> = tags.iter().filter_map(|t| sources.iter().find(|s| s.tag == *t)).map(link).collect();
                if links.is_empty() {
                    out.truncate(out.trim_end_matches([' ', '\t']).len()); // newlines stay
                } else {
                    out.push_str(&links.join(", "));
                }
            }
            None => out.push_str(&rest[open..=close]),
        }
        rest = &rest[close + 1..];
    }
    // The rest has no `]`: the stream's own grammar says whether it ends inside a tag.
    let mut tail = CiteStream::default();
    for c in rest.chars() {
        tail.tag(c, &mut out);
    }
    if !tail.bracket.is_empty() {
        out.truncate(out.trim_end_matches([' ', '\t']).len());
    }
    out
}

