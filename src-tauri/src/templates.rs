//! The starter websites on the welcome screen's template row. Each is one
//! self-contained page (`src/templates/<id>.html`): the welcome shows it live as
//! the card's thumbnail, and a New project from it starts with that very page as
//! its index.html - so what the person clicked is what they get.

use std::path::Path;

/// One starter site.
pub struct Template {
    pub id: &'static str,
    /// The card's label.
    pub name: &'static str,
    /// What it is for, in a few words (the card's tooltip).
    pub note: &'static str,
    /// The folder a project from it starts in, before a number is added.
    pub folder: &'static str,
    pub page: &'static str,
}

pub const ALL: &[Template] = &[
    Template {
        id: "landing",
        name: "Landing page",
        note: "A bold product page: hero, features and pricing",
        folder: "landing-page",
        page: include_str!("../../src/templates/landing.html"),
    },
    Template {
        id: "store",
        name: "Store",
        note: "A warm online shop with products and collections",
        folder: "store",
        page: include_str!("../../src/templates/store.html"),
    },
    Template {
        id: "portfolio",
        name: "Portfolio",
        note: "A designer's showcase: work, about and contact",
        folder: "portfolio",
        page: include_str!("../../src/templates/portfolio.html"),
    },
    Template {
        id: "restaurant",
        name: "Restaurant",
        note: "A wood-fired kitchen with a menu and bookings",
        folder: "restaurant",
        page: include_str!("../../src/templates/restaurant.html"),
    },
    Template {
        id: "agency",
        name: "Agency",
        note: "A bold studio site: services and case studies",
        folder: "agency",
        page: include_str!("../../src/templates/agency.html"),
    },
    Template {
        id: "dashboard",
        name: "Dashboard",
        note: "A customer dashboard with charts and a table",
        folder: "dashboard",
        page: include_str!("../../src/templates/dashboard.html"),
    },
];

/// What the welcome's card needs: the label, the tooltip and the whole page,
/// which it shows live (scaled down) as the thumbnail.
#[derive(serde::Serialize)]
pub struct Info {
    pub id: &'static str,
    pub name: &'static str,
    pub note: &'static str,
    pub html: &'static str,
}

pub fn list() -> Vec<Info> {
    ALL.iter()
        .map(|t| Info { id: t.id, name: t.name, note: t.note, html: t.page })
        .collect()
}

pub fn get(id: &str) -> Option<&'static Template> {
    ALL.iter().find(|template| template.id == id)
}

/// A folder name under `parent` that nobody has taken: "store", then "store-2".
pub fn free_name(parent: &Path, base: &str) -> String {
    if !parent.join(base).exists() {
        return base.to_string();
    }
    (2..)
        .map(|n| format!("{base}-{n}"))
        .find(|name| !parent.join(name).exists())
        .unwrap_or_else(|| base.to_string())
}

