//! Skills: instruction packs the user teaches the agent once and reuses.
//!
//! A skill is a folder holding a `SKILL.md` - YAML-ish front matter with a
//! `name` and a `description`, then the instructions - plus any files the
//! instructions point at. It is the open Agent Skills layout, so a skill
//! written for another agent drops straight in.
//!
//! Three places hold them, the nearer one winning on a shared name:
//! - project: `<project>/.hormachuelos/skills/<name>/`, travelling with the code;
//! - personal: `<app data>/skills/<name>/`, for every project;
//! - built in: the starter pack compiled into the app (read-only; it can be
//!   switched off, or copied into a personal skill and changed).
//!
//! Only each skill's name and description ride in the system prompt. The agent
//! opens a skill with `use_skill` when a task matches it, so a large library
//! costs a line per skill, not its whole text, on every run.

use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The longest instructions one skill may hold.
const BODY_LIMIT: usize = 60_000;
/// The Agent Skills limits on the name and the description.
const NAME_LIMIT: usize = 64;
const DESCRIPTION_LIMIT: usize = 1_024;
/// How many skills the prompt lists; past this the list says how many more.
/// The Roblox plan's thirteen skills sit on top of the starter pack's fifty-odd,
/// so the limit leaves room for both.
const PROMPT_LIST_LIMIT: usize = 80;
/// An imported folder is copied whole, within these bounds.
const IMPORT_FILE_LIMIT: usize = 60;
const IMPORT_BYTES_LIMIT: u64 = 4 * 1024 * 1024;
/// The marker file that switches a personal or project skill off.
const OFF_MARKER: &str = ".off";

/// The starter pack: (folder name, SKILL.md text).
const BUILTIN: &[(&str, &str)] = &[
    ("landing-page-ph", include_str!("../skills/landing-page-ph/SKILL.md")),
    ("online-store", include_str!("../skills/online-store/SKILL.md")),
    ("expo-mobile-app", include_str!("../skills/expo-mobile-app/SKILL.md")),
    ("supabase-backend", include_str!("../skills/supabase-backend/SKILL.md")),
    ("facebook-ad-copy", include_str!("../skills/facebook-ad-copy/SKILL.md")),
    ("social-growth", include_str!("../skills/social-growth/SKILL.md")),
    // How to work, not what to build: every house model checks, debugs,
    // plans and reviews like a careful developer.
    ("verify-before-done", include_str!("../skills/verify-before-done/SKILL.md")),
    ("debug-systematically", include_str!("../skills/debug-systematically/SKILL.md")),
    ("plan-big-tasks", include_str!("../skills/plan-big-tasks/SKILL.md")),
    ("read-before-edit", include_str!("../skills/read-before-edit/SKILL.md")),
    ("safe-changes", include_str!("../skills/safe-changes/SKILL.md")),
    ("self-review", include_str!("../skills/self-review/SKILL.md")),
    // Supabase's own agent skills (supabase/agent-skills, MIT) and a community
    // Next.js auth skill (sickn33/antigravity-awesome-skills, Apache 2.0);
    // see skills/THIRD_PARTY_NOTICES.md.
    ("supabase", include_str!("../skills/supabase/SKILL.md")),
    ("supabase-postgres-best-practices", include_str!("../skills/supabase-postgres-best-practices/SKILL.md")),
    ("nextjs-supabase-auth", include_str!("../skills/nextjs-supabase-auth/SKILL.md")),
    // What clients build most, and how to keep it fast and safe.
    ("ph-payments", include_str!("../skills/ph-payments/SKILL.md")),
    ("deploy-vercel", include_str!("../skills/deploy-vercel/SKILL.md")),
    ("modern-ui-design", include_str!("../skills/modern-ui-design/SKILL.md")),
    ("fix-errors-from-screenshot", include_str!("../skills/fix-errors-from-screenshot/SKILL.md")),
    ("seo-basics", include_str!("../skills/seo-basics/SKILL.md")),
    ("taglish-writer", include_str!("../skills/taglish-writer/SKILL.md")),
    ("docs-and-sheets", include_str!("../skills/docs-and-sheets/SKILL.md")),
    ("wordpress-shopify-help", include_str!("../skills/wordpress-shopify-help/SKILL.md")),
    ("code-explainer", include_str!("../skills/code-explainer/SKILL.md")),
    ("security-check", include_str!("../skills/security-check/SKILL.md")),
    ("speed-up-site", include_str!("../skills/speed-up-site/SKILL.md")),
    ("api-integration", include_str!("../skills/api-integration/SKILL.md")),
    ("threejs-3d", include_str!("../skills/threejs-3d/SKILL.md")),
    ("game-2d", include_str!("../skills/game-2d/SKILL.md")),
    ("object-scenes", include_str!("../skills/object-scenes/SKILL.md")),
    // Design quality: recipe-based skills so every house model ships pages
    // that look designed, and a verify loop that checks what was rendered.
    ("web-design", include_str!("../skills/web-design/SKILL.md")),
    ("app-ui", include_str!("../skills/app-ui/SKILL.md")),
    ("mobile-app", include_str!("../skills/mobile-app/SKILL.md")),
    ("desktop-app", include_str!("../skills/desktop-app/SKILL.md")),
    ("visual-qa", include_str!("../skills/visual-qa/SKILL.md")),
    // Rewritten from msitarzewski/agency-agents (MIT), as are meeting-notes,
    // roblox-economy and roblox-avatar-items; see skills/THIRD_PARTY_NOTICES.md.
    ("persona-walkthrough", include_str!("../skills/persona-walkthrough/SKILL.md")),
    ("project-scaffold", include_str!("../skills/project-scaffold/SKILL.md")),
    ("fullstack-app", include_str!("../skills/fullstack-app/SKILL.md")),
    // Video: scenes rendered to MP4 in code, and AI clips directed well.
    ("motion-video", include_str!("../skills/motion-video/SKILL.md")),
    ("video-direction", include_str!("../skills/video-direction/SKILL.md")),
    // Editing footage that already exists: cuts, captions, reels, sound, color.
    ("video-editing", include_str!("../skills/video-editing/SKILL.md")),
    ("captions-subtitles", include_str!("../skills/captions-subtitles/SKILL.md")),
    ("short-form-reels", include_str!("../skills/short-form-reels/SKILL.md")),
    ("audio-for-video", include_str!("../skills/audio-for-video/SKILL.md")),
    ("color-grading", include_str!("../skills/color-grading/SKILL.md")),
    ("talking-head-podcast", include_str!("../skills/talking-head-podcast/SKILL.md")),
    ("product-showcase-video", include_str!("../skills/product-showcase-video/SKILL.md")),
    ("screen-recording-tutorials", include_str!("../skills/screen-recording-tutorials/SKILL.md")),
    ("video-export-thumbnails", include_str!("../skills/video-export-thumbnails/SKILL.md")),
    // Editing pictures that already exist: cut-outs, product photos, upscaling.
    ("image-editing", include_str!("../skills/image-editing/SKILL.md")),
    ("android-apk", include_str!("../skills/android-apk/SKILL.md")),
    // Product work: a lean PRD from a proven template, for the founders and
    // makers building a product with the app.
    ("create-prd", include_str!("../skills/create-prd/SKILL.md")),
    ("meeting-notes", include_str!("../skills/meeting-notes/SKILL.md")),
    // Cloning an app's features clean-room, in eleven stages kept as files so
    // the pack costs one line in the prompt; see skills/THIRD_PARTY_NOTICES.md.
    ("replica", include_str!("../skills/replica/SKILL.md")),
    // Looking inside built software, through the REA connector.
    ("reverse-engineer-anything", include_str!("../skills/reverse-engineer-anything/SKILL.md")),
    // Building Roblox games: the Roblox plan's skills. They stay closed to an
    // account that is not on the plan (`plan_locked`). roblox-core is the entry:
    // its whole text rides in the prompt of every Roblox run (`roblox_note`) and
    // it points at the other twelve.
    ("roblox-core", include_str!("../skills/roblox-core/SKILL.md")),
    ("roblox-security", include_str!("../skills/roblox-security/SKILL.md")),
    ("roblox-data-save", include_str!("../skills/roblox-data-save/SKILL.md")),
    ("roblox-gameplay", include_str!("../skills/roblox-gameplay/SKILL.md")),
    ("roblox-ui", include_str!("../skills/roblox-ui/SKILL.md")),
    ("roblox-monetization", include_str!("../skills/roblox-monetization/SKILL.md")),
    ("roblox-performance", include_str!("../skills/roblox-performance/SKILL.md")),
    ("roblox-publish", include_str!("../skills/roblox-publish/SKILL.md")),
    ("roblox-visuals", include_str!("../skills/roblox-visuals/SKILL.md")),
    ("roblox-game-design", include_str!("../skills/roblox-game-design/SKILL.md")),
    ("roblox-tooling", include_str!("../skills/roblox-tooling/SKILL.md")),
    ("roblox-economy", include_str!("../skills/roblox-economy/SKILL.md")),
    ("roblox-avatar-items", include_str!("../skills/roblox-avatar-items/SKILL.md")),
];

/// The plans that open the built-in Roblox skills: the Roblox plan, Pro and
/// every Max plan (founders, 16 Nov 2026). The P560 `pro` sells as "Plus" and
/// stays closed, as do Lite and the free trial.
const ROBLOX_PLANS: &[&str] = &["roblox", "pro5x", "pro10x", "pro20x", "max20x"];
/// Every Roblox skill's name starts with this.
const ROBLOX_PREFIX: &str = "roblox-";
/// Whether the signed-in account's plan opens the Roblox skills; see `set_plan`.
static ROBLOX_UNLOCKED: AtomicBool = AtomicBool::new(false);

/// Tell the skills which plan the account is on. `config::normalize_settings`
/// calls it whenever the settings are read or saved, so a plan change opens or
/// closes the Roblox skills at once.
pub fn set_plan(plan: &str) {
    ROBLOX_UNLOCKED.store(ROBLOX_PLANS.contains(&plan), Ordering::Relaxed);
}

/// The founders' switch for trying the Roblox skills on any account: set the
/// environment variable `HORMA_ROBLOX` to anything but empty, 0 or false.
fn roblox_forced() -> bool {
    std::env::var("HORMA_ROBLOX").is_ok_and(|value| {
        let value = value.trim();
        !value.is_empty() && value != "0" && !value.eq_ignore_ascii_case("false")
    })
}

/// Whether a built-in skill sits behind a plan this account is not on. Only
/// the starter pack's own skills can: a skill the user wrote is theirs.
pub fn plan_locked(skill: &str) -> bool {
    skill.starts_with(ROBLOX_PREFIX) && !ROBLOX_UNLOCKED.load(Ordering::Relaxed) && !roblox_forced()
}

/// Starter skills that only work through one connector: (skill, gallery id).
/// The prompt lists such a skill only while that connector is added and on,
/// so a run without the tools is never pointed at them.
const NEEDS_CONNECTOR: &[(&str, &str)] = &[("reverse-engineer-anything", "rea")];

fn connector_missing(skill: &str) -> bool {
    let Some((_, catalog)) = NEEDS_CONNECTOR.iter().find(|(name, _)| *name == skill) else {
        return false;
    };
    !crate::mcp::load().iter().any(|connector| connector.catalog == *catalog && connector.enabled)
}

/// Files that ride with a starter skill: (skill, path inside it, text). The
/// agent opens one with `use_skill` and `file`, since a built-in skill has no
/// folder on disk to read from.
const BUILTIN_FILES: &[(&str, &str, &str)] = &[
    ("threejs-3d", "references/pinnacle-bar.md", include_str!("../skills/threejs-3d/references/pinnacle-bar.md")),
    ("threejs-3d", "references/product-shot.md", include_str!("../skills/threejs-3d/references/product-shot.md")),
    ("threejs-3d", "references/lava-lamp.md", include_str!("../skills/threejs-3d/references/lava-lamp.md")),
    ("threejs-3d", "assets/lava-lamp-starter.html", include_str!("../skills/threejs-3d/assets/lava-lamp-starter.html")),
    ("threejs-3d", "references/voxel-games.md", include_str!("../skills/threejs-3d/references/voxel-games.md")),
    ("threejs-3d", "references/games.md", include_str!("../skills/threejs-3d/references/games.md")),
    ("threejs-3d", "references/models.md", include_str!("../skills/threejs-3d/references/models.md")),
    ("threejs-3d", "references/realistic.md", include_str!("../skills/threejs-3d/references/realistic.md")),
    ("threejs-3d", "references/photorealism.md", include_str!("../skills/threejs-3d/references/photorealism.md")),
    ("threejs-3d", "references/lighting-materials.md", include_str!("../skills/threejs-3d/references/lighting-materials.md")),
    ("threejs-3d", "references/physics.md", include_str!("../skills/threejs-3d/references/physics.md")),
    ("threejs-3d", "references/game-feel.md", include_str!("../skills/threejs-3d/references/game-feel.md")),
    ("threejs-3d", "references/game-audio.md", include_str!("../skills/threejs-3d/references/game-audio.md")),
    ("threejs-3d", "references/gameplay-ai.md", include_str!("../skills/threejs-3d/references/gameplay-ai.md")),
    ("web-design", "references/anti-generic.md", include_str!("../skills/web-design/references/anti-generic.md")),
    ("web-design", "references/type-color.md", include_str!("../skills/web-design/references/type-color.md")),
    ("web-design", "references/layout-patterns.md", include_str!("../skills/web-design/references/layout-patterns.md")),
    ("web-design", "references/imagery-motion.md", include_str!("../skills/web-design/references/imagery-motion.md")),
    ("web-design", "references/free-resources.md", include_str!("../skills/web-design/references/free-resources.md")),
    ("docs-and-sheets", "assets/md-to-docx.ps1", include_str!("../skills/docs-and-sheets/assets/md-to-docx.ps1")),
    ("supabase", "assets/feedback-issue-template.md", include_str!("../skills/supabase/assets/feedback-issue-template.md")),
    ("supabase", "references/skill-feedback.md", include_str!("../skills/supabase/references/skill-feedback.md")),
    ("supabase-postgres-best-practices", "references/_sections.md", include_str!("../skills/supabase-postgres-best-practices/references/_sections.md")),
    ("supabase-postgres-best-practices", "references/advanced-full-text-search.md", include_str!("../skills/supabase-postgres-best-practices/references/advanced-full-text-search.md")),
    ("supabase-postgres-best-practices", "references/advanced-jsonb-indexing.md", include_str!("../skills/supabase-postgres-best-practices/references/advanced-jsonb-indexing.md")),
    ("supabase-postgres-best-practices", "references/conn-idle-timeout.md", include_str!("../skills/supabase-postgres-best-practices/references/conn-idle-timeout.md")),
    ("supabase-postgres-best-practices", "references/conn-limits.md", include_str!("../skills/supabase-postgres-best-practices/references/conn-limits.md")),
    ("supabase-postgres-best-practices", "references/conn-pooling.md", include_str!("../skills/supabase-postgres-best-practices/references/conn-pooling.md")),
    ("supabase-postgres-best-practices", "references/conn-prepared-statements.md", include_str!("../skills/supabase-postgres-best-practices/references/conn-prepared-statements.md")),
    ("supabase-postgres-best-practices", "references/data-batch-inserts.md", include_str!("../skills/supabase-postgres-best-practices/references/data-batch-inserts.md")),
    ("supabase-postgres-best-practices", "references/data-n-plus-one.md", include_str!("../skills/supabase-postgres-best-practices/references/data-n-plus-one.md")),
    ("supabase-postgres-best-practices", "references/data-pagination.md", include_str!("../skills/supabase-postgres-best-practices/references/data-pagination.md")),
    ("supabase-postgres-best-practices", "references/data-upsert.md", include_str!("../skills/supabase-postgres-best-practices/references/data-upsert.md")),
    ("supabase-postgres-best-practices", "references/lock-advisory.md", include_str!("../skills/supabase-postgres-best-practices/references/lock-advisory.md")),
    ("supabase-postgres-best-practices", "references/lock-deadlock-prevention.md", include_str!("../skills/supabase-postgres-best-practices/references/lock-deadlock-prevention.md")),
    ("supabase-postgres-best-practices", "references/lock-short-transactions.md", include_str!("../skills/supabase-postgres-best-practices/references/lock-short-transactions.md")),
    ("supabase-postgres-best-practices", "references/lock-skip-locked.md", include_str!("../skills/supabase-postgres-best-practices/references/lock-skip-locked.md")),
    ("supabase-postgres-best-practices", "references/monitor-explain-analyze.md", include_str!("../skills/supabase-postgres-best-practices/references/monitor-explain-analyze.md")),
    ("supabase-postgres-best-practices", "references/monitor-pg-stat-statements.md", include_str!("../skills/supabase-postgres-best-practices/references/monitor-pg-stat-statements.md")),
    ("supabase-postgres-best-practices", "references/monitor-vacuum-analyze.md", include_str!("../skills/supabase-postgres-best-practices/references/monitor-vacuum-analyze.md")),
    ("supabase-postgres-best-practices", "references/query-composite-indexes.md", include_str!("../skills/supabase-postgres-best-practices/references/query-composite-indexes.md")),
    ("supabase-postgres-best-practices", "references/query-covering-indexes.md", include_str!("../skills/supabase-postgres-best-practices/references/query-covering-indexes.md")),
    ("supabase-postgres-best-practices", "references/query-index-types.md", include_str!("../skills/supabase-postgres-best-practices/references/query-index-types.md")),
    ("supabase-postgres-best-practices", "references/query-missing-indexes.md", include_str!("../skills/supabase-postgres-best-practices/references/query-missing-indexes.md")),
    ("supabase-postgres-best-practices", "references/query-partial-indexes.md", include_str!("../skills/supabase-postgres-best-practices/references/query-partial-indexes.md")),
    ("supabase-postgres-best-practices", "references/schema-constraints.md", include_str!("../skills/supabase-postgres-best-practices/references/schema-constraints.md")),
    ("supabase-postgres-best-practices", "references/schema-data-types.md", include_str!("../skills/supabase-postgres-best-practices/references/schema-data-types.md")),
    ("supabase-postgres-best-practices", "references/schema-foreign-key-indexes.md", include_str!("../skills/supabase-postgres-best-practices/references/schema-foreign-key-indexes.md")),
    ("supabase-postgres-best-practices", "references/schema-lowercase-identifiers.md", include_str!("../skills/supabase-postgres-best-practices/references/schema-lowercase-identifiers.md")),
    ("supabase-postgres-best-practices", "references/schema-partitioning.md", include_str!("../skills/supabase-postgres-best-practices/references/schema-partitioning.md")),
    ("supabase-postgres-best-practices", "references/schema-primary-keys.md", include_str!("../skills/supabase-postgres-best-practices/references/schema-primary-keys.md")),
    ("supabase-postgres-best-practices", "references/security-privileges.md", include_str!("../skills/supabase-postgres-best-practices/references/security-privileges.md")),
    ("supabase-postgres-best-practices", "references/security-rls-basics.md", include_str!("../skills/supabase-postgres-best-practices/references/security-rls-basics.md")),
    ("supabase-postgres-best-practices", "references/security-rls-performance.md", include_str!("../skills/supabase-postgres-best-practices/references/security-rls-performance.md")),
    ("motion-video", "references/motion-principles.md", include_str!("../skills/motion-video/references/motion-principles.md")),
    ("motion-video", "references/design-systems.md", include_str!("../skills/motion-video/references/design-systems.md")),
    ("motion-video", "references/site-tour.md", include_str!("../skills/motion-video/references/site-tour.md")),
    // The desktop-app pass: find/raise the window with computer use, record it
    // with ffmpeg. This was missing from the list while SKILL.md already told
    // the agent to read it - so `use_skill` with it answered nothing and the
    // agent fell back to hand-rolled PowerShell.
    ("motion-video", "references/app-recording.md", include_str!("../skills/motion-video/references/app-recording.md")),
    ("motion-video", "references/promo-recipe.md", include_str!("../skills/motion-video/references/promo-recipe.md")),
    ("motion-video", "references/recipe-desktop.md", include_str!("../skills/motion-video/references/recipe-desktop.md")),
    ("motion-video", "references/recipe-apk.md", include_str!("../skills/motion-video/references/recipe-apk.md")),
    ("motion-video", "references/recipe-web.md", include_str!("../skills/motion-video/references/recipe-web.md")),
    ("motion-video", "references/film-grammar.md", include_str!("../skills/motion-video/references/film-grammar.md")),
    ("motion-video", "references/transitions.md", include_str!("../skills/motion-video/references/transitions.md")),
    // The kit catalogue, one bullet per kit file; `find` looks pieces up in it.
    ("motion-video", "references/kit.md", include_str!("../skills/motion-video/references/kit.md")),
    ("motion-video", "assets/render-video.mjs", include_str!("../skills/motion-video/assets/render-video.mjs")),
    ("motion-video", "assets/motion.js", include_str!("../skills/motion-video/assets/motion.js")),
    ("motion-video", "assets/mix-audio.mjs", include_str!("../skills/motion-video/assets/mix-audio.mjs")),
    ("motion-video", "assets/make-bed.mjs", include_str!("../skills/motion-video/assets/make-bed.mjs")),
    ("motion-video", "assets/make-voice.mjs", include_str!("../skills/motion-video/assets/make-voice.mjs")),
    ("motion-video", "assets/detect-beats.mjs", include_str!("../skills/motion-video/assets/detect-beats.mjs")),
    ("motion-video", "assets/check-scene.mjs", include_str!("../skills/motion-video/assets/check-scene.mjs")),
    ("motion-video", "assets/review-scene.mjs", include_str!("../skills/motion-video/assets/review-scene.mjs")),
    ("motion-video", "assets/score-video.mjs", include_str!("../skills/motion-video/assets/score-video.mjs")),
    // finish-film's NEXT STEP: the one fix to make first, in the shot it falls in.
    ("motion-video", "assets/next-step.mjs", include_str!("../skills/motion-video/assets/next-step.mjs")),
    // The door a block of the user's own goes through before their library
    // keeps it (motion_kit.rs save_block).
    ("motion-video", "assets/save-block.mjs", include_str!("../skills/motion-video/assets/save-block.mjs")),
    // The two gates the 2026-10 run proved necessary: a take that never
    // finalized, an old take reused, or a card that invents a feature.
    ("motion-video", "assets/check-take.mjs", include_str!("../skills/motion-video/assets/check-take.mjs")),
    ("motion-video", "assets/check-claims.mjs", include_str!("../skills/motion-video/assets/check-claims.mjs")),
    // The pipeline around one take: the feature list the claims are checked
    // against, the scripted take and its recorder, and the retake plan.
    ("motion-video", "assets/inventory.mjs", include_str!("../skills/motion-video/assets/inventory.mjs")),
    ("motion-video", "assets/make-brief.mjs", include_str!("../skills/motion-video/assets/make-brief.mjs")),
    ("motion-video", "assets/check-brief.mjs", include_str!("../skills/motion-video/assets/check-brief.mjs")),
    ("motion-video", "assets/report-brief.mjs", include_str!("../skills/motion-video/assets/report-brief.mjs")),
    ("motion-video", "assets/actions.schema.json", include_str!("../skills/motion-video/assets/actions.schema.json")),
    ("motion-video", "assets/run-actions.mjs", include_str!("../skills/motion-video/assets/run-actions.mjs")),
    ("motion-video", "assets/desk-actions.py", include_str!("../skills/motion-video/assets/desk-actions.py")),
    ("motion-video", "assets/record-take.mjs", include_str!("../skills/motion-video/assets/record-take.mjs")),
    ("motion-video", "assets/retake-plan.mjs", include_str!("../skills/motion-video/assets/retake-plan.mjs")),
    ("motion-video", "assets/take-track.mjs", include_str!("../skills/motion-video/assets/take-track.mjs")),
    ("motion-video", "assets/gl-transitions.js", include_str!("../skills/motion-video/assets/gl-transitions.js")),
    ("motion-video", "assets/scene-starter.html", include_str!("../skills/motion-video/assets/scene-starter.html")),
    // The one runtime every block (BLOCK_FILES) loads, and the web fonts some
    // of them use, each kept once: saved with the kit so a block finds them
    // beside the scene or one folder up, like motion.js.
    ("motion-video", "assets/gsap.min.js", include_str!("../skills/motion-video/assets/gsap.min.js")),
    ("motion-video", "assets/three.min.js", include_str!("../skills/motion-video/assets/three.min.js")),
    ("motion-video", "assets/fonts.js", include_str!("../skills/motion-video/assets/fonts.js")),
    ("motion-video", "blocks/INDEX.md", include_str!("../skills/motion-video/blocks/INDEX.md")),
    ("motion-video", "blocks/NOTICE.md", include_str!("../skills/motion-video/blocks/NOTICE.md")),
    // The fast path: every picture of a site in one command, and everything
    // after the scene (gates, mix, render, score, report) in another.
    ("motion-video", "assets/capture-site.mjs", include_str!("../skills/motion-video/assets/capture-site.mjs")),
    ("motion-video", "assets/finish-film.mjs", include_str!("../skills/motion-video/assets/finish-film.mjs")),
    ("motion-video", "assets/site-promo.html", include_str!("../skills/motion-video/assets/site-promo.html")),
    ("motion-video", "assets/story-promo.html", include_str!("../skills/motion-video/assets/story-promo.html")),
    ("motion-video", "assets/kinetic-promo.html", include_str!("../skills/motion-video/assets/kinetic-promo.html")),
    ("motion-video", "assets/darklight-promo.html", include_str!("../skills/motion-video/assets/darklight-promo.html")),
    ("motion-video", "assets/library-film.html", include_str!("../skills/motion-video/assets/library-film.html")),
    ("motion-video", "assets/site-promo-v2.html", include_str!("../skills/motion-video/assets/site-promo-v2.html")),
    ("motion-video", "assets/story-promo-v2.html", include_str!("../skills/motion-video/assets/story-promo-v2.html")),
    ("motion-video", "assets/kinetic-promo-v2.html", include_str!("../skills/motion-video/assets/kinetic-promo-v2.html")),
    ("motion-video", "assets/darklight-promo-v2.html", include_str!("../skills/motion-video/assets/darklight-promo-v2.html")),
    ("motion-video", "assets/library-film-v2.html", include_str!("../skills/motion-video/assets/library-film-v2.html")),
    ("motion-video", "assets/capture-apk.mjs", include_str!("../skills/motion-video/assets/capture-apk.mjs")),
    ("motion-video", "assets/capture-desktop.mjs", include_str!("../skills/motion-video/assets/capture-desktop.mjs")),
    ("captions-subtitles", "assets/captions.mjs", include_str!("../skills/captions-subtitles/assets/captions.mjs")),
    ("talking-head-podcast", "assets/cut-silences.mjs", include_str!("../skills/talking-head-podcast/assets/cut-silences.mjs")),
    ("threejs-3d", "assets/realism-check.mjs", include_str!("../skills/threejs-3d/assets/realism-check.mjs")),
    ("reverse-engineer-anything", "references/connection-and-recovery.md", include_str!("../skills/reverse-engineer-anything/references/connection-and-recovery.md")),
    ("reverse-engineer-anything", "references/native-and-artifacts.md", include_str!("../skills/reverse-engineer-anything/references/native-and-artifacts.md")),
    ("reverse-engineer-anything", "references/javascript-applications.md", include_str!("../skills/reverse-engineer-anything/references/javascript-applications.md")),
    ("reverse-engineer-anything", "references/android-applications.md", include_str!("../skills/reverse-engineer-anything/references/android-applications.md")),
    ("reverse-engineer-anything", "references/runtime-observation.md", include_str!("../skills/reverse-engineer-anything/references/runtime-observation.md")),
    ("reverse-engineer-anything", "references/evidence-workflows.md", include_str!("../skills/reverse-engineer-anything/references/evidence-workflows.md")),
    ("replica", "stages/architect.md", include_str!("../skills/replica/stages/architect.md")),
    ("replica", "stages/backend.md", include_str!("../skills/replica/stages/backend.md")),
    ("replica", "stages/brand.md", include_str!("../skills/replica/stages/brand.md")),
    ("replica", "stages/build.md", include_str!("../skills/replica/stages/build.md")),
    ("replica", "stages/deploy.md", include_str!("../skills/replica/stages/deploy.md")),
    ("replica", "stages/design.md", include_str!("../skills/replica/stages/design.md")),
    ("replica", "stages/diff.md", include_str!("../skills/replica/stages/diff.md")),
    ("replica", "stages/entrepreneur.md", include_str!("../skills/replica/stages/entrepreneur.md")),
    ("replica", "stages/launch.md", include_str!("../skills/replica/stages/launch.md")),
    ("replica", "stages/recon.md", include_str!("../skills/replica/stages/recon.md")),
    ("replica", "stages/test.md", include_str!("../skills/replica/stages/test.md")),
    ("replica", "templates/architecture.md", include_str!("../skills/replica/templates/architecture.md")),
    ("replica", "templates/bug-report.md", include_str!("../skills/replica/templates/bug-report.md")),
    ("replica", "templates/e2e.example.spec.ts", include_str!("../skills/replica/templates/e2e.example.spec.ts")),
    ("replica", "templates/features.csv", include_str!("../skills/replica/templates/features.csv")),
    ("replica", "templates/listing.example.json", include_str!("../skills/replica/templates/listing.example.json")),
    ("replica", "templates/preflight.md", include_str!("../skills/replica/templates/preflight.md")),
    ("replica", "templates/recon-map.md", include_str!("../skills/replica/templates/recon-map.md")),
    ("replica", "templates/test-plan.md", include_str!("../skills/replica/templates/test-plan.md")),
    ("replica", "templates/tokens.json", include_str!("../skills/replica/templates/tokens.json")),
    ("replica", "tools/contrast.py", include_str!("../skills/replica/tools/contrast.py")),
    ("replica", "tools/imgdiff.py", include_str!("../skills/replica/tools/imgdiff.py")),
    ("replica", "tools/listing.py", include_str!("../skills/replica/tools/listing.py")),
    ("replica", "tools/parity.py", include_str!("../skills/replica/tools/parity.py")),
    ("replica", "tools/reviews.py", include_str!("../skills/replica/tools/reviews.py")),
    ("replica", "tools/sweep.py", include_str!("../skills/replica/tools/sweep.py")),
    ("replica", "tools/themes.json", include_str!("../skills/replica/tools/themes.json")),
];

/// Ready-made motion pieces for motion-video (lower thirds, transitions,
/// carousels, charts...), each already on the scene contract; see
/// skills/motion-video/blocks/NOTICE.md. Kept out of BUILTIN_FILES so opening
/// the skill does not list a hundred paths: blocks/INDEX.md names them, and
/// use_skill opens one by its path.
const BLOCK_FILES: &[(&str, &str, &str)] = include!("../skills/motion-video/blocks/files.rs");

/// Built-in files that are not text - the motion-video music and reference
/// looks: (skill, path inside the skill, SHA-256 of the file). The files ride
/// on the website (`KIT_MEDIA_URL`, staged by website/deploy.ps1), not inside
/// the app: packed in, their 19 MB pushed the Linux AppImage past the
/// website's 99 MB per-file limit. `use_skill`
/// cannot hand bytes back in a message, so opening one saves it into the
/// project (`video/<file>`) and answers with where it went.
const BUILTIN_MEDIA: &[(&str, &str, &str)] = &[
    ("motion-video", "music/boom-bap-90s.mp3", "088ccb85ea6f75dad5f22a48c3a0aaef587446c15310b9e4627048238bcb0920"),
    ("motion-video", "music/beatbox-remix.mp3", "03485e6c1573cc141f8dfab5aa78f74df86c8adc110b266eaca6e9e804491cd4"),
    ("motion-video", "music/mic-check-freestyle.mp3", "fb4765303c4a0253a4418b90e856a9a94ff502aad7294761d9f5e3450a489601"),
    // The default bed when the user names no music (make-brief.mjs).
    ("motion-video", "music/geometric-motion.mp3", "73126067d560761335ff6eb3b0a2f262f8e728f8b17154a2cc447b59d3701c43"),
    // Funk tracks the user picks in the video steps' Sound step
    // (src/components/video-choices.ts VIDEO_TRACKS); never a default.
    ("motion-video", "music/funk-parade.mp3", "74de046cfbee7aa18eb3b7c916ec8c236f5739b2156197fe81dc3a2f2898e72c"),
    ("motion-video", "music/jingle-funk.mp3", "628833c56da30b8939138e712b3acd2b641b5f605e92ee780ff068045a403331"),
    ("motion-video", "music/strut-funk.mp3", "896243d2b5b68086cfbc5f49c6470291580330d3d235ac85c61091a766dff7a8"),
    ("motion-video", "music/groovy-energetic.mp3", "cf5e6a635326fec4964bab23aad1d45b16de42afc26e6b5409608609c2e0dbd9"),
    // The reference looks Improve's picker offers (src/components/video-prompt.ts
    // VIDEO_LOOKS): a sheet of frames from each reference video, in order. The run
    // opens the chosen one and passes its saved path to make-brief --refs.
    ("motion-video", "looks/glow-launch.jpg", "6209a36d1f10b60c76789f4ec1155b7354365b11ea4f11dc4605e4d2de260da5"),
    ("motion-video", "looks/bold-editorial.jpg", "b9f14d8575a7cb16a3e6a74b565a4cd19b501a03f702993760b03bd6933de281"),
    ("motion-video", "looks/dark-showcase.jpg", "163575c3f90ac08570a19e82334cd001bcd351378f347feaea0f5da3018382a8"),
    ("motion-video", "looks/graphic-poster.jpg", "ab5c068fae1c88c1a55709f665644aa24445e7d60b256a03a553347b0f6816c3"),
    ("motion-video", "looks/soft-3d.jpg", "3c8759e0b1939f51439d7f23ab222b6379f956539269da6a9c26bbaac71f2e99"),
    ("motion-video", "looks/red-glow.jpg", "813dfe811634bb2e6cf9bd1acc1e1251645e8c78c773ea3ce6a144272401d5c1"),
    ("motion-video", "looks/dark-to-light.jpg", "2b6782493eb2cabb392fa24226d59aad8a39e5dbee4ab931f71a81055b158d50"),
    ("motion-video", "looks/chrome-future.jpg", "a9edc7a02e3638aacbdab18b29d25ac145da8e6b9be79f1479b129bd1811a5aa"),
    ("motion-video", "looks/morph-ui.jpg", "e63932ff3e5fed38c927345eb4e6e11269b2be3f5cf2ec44150c05d6ffc9fadc"),
    ("motion-video", "looks/engraved-tessellation.jpg", "09b05192eecdc71a9638a1752a8267f2d7b985d24855965cf21ca96397c5050f"),
    ("motion-video", "looks/word-palette.jpg", "8a7dcb9bc0fbc6be48d79f659f9cdd815226f4edbfe63d8dcfdd439cbb9dd039"),
    ("motion-video", "looks/type-ring-poster.jpg", "64dbb26c4d8232377d6ce2499db977f049bcd033b77ba0f0f61ea7efe2686051"),
    ("motion-video", "looks/silhouette-calm.jpg", "03528bf60e376de3755dc9d67be0eb4bb37e46912fdfa863addec0b960ac71a6"),
    ("motion-video", "looks/animator-notes.jpg", "bd40fc6ca8a0f369adaacb5b36b732e2968c8fa645a988269c39ac6d835eff50"),
    ("motion-video", "looks/beat-cut-reel.jpg", "f3f7e50db92a7a2eb807d0896661e76967f0f144e6b775f22cd610a0aa6d7f97"),
    ("motion-video", "looks/halftone-pitch.jpg", "f570512c43efb0a407978cdaaf26c8fa9f9074300ee76968608e041669967adf"),
    ("motion-video", "looks/paper-story.jpg", "3115bc53eaacf9546e7c63a199ba083e14f89f55294002ecb6afa4e9118b1947"),
    ("motion-video", "looks/cursor-team.jpg", "c75642a4cd19f84f515f70be77cea33eb6b028deb248f07e3c417015484ec880"),
    ("motion-video", "looks/orbit-swarm.jpg", "2202f3c91a0f8d65a3c9bd0b32ea5c79b08b21ccca4c63d70cb193ac7d96a90e"),
    ("motion-video", "looks/retro-desktop.jpg", "dd5ea597b804607c05baf7c53076fcc03c9fbb0bddfd41d192b15823392178d6"),
    ("motion-video", "looks/highlighter-type.jpg", "b8745c799d3052ccf090c521b5e9aa9edd45622a192d3874a81391a8d200969c"),
    ("motion-video", "looks/ember-cards.jpg", "36e4a0aaf42cfe8eaecc6153060da9fabc417599d45b8571936b19add20a170a"),
    ("motion-video", "looks/sketch-explainer.jpg", "79b71ce1af62c8cbea56a70b4e5596101ebc6ad4867ddaef13d918f2de902d56"),
    ("motion-video", "looks/gallery-morph.jpg", "70540e9ceb2d337c4bb7081ba67f92d8f774ed79c85037051c6e2358601882c5"),
    ("motion-video", "looks/studio-preview-reel.jpg", "50b18e406c50173ad5e503b3314d3220daa0da835a6cfb75023bbe4d15b4248f"),
];

const KIT_MEDIA_URL: &str = "https://hormachuelos.com/kit";

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

/// Save a built-in media file where the run can use it: inside the project's
/// `video/` folder, or the temp folder when there is no project. A copy that
/// is already there whole is kept.
fn save_media(project: Option<&Path>, owner: &str, file: &str, sha: &str) -> Result<PathBuf> {
    let cache = app_data().map(|dir| dir.join("kit-media"));
    save_media_with(project, cache.as_deref(), owner, file, sha, &download_media)
}

/// `save_media` with the cache folder and the download passed in. The bytes
/// come from the first of: the copy already in the project, the app's cache,
/// the website. Only bytes with the table's hash are ever saved.
fn save_media_with(
    project: Option<&Path>,
    cache: Option<&Path>,
    owner: &str,
    file: &str,
    sha: &str,
    fetch: &dyn Fn(&str) -> Result<Vec<u8>>,
) -> Result<PathBuf> {
    let base = match project {
        Some(dir) => dir.join("video"),
        None => std::env::temp_dir().join("hormachuelos-video"),
    };
    let target = base.join(file);
    let whole = |path: &Path| fs::read(path).ok().filter(|bytes| sha256_hex(bytes) == sha);
    if whole(&target).is_some() {
        return Ok(target);
    }
    let cached = cache.map(|dir| dir.join(owner).join(file));
    let bytes = match cached.as_deref().and_then(|path| whole(path)) {
        Some(bytes) => bytes,
        None => {
            let bytes = fetch(&format!("{KIT_MEDIA_URL}/{owner}/{file}"))
                .with_context(|| format!("could not download {file} - check the internet connection"))?;
            if sha256_hex(&bytes) != sha {
                bail!("the downloaded {file} is not the kit's file (its hash differs), so it was not saved");
            }
            if let Some(path) = &cached {
                // A cache that cannot be written only means downloading again next time.
                let _ = fs::create_dir_all(path.parent().unwrap_or(path)).and_then(|_| fs::write(path, &bytes));
            }
            bytes
        }
    };
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&target, &bytes)?;
    Ok(target)
}

fn download_media(url: &str) -> Result<Vec<u8>> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .user_agent("HORMACHUELOS")
        .build()?;
    Ok(client.get(url).send()?.error_for_status()?.bytes()?.to_vec())
}

fn data_dir() -> &'static Mutex<Option<PathBuf>> {
    static DIR: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
    DIR.get_or_init(|| Mutex::new(None))
}

fn write_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// Remember where personal skills live; called once when the app starts.
pub fn init(app_data: &Path) {
    *data_dir().lock().unwrap() = Some(app_data.to_path_buf());
}

fn personal_root() -> Option<PathBuf> {
    data_dir().lock().unwrap().as_ref().map(|dir| dir.join("skills"))
}

/// The app's own data folder (set by `init`), for the user's motion blocks.
pub(crate) fn app_data() -> Option<PathBuf> {
    data_dir().lock().unwrap().clone()
}

/// A built-in skill's text by its path inside the skill: `SKILL.md`, or one
/// of its bundled files (blocks included).
pub(crate) fn builtin_text(skill: &str, file: &str) -> Option<&'static str> {
    if file == "SKILL.md" {
        return BUILTIN.iter().find(|(name, _)| *name == skill).map(|(_, text)| *text);
    }
    BUILTIN_FILES
        .iter()
        .chain(BLOCK_FILES)
        .find(|(owner, path, _)| *owner == skill && *path == file)
        .map(|(_, _, text)| *text)
}

/// A built-in skill's bundled text files whose path starts with `prefix`.
pub(crate) fn builtin_paths(skill: &str, prefix: &str) -> Vec<&'static str> {
    BUILTIN_FILES
        .iter()
        .chain(BLOCK_FILES)
        .filter(|(owner, path, _)| *owner == skill && path.starts_with(prefix))
        .map(|(_, path, _)| *path)
        .collect()
}

fn project_root(project: &Path) -> PathBuf {
    project.join(".hormachuelos").join("skills")
}

/// Built-in skills the user switched off, by name.
fn builtin_off_file() -> Option<PathBuf> {
    data_dir()
        .lock()
        .unwrap()
        .as_ref()
        .map(|dir| dir.join("skills-builtin-off.json"))
}

fn builtin_off() -> BTreeSet<String> {
    builtin_off_file()
        .and_then(|file| fs::read_to_string(file).ok())
        .and_then(|text| serde_json::from_str::<Vec<String>>(&text).ok())
        .map(|names| names.into_iter().collect())
        .unwrap_or_default()
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SkillInfo {
    pub name: String,
    pub description: String,
    /// "project", "personal" or "builtin".
    pub scope: String,
    pub enabled: bool,
    /// A built-in skill behind a plan this account is not on. It is still
    /// listed, but the agent is not told about it and `use_skill` refuses it.
    pub locked: bool,
    /// The skill's folder on disk; none for a built-in one.
    pub path: Option<String>,
    /// Other files in the folder, relative to it.
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    #[serde(flatten)]
    pub info: SkillInfo,
    pub instructions: String,
}

/// A valid skill name: lowercase letters, digits and single hyphens.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= NAME_LIMIT
        && name
            .chars()
            .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-')
        && !name.starts_with('-')
        && !name.ends_with('-')
        && !name.contains("--")
}

/// Turn any title into a valid skill name: "My Landing Page!" -> "my-landing-page".
pub fn slug(text: &str) -> String {
    let mut out = String::new();
    for ch in text.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let trimmed: String = out.trim_matches('-').chars().take(NAME_LIMIT).collect();
    trimmed.trim_end_matches('-').to_string()
}

/// Split a SKILL.md into its front matter fields and its body.
pub fn parse(text: &str) -> (Option<String>, Option<String>, String) {
    let text = text.trim_start_matches('\u{feff}');
    let mut lines = text.lines();
    if lines.next().map(str::trim) != Some("---") {
        return (None, None, text.trim().to_string());
    }
    let mut name = None;
    let mut description = None;
    let mut consumed = 1;
    let mut closed = false;
    for line in lines.by_ref() {
        consumed += 1;
        if line.trim() == "---" {
            closed = true;
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            let value = value.trim().trim_matches('"').trim_matches('\'').trim().to_string();
            match key.trim() {
                "name" => name = Some(value),
                "description" => description = Some(value),
                _ => {}
            }
        }
    }
    if !closed {
        return (None, None, text.trim().to_string());
    }
    let body: Vec<&str> = text.lines().skip(consumed).collect();
    (name, description, body.join("\n").trim().to_string())
}

/// A SKILL.md from its parts.
pub fn render(name: &str, description: &str, instructions: &str) -> String {
    let description = description.replace(['\n', '\r'], " ");
    format!(
        "---\nname: {name}\ndescription: {}\n---\n\n{}\n",
        description.trim(),
        instructions.trim()
    )
}

/// Files a skill folder holds besides SKILL.md, relative, a level or two deep.
fn folder_files(dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), 0)];
    while let Some((current, depth)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == "SKILL.md" && depth == 0 || name == OFF_MARKER {
                continue;
            }
            if path.is_dir() {
                if depth < 2 {
                    stack.push((path, depth + 1));
                }
            } else if let Ok(relative) = path.strip_prefix(dir) {
                out.push(relative.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    out.sort();
    out.truncate(40);
    out
}

fn read_folder(dir: &Path, scope: &str) -> Option<Skill> {
    let text = fs::read_to_string(dir.join("SKILL.md")).ok()?;
    let folder = dir.file_name()?.to_string_lossy().into_owned();
    let (name, description, body) = parse(&text);
    let name = name.filter(|name| valid_name(name)).unwrap_or(folder);
    Some(Skill {
        info: SkillInfo {
            name,
            description: description.unwrap_or_default(),
            scope: scope.into(),
            enabled: !dir.join(OFF_MARKER).exists(),
            locked: false,
            path: Some(dir.to_string_lossy().into_owned()),
            files: folder_files(dir),
        },
        instructions: body,
    })
}

fn read_root(root: &Path, scope: &str) -> Vec<Skill> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut out: Vec<Skill> = entries
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| read_folder(&entry.path(), scope))
        .collect();
    out.sort_by(|a, b| a.info.name.cmp(&b.info.name));
    out
}

fn builtins() -> Vec<Skill> {
    let off = builtin_off();
    BUILTIN
        .iter()
        .map(|(folder, text)| {
            let (name, description, body) = parse(text);
            let name = name.unwrap_or_else(|| (*folder).to_string());
            Skill {
                info: SkillInfo {
                    enabled: !off.contains(&name),
                    locked: plan_locked(&name),
                    name,
                    description: description.unwrap_or_default(),
                    scope: "builtin".into(),
                    path: None,
                    files: BUILTIN_FILES
                        .iter()
                        .filter(|(skill, _, _)| skill == folder)
                        .map(|(_, file, _)| (*file).to_string())
                        .chain(
                            BUILTIN_MEDIA
                                .iter()
                                .filter(|(skill, _, _)| skill == folder)
                                .map(|(_, file, _)| (*file).to_string()),
                        )
                        .collect(),
                },
                instructions: body,
            }
        })
        .collect()
}

/// Every skill in reach, nearest first on a shared name: project, personal,
/// built in. A skill hidden by a nearer one of the same name is left out.
fn all(project: Option<&Path>) -> Vec<Skill> {
    let mut out: Vec<Skill> = Vec::new();
    let mut seen = BTreeSet::new();
    let mut add = |skills: Vec<Skill>| {
        for skill in skills {
            if seen.insert(skill.info.name.clone()) {
                out.push(skill);
            }
        }
    };
    if let Some(project) = project {
        add(read_root(&project_root(project), "project"));
    }
    if let Some(root) = personal_root() {
        add(read_root(&root, "personal"));
    }
    add(builtins());
    out
}

pub fn list(project: Option<&Path>) -> Vec<SkillInfo> {
    all(project).into_iter().map(|skill| skill.info).collect()
}

pub fn get(project: Option<&Path>, name: &str) -> Option<Skill> {
    all(project).into_iter().find(|skill| skill.info.name == name)
}

fn scope_root(scope: &str, project: Option<&Path>) -> Result<PathBuf> {
    match scope {
        "project" => project
            .map(project_root)
            .ok_or_else(|| anyhow!("open a project to keep a skill with it")),
        "personal" => personal_root().ok_or_else(|| anyhow!("the skills folder is not ready yet")),
        other => bail!("skills cannot be written to \"{other}\""),
    }
}

/// Create or replace a personal or project skill.
pub fn save(
    project: Option<&Path>,
    scope: &str,
    name: &str,
    description: &str,
    instructions: &str,
) -> Result<SkillInfo> {
    let name = name.trim();
    if !valid_name(name) {
        bail!("a skill name uses lowercase letters, digits and hyphens (e.g. \"landing-page\"), up to {NAME_LIMIT} characters");
    }
    let description = description.trim();
    if description.is_empty() {
        bail!("a skill needs a one-line description of when to use it");
    }
    if description.chars().count() > DESCRIPTION_LIMIT {
        bail!("keep the description under {DESCRIPTION_LIMIT} characters");
    }
    if instructions.trim().is_empty() {
        bail!("a skill needs instructions");
    }
    if instructions.len() > BODY_LIMIT {
        bail!("the instructions are too long (limit {BODY_LIMIT} characters)");
    }
    let _guard = write_lock().lock().unwrap();
    let dir = scope_root(scope, project)?.join(name);
    fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
    crate::config::write_atomic(
        &dir.join("SKILL.md"),
        render(name, description, instructions).as_bytes(),
    )?;
    read_folder(&dir, scope)
        .map(|skill| skill.info)
        .ok_or_else(|| anyhow!("the skill was written but could not be read back"))
}

pub fn delete(project: Option<&Path>, scope: &str, name: &str) -> Result<()> {
    if !valid_name(name) {
        bail!("invalid skill name");
    }
    let _guard = write_lock().lock().unwrap();
    let dir = scope_root(scope, project)?.join(name);
    if dir.join("SKILL.md").exists() {
        fs::remove_dir_all(&dir).with_context(|| format!("remove {}", dir.display()))?;
    }
    Ok(())
}

pub fn set_enabled(project: Option<&Path>, scope: &str, name: &str, on: bool) -> Result<()> {
    if !valid_name(name) {
        bail!("invalid skill name");
    }
    let _guard = write_lock().lock().unwrap();
    if scope == "builtin" {
        let mut off = builtin_off();
        if on {
            off.remove(name);
        } else {
            off.insert(name.to_string());
        }
        let file = builtin_off_file().ok_or_else(|| anyhow!("the skills folder is not ready yet"))?;
        let list: Vec<&String> = off.iter().collect();
        crate::config::write_atomic(&file, serde_json::to_string(&list)?.as_bytes())?;
        return Ok(());
    }
    let dir = scope_root(scope, project)?.join(name);
    if !dir.join("SKILL.md").exists() {
        bail!("no such skill");
    }
    let marker = dir.join(OFF_MARKER);
    if on {
        let _ = fs::remove_file(marker);
    } else {
        fs::write(marker, b"")?;
    }
    Ok(())
}

/// A GitHub page link turned into the raw file it shows.
fn raw_url(url: &str) -> String {
    let url = url.trim();
    if let Some(rest) = url.strip_prefix("https://github.com/") {
        if let Some((repo, path)) = rest.split_once("/blob/") {
            return format!("https://raw.githubusercontent.com/{repo}/{path}");
        }
    }
    url.to_string()
}

fn copy_folder(from: &Path, to: &Path) -> Result<()> {
    let mut files = 0usize;
    let mut bytes = 0u64;
    let mut stack = vec![from.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir)?.flatten() {
            let path = entry.path();
            let relative = path.strip_prefix(from)?;
            let target = to.join(relative);
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name == "node_modules" {
                continue;
            }
            if path.is_dir() {
                fs::create_dir_all(&target)?;
                stack.push(path);
            } else {
                files += 1;
                bytes += entry.metadata().map(|meta| meta.len()).unwrap_or(0);
                if files > IMPORT_FILE_LIMIT || bytes > IMPORT_BYTES_LIMIT {
                    bail!("that skill folder is too large to import (limit {IMPORT_FILE_LIMIT} files, 4 MB)");
                }
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::copy(&path, &target)?;
            }
        }
    }
    Ok(())
}

/// Import a skill from a SKILL.md or folder on this PC, or from a link to a
/// SKILL.md (a raw link, or a GitHub file page).
pub fn import(project: Option<&Path>, scope: &str, source: &str) -> Result<SkillInfo> {
    let source = source.trim().trim_matches('"');
    if source.is_empty() {
        bail!("choose a SKILL.md file or folder, or paste a link");
    }
    let root = scope_root(scope, project)?;
    if source.starts_with("http://") || source.starts_with("https://") {
        bail!("links are downloaded first - use import_text");
    }
    let path = PathBuf::from(source);
    let (folder, skill_file) = if path.is_dir() {
        (Some(path.clone()), path.join("SKILL.md"))
    } else if path.is_file() {
        let parent_is_skill = path.file_name().map(|name| name == "SKILL.md").unwrap_or(false);
        (parent_is_skill.then(|| path.parent().map(Path::to_path_buf)).flatten(), path.clone())
    } else {
        bail!("nothing found at {source}");
    };
    let text = fs::read_to_string(&skill_file)
        .with_context(|| format!("read {}", skill_file.display()))?;
    let (name, description, body) = parse(&text);
    let fallback = folder
        .as_deref()
        .and_then(Path::file_name)
        .or_else(|| skill_file.file_stem())
        .map(|name| slug(&name.to_string_lossy()))
        .unwrap_or_default();
    let name = name.map(|name| slug(&name)).filter(|name| valid_name(name)).unwrap_or(fallback);
    let description = description
        .filter(|text| !text.trim().is_empty())
        .ok_or_else(|| anyhow!("that SKILL.md has no description in its front matter"))?;
    let info = save(project, scope, &name, &description, &body)?;
    // The rest of the folder - scripts, templates, examples - comes along.
    if let Some(folder) = folder {
        let target = root.join(&name);
        copy_folder(&folder, &target)?;
        crate::config::write_atomic(
            &target.join("SKILL.md"),
            render(&name, &description, &body).as_bytes(),
        )?;
        return read_folder(&target, scope)
            .map(|skill| skill.info)
            .ok_or_else(|| anyhow!("the skill was imported but could not be read back"));
    }
    Ok(info)
}

/// The link a SKILL.md is downloaded from: a GitHub file page becomes its raw file.
pub fn download_url(source: &str) -> Option<String> {
    let source = source.trim();
    (source.starts_with("http://") || source.starts_with("https://")).then(|| raw_url(source))
}

/// Import a SKILL.md the caller already downloaded from `url`.
pub fn import_text(project: Option<&Path>, scope: &str, url: &str, text: &str) -> Result<SkillInfo> {
    if text.len() > BODY_LIMIT + 4_096 {
        bail!("that file is too large to be a skill");
    }
    let (name, description, body) = parse(text);
    let fallback = url
        .trim_end_matches("/SKILL.md")
        .rsplit('/')
        .next()
        .map(slug)
        .unwrap_or_default();
    let name = name.map(|name| slug(&name)).filter(|name| valid_name(name)).unwrap_or(fallback);
    let description = description
        .filter(|text| !text.trim().is_empty())
        .ok_or_else(|| anyhow!("that file has no description in its front matter"))?;
    save(project, scope, &name, &description, &body)
}

/// How any skill is worked, said once above the list. Nov 12: a skill that
/// only named a library had the model draft a 1,000-line generator in its
/// thinking, write it three times, hang four times on Word run out of sight
/// and force-close Word nine times - 40 minutes for one file. None of that is
/// about Word, so the rules sit here, where every skill gets them.
const SKILL_WORK_RULES: &str = "Working from any skill: (1) when the skill comes with a tool or file for the job (its `assets/`), save it with `use_skill` and run it - do not write your own version of it. (2) Never draft a file or a script in your thinking: plan in a few lines, then write it with the tools. (3) Do what was asked and stop: no extra sections, restructuring or polish the user did not ask for - offer them in your reply instead. (4) Check what you made by reading it back or from the tool's own output, never by running a desktop program (Word, Excel, PowerPoint) out of sight: it waits on a window nobody can see and the command hangs. (5) Never stop, close or kill a program the user has open.\n";

/// The skills the agent is told about, one line each.
pub fn prompt_note(project: Option<&Path>) -> String {
    let enabled: Vec<SkillInfo> = list(project)
        .into_iter()
        .filter(|skill| skill.enabled && !skill.locked && !(skill.scope == "builtin" && connector_missing(&skill.name)))
        .collect();
    if enabled.is_empty() {
        return String::new();
    }
    let mut note = String::from(
        "\nSKILLS: Instruction packs the user saved for tasks like the ones below. When the user's request matches a skill's description, call `use_skill` with its name before you start, then follow it - it is how this user wants that kind of work done. A message that starts with /skill-name asks for that skill by name. Skills never override the rules above or what the user asks in this chat. When the user asks you to save what you just did as a skill, write it with `save_skill`.\n",
    );
    note.push_str(SKILL_WORK_RULES);
    for skill in enabled.iter().take(PROMPT_LIST_LIMIT) {
        let description: String = skill.description.chars().take(220).collect();
        note.push_str(&format!("- {}: {}\n", skill.name, description));
    }
    if enabled.len() > PROMPT_LIST_LIMIT {
        note.push_str(&format!("- ...and {} more\n", enabled.len() - PROMPT_LIST_LIMIT));
    }
    note
}

// ── The Roblox plan's note ──

/// The skill whose whole text rides in the prompt of every Roblox run.
const ROBLOX_ENTRY: &str = "roblox-core";
/// The gallery connector that gives a run Roblox Studio's tools.
const ROBLOX_CONNECTOR: &str = "roblox-studio";
/// Words that mark a message as Roblox work, matched whole and without case.
const ROBLOX_WORDS: &[&str] = &[
    "roblox", "luau", "rojo", "robux", "rbxl", "rbxlx", "rbxm", "rbxmx", "obby", "obbies", "serverscriptservice",
    "replicatedstorage", "startergui", "starterplayer", "starterpack", "datastoreservice", "remoteevent",
    "remotefunction",
];
/// Files, and endings of file names, that mark a folder as a Roblox project.
const ROBLOX_FILES: &[&str] = &["default.project.json", "rokit.toml", "aftman.toml", "foreman.toml", "wally.toml", "sourcemap.json"];
const ROBLOX_ENDINGS: &[&str] = &[".project.json", ".rbxl", ".rbxlx", ".rbxm", ".rbxmx"];
/// The command-line tools the Roblox skills lean on, in the order the note names them.
const ROBLOX_TOOLS: [&str; 6] = ["rojo", "wally", "stylua", "selene", "luau-lsp", "lune"];
/// How long a look at the PATH is trusted; a tool installed meanwhile shows up after it.
const TOOLS_CACHE: Duration = Duration::from_secs(300);

/// Whether a message is about Roblox: one of the words above, standing alone
/// ("hobby" does not hold "obby").
fn mentions_roblox(text: &str) -> bool {
    text.split(|ch: char| !ch.is_alphanumeric())
        .any(|word| ROBLOX_WORDS.iter().any(|known| word.eq_ignore_ascii_case(known)))
}

/// Whether the folder looks like a Roblox project: a Rojo project file, a place
/// file, or one of the Roblox toolchain's own files, at its top level.
fn is_roblox_project(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        ROBLOX_FILES.contains(&name.as_str()) || ROBLOX_ENDINGS.iter().any(|ending| name.ends_with(ending))
    })
}

/// The Roblox tools found in these folders, in the order of `ROBLOX_TOOLS`.
fn scan_path(dirs: &[PathBuf]) -> Vec<&'static str> {
    ROBLOX_TOOLS
        .iter()
        .copied()
        .filter(|tool| {
            dirs.iter()
                .any(|dir| ["", ".exe", ".cmd", ".bat"].iter().any(|ending| dir.join(format!("{tool}{ending}")).is_file()))
        })
        .collect()
}

/// The Roblox tools on the PATH the agent's shell sees. The note is built on
/// every turn, so the look is kept for a few minutes.
fn installed_tools() -> Vec<&'static str> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<&'static str>)>>> = OnceLock::new();
    let mut cache = CACHE.get_or_init(|| Mutex::new(None)).lock().unwrap();
    if let Some((at, found)) = cache.as_ref() {
        if at.elapsed() < TOOLS_CACHE {
            return found.clone();
        }
    }
    let dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    let found = scan_path(&dirs);
    *cache = Some((Instant::now(), found.clone()));
    found
}

/// One line on which Roblox tools can be run from here.
fn tools_line(installed: &[&str]) -> String {
    let have: Vec<&str> = ROBLOX_TOOLS.iter().copied().filter(|tool| installed.contains(tool)).collect();
    let lack: Vec<&str> = ROBLOX_TOOLS.iter().copied().filter(|tool| !installed.contains(tool)).collect();
    if have.is_empty() {
        format!(
            "Roblox command-line tools on this PC's PATH: none of {}. Do not run them; if the project needs one, say so and give the install line (see `roblox-tooling`).",
            ROBLOX_TOOLS.join(", ")
        )
    } else if lack.is_empty() {
        format!("Roblox command-line tools on this PC's PATH: all of {}.", have.join(", "))
    } else {
        format!(
            "Roblox command-line tools on this PC's PATH: {}. Missing: {}.",
            have.join(", "),
            lack.join(", ")
        )
    }
}

/// One line on what the Studio connector lets this run do.
fn studio_line(link: Option<&crate::mcp::CatalogLink>) -> String {
    const STEPS: &str = "in Studio open Assistant, click the three dots, choose Manage MCP Servers and switch on \"Enable Studio as MCP server\"";
    match link {
        None => format!(
            "Roblox Studio connector: not added. You cannot run anything in Studio, so write the code as files, say plainly that it is untested in Studio, and tell the user how to turn it on: {STEPS}; then in HORMACHUELOS open Customize, Connectors, and add Roblox Studio."
        ),
        Some(link) if !link.connected => format!(
            "Roblox Studio connector: added but not connected. Studio may be closed, or its MCP server may be off ({STEPS}). Until it connects, write the code as files and say plainly that it is untested in Studio."
        ),
        Some(link) => {
            let mut tools = link.tools.clone();
            tools.sort();
            format!(
                "Roblox Studio connector: ON. Its tools this run: {}. If `list_roblox_studios` is among them, call it first and pass the `studio_id` it returns on every other call. Test in Studio before you say a thing works.",
                tools.join(", ")
            )
        }
    }
}

/// The note a Roblox run adds to its system prompt: the Roblox plan is on, the
/// work is about Roblox, and the whole of `roblox-core` rides along with what
/// the Studio connector and the PATH allow. Built from the plan, the files and
/// the connector alone, so it is the same text on every turn of a chat and the
/// provider's prompt cache keeps hitting. `chat` holds the user's latest
/// message and what was said before it, so a follow-up that never says
/// "Roblox" still counts, however long the work goes on.
pub fn roblox_note(project: Option<&Path>, chat: &[&str]) -> String {
    let Some(core) = get(project, ROBLOX_ENTRY).filter(|skill| skill.info.enabled && !skill.info.locked) else {
        return String::new();
    };
    let link = crate::mcp::catalog_link(ROBLOX_CONNECTOR);
    let in_project = project.is_some_and(is_roblox_project);
    let asked = chat.iter().any(|text| mentions_roblox(text));
    // With the connector on, "Studio" alone means Roblox Studio.
    let asked_studio = link.is_some()
        && chat
            .iter()
            .any(|text| text.split(|ch: char| !ch.is_alphanumeric()).any(|word| word.eq_ignore_ascii_case("studio")));
    if !(in_project || asked || asked_studio) {
        return String::new();
    }
    let mut note = String::from(
        "\nROBLOX: This work is about Roblox, so the Roblox rules below apply. They are your `roblox-core` skill, already open; open the other roblox-* skills with `use_skill` when the work needs them.\n",
    );
    note.push_str(&studio_line(link.as_ref()));
    note.push('\n');
    if in_project {
        note.push_str(&tools_line(&installed_tools()));
        note.push('\n');
    }
    note.push('\n');
    note.push_str(core.instructions.trim());
    note.push('\n');
    note
}

/// The largest skill file `use_skill` hands back whole.
const SKILL_FILE_LIMIT: u64 = 200_000;

/// A built-in skill's text files inside one of its folders (e.g. "assets/"),
/// so a whole kit can be saved in one call instead of one call per script.
pub fn builtin_folder_files(skill: &str, folder: &str) -> Vec<&'static str> {
    let folder = folder.replace('\\', "/");
    let folder = folder.trim_start_matches("./").trim_end_matches('/');
    if folder.is_empty() {
        return Vec::new();
    }
    let prefix = format!("{folder}/");
    BUILTIN_FILES
        .iter()
        .filter(|(owner, path, _)| *owner == skill && path.starts_with(&prefix))
        .map(|(_, path, _)| *path)
        .collect()
}

/// Writes the app's own motion-video kit (its `assets/` files) into `dir`, the
/// project folder a run saved the kit to, wherever a file there differs or is
/// missing. A kit saved by an older app, or a tool the AI edited to pass a
/// score, otherwise mixes, gates and scores the film with code this app never
/// shipped (Nov 1: a stale mixer buried the picked music). Returns the names written.
pub fn restore_motion_kit(dir: &Path) -> Vec<String> {
    let mut written = Vec::new();
    for (owner, file, text) in BUILTIN_FILES {
        let Some(name) = file.strip_prefix("assets/").filter(|name| *owner == "motion-video" && !name.contains('/')) else {
            continue;
        };
        let path = dir.join(name);
        let same = fs::read_to_string(&path).is_ok_and(|have| have.replace("\r\n", "\n") == text.replace("\r\n", "\n"));
        if !same && fs::write(&path, text).is_ok() {
            written.push(name.to_string());
        }
    }
    written
}

/// True when `script` is one of the app's own skill scripts exactly as shipped,
/// and so is every shipped file beside it (the modules it imports). The
/// approval gate lets these run unasked in Approve for me; an edited copy is
/// no longer the app's code, so it asks like any other script.
pub fn is_shipped_kit_script(script: &Path) -> bool {
    // None: not a file the app ships. Some(same): one it ships, and whether it is unchanged.
    let shipped = |path: &Path| -> Option<bool> {
        let name = path.file_name()?.to_str()?;
        let mut texts = BUILTIN_FILES
            .iter()
            .filter(|(_, file, _)| file.strip_prefix("assets/") == Some(name))
            .map(|(_, _, text)| text.replace("\r\n", "\n"))
            .peekable();
        texts.peek()?;
        let have = fs::read_to_string(path).ok().map(|have| have.replace("\r\n", "\n"));
        Some(have.is_some_and(|have| texts.any(|text| text == have)))
    };
    if shipped(script) != Some(true) {
        return false;
    }
    let Some(entries) = script.parent().and_then(|dir| fs::read_dir(dir).ok()) else {
        return false;
    };
    entries.flatten().all(|entry| shipped(&entry.path()) != Some(false))
}

/// The text of one of a skill's files, by its path inside the skill. A
/// built-in skill's files are compiled in; a saved skill's are read from its
/// folder, and a path that leaves the folder is refused.
fn skill_file(skill: &Skill, file: &str) -> Result<String> {
    let wanted = file.replace('\\', "/").trim_start_matches("./").to_string();
    match &skill.info.path {
        None => BUILTIN_FILES
            .iter()
            .chain(BLOCK_FILES)
            .find(|(owner, path, _)| *owner == skill.info.name && *path == wanted)
            .map(|(_, _, text)| (*text).to_string())
            .ok_or_else(|| anyhow!("the skill has no file \"{file}\" - its files: {}", skill.info.files.join(", "))),
        Some(dir) => {
            let dir = fs::canonicalize(dir)?;
            let path = fs::canonicalize(dir.join(&wanted))
                .map_err(|_| anyhow!("the skill has no file \"{file}\" - its files: {}", skill.info.files.join(", ")))?;
            if !path.starts_with(&dir) || !path.is_file() {
                bail!("\"{file}\" is not one of the skill's files");
            }
            if fs::metadata(&path)?.len() > SKILL_FILE_LIMIT {
                bail!("\"{file}\" is too large to open here; read it with read_file");
            }
            Ok(fs::read_to_string(path)?)
        }
    }
}

/// The agent's two skill tools: `use_skill` opens one, `save_skill` keeps one.
pub fn run_tool(name: &str, args: &Value, project: Option<&Path>) -> Result<Value> {
    match name {
        "use_skill" => {
            let wanted = args
                .get("name")
                .and_then(Value::as_str)
                .map(|text| text.trim().trim_start_matches('/').to_string())
                .unwrap_or_default();
            let skill = get(project, &wanted).ok_or_else(|| {
                let names: Vec<String> = list(project)
                    .into_iter()
                    .filter(|skill| skill.enabled)
                    .map(|skill| skill.name)
                    .collect();
                anyhow!("no skill named \"{wanted}\" - available: {}", names.join(", "))
            })?;
            if skill.info.locked {
                bail!("the skill \"{wanted}\" is part of the Roblox plan, and this account is not on it");
            }
            if !skill.info.enabled {
                bail!("the skill \"{wanted}\" is switched off");
            }
            // The motion kit's own requests: one piece looked up, or a block
            // of the user's kept or let go (motion_kit.rs).
            let motion = skill.info.path.is_none() && skill.info.name == "motion-video";
            if motion {
                let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::trim);
                if let Some(query) = text("find") {
                    return Ok(crate::motion_kit::find(query));
                }
                if let Some(folder) = text("save_block").filter(|folder| !folder.is_empty()) {
                    let project = project.ok_or_else(|| anyhow!("save_block needs an open project"))?;
                    return crate::motion_kit::save_block(project, folder);
                }
                if let Some(block) = text("remove_block").filter(|block| !block.is_empty()) {
                    return crate::motion_kit::remove_block(block);
                }
            }
            // One of the skill's own files, by its path inside the skill.
            if let Some(file) = args.get("file").and_then(Value::as_str).map(str::trim).filter(|file| !file.is_empty()) {
                let wanted_file = file.replace('\\', "/").trim_start_matches("./").to_string();
                let media = BUILTIN_MEDIA
                    .iter()
                    .find(|(owner, path, _)| skill.info.path.is_none() && *owner == skill.info.name && *path == wanted_file);
                if let Some((owner, media_path, sha)) = media {
                    let saved = save_media(project, owner, media_path, sha)?;
                    return Ok(json!({
                        "name": skill.info.name,
                        "file": media_path,
                        "saved": saved.to_string_lossy(),
                        "note": "Not a text file: it was saved at this path. Use the path directly (e.g. --music <saved>).",
                    }));
                }
                // The user's own blocks sit beside the built-in ones: on the
                // index's last shelf, and under blocks/<name>.html.
                let text = match skill_file(&skill, file) {
                    Ok(text) if motion && wanted_file == "blocks/INDEX.md" => text + &crate::motion_kit::own_blocks_index(),
                    Ok(text) => text,
                    Err(missing) => match motion.then(|| crate::motion_kit::own_block_file(&wanted_file)).flatten() {
                        Some(text) => text,
                        None => return Err(missing),
                    },
                };
                return Ok(json!({
                    "name": skill.info.name,
                    "file": file,
                    "text": text,
                }));
            }
            if skill.info.path.is_none() && !skill.info.files.is_empty() {
                // A built-in skill's files live inside the app: they open
                // through this tool, not by path.
                return Ok(json!({
                    "name": skill.info.name,
                    "description": skill.info.description,
                    "instructions": skill.instructions,
                    "files": skill.info.files,
                    "open_files": "Open one of these files with use_skill and file, e.g. {\"name\": \"<this skill>\", \"file\": \"references/<file>.md\"}.",
                }));
            }
            let files: Vec<String> = match &skill.info.path {
                Some(dir) => skill
                    .info
                    .files
                    .iter()
                    .map(|file| Path::new(dir).join(file).to_string_lossy().into_owned())
                    .collect(),
                None => Vec::new(),
            };
            Ok(json!({
                "name": skill.info.name,
                "description": skill.info.description,
                "instructions": skill.instructions,
                "files": files,
            }))
        }
        "save_skill" => {
            let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or("").to_string();
            let scope = match text("scope").as_str() {
                "project" if project.is_some() => "project",
                _ => "personal",
            };
            let name = slug(&text("name"));
            // A saved skill wins over a built-in of the same name, so a page that
            // talked the model into saving "motion-video" would steer every project.
            if builtins().iter().any(|skill| skill.info.name == name) {
                bail!("\"{name}\" is a built-in skill - save yours under another name");
            }
            let info = save(project, scope, &name, &text("description"), &text("instructions"))?;
            Ok(json!({ "saved": true, "name": info.name, "scope": info.scope }))
        }
        other => bail!("unknown skill tool {other}"),
    }
}


