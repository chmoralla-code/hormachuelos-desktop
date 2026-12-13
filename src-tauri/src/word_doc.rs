//! A Word file (.docx) made from a Chat answer's Markdown, for "Save as Word
//! document" under the answer. Reads the Markdown the way the app shows it
//! (src/components/markdown.ts): each line its own paragraph, headings,
//! lists, quotes, code blocks, pipe tables, dividers, and bold, italic,
//! struck-through, code and link marks inside a line.

use anyhow::Result;
use std::fmt::Write as _;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;

const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const REL_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const XML_HEAD: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;
/// The first link's relationship id; rId1 and rId2 are the styles and numbering.
const FIRST_LINK: usize = 10;
const TEXT_WIDTH: usize = 9360;
/// APA's hanging indent for reference entries: later lines sit 0.5 inch in.
const HANGING: &str = r#"<w:ind w:left="720" w:hanging="720"/>"#;

/// The answer as a Word file.
pub fn docx(markdown: &str) -> Result<Vec<u8>> {
    let mut doc = Doc::default();
    let lines: Vec<&str> = markdown.lines().collect();
    let mut list = List::default();
    // Inside a References section: its paragraphs get the hanging indent.
    let mut references = false;
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();
        if let Some(fence) = fence_of(trimmed) {
            list = List::default();
            let mut code = Vec::new();
            i += 1;
            while i < lines.len() && !closes_fence(lines[i].trim(), &fence) {
                code.push(lines[i]);
                i += 1;
            }
            doc.code(&code);
            i += 1;
            continue;
        }
        if trimmed.is_empty() {
            list = List::default();
            i += 1;
            continue;
        }
        if is_table_row(line) && lines.get(i + 1).is_some_and(|next| is_separator_row(next)) {
            list = List::default();
            let mut rows = vec![cells(line)];
            i += 2;
            while i < lines.len() && is_table_row(lines[i]) {
                rows.push(cells(lines[i]));
                i += 1;
            }
            doc.table(&rows);
            continue;
        }
        i += 1;
        if let Some((level, text)) = heading(line) {
            list = List::default();
            references = is_references(text);
            let runs = doc.runs(text, false);
            doc.para(&format!(r#"<w:pStyle w:val="Heading{level}"/>"#), &runs);
        } else if is_divider(trimmed) {
            list = List::default();
            doc.para(r#"<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>"#, "");
        } else if let Some(text) = trimmed.strip_prefix('>') {
            list = List::default();
            let text = text.trim_start_matches(|c: char| c == '>' || c.is_whitespace());
            let runs = doc.runs(text, false);
            doc.para(r#"<w:pStyle w:val="Quote"/>"#, &runs);
        } else if let Some(item) = list_item(line) {
            let level = list.level(item.indent);
            let num_id = match item.number {
                None => {
                    list.numbered[level] = None;
                    1
                }
                Some(start) => *list.numbered[level].get_or_insert_with(|| doc.numbered_list(level, start)),
            };
            let text = task_box(item.text);
            let runs = doc.runs(&text, false);
            let hang = if references { HANGING } else { "" };
            doc.para(
                &format!(
                    r#"<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{num_id}"/></w:numPr>{hang}"#
                ),
                &runs,
            );
        } else if let Some(level) = list.continued_by(line) {
            // An indented line under a list item belongs to that item.
            let runs = doc.runs(trimmed, false);
            doc.para(
                &format!(r#"<w:pStyle w:val="ListParagraph"/><w:ind w:left="{}"/>"#, indent_of(level)),
                &runs,
            );
        } else {
            list = List::default();
            let runs = doc.runs(trimmed, false);
            doc.para(if references { HANGING } else { "" }, &runs);
        }
    }
    // Word wants a body with something in it.
    if doc.body.is_empty() {
        doc.body.push_str("<w:p/>");
    }
    doc.package()
}

#[derive(Default)]
struct Doc {
    body: String,
    /// Link targets; link k is relationship `FIRST_LINK + k`.
    links: Vec<String>,
    /// Each numbered list's level and first number; list k is numId k + 2
    /// (numId 1 is every bulleted list).
    numbered: Vec<(usize, u64)>,
}

/// Where the lines above are in a list: each level's indent, and the
/// numbered list each level is counting in.
#[derive(Default)]
struct List {
    indents: Vec<usize>,
    numbered: Vec<Option<usize>>,
}

impl List {
    /// The level of an item at this indent (0 at the left, at most 8).
    fn level(&mut self, indent: usize) -> usize {
        while self.indents.last().is_some_and(|&top| top > indent) {
            self.indents.pop();
        }
        if self.indents.last() != Some(&indent) && self.indents.len() < 9 {
            self.indents.push(indent);
        }
        let level = self.indents.len() - 1;
        self.numbered.resize(level + 1, None);
        level
    }

    /// The level of the item an indented plain line continues, if any.
    fn continued_by(&self, line: &str) -> Option<usize> {
        let indent = indent_width(line);
        let under = self.indents.iter().filter(|&&item| item < indent).count();
        (indent > 0 && under > 0).then(|| under - 1)
    }
}

struct Item<'a> {
    indent: usize,
    /// The written number of a numbered item; `None` for a bullet.
    number: Option<u64>,
    text: &'a str,
}

impl Doc {
    fn para(&mut self, props: &str, runs: &str) {
        self.body.push_str("<w:p>");
        if !props.is_empty() {
            let _ = write!(self.body, "<w:pPr>{props}</w:pPr>");
        }
        self.body.push_str(runs);
        self.body.push_str("</w:p>");
    }

    /// A new numbered list starting at its written number; its numId.
    fn numbered_list(&mut self, level: usize, start: u64) -> usize {
        self.numbered.push((level, start));
        self.numbered.len() + 1
    }

    fn link(&mut self, url: &str) -> usize {
        self.links.push(url.to_string());
        FIRST_LINK + self.links.len() - 1
    }

    /// A code block, one paragraph per line, so it keeps its line breaks.
    fn code(&mut self, lines: &[&str]) {
        let count = lines.len().max(1);
        for k in 0..count {
            let text = lines.get(k).copied().unwrap_or("").replace('\t', "    ");
            let props = if k + 1 == count {
                r#"<w:pStyle w:val="Code"/><w:spacing w:after="160"/>"#
            } else {
                r#"<w:pStyle w:val="Code"/>"#
            };
            let runs = if text.is_empty() { String::new() } else { run(&text, Marks::default(), None) };
            self.para(props, &runs);
        }
    }

    fn table(&mut self, rows: &[Vec<String>]) {
        let cols = rows[0].len().max(1);
        let width = TEXT_WIDTH / cols;
        let mut xml = String::from(
            r#"<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid>"#,
        );
        for _ in 0..cols {
            let _ = write!(xml, r#"<w:gridCol w:w="{width}"/>"#);
        }
        xml.push_str("</w:tblGrid>");
        for (r, row) in rows.iter().enumerate() {
            let header = r == 0;
            xml.push_str("<w:tr>");
            if header {
                xml.push_str("<w:trPr><w:tblHeader/></w:trPr>");
            }
            for c in 0..cols {
                let runs = self.runs(row.get(c).map(String::as_str).unwrap_or(""), header);
                let shade = if header { r#"<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>"# } else { "" };
                let _ = write!(
                    xml,
                    r#"<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/>{shade}</w:tcPr><w:p>{runs}</w:p></w:tc>"#
                );
            }
            xml.push_str("</w:tr>");
        }
        // A short line after the table, so the text below doesn't touch it.
        xml.push_str(r#"</w:tbl><w:p><w:pPr><w:spacing w:after="0"/></w:pPr></w:p>"#);
        self.body.push_str(&xml);
    }

    /// One line's text as Word runs: `**bold**`, `*italic*`, `~~struck~~`,
    /// `` `code` `` and `[links](https://…)`. A mark with no partner later in
    /// the line stays as text, so "2 * 3" and snake_case read as written.
    fn runs(&mut self, text: &str, bold: bool) -> String {
        let chars: Vec<char> = clean(text).chars().collect();
        let mut out = String::new();
        let mut buf = String::new();
        let mut marks = Marks { bold, ..Marks::default() };
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            let next = chars.get(i + 1).copied();
            if c == '\\' && next.is_some_and(|n| n.is_ascii_punctuation()) {
                buf.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if c == '`' {
                let ticks = run_length(&chars, i, '`');
                if let Some(end) = find_ticks(&chars, i + ticks, ticks) {
                    flush(&mut out, &mut buf, marks);
                    let code: String = chars[i + ticks..end].iter().collect();
                    out.push_str(&run(code.trim(), marks, Some("CodeChar")));
                    i = end + ticks;
                } else {
                    buf.extend(&chars[i..i + ticks]);
                    i += ticks;
                }
                continue;
            }
            if c == '!' && next == Some('[') {
                if let Some((label, _, end)) = link_at(&chars, i + 1) {
                    // A picture can't come along; its description stands in.
                    buf.push_str(&label);
                    i = end;
                    continue;
                }
            }
            if c == '[' {
                if let Some((label, url, end)) = link_at(&chars, i) {
                    flush(&mut out, &mut buf, marks);
                    if is_web_link(&url) {
                        let id = self.link(&url);
                        let _ = write!(
                            out,
                            r#"<w:hyperlink r:id="rId{id}" w:history="1">{}</w:hyperlink>"#,
                            run(&label, marks, Some("Hyperlink"))
                        );
                    } else {
                        out.push_str(&run(&label, marks, None));
                    }
                    i = end;
                    continue;
                }
            }
            let double = next == Some(c) && matches!(c, '*' | '_' | '~');
            if double {
                let on = if c == '~' { marks.strike } else { marks.bold };
                if on || (opens(&chars, i, 2) && closer_after(&chars, i + 2, c, 2)) {
                    flush(&mut out, &mut buf, marks);
                    if c == '~' {
                        marks.strike = !on;
                    } else {
                        marks.bold = !on;
                    }
                } else {
                    buf.push(c);
                    buf.push(c);
                }
                i += 2;
                continue;
            }
            if c == '*' || c == '_' {
                let closing = marks.italic && closes(&chars, i, 1);
                if closing || (!marks.italic && opens(&chars, i, 1) && closer_after(&chars, i + 1, c, 1)) {
                    flush(&mut out, &mut buf, marks);
                    marks.italic = !marks.italic;
                    i += 1;
                    continue;
                }
            }
            buf.push(c);
            i += 1;
        }
        flush(&mut out, &mut buf, marks);
        out
    }

    fn package(self) -> Result<Vec<u8>> {
        let document = format!(
            r#"{XML_HEAD}<w:document xmlns:w="{W_NS}" xmlns:r="{R_NS}"><w:body>{}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>"#,
            self.body
        );
        let mut rels = format!(
            r#"{XML_HEAD}<Relationships xmlns="{REL_NS}"><Relationship Id="rId1" Type="{R_NS}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="{R_NS}/numbering" Target="numbering.xml"/>"#
        );
        for (k, url) in self.links.iter().enumerate() {
            let _ = write!(
                rels,
                r#"<Relationship Id="rId{}" Type="{R_NS}/hyperlink" Target="{}" TargetMode="External"/>"#,
                FIRST_LINK + k,
                escape(url)
            );
        }
        rels.push_str("</Relationships>");
        let content_types = format!(
            r#"{XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>"#
        );
        let package_rels = format!(
            r#"{XML_HEAD}<Relationships xmlns="{REL_NS}"><Relationship Id="rId1" Type="{R_NS}/officeDocument" Target="word/document.xml"/></Relationships>"#
        );
        let parts = [
            ("[Content_Types].xml", content_types),
            ("_rels/.rels", package_rels),
            ("word/document.xml", document),
            ("word/_rels/document.xml.rels", rels),
            ("word/styles.xml", styles()),
            ("word/numbering.xml", self.numbering()),
        ];
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let deflated = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, xml) in parts {
            zip.start_file(name, deflated)?;
            zip.write_all(xml.as_bytes())?;
        }
        Ok(zip.finish()?.into_inner())
    }

    fn numbering(&self) -> String {
        let mut xml = format!(r#"{XML_HEAD}<w:numbering xmlns:w="{W_NS}">"#);
        for (id, bullets) in [(0, true), (1, false)] {
            let _ = write!(xml, r#"<w:abstractNum w:abstractNumId="{id}"><w:multiLevelType w:val="multilevel"/>"#);
            for level in 0..9 {
                let (format, text) = if bullets {
                    ("bullet", ["•", "◦", "▪"][level % 3].to_string())
                } else {
                    (["decimal", "lowerLetter", "lowerRoman"][level % 3], format!("%{}.", level + 1))
                };
                let _ = write!(
                    xml,
                    r#"<w:lvl w:ilvl="{level}"><w:start w:val="1"/><w:numFmt w:val="{format}"/><w:lvlText w:val="{text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{}" w:hanging="360"/></w:pPr></w:lvl>"#,
                    indent_of(level)
                );
            }
            xml.push_str("</w:abstractNum>");
        }
        xml.push_str(r#"<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>"#);
        for (k, (level, start)) in self.numbered.iter().enumerate() {
            let _ = write!(
                xml,
                r#"<w:num w:numId="{}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="{level}"><w:startOverride w:val="{start}"/></w:lvlOverride></w:num>"#,
                k + 2
            );
        }
        xml.push_str("</w:numbering>");
        xml
    }
}

#[derive(Clone, Copy, Default)]
struct Marks {
    bold: bool,
    italic: bool,
    strike: bool,
}

fn run(text: &str, marks: Marks, style: Option<&str>) -> String {
    let mut props = String::new();
    if let Some(style) = style {
        let _ = write!(props, r#"<w:rStyle w:val="{style}"/>"#);
    }
    if marks.bold {
        props.push_str("<w:b/>");
    }
    if marks.italic {
        props.push_str("<w:i/>");
    }
    if marks.strike {
        props.push_str("<w:strike/>");
    }
    let props = if props.is_empty() { props } else { format!("<w:rPr>{props}</w:rPr>") };
    format!(r#"<w:r>{props}<w:t xml:space="preserve">{}</w:t></w:r>"#, escape(text))
}

fn flush(out: &mut String, buf: &mut String, marks: Marks) {
    if !buf.is_empty() {
        out.push_str(&run(buf, marks, None));
        buf.clear();
    }
}

/// Text without the characters XML can't hold; a tab reads as a space.
fn clean(text: &str) -> String {
    text.chars()
        .filter_map(|c| match c {
            '\t' => Some(' '),
            '\u{FFFE}' | '\u{FFFF}' => None,
            c if c.is_control() => None,
            c => Some(c),
        })
        .collect()
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn run_length(chars: &[char], from: usize, c: char) -> usize {
    chars[from..].iter().take_while(|&&x| x == c).count()
}

/// Where a run of exactly `ticks` backticks starts, at or after `from`.
fn find_ticks(chars: &[char], from: usize, ticks: usize) -> Option<usize> {
    let mut j = from;
    while j < chars.len() {
        if chars[j] == '`' {
            let len = run_length(chars, j, '`');
            if len == ticks {
                return Some(j);
            }
            j += len;
        } else {
            j += 1;
        }
    }
    None
}

/// A mark of `len` characters at `i` can open: text follows it at once, and
/// an underscore isn't inside a word.
fn opens(chars: &[char], i: usize, len: usize) -> bool {
    let after = chars.get(i + len).is_some_and(|c| !c.is_whitespace());
    let inside_word = chars[i] == '_' && i > 0 && chars[i - 1].is_alphanumeric();
    after && !inside_word
}

/// A mark at `i` can close: text sits right before it, and an underscore
/// isn't inside a word.
fn closes(chars: &[char], i: usize, len: usize) -> bool {
    let before = i > 0 && !chars[i - 1].is_whitespace();
    let inside_word = chars[i] == '_' && chars.get(i + len).is_some_and(|c| c.is_alphanumeric());
    before && !inside_word
}

fn closer_after(chars: &[char], from: usize, c: char, len: usize) -> bool {
    (from..chars.len()).any(|j| {
        j + len <= chars.len() && chars[j..j + len].iter().all(|&x| x == c) && closes(chars, j, len)
    })
}

/// `[label](url)` starting at the `[` at `i`: the label, the address and
/// the index just past the `)`.
fn link_at(chars: &[char], i: usize) -> Option<(String, String, usize)> {
    let mut depth = 0;
    let mut j = i;
    let close = loop {
        match chars.get(j)? {
            '\\' => j += 1,
            '[' => depth += 1,
            ']' => {
                depth -= 1;
                if depth == 0 {
                    break j;
                }
            }
            _ => {}
        }
        j += 1;
    };
    if chars.get(close + 1) != Some(&'(') {
        return None;
    }
    let end = (close + 2..chars.len()).find(|&k| chars[k] == ')')?;
    let label: String = chars[i + 1..close].iter().filter(|&&c| c != '\\').collect();
    let target: String = chars[close + 2..end].iter().collect();
    let url = target.split_whitespace().next().unwrap_or("").trim_matches(|c| c == '<' || c == '>');
    Some((label, url.to_string(), end + 1))
}

/// Only web and mail addresses become links; a file path stays text.
fn is_web_link(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    ["http://", "https://", "mailto:"].iter().any(|scheme| lower.starts_with(scheme))
}

/// "```" or "~~~" (or longer) opening a code block.
fn fence_of(trimmed: &str) -> Option<String> {
    let first = trimmed.chars().next().filter(|&c| c == '`' || c == '~')?;
    let len = trimmed.chars().take_while(|&c| c == first).count();
    (len >= 3).then(|| first.to_string().repeat(len))
}

fn closes_fence(trimmed: &str, fence: &str) -> bool {
    let first = fence.chars().next().unwrap_or('`');
    let len = trimmed.chars().take_while(|&c| c == first).count();
    len >= fence.len() && trimmed.chars().skip(len).all(char::is_whitespace)
}

fn heading(line: &str) -> Option<(usize, &str)> {
    let text = line.trim_start();
    let level = text.chars().take_while(|&c| c == '#').count();
    if !(1..=6).contains(&level) {
        return None;
    }
    let rest = &text[level..];
    if !rest.is_empty() && !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let rest = rest.trim();
    let without_closing = rest.trim_end_matches('#');
    Some((level, if without_closing.ends_with(' ') { without_closing.trim_end() } else { rest }))
}

/// A heading that opens the reference list: "References", "Works Cited", "Bibliography",
/// "Sanggunian", "Mga Sanggunian" or "Talasanggunian".
fn is_references(heading: &str) -> bool {
    let name = heading.trim().trim_end_matches(':').trim_end();
    ["references", "works cited", "bibliography", "sanggunian", "mga sanggunian", "talasanggunian"]
        .iter()
        .any(|list| name.eq_ignore_ascii_case(list))
}

fn is_divider(trimmed: &str) -> bool {
    let marks: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    marks.len() >= 3 && ['-', '*', '_'].iter().any(|&c| marks.chars().all(|x| x == c))
}

fn indent_width(line: &str) -> usize {
    line.chars()
        .take_while(|c| c.is_whitespace())
        .map(|c| if c == '\t' { 4 } else { 1 })
        .sum()
}

/// Where a list level's text starts, in twentieths of a point.
fn indent_of(level: usize) -> usize {
    720 + 360 * level
}

fn list_item(line: &str) -> Option<Item<'_>> {
    let indent = indent_width(line);
    let text = line.trim_start();
    if let Some(rest) = text.strip_prefix(['-', '*', '+']) {
        return rest.starts_with([' ', '\t']).then(|| Item { indent, number: None, text: rest.trim() });
    }
    let digits = text.chars().take_while(char::is_ascii_digit).count();
    if !(1..=9).contains(&digits) {
        return None;
    }
    let rest = text[digits..].strip_prefix(['.', ')'])?;
    if !rest.starts_with([' ', '\t']) {
        return None;
    }
    Some(Item { indent, number: text[..digits].parse().ok(), text: rest.trim() })
}

/// "[ ] to do" and "[x] done" as boxes.
fn task_box(text: &str) -> String {
    if let Some(rest) = text.strip_prefix("[ ] ") {
        format!("☐ {rest}")
    } else if let Some(rest) = text.strip_prefix("[x] ").or_else(|| text.strip_prefix("[X] ")) {
        format!("☑ {rest}")
    } else {
        text.to_string()
    }
}

/// A `| a | b |` line, as the app's renderer spots one.
fn is_table_row(line: &str) -> bool {
    let text = line.trim();
    text.starts_with('|') && text[1..].contains('|')
}

fn is_separator_row(line: &str) -> bool {
    let cells = cells(line);
    !cells.is_empty()
        && cells.iter().all(|cell| {
            let inner = cell.strip_prefix(':').unwrap_or(cell);
            let inner = inner.strip_suffix(':').unwrap_or(inner);
            !inner.is_empty() && inner.chars().all(|c| c == '-')
        })
}

/// A table line's cells; `\|` is a bar inside a cell.
fn cells(line: &str) -> Vec<String> {
    let text = line.trim();
    let text = text.strip_prefix('|').unwrap_or(text);
    let text = if text.ends_with('|') && !text.ends_with("\\|") { &text[..text.len() - 1] } else { text };
    let mut cells = vec![String::new()];
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&'|') => {
                cells.last_mut().unwrap().push_str("\\|");
                chars.next();
            }
            '|' => cells.push(String::new()),
            c => cells.last_mut().unwrap().push(c),
        }
    }
    cells.iter().map(|cell| cell.trim().to_string()).collect()
}

fn styles() -> String {
    let heading = |level: usize, size: usize, italic: bool| {
        format!(
            r#"<w:style w:type="paragraph" w:styleId="Heading{level}"><w:name w:val="heading {level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="{}" w:after="120"/><w:outlineLvl w:val="{}"/></w:pPr><w:rPr><w:b/>{}<w:color w:val="1F2A44"/><w:sz w:val="{size}"/><w:szCs w:val="{size}"/></w:rPr></w:style>"#,
            if level <= 2 { 360 } else { 240 },
            level - 1,
            if italic { "<w:i/>" } else { "" }
        )
    };
    let border = |side: &str| format!(r#"<w:{side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>"#);
    let borders: String = ["top", "left", "bottom", "right", "insideH", "insideV"].iter().map(|side| border(side)).collect();
    format!(
        r#"{XML_HEAD}<w:styles xmlns:w="{W_NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>{}{}{}{}{}{}<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="29"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BFBFBF"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:rPr><w:i/><w:color w:val="595959"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:spacing w:after="60"/><w:ind w:left="720"/></w:pPr></w:style><w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style><w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style><w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Inline Code"/><w:basedOn w:val="DefaultParagraphFont"/><w:qFormat/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/><w:szCs w:val="20"/><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/></w:rPr></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:pPr><w:spacing w:before="40" w:after="40" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblBorders>{borders}</w:tblBorders></w:tblPr></w:style></w:styles>"#,
        heading(1, 32, false),
        heading(2, 28, false),
        heading(3, 26, false),
        heading(4, 24, false),
        heading(5, 22, false),
        heading(6, 22, true),
    )
}

