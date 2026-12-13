use anyhow::{bail, Context, Result};
use serde::Serialize;
use std::fs;
use std::path::Path;

const MAX_PREVIEW_BYTES: usize = 300_000;

/// Hard ceiling on the nodes one tree may contain.
///
/// Depth and per-directory limits alone do not bound the result: with a project
/// root like `C:\` a depth-8 walk with 400 entries per directory describes
/// millions of nodes. A sidebar that large is unusable anyway, and rendering it
/// costs the window its frame rate, so the walk stops at a budget instead.
const MAX_TREE_NODES: usize = 5_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceNode {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub children: Option<Vec<WorkspaceNode>>,
}

pub fn build_tree(root: &Path) -> Result<WorkspaceNode> {
    if !root.exists() {
        bail!("project folder does not exist");
    }
    let mut budget = MAX_TREE_NODES;
    build_node(root, root, 0, &mut budget)
}

fn build_node(
    root: &Path,
    path: &Path,
    depth: usize,
    budget: &mut usize,
) -> Result<WorkspaceNode> {
    if depth > 8 {
        bail!("tree too deep");
    }
    if *budget == 0 {
        bail!("tree budget exhausted");
    }
    *budget -= 1;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_string_lossy().into_owned());
    if path.is_file() {
        return Ok(WorkspaceNode {
            name,
            path: rel(root, path),
            kind: "file".into(),
            children: None,
        });
    }
    let mut children = Vec::new();
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten().take(400) {
            if *budget == 0 {
                break;
            }
            let child = entry.path();
            let child_name = entry.file_name().to_string_lossy().into_owned();
            if is_ignored(&child_name) {
                continue;
            }
            if child.is_dir() {
                if let Ok(node) = build_node(root, &child, depth + 1, budget) {
                    children.push(node);
                }
            } else {
                *budget -= 1;
                children.push(WorkspaceNode {
                    name: child_name,
                    path: rel(root, &child),
                    kind: "file".into(),
                    children: None,
                });
            }
        }
    }
    children.sort_by(|a, b| {
        (b.kind.as_str() == "dir")
            .cmp(&(a.kind.as_str() == "dir"))
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });
    Ok(WorkspaceNode {
        name,
        path: rel(root, path),
        kind: "dir".into(),
        children: Some(children),
    })
}

fn rel(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn is_ignored(name: &str) -> bool {
    matches!(
        name,
        "node_modules" | ".git" | "target" | "dist" | "build" | "__pycache__" | ".venv" | "venv"
    )
}

/// Read a text file for a preview: it must exist, be a file, and fit the cap.
///
/// Containment is the caller's business: paths arrive resolved by the same
/// rules the file tools use - the open project, or the fallback folder when
/// no project is open - so a page can be previewed before any project is.
pub fn read_document(path: &Path) -> Result<String> {
    if !path.exists() {
        bail!("file does not exist");
    }
    if path.is_dir() {
        bail!("cannot preview a directory");
    }
    let metadata = fs::metadata(path)?;
    if metadata.len() > MAX_PREVIEW_BYTES as u64 {
        bail!("file too large to preview");
    }
    fs::read_to_string(path).with_context(|| format!("read {}", path.display()))
}

