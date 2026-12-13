//! The run's checklist: `update_plan`.
//!
//! On any job that edits files or runs more than one command the agent writes its plan as a short checklist
//! and keeps it current as it works - one step in progress, the finished ones
//! ticked. The chat shows the list live above the work (chat.ts, the plan
//! block), so the user sees where the run is instead of a wall of tool rows.
//! A model that drifts on a long job is held to it: `done` is sent back while
//! a step is still open (agent.rs, `plan_before_done`), and a step that turns
//! out not to be needed is marked skipped - one left in progress that vanishes
//! from a later list is flagged back to the model, not silently dropped.

use anyhow::{bail, Result};
use serde::Serialize;
use serde_json::{json, Value};

/// A checklist longer than this is a project plan, not a run's steps.
const MAX_ITEMS: usize = 20;
/// One step is one short line.
const MAX_TEXT: usize = 200;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Pending,
    InProgress,
    Done,
    Skipped,
}

impl Status {
    fn from_wire(text: &str) -> Option<Self> {
        match text.trim().to_ascii_lowercase().replace([' ', '-'], "_").as_str() {
            "pending" | "todo" | "not_started" => Some(Self::Pending),
            "in_progress" | "active" | "doing" | "working" => Some(Self::InProgress),
            "done" | "completed" | "complete" | "finished" => Some(Self::Done),
            "skipped" | "skip" | "dropped" | "cancelled" | "canceled" => Some(Self::Skipped),
            _ => None,
        }
    }

    fn is_open(&self) -> bool {
        matches!(self, Self::Pending | Self::InProgress)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Item {
    pub text: String,
    pub status: Status,
}

pub fn schema() -> Value {
    json!({ "type": "function", "function": {
        "name": "update_plan",
        "description": "Write or update this task's checklist, shown live to the user. Use it for every request that edits files or runs more than one command, sent with your first tool call of the turn: send the whole list each time, with exactly one step in_progress while you work, and mark each step done the moment it is finished. A step that turns out not to be needed is marked skipped. `done` is refused while a step is still pending or in_progress. Skip it only for a question, pure conversation or a single-command answer.",
        "parameters": {
            "type": "object",
            "properties": {
                "items": {
                    "type": "array",
                    "description": "Every step, in order",
                    "items": {
                        "type": "object",
                        "properties": {
                            "text": { "type": "string", "description": "The step, one short plain line in the user's words" },
                            "status": { "type": "string", "enum": ["pending", "in_progress", "done", "skipped"] }
                        },
                        "required": ["text", "status"]
                    }
                }
            },
            "required": ["items"]
        }
    } })
}

/// The checklist a call carries, or why it cannot be used.
pub fn parse(args: &Value) -> Result<Vec<Item>> {
    // Some models send the list as a JSON string rather than an array.
    let parsed;
    let raw = match args.get("items") {
        Some(Value::String(text)) => {
            parsed = serde_json::from_str::<Value>(text).unwrap_or(Value::Null);
            &parsed
        }
        Some(value) => value,
        None => bail!("send `items`: every step of the plan, each with text and status"),
    };
    let Some(list) = raw.as_array() else {
        bail!("`items` must be a list of steps, each with text and status");
    };
    if list.is_empty() {
        bail!("the plan needs at least one step");
    }
    if list.len() > MAX_ITEMS {
        bail!("keep the plan to {MAX_ITEMS} steps or fewer - group small steps together");
    }
    let mut items = Vec::with_capacity(list.len());
    for (index, entry) in list.iter().enumerate() {
        let (text, status) = match entry {
            Value::String(text) => (text.as_str(), Some(Status::Pending)),
            Value::Object(_) => (
                entry.get("text").or_else(|| entry.get("step")).and_then(Value::as_str).unwrap_or(""),
                Status::from_wire(entry.get("status").and_then(Value::as_str).unwrap_or("pending")),
            ),
            _ => ("", None),
        };
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() {
            bail!("step {} has no text", index + 1);
        }
        let Some(status) = status else {
            bail!("step {} needs a status of pending, in_progress, done or skipped", index + 1);
        };
        let text = if text.chars().count() > MAX_TEXT {
            format!("{}…", text.chars().take(MAX_TEXT - 1).collect::<String>())
        } else {
            text
        };
        items.push(Item { text, status });
    }
    Ok(items)
}

/// The steps still waiting or being worked on.
pub fn open_items(items: &[Item]) -> Vec<&Item> {
    items.iter().filter(|item| item.status.is_open()).collect()
}

fn finished(items: &[Item]) -> usize {
    items.iter().filter(|item| !item.status.is_open()).count()
}

/// The tool's answer: the list as kept, and what comes next.
pub fn run_tool(args: &Value) -> Result<Value> {
    let items = parse(args)?;
    let open = open_items(&items);
    let working = items.iter().filter(|item| item.status == Status::InProgress).count();
    let next = if open.is_empty() {
        "Every step is finished or skipped. Check the result, then call done."
    } else if working == 0 {
        "Mark the step you start next in_progress, then work on it."
    } else if working > 1 {
        "Keep one step in_progress at a time: finish it, mark it done, then start the next."
    } else {
        "Carry on with the step in progress, and update the plan when it is finished."
    };
    Ok(json!({
        "items": items,
        "finished": finished(&items),
        "total": items.len(),
        "next": next,
    }))
}

/// The card's line for an update, e.g. "plan: 2 of 5 done · 1 skipped". The
/// done figure is the ticked steps only - a skipped one is counted apart.
pub fn summary(output: Option<&Value>) -> String {
    let count = |key: &str| output.and_then(|v| v.get(key)).and_then(Value::as_u64).unwrap_or(0);
    let items = output.and_then(|v| v.get("items")).and_then(Value::as_array);
    let status_count = |want: &str| {
        items
            .map(|list| {
                list.iter()
                    .filter(|i| i.get("status").and_then(Value::as_str) == Some(want))
                    .count() as u64
            })
            .unwrap_or(0)
    };
    let skipped = status_count("skipped");
    // Without an items list to count, fall back to the closed figure.
    let done = if items.is_some() { status_count("done") } else { count("finished") };
    let mut line = format!("plan: {} of {} done", done, count("total"));
    if skipped > 0 {
        line.push_str(&format!(" · {skipped} skipped"));
    }
    line
}

/// Why `done` goes back while the plan still has open steps.
pub fn bounce_note(items: &[Item]) -> Option<String> {
    let open = open_items(items);
    if open.is_empty() {
        return None;
    }
    let list = open
        .iter()
        .map(|item| format!("- {}", item.text))
        .collect::<Vec<_>>()
        .join("\n");
    Some(format!(
        "Not done yet: your plan still has {} open step{}:\n{list}\nFinish them, then call update_plan with each one marked done. A step that turned out not to be needed is marked skipped - say why in your summary. Then call done again.",
        open.len(),
        if open.len() == 1 { "" } else { "s" }
    ))
}

