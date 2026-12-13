
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContentKind {
    Text,
    Thinking,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContentChunk {
    pub kind: ContentKind,
    pub text: String,
}

const OPEN_TAG: &str = "<think>";
const CLOSE_TAG: &str = "</think>";

const SPECIAL_MARKER: &str = "｜end▁of▁thinking｜";

/// Whether `text` starts with a prefix of the special marker. `prefix_len` is
/// how many bytes of it are present, which is the whole marker when it has
/// fully arrived.
fn marker_prefix_len(text: &str) -> usize {
    let mut len = 0;
    let mut chars = text.chars();
    for expected in SPECIAL_MARKER.chars() {
        match chars.next() {
            Some(actual) if actual == expected => len += actual.len_utf8(),
            _ => break,
        }
    }
    len
}

/// Remove every special marker from `text`. A trailing partial marker is held
/// back rather than emitted, and the second return value says so, so a marker
/// split across two stream chunks cannot leak into the answer.
fn strip_special_markers(text: &str) -> (String, bool) {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    loop {
        match rest.find(SPECIAL_MARKER) {
            Some(index) => {
                out.push_str(&rest[..index]);
                rest = &rest[index + SPECIAL_MARKER.len()..];
            }
            None => {
                // No complete marker left. A trailing prefix of one is held
                // back in case the rest arrives in the next chunk.
                let hold = (1..rest.len())
                    .filter(|index| rest.is_char_boundary(*index))
                    .map(|index| (index, marker_prefix_len(&rest[index..])))
                    .find(|(index, len)| *len > 0 && *index + *len == rest.len())
                    .map(|(index, _)| index);
                match hold {
                    Some(index) => {
                        out.push_str(&rest[..index]);
                        return (out, true);
                    }
                    None => {
                        out.push_str(rest);
                        return (out, false);
                    }
                }
            }
        }
    }
}

#[derive(Default)]
pub struct ThinkTagParser {
    buffer: String,
    in_think: bool,
    /// A partial special marker held back from the last feed, so a marker the
    /// provider split across two chunks cannot reach the answer.
    held_marker: String,
}

impl ThinkTagParser {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feed one streamed chunk and return every complete content piece it yields.
    pub fn feed(&mut self, content: &str) -> Vec<ContentChunk> {
        // A held partial marker joins this chunk before anything is parsed;
        // together they either complete the marker or turn out to be ordinary
        // text that was only coincidentally a prefix.
        let content = if self.held_marker.is_empty() {
            content.to_string()
        } else {
            format!("{}{}", std::mem::take(&mut self.held_marker), content)
        };
        self.buffer.push_str(&content);
        let mut out = Vec::new();
        loop {
            if self.buffer.is_empty() {
                break;
            }
            let before = self.buffer.len();
            match self.step() {
                Some(chunk) => {
                    if !chunk.text.is_empty() {
                        out.push(chunk);
                    }
                }
                None => {
                    if self.buffer.len() == before {
                        break;
                    }
                }
            }
        }
        out
    }

    /// Flush whatever is still buffered when the stream ends.
    pub fn flush(&mut self) -> Option<ContentChunk> {
        // A held partial marker that never completed was ordinary text after
        // all; put it back so it is emitted instead of silently dropped.
        if !self.held_marker.is_empty() {
            self.buffer.insert_str(0, &std::mem::take(&mut self.held_marker));
        }
        if self.buffer.is_empty() {
            return None;
        }
        let kind = if self.in_think {
            ContentKind::Thinking
        } else {
            ContentKind::Text
        };
        let text = std::mem::take(&mut self.buffer);
        Some(ContentChunk { kind, text })
    }

    fn step(&mut self) -> Option<ContentChunk> {
        if self.in_think {
            self.parse_inside()
        } else {
            self.parse_outside()
        }
    }

    fn parse_outside(&mut self) -> Option<ContentChunk> {
        // Special markers are not tags: they are dropped from the text
        // entirely, and a partial one at the end is held for the next chunk.
        let (clean, holding) = strip_special_markers(&self.buffer);
        if holding {
            let hold_from = clean.len();
            self.held_marker = self.buffer[hold_from..].to_string();
            self.buffer.truncate(hold_from);
        } else if clean != self.buffer {
            self.buffer = clean;
        }

        let think_start = self.buffer.find(OPEN_TAG);
        let orphan_close = self.buffer.find(CLOSE_TAG);

        // A close tag with no open tag before it is dropped; the text around it
        // is still useful, so emit what precedes it.
        if let Some(close) = orphan_close {
            if think_start.map_or(true, |start| close < start) {
                let pre = self.buffer[..close].to_string();
                self.buffer.drain(..close + CLOSE_TAG.len());
                return non_empty(pre);
            }
        }

        let Some(think_start) = think_start else {
            // Hold back a trailing partial tag so it can complete next chunk.
            if let Some(last_bracket) = self.buffer.rfind('<') {
                let potential = &self.buffer[last_bracket..];
                if is_partial_tag(potential) {
                    let emit = self.buffer[..last_bracket].to_string();
                    self.buffer.drain(..last_bracket);
                    return non_empty(emit);
                }
            }
            let emit = std::mem::take(&mut self.buffer);
            return non_empty(emit);
        };

        let pre = self.buffer[..think_start].to_string();
        self.buffer.drain(..think_start + OPEN_TAG.len());
        self.in_think = true;
        non_empty(pre)
    }

    fn parse_inside(&mut self) -> Option<ContentChunk> {
        let Some(think_end) = self.buffer.find(CLOSE_TAG) else {
            if let Some(last_bracket) = self.buffer.rfind('<') {
                let potential = &self.buffer[last_bracket..];
                if potential.len() < CLOSE_TAG.len() && CLOSE_TAG.starts_with(potential) {
                    let emit = self.buffer[..last_bracket].to_string();
                    self.buffer.drain(..last_bracket);
                    return non_empty_thinking(emit);
                }
            }
            let emit = std::mem::take(&mut self.buffer);
            return non_empty_thinking(emit);
        };

        let thinking = self.buffer[..think_end].to_string();
        self.buffer.drain(..think_end + CLOSE_TAG.len());
        self.in_think = false;
        non_empty_thinking(thinking)
    }
}

fn is_partial_tag(potential: &str) -> bool {
    (potential.len() < OPEN_TAG.len() && OPEN_TAG.starts_with(potential))
        || (potential.len() < CLOSE_TAG.len() && CLOSE_TAG.starts_with(potential))
}

fn non_empty(text: String) -> Option<ContentChunk> {
    if text.is_empty() {
        None
    } else {
        Some(ContentChunk {
            kind: ContentKind::Text,
            text,
        })
    }
}

fn non_empty_thinking(text: String) -> Option<ContentChunk> {
    if text.is_empty() {
        None
    } else {
        Some(ContentChunk {
            kind: ContentKind::Thinking,
            text,
        })
    }
}

