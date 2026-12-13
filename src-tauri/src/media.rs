
use anyhow::{anyhow, bail, Result};
use image::{DynamicImage, GrayImage, Luma, RgbaImage};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MEDIA_URL: &str = "https://harkwgkotfovpsctoxuy.supabase.co/functions/v1/media";

/// fal's own endpoint and the models a debug build calls on it directly.
/// The server picks the same ones for everyone else.
const FAL_RUN: &str = "https://fal.run";
/// Pictures when no shared account makes one or it refused: cheaper than the
/// shared accounts' model and much less quick to refuse a real person's face.
const IMAGE_MODEL: &str = "fal-ai/bytedance/seedream/v5/lite/text-to-image";
const SELECT_MODEL: &str = "fal-ai/sam2/image";
/// The other ways to outline an object (the editor's "Select with"): a click read by
/// the newer segmenter, the whole main subject, or a few words.
const SELECT_SAM3: &str = "fal-ai/sam-3/image";
const SELECT_SUBJECT: &str = "fal-ai/birefnet/v2";
const SELECT_DESCRIBE: &str = "fal-ai/evf-sam";
const EDIT_MODEL: &str = "fal-ai/flux-pro/kontext";
const ERASE_MODEL: &str = "fal-ai/flux-pro/v1/fill";
/// Moves and swaps: the picture plus a copy with the selection highlighted.
const WHOLE_MODEL: &str = "blackforestlabs/flux-3/edit-image";
/// Names what was selected, so a move or a swap can say what it is about.
const NAME_MODEL: &str = "fal-ai/moondream2/visual-query";
const NAME_PROMPT: &str =
    "What objects are shown? Answer with only a short noun phrase naming them, like \"a black cat and a blue blanket\".";

/// What this account may make, as the server last said.
static IMAGE_ON: AtomicBool = AtomicBool::new(false);
static VIDEO_ON: AtomicBool = AtomicBool::new(false);

/// A debug build may bring its own fal key (`FAL_KEY`) to try the image models
/// before the server has them. A release build never reads it.
fn local_key() -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var("FAL_KEY").ok().filter(|key| !key.trim().is_empty())
}

#[derive(Clone)]
struct DevT2iConfig {
    url: String,
    key: String,
    model: String,
}

fn parse_env_value(contents: &str, name: &str) -> Option<String> {
    for raw in contents.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, val)) = line.split_once('=') else {
            continue;
        };
        if key.trim() != name {
            continue;
        }
        let mut val = val.trim();
        if val.len() >= 2
            && ((val.starts_with('"') && val.ends_with('"')) || (val.starts_with('\'') && val.ends_with('\'')))
        {
            val = &val[1..val.len() - 1];
        }
        if !val.is_empty() {
            return Some(val.to_string());
        }
    }
    None
}

/// Read a debug-only override from the process environment, falling back to
/// the repo-root `.env.local` file so launching the debug exe directly picks it up.
fn dev_env(name: &str) -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    if let Ok(val) = std::env::var(name) {
        let trimmed = val.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent()?;
    let contents = std::fs::read_to_string(root.join(".env.local")).ok()?;
    parse_env_value(&contents, name)
}

/// Debug-only primary text-to-image model configuration. Release builds never read it.
fn dev_t2i_config() -> Option<DevT2iConfig> {
    if !cfg!(debug_assertions) {
        return None;
    }
    Some(DevT2iConfig {
        url: dev_env("HORMA_DEV_T2I_URL")?,
        key: dev_env("HORMA_DEV_T2I_KEY")?,
        model: dev_env("HORMA_DEV_T2I_MODEL")?,
    })
}

fn image_on() -> bool {
    IMAGE_ON.load(Ordering::SeqCst) || local_key().is_some() || dev_t2i_config().is_some()
}

fn fal_makes(kind: &str) -> bool {
    if kind == "video" { VIDEO_ON.load(Ordering::SeqCst) } else { image_on() }
}

/// Whether any media tool is offered.
pub fn enabled() -> bool {
    image_on() || VIDEO_ON.load(Ordering::SeqCst) || !studio_servers().is_empty()
}


/// The pools the server last offered, and when it said so.
static STUDIO: Mutex<Option<(Instant, Vec<Value>)>> = Mutex::new(None);
static STUDIO_BUSY: AtomicBool = AtomicBool::new(false);
/// Read again after this long, so a change on the dashboard reaches every client.
const STUDIO_FRESH: Duration = Duration::from_secs(60);
/// The generation model the user picked in the model picker, if any.
static PICKED: Mutex<Option<String>> = Mutex::new(None);

fn refresh_studio() {
    let Some(token) = crate::websearch::session_token() else {
        *STUDIO.lock().unwrap() = None;
        return;
    };
    if STUDIO_BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let answer = tauri::async_runtime::block_on(async move {
            let client = reqwest::Client::builder().timeout(Duration::from_secs(15)).build().ok()?;
            let response = client.post(MEDIA_URL).bearer_auth(token).json(&json!({ "action": "studio_tools" })).send().await.ok()?;
            response.json::<Value>().await.ok()
        });
        // A failed read keeps what was offered before; only an answer replaces it.
        if let Some(servers) = answer.as_ref().and_then(|body| body["servers"].as_array()) {
            *STUDIO.lock().unwrap() = Some((Instant::now(), servers.clone()));
        }
        STUDIO_BUSY.store(false, Ordering::SeqCst);
    });
}

/// The pools on offer, reading them again in the background once they are a minute old.
fn studio_servers() -> Vec<Value> {
    let cached = STUDIO.lock().unwrap().clone();
    if cached.as_ref().map_or(true, |(at, _)| at.elapsed() > STUDIO_FRESH) {
        refresh_studio();
    }
    cached.map(|(_, servers)| servers).unwrap_or_default()
}

fn studio_for(kind: &str) -> Option<Value> {
    studio_servers()
        .into_iter()
        .find(|server| server["makes"].as_array().is_some_and(|kinds| kinds.iter().any(|item| item == kind)))
}

fn models_of(server: &Value, kind: &str) -> Vec<Value> {
    server["models"]
        .as_array()
        .map(|models| {
            models
                .iter()
                .filter(|model| model["kind"] == kind && !model["id"].as_str().unwrap_or_default().ends_with("/edit"))
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

/// Every generation model on offer, for the model picker's "Image & video" rows.
pub fn studio_models() -> Vec<Value> {
    let mut all = Vec::new();
    for server in studio_servers() {
        for kind in ["image", "video"] {
            for model in models_of(&server, kind) {
                all.push(json!({ "id": model["id"], "name": model["name"], "kind": kind, "default": model["default"], "label": server["label"] }));
            }
        }
    }
    all
}

/// The generation model the user picked (None: the account's default).
pub fn pick_studio_model(id: Option<String>) {
    *PICKED.lock().unwrap() = id.filter(|id| !id.trim().is_empty());
}

/// Ask the server whether the account may generate. Runs in the background:
/// called when a session is adopted, it must never hold up sign-in.
pub fn refresh_access() {
    refresh_studio();
    let Some(token) = crate::websearch::session_token() else {
        IMAGE_ON.store(false, Ordering::SeqCst);
        VIDEO_ON.store(false, Ordering::SeqCst);
        return;
    };
    std::thread::spawn(move || {
        let answer = tauri::async_runtime::block_on(async move {
            let client = reqwest::Client::builder().timeout(Duration::from_secs(10)).build().ok()?;
            let response = client.post(MEDIA_URL).bearer_auth(token).json(&json!({ "action": "status" })).send().await.ok()?;
            response.json::<Value>().await.ok()
        });
        let flag = |key: &str| {
            answer
                .as_ref()
                .and_then(|body| body[key].as_bool().or_else(|| body["enabled"].as_bool()))
                .unwrap_or(false)
        };
        IMAGE_ON.store(flag("image"), Ordering::SeqCst);
        VIDEO_ON.store(flag("video"), Ordering::SeqCst);
    });
}

/// The tools this account may use right now.
pub fn schemas() -> Vec<Value> {
    all_schemas()
        .into_iter()
        .filter_map(|mut schema| {
            let kind = match schema.pointer("/function/name").and_then(Value::as_str) {
                Some("generate_image") => "image",
                Some("generate_video") => "video",
                _ => return None,
            };
            let studio = studio_for(kind);
            if !fal_makes(kind) && studio.is_none() {
                return None;
            }
            // A shared account names its models, so the user can ask for one.
            let ids: Vec<Value> = studio.iter().flat_map(|server| models_of(server, kind)).map(|model| model["id"].clone()).collect();
            if !ids.is_empty() {
                schema["function"]["parameters"]["properties"]["model"] = json!({
                    "type": "string",
                    "enum": ids,
                    "description": "Optional model, only when the user asks for one by name; leave it out otherwise"
                });
            }
            Some(schema)
        })
        .collect()
}

/// `generate_image` whatever the account's plan, for the Chat side: a call the
/// plan does not cover comes back with the server's own reason (renew to
/// unlock, not in the plan, used up this month) for the model to pass on.
pub fn image_schema() -> Option<Value> {
    all_schemas().into_iter().find(|schema| schema.pointer("/function/name").and_then(Value::as_str) == Some("generate_image"))
}

fn all_schemas() -> Vec<Value> {
    vec![
        json!({ "type": "function", "function": {
            "name": "generate_image",
            "description": "Create an image from a text description (an AI image model), or change a picture. Use it when the user asks you to make, draw, design or generate a picture, logo idea, illustration, background or photo-like image. Describe the subject, style, lighting and composition in the prompt, and carry over every detail the user gave - how many of each thing, colours, where each thing is (left of, on top of) - without adding objects, people or words they did not ask for. Put words the picture must show in double quotes, spelled exactly as they should read. Describe what can be seen rather than what it means: not \"a clock showing 3:45\" but the hour hand just before the 4 and the minute hand on the 9. To change a photo the user attached, a project image or one you made (restyle it, change someone's clothes or the background, add or remove something), pass its file path in image and say only the change in the prompt: the people, their pose and everything you do not mention stay as they are. Never recreate an attached photo from a description instead - pass it in image. The image is saved as a PNG file and shown to the user in the chat; the result gives its path, which you can use in the project (for example in a web page). One call makes one image and takes a few seconds. Do not refuse or water down a request ahead of time because it names a real person, a celebrity or a famous character: call the tool and let the image service decide, and only if it refuses, tell the user. Never make sexual or demeaning pictures of real people, or anything sexual involving a minor.",
            "parameters": { "type": "object", "properties": {
                "prompt": { "type": "string", "description": "What the image should show: subject, style, colors, lighting, composition, with every detail the user asked for and any words to show in double quotes. With image: only the change to make" },
                "image": { "type": "string", "description": "Optional path of a PNG or JPEG picture to change (an attached photo, a project image, or a generated one); the result keeps its shape" },
                "size": { "type": "string", "enum": ["square", "landscape_4_3", "portrait_4_3", "landscape_16_9", "portrait_16_9"], "description": "Shape of the image, picked from what the user asked for. When they name a shape (square, tall, portrait, wide, landscape, 16:9), use it. Otherwise: square for a single object, a logo, icon, avatar, profile picture, sticker or social post; portrait_16_9 for a phone wallpaper, phone screen, story or reel; portrait_4_3 for a poster, flyer or book cover; landscape_16_9 for a banner, desktop wallpaper, cover photo, thumbnail or slide; landscape_4_3 for a scene or landscape photo. Default square. Ignored with image" },
                "name": { "type": "string", "description": "Optional file name without extension, e.g. \"hero-background\"" }
            }, "required": ["prompt"] }
        }}),
        json!({ "type": "function", "function": {
            "name": "generate_video",
            "description": "Create a short video clip (1080p, with sound) with an AI video model - from a text description, or by bringing a picture to life. Use it only when the user asks for a video, clip or animation. To animate a photo the user attached, an image in the project or one you just made with generate_image, pass its file path in image and describe the motion in the prompt (what moves, how, the camera). Without image, describe the whole scene. It takes about half a minute to a minute; the clip is shown in the chat and saved as an MP4 file. One call makes one clip. Real people and copyrighted characters are refused by the service's content filter.",
            "parameters": { "type": "object", "properties": {
                "prompt": { "type": "string", "description": "The scene: what happens, how things move, camera, style and mood" },
                "seconds": { "type": "number", "enum": [6, 8, 10], "description": "Clip length in seconds (default 6)" },
                "image": { "type": "string", "description": "Optional path of a PNG or JPEG picture to animate (an attached photo, a project image, or a generated one)" },
                "aspect": { "type": "string", "enum": ["16:9", "9:16"], "description": "16:9 for wide, 9:16 for phone/vertical (default 16:9; with image, the picture's own shape)" },
                "name": { "type": "string", "description": "Optional file name without extension" }
            }, "required": ["prompt"] }
        }}),
    ]
}

/// Where generated files go: the project's `generated` folder, or the user's
/// Pictures\HORMACHUELOS when no project is open.
fn output_dir(root: Option<&Path>) -> Result<PathBuf> {
    let dir = match root {
        Some(root) => root.join("generated"),
        None => std::env::var_os("USERPROFILE")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
            .ok_or_else(|| anyhow!("no folder to save into"))?
            .join("Pictures")
            .join("HORMACHUELOS"),
    };
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// A short, safe file name from the given name or the prompt's first words.
fn file_stem(name: Option<&str>, prompt: &str) -> String {
    let source = name.filter(|n| !n.trim().is_empty()).unwrap_or(prompt);
    let words: Vec<String> = source
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .take(6)
        .map(|w| w.to_ascii_lowercase())
        .collect();
    let stem = if words.is_empty() { "generated".to_string() } else { words.join("-") };
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{stem}-{stamp}")
}

async fn wait_for_stop(cancel: &Arc<AtomicBool>) {
    while !cancel.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// POST `body` as JSON with the given Authorization header, stoppable with
/// the run. Returns the status and the JSON reply (null when there is none).
fn post(url: String, authorization: String, body: Value, timeout: Duration, cancel: &Arc<AtomicBool>) -> Result<(u16, Value)> {
    let cancel = cancel.clone();
    tauri::async_runtime::block_on(async move {
        let client = reqwest::Client::builder().timeout(timeout).build()?;
        let send = client.post(url).header("Authorization", authorization).json(&body).send();
        let response = tokio::select! {
            biased;
            _ = wait_for_stop(&cancel) => bail!("stopped"),
            response = send => response?,
        };
        let status = response.status().as_u16();
        let reply = response.json::<Value>().await.unwrap_or(Value::Null);
        Ok((status, reply))
    })
}

/// One call to the server's media function, stoppable with the run.
fn ask(body: Value, timeout: Duration, cancel: &Arc<AtomicBool>) -> Result<Value> {
    let token = crate::websearch::session_token().ok_or_else(|| anyhow!("sign in to generate images and videos"))?;
    let (status, reply) = post(MEDIA_URL.to_string(), format!("Bearer {token}"), body, timeout, cancel)?;
    if status == 403 {
        // The plan changed since the tools were offered: ask again.
        refresh_access();
        bail!("{}", reply["message"].as_str().unwrap_or("this is not included in the account's plan"));
    }
    if status != 200 {
        let message = reply["message"].as_str().unwrap_or("the generation failed");
        bail!("{message}");
    }
    Ok(reply)
}

/// One call to a fal model with a debug build's own key; `input` is the
/// model's own input and the answer is its own reply.
fn run_fal(key: &str, model: &str, input: Value, timeout: Duration, cancel: &Arc<AtomicBool>) -> Result<Value> {
    let (status, reply) = post(format!("{FAL_RUN}/{model}"), format!("Key {key}"), input, timeout, cancel)?;
    // The content checker's refusal gets the server's own rule, not fal's
    // sentence: told only "flagged by a content checker", the model tried seven
    // lookalike costumes in a row and showed an empty road (Oct 24).
    if refused(&reply) {
        bail!("{BLOCKED_IMAGE}");
    }
    if status != 200 {
        // fal explains a refusal in `detail`: a sentence, or a list of field errors.
        let detail = &reply["detail"];
        let message = detail
            .as_str()
            .or_else(|| detail[0]["msg"].as_str())
            .map(str::to_string)
            .unwrap_or_else(|| format!("the image model answered {status}"));
        bail!("{message}");
    }
    Ok(reply)
}

/// What the server (supabase/functions/media BLOCKED_IMAGE) tells the model
/// when the content checker refuses a picture.
const BLOCKED_IMAGE: &str = "Blocked by the image service's content filter: the request looks like a copyrighted character, a brand or a real person. Do not try the same idea again, and do not suggest a lookalike (the same costume, colours, mask, symbol or powers under another name) - it is the same character and will be blocked too. Tell the user plainly it was blocked and why, and offer clearly original ideas with their own look.";

/// Whether a fal reply is its content checker's refusal, in either wording
/// (the error type, or FLUX's own sentence).
fn refused(reply: &Value) -> bool {
    let text = reply.to_string();
    text.contains("content_policy_violation") || text.contains("flagged by a content checker")
}

/// One picture from an image model: straight from fal with a debug build's
/// own key (`direct` is that model's input), otherwise from the server, which
/// picks the model and checks the plan (`server` is its request). Either way
/// the answer is `{ url, width, height }`.
fn picture(server: Value, model: &str, direct: Value, timeout: Duration, cancel: &Arc<AtomicBool>) -> Result<Value> {
    let Some(key) = local_key() else {
        return ask(server, timeout, cancel);
    };
    let reply = run_fal(&key, model, direct, timeout, cancel)?;
    let made = if reply["images"].is_array() {
        &reply["images"][0]
    } else if reply["masks"].is_array() {
        &reply["masks"][0]
    } else {
        &reply["image"]
    };
    Ok(json!({ "url": made["url"], "width": made["width"], "height": made["height"] }))
}

/// The shape FLUX 3 is asked for, from the tool's size names.
fn aspect_of(size: &str) -> &'static str {
    match size {
        "square" => "1:1",
        "portrait_4_3" => "3:4",
        "landscape_16_9" => "16:9",
        "portrait_16_9" => "9:16",
        _ => "4:3",
    }
}

/// The shape a new picture is drawn in: the one asked for, else square (a
/// ball or a logo; the model picks wider or taller ones from the request).
fn shape_of(args: &Value) -> &str {
    args["size"].as_str().unwrap_or("square")
}

/// The aspect ratio sent with a shared-account job: a new picture's shape,
/// none for a picture being changed (it keeps its own), a video's as asked.
fn studio_aspect<'a>(kind: &str, args: &'a Value, changing: bool) -> Option<&'a str> {
    if kind == "image" {
        (!changing).then(|| aspect_of(shape_of(args)))
    } else {
        args["aspect"].as_str()
    }
}

/// The size the image model is asked for, from the tool's size names: it draws
/// at 2K or more (2560x1440 to 4096x4096 pixels), so each shape at about 4 MP.
/// The server's IMAGE_SIZES (supabase/functions/media) are the same.
fn image_size(size: &str) -> Value {
    let (width, height) = match size {
        "square" => (2048, 2048),
        "portrait_4_3" => (1728, 2304),
        "landscape_16_9" => (2560, 1440),
        "portrait_16_9" => (1440, 2560),
        _ => (2304, 1728),
    };
    json!({ "width": width, "height": height })
}

/// The longest side a picture is sent at: plenty for a 1080p clip, and it keeps
/// the request to a few hundred KB.
const PHOTO_MAX_SIDE: u32 = 1280;

/// A picture to animate, as a downsized JPEG data URI. Relative paths are
/// taken from the project.
fn photo_data_uri(raw: &str, root: Option<&Path>) -> Result<String> {
    let given = PathBuf::from(raw.trim());
    let path = match root {
        Some(root) if given.is_relative() => root.join(&given),
        _ => given,
    };
    let bytes = std::fs::read(&path).map_err(|error| anyhow!("could not read the picture at {}: {error}", path.display()))?;
    let picture = image::load_from_memory(&bytes)
        .map_err(|_| anyhow!("the picture to animate must be a PNG or JPEG file"))?;
    jpeg_data_uri(&picture)
}

/// A picture as a JPEG data URI, no longer than PHOTO_MAX_SIDE on its long side.
fn jpeg_data_uri(picture: &DynamicImage) -> Result<String> {
    use base64::Engine;
    let rgb = if picture.width().max(picture.height()) > PHOTO_MAX_SIDE {
        picture.resize(PHOTO_MAX_SIDE, PHOTO_MAX_SIDE, image::imageops::FilterType::Triangle).to_rgb8()
    } else {
        picture.to_rgb8()
    };
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 88).encode_image(&rgb)?;
    Ok(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpeg)))
}

/// What the model is told when the picture it made is attached for it to see.
/// How the model answers after a picture: a short card, not a build report.
const PICTURE_NOTE: &str = "The image is saved at path and already shown to the user in the chat, above your reply. Do not show it again with markdown image syntax. Your reply, in the user's language, is only this: a bold first line \"Done: \" and what the picture shows in a few words; then a small markdown table with the header row \"| Detail | Value |\" and the rows Subject, Style, Size (width x height px, when known) and File (the file name in backticks); then one plain line offering one or two variations they can ask for. No other sections: no \"What changed\", \"How to see it\", \"Heads-up\" or \"Files changed\", and nothing about the project or the app.";

const CHECK_NOTE: &str = "The picture you just made is attached. Check it against what the user asked for: every word spelled exactly, how many of each thing, the colours and where things are. If it clearly misses something they asked for, call generate_image once more with a more explicit prompt that spells out what was wrong - once at most. If it matches, do not mention the check.";

/// A made picture as a small JPEG data URI, for the model to check it: the
/// PNG itself would ride along in every later call of the run.
pub fn preview(path: &Path) -> Result<String> {
    jpeg_data_uri(&image::open(path)?)
}

/// The bytes of a finished file at the provider.
fn fetch(url: &str, cancel: &Arc<AtomicBool>) -> Result<Vec<u8>> {
    if !url.starts_with("https://") {
        bail!("the result had no usable link");
    }
    let url = url.to_string();
    let cancel = cancel.clone();
    let bytes = tauri::async_runtime::block_on(async move {
        let client = reqwest::Client::builder().timeout(Duration::from_secs(180)).build()?;
        let fetch = async {
            let response = client.get(&url).send().await?.error_for_status()?;
            response.bytes().await
        };
        tokio::select! {
            biased;
            _ = wait_for_stop(&cancel) => bail!("stopped"),
            bytes = fetch => Ok::<_, anyhow::Error>(bytes?),
        }
    })?;
    Ok(bytes.to_vec())
}

/// Download a finished file from the provider into `path`.
fn download(url: &str, path: &Path, cancel: &Arc<AtomicBool>) -> Result<u64> {
    let bytes = fetch(url, cancel)?;
    std::fs::write(path, &bytes)?;
    Ok(bytes.len() as u64)
}

// ── Editing one object ─────────────────────────────────────────────────────

/// A click on the picture, as a fraction of its width and height. `keep` is
/// false for a click that says "not this part".
#[derive(Debug, Clone, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
    #[serde(default = "yes")]
    pub keep: bool,
}

fn yes() -> bool {
    true
}

fn open_picture(path: &Path) -> Result<DynamicImage> {
    let bytes = std::fs::read(path).map_err(|error| anyhow!("could not read {}: {error}", path.display()))?;
    image::load_from_memory(&bytes).map_err(|_| anyhow!("only PNG and JPEG pictures can be edited"))
}

fn png_data_uri(picture: &DynamicImage) -> Result<String> {
    use base64::Engine;
    let mut png = std::io::Cursor::new(Vec::new());
    picture.write_to(&mut png, image::ImageFormat::Png)?;
    Ok(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png.into_inner())))
}

/// A selection back from the editor: the PNG data URI `select` gave it, as an
/// on/off mask the picture's own size.
fn mask_from(data_uri: &str, width: u32, height: u32) -> Result<GrayImage> {
    use base64::Engine;
    let encoded = data_uri.split_once("base64,").map(|(_, rest)| rest).unwrap_or(data_uri);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.trim())
        .map_err(|_| anyhow!("the selection could not be read"))?;
    Ok(on_off(&image::load_from_memory(&bytes)?, width, height))
}

/// A mask picture as pure on (255) and off (0), at the given size.
fn on_off(picture: &DynamicImage, width: u32, height: u32) -> GrayImage {
    let gray = picture.to_luma8();
    let gray = if gray.dimensions() == (width, height) {
        gray
    } else {
        image::imageops::resize(&gray, width, height, image::imageops::FilterType::Nearest)
    };
    let mut mask = GrayImage::new(width, height);
    for (x, y, pixel) in gray.enumerate_pixels() {
        mask.put_pixel(x, y, Luma([if pixel[0] > 127 { 255 } else { 0 }]));
    }
    mask
}

/// The mask grown by `radius` pixels in every direction, so the edit covers
/// the object's soft edge and not just its inside.
fn grow(mask: &GrayImage, radius: u32) -> GrayImage {
    let (width, height) = mask.dimensions();
    // One pass along rows, then one down columns; a running count of "on"
    // pixels in each line says whether any lies within `radius`.
    let spread = |source: &GrayImage, across: bool| {
        let (lines, length) = if across { (height, width) } else { (width, height) };
        let at = |line: u32, i: u32| if across { (i, line) } else { (line, i) };
        let mut out = GrayImage::new(width, height);
        let mut count = vec![0u32; length as usize + 1];
        for line in 0..lines {
            for i in 0..length {
                let (x, y) = at(line, i);
                count[i as usize + 1] = count[i as usize] + u32::from(source.get_pixel(x, y)[0] > 127);
            }
            for i in 0..length {
                let from = i.saturating_sub(radius) as usize;
                let to = (i + radius).min(length - 1) as usize + 1;
                if count[to] > count[from] {
                    let (x, y) = at(line, i);
                    out.put_pixel(x, y, Luma([255]));
                }
            }
        }
        out
    };
    spread(&spread(mask, true), false)
}

/// The smallest box around the selection, as (x, y, width, height).
fn bounds(mask: &GrayImage) -> Option<(u32, u32, u32, u32)> {
    let (mut left, mut top, mut right, mut bottom) = (u32::MAX, u32::MAX, 0, 0);
    for (x, y, pixel) in mask.enumerate_pixels() {
        if pixel[0] > 127 {
            left = left.min(x);
            top = top.min(y);
            right = right.max(x);
            bottom = bottom.max(y);
        }
    }
    (left != u32::MAX).then(|| (left, top, right - left + 1, bottom - top + 1))
}

/// Lay `changed` over `original` only where `mask` is on, with a soft edge, so
/// every pixel outside the selection stays exactly as it was.
fn blend(original: &RgbaImage, changed: &RgbaImage, mask: &GrayImage) -> RgbaImage {
    let soft = image::imageops::blur(mask, 2.5);
    let mut out = original.clone();
    for (x, y, pixel) in out.enumerate_pixels_mut() {
        let weight = f32::from(soft.get_pixel(x, y)[0]) / 255.0;
        if weight <= 0.0 {
            continue;
        }
        let new = changed.get_pixel(x, y);
        for channel in 0..3 {
            let old = f32::from(pixel[channel]);
            pixel[channel] = (old + (f32::from(new[channel]) - old) * weight).round() as u8;
        }
    }
    out
}

/// The model's picture at the size of the part it was given.
fn fetched_at(url: &str, width: u32, height: u32, cancel: &Arc<AtomicBool>) -> Result<RgbaImage> {
    let picture = image::load_from_memory(&fetch(url, cancel)?)?;
    Ok(if (picture.width(), picture.height()) == (width, height) {
        picture.to_rgba8()
    } else {
        picture.resize_exact(width, height, image::imageops::FilterType::Lanczos3).to_rgba8()
    })
}

/// Where an edit is saved: beside the picture, named after it. Editing an
/// edit keeps the first name rather than growing a chain of suffixes.
fn edited_path(original: &Path) -> PathBuf {
    let stem = original.file_stem().and_then(|s| s.to_str()).unwrap_or("picture");
    let base = match stem.rfind("-edit-") {
        Some(at) if stem[at + 6..].chars().all(|c| c.is_ascii_digit()) => &stem[..at],
        _ => stem,
    };
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    original.with_file_name(format!("{base}-edit-{stamp}.png"))
}

/// The object under the clicked points, as a PNG mask (white = selected) the
/// picture's own size.
pub fn select(path: &Path, points: &[Point], tool: &str, text: &str) -> Result<String> {
    let clicks = matches!(tool, "sam2" | "sam3");
    if clicks && points.iter().all(|point| !point.keep) {
        bail!("click on the object to select it");
    }
    if tool == "describe" && text.trim().is_empty() {
        bail!("say what to select");
    }
    let source = open_picture(path)?;
    let (width, height) = (source.width(), source.height());
    let sent = jpeg_data_uri(&source)?;
    // The points are in the pixels of the copy that is sent, which may be smaller.
    let scale = (PHOTO_MAX_SIDE as f64 / width.max(height) as f64).min(1.0);
    let prompts: Vec<Value> = points
        .iter()
        .map(|point| {
            json!({
                "x": (point.x.clamp(0.0, 1.0) * width as f64 * scale).round() as u32,
                "y": (point.y.clamp(0.0, 1.0) * height as f64 * scale).round() as u32,
                "label": u8::from(point.keep),
            })
        })
        .collect();
    let cancel = Arc::new(AtomicBool::new(false));
    let (model, direct) = select_request(tool, &sent, &prompts, text.trim());
    let made = picture(
        json!({ "action": "select", "image": sent, "points": prompts, "tool": tool, "text": text.trim() }),
        model,
        direct,
        Duration::from_secs(120),
        &cancel,
    )?;
    let bytes = fetch(made["url"].as_str().unwrap_or_default(), &cancel)?;
    let raw = on_off(&image::load_from_memory(&bytes)?, width, height);
    if bounds(&raw).is_none() {
        bail!("nothing was found there - click right on the object");
    }
    let mask = tidy(&raw);
    let mask = if bounds(&mask).is_some() { mask } else { raw };
    // A click picks among the pieces it asked for; a subject or a described
    // object has no click, and keeps every piece the model found.
    let mask = if clicks { clicked_pieces(&mask, points) } else { mask };
    png_data_uri(&DynamicImage::ImageLuma8(mask))
}

/// The model and its input for one way of selecting; the server builds the
/// same request (supabase/functions/media), this one is for a debug build's own key.
fn select_request(tool: &str, picture: &str, prompts: &[Value], text: &str) -> (&'static str, Value) {
    match tool {
        "sam3" => (
            SELECT_SAM3,
            json!({
                "image_url": picture,
                "prompt": "",
                "point_prompts": prompts.iter().map(|point| { let mut point = point.clone(); point["object_id"] = json!(1); point }).collect::<Vec<_>>(),
                "apply_mask": false,
                "output_format": "png",
            }),
        ),
        "subject" => (
            SELECT_SUBJECT,
            json!({ "image_url": picture, "model": "General Use (Heavy)", "mask_only": true, "output_format": "png" }),
        ),
        "describe" => (
            SELECT_DESCRIBE,
            json!({ "image_url": picture, "prompt": text, "mask_only": true, "fill_holes": true }),
        ),
        _ => (SELECT_MODEL, json!({ "image_url": picture, "prompts": prompts, "output_format": "png" })),
    }
}

/// Only the pieces of a selection that were clicked. Light and shadow can
/// break a surface (a sunlit cushion) into patches, and the ones nobody
/// clicked would show as stray blobs; more clicks add more pieces. A click
/// that lands just off every piece takes the nearest one within reach.
fn clicked_pieces(mask: &GrayImage, points: &[Point]) -> GrayImage {
    let (width, height) = mask.dimensions();
    let islands = regions(mask, true);
    if islands.len() < 2 {
        return mask.clone();
    }
    let mut owner = vec![usize::MAX; (width * height) as usize];
    for (piece, (pixels, _)) in islands.iter().enumerate() {
        for &index in pixels {
            owner[index as usize] = piece;
        }
    }
    let reach = i64::from((width.max(height) / 50).max(4));
    let (right, bottom) = (i64::from(width) - 1, i64::from(height) - 1);
    let mut keep = vec![false; islands.len()];
    for point in points.iter().filter(|point| point.keep) {
        let px = ((point.x.clamp(0.0, 1.0) * f64::from(width)) as i64).min(right);
        let py = ((point.y.clamp(0.0, 1.0) * f64::from(height)) as i64).min(bottom);
        let mut nearest: Option<(i64, usize)> = None;
        for y in (py - reach).max(0)..=(py + reach).min(bottom) {
            for x in (px - reach).max(0)..=(px + reach).min(right) {
                let piece = owner[(y * i64::from(width) + x) as usize];
                let distance = (x - px).pow(2) + (y - py).pow(2);
                if piece != usize::MAX && nearest.map_or(true, |(best, _)| distance < best) {
                    nearest = Some((distance, piece));
                }
            }
        }
        if let Some((_, piece)) = nearest {
            keep[piece] = true;
        }
    }
    if !keep.contains(&true) {
        return mask.clone();
    }
    let mut out = GrayImage::new(width, height);
    for (piece, (pixels, _)) in islands.iter().enumerate() {
        if keep[piece] {
            for &index in pixels {
                out.as_mut()[index as usize] = 255;
            }
        }
    }
    out
}

/// The mask shrunk by `radius` pixels: the off part grown. The picture's own
/// edge never eats into it, so an object cut off by the frame keeps its side.
fn shrink(mask: &GrayImage, radius: u32) -> GrayImage {
    let mut inverted = mask.clone();
    image::imageops::invert(&mut inverted);
    let mut out = grow(&inverted, radius);
    image::imageops::invert(&mut out);
    out
}

/// The 4-connected regions of on (or off) pixels, each as its pixel indices
/// and whether it touches the picture's edge.
fn regions(mask: &GrayImage, on: bool) -> Vec<(Vec<u32>, bool)> {
    let (width, height) = mask.dimensions();
    let wanted = |index: u32| (mask.as_raw()[index as usize] > 127) == on;
    let mut seen = vec![false; (width * height) as usize];
    let mut found = Vec::new();
    for start in 0..width * height {
        if seen[start as usize] || !wanted(start) {
            continue;
        }
        seen[start as usize] = true;
        let mut pixels = vec![start];
        let mut edge = false;
        let mut next = 0;
        while next < pixels.len() {
            let index = pixels[next];
            next += 1;
            let (x, y) = (index % width, index / width);
            edge |= x == 0 || y == 0 || x == width - 1 || y == height - 1;
            let around = [
                (x > 0).then(|| index - 1),
                (x + 1 < width).then(|| index + 1),
                (y > 0).then(|| index - width),
                (y + 1 < height).then(|| index + width),
            ];
            for neighbour in around.into_iter().flatten() {
                if !seen[neighbour as usize] && wanted(neighbour) {
                    seen[neighbour as usize] = true;
                    pixels.push(neighbour);
                }
            }
        }
        found.push((pixels, edge));
    }
    found
}

/// A clean selection from the segmentation model's raw mask: small holes
/// filled (an eye, gaps in a knit), loose specks dropped, and the edge
/// smoothed, so the outline is one line around the object and an edit covers
/// all of it. Large enclosed gaps (the space inside a handle) stay open.
fn tidy(mask: &GrayImage) -> GrayImage {
    let (width, height) = mask.dimensions();
    let area = (width * height) as usize;
    let radius = (width.max(height) / 400).max(2);
    let mut out = shrink(&grow(mask, radius), radius);
    for (pixels, edge) in regions(&out, false) {
        if !edge && pixels.len() <= area / 200 {
            for index in pixels {
                out.as_mut()[index as usize] = 255;
            }
        }
    }
    let islands = regions(&out, true);
    let largest = islands.iter().map(|(pixels, _)| pixels.len()).max().unwrap_or(0);
    let smallest_kept = (largest / 50).max(area / 5000);
    for (pixels, _) in islands {
        if pixels.len() < smallest_kept {
            for index in pixels {
                out.as_mut()[index as usize] = 0;
            }
        }
    }
    grow(&shrink(&out, radius), radius)
}

/// Instructions that move things around ("swap them", "move the cat to the
/// left", "put a hat on it") need room outside the outline, so they are made
/// to the whole picture instead of inside the selection.
fn moves_things(instruction: &str) -> bool {
    let words: Vec<String> = instruction
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_string)
        .collect();
    let text = format!(" {} ", words.join(" "));
    const MOVES: &[&str] = &[
        " move ", " moves ", " moving ", " moved ", " swap ", " swaps ", " swapped ", " switch places ",
        " switch their ", " switch the ", " exchange ", " rearrange ", " reposition ", " position ",
        " positions ", " relocate ", " put ", " place ", " trade places ", " next to ", " in front of ",
        " behind ", " beside ", " to the left ", " to the right ", " on top of ",
    ];
    MOVES.iter().any(|phrase| text.contains(phrase))
}

/// An edit's new file, and whether the whole picture was changed (a move or a
/// swap) rather than only the inside of the selection.
#[derive(Debug, Clone, serde::Serialize)]
pub struct Edited {
    pub path: String,
    pub whole: bool,
}

/// What the selection shows in a few words ("a black cat and a blue
/// blanket"), or None when the naming model has nothing usable to say. The
/// model sees only the selection, on gray.
fn name_selection(original: &RgbaImage, selected: &GrayImage, cancel: &Arc<AtomicBool>) -> Option<String> {
    let (x, y, w, h) = bounds(selected)?;
    let pad = w.max(h) / 10;
    let left = x.saturating_sub(pad);
    let top = y.saturating_sub(pad);
    let right = (x + w + pad).min(original.width());
    let bottom = (y + h + pad).min(original.height());
    let mut crop = image::imageops::crop_imm(original, left, top, right - left, bottom - top).to_image();
    for (cx, cy, pixel) in crop.enumerate_pixels_mut() {
        if selected.get_pixel(left + cx, top + cy)[0] <= 127 {
            *pixel = image::Rgba([128, 128, 128, 255]);
        }
    }
    let sent = jpeg_data_uri(&DynamicImage::ImageRgba8(crop)).ok()?;
    let timeout = Duration::from_secs(30);
    let reply = match local_key() {
        Some(key) => run_fal(&key, NAME_MODEL, json!({ "image_url": sent, "prompt": NAME_PROMPT }), timeout, cancel),
        None => ask(json!({ "action": "name", "image": sent }), timeout, cancel),
    }
    .ok()?;
    short_name(reply["output"].as_str()?)
}

/// The naming model's answer as a short phrase: its first line, without
/// quotes or a closing full stop; None when it is empty or rambles on.
fn short_name(answer: &str) -> Option<String> {
    let line = answer.lines().map(str::trim).find(|line| !line.is_empty())?;
    let name = line.trim_matches(|c: char| c == '"' || c == '.' || c.is_whitespace());
    (!name.is_empty() && name.chars().count() <= 80).then(|| name.to_string())
}

/// The picture with everything but the selection darkened and grayed: shown
/// to the whole-picture model beside the picture, so it knows what the
/// instruction is about.
fn highlighted(original: &RgbaImage, selected: &GrayImage) -> RgbaImage {
    let mut out = original.clone();
    for (x, y, pixel) in out.enumerate_pixels_mut() {
        if selected.get_pixel(x, y)[0] <= 127 {
            let gray = (u16::from(pixel[0]) * 3 + u16::from(pixel[1]) * 6 + u16::from(pixel[2])) / 10;
            let dim = (gray / 4) as u8;
            *pixel = image::Rgba([dim, dim, dim, 255]);
        }
    }
    out
}

/// Whether a whole-picture edit came back as good as unchanged where it
/// mattered: under 1% of the selection's surroundings (its box, half as big
/// again on every side) visibly different at a small size. A model that did
/// not understand returns the same picture.
fn barely_changed(original: &RgbaImage, result: &RgbaImage, selected: &GrayImage) -> bool {
    let Some((x, y, w, h)) = bounds(selected) else {
        return false;
    };
    let (width, height) = original.dimensions();
    let scale = 96.0 / f64::from(width.max(height));
    let small_w = ((f64::from(width) * scale).round() as u32).max(1);
    let small_h = ((f64::from(height) * scale).round() as u32).max(1);
    let small = |picture: &RgbaImage| {
        let shrunk = image::imageops::resize(picture, small_w, small_h, image::imageops::FilterType::Triangle);
        image::imageops::blur(&shrunk, 1.0)
    };
    let (before, after) = (small(original), small(result));
    let left = (f64::from(x.saturating_sub(w / 2)) * scale) as u32;
    let top = (f64::from(y.saturating_sub(h / 2)) * scale) as u32;
    let right = ((f64::from((x + w + w / 2).min(width)) * scale).ceil() as u32).min(small_w);
    let bottom = ((f64::from((y + h + h / 2).min(height)) * scale).ceil() as u32).min(small_h);
    let (mut total, mut changed) = (0usize, 0usize);
    for sy in top..bottom {
        for sx in left..right {
            let (a, b) = (before.get_pixel(sx, sy), after.get_pixel(sx, sy));
            let difference = (0..3).map(|channel| a[channel].abs_diff(b[channel])).max().unwrap_or(0);
            total += 1;
            changed += usize::from(difference > 32);
        }
    }
    total > 0 && changed * 100 < total
}

/// Change the selected object as `instruction` says. Usually the instruction
/// model gets a crop around the object, so "make it red" means that object,
/// and its answer is used only inside the selection. An instruction that
/// moves things (see `moves_things`) is made to the whole picture: the model
/// gets the picture, a copy with the selection highlighted, and the
/// selection's name.
pub fn edit(path: &Path, mask: &str, instruction: &str) -> Result<Edited> {
    let instruction = instruction.trim();
    if instruction.is_empty() {
        bail!("say what to change");
    }
    let original = open_picture(path)?.to_rgba8();
    let (width, height) = original.dimensions();
    let selected = mask_from(mask, width, height)?;
    let (x, y, w, h) = bounds(&selected).ok_or_else(|| anyhow!("select an object first"))?;
    let cancel = Arc::new(AtomicBool::new(false));
    if moves_things(instruction) {
        let about = match name_selection(&original, &selected, &cancel) {
            Some(names) => format!("It is about {names}: the parts left bright in image 2"),
            None => "It is about the parts left bright in image 2".to_string(),
        };
        let prompt = format!(
            "Edit image 1: {instruction}. {about}, which is image 1 with everything else darkened. Keep the style, the lighting and everything else in image 1 the same, and do not darken anything."
        );
        let sent = jpeg_data_uri(&DynamicImage::ImageRgba8(original.clone()))?;
        let marked = jpeg_data_uri(&DynamicImage::ImageRgba8(highlighted(&original, &selected)))?;
        let made = picture(
            json!({ "action": "move", "image": sent, "highlight": marked, "prompt": prompt }),
            WHOLE_MODEL,
            json!({ "prompt": prompt, "image_urls": [sent, marked], "resolution": "1k", "output_format": "png" }),
            Duration::from_secs(120),
            &cancel,
        )?;
        let result = fetched_at(made["url"].as_str().unwrap_or_default(), width, height, &cancel)?;
        if barely_changed(&original, &result, &selected) {
            bail!("the picture came back unchanged - say where each one should go (like \"put the cat where the blanket is\") and try again");
        }
        let out = edited_path(path);
        result.save(&out)?;
        return Ok(Edited { path: out.to_string_lossy().into_owned(), whole: true });
    }
    // Room around the object: the model sees its surroundings, and a change
    // that grows it a little still lands inside the grown selection.
    let pad = (w.max(h) / 4).max(48);
    let left = x.saturating_sub(pad);
    let top = y.saturating_sub(pad);
    let right = (x + w + pad).min(width);
    let bottom = (y + h + pad).min(height);
    let (crop_w, crop_h) = (right - left, bottom - top);
    let crop = DynamicImage::ImageRgba8(image::imageops::crop_imm(&original, left, top, crop_w, crop_h).to_image());
    let sent = jpeg_data_uri(&crop)?;
    let prompt = format!(
        "{instruction}. Change only the main object in the center of the picture; keep everything else exactly the same."
    );
    let made = picture(
        json!({ "action": "edit", "image": sent, "prompt": prompt }),
        EDIT_MODEL,
        json!({ "image_url": sent, "prompt": prompt }),
        Duration::from_secs(120),
        &cancel,
    )?;
    let changed_crop = fetched_at(made["url"].as_str().unwrap_or_default(), crop_w, crop_h, &cancel)?;
    let mut changed = original.clone();
    image::imageops::replace(&mut changed, &changed_crop, i64::from(left), i64::from(top));
    let area = grow(&selected, (w.max(h) / 40).clamp(6, 24));
    let result = blend(&original, &changed, &area);
    let out = edited_path(path);
    result.save(&out)?;
    Ok(Edited { path: out.to_string_lossy().into_owned(), whole: false })
}

/// Take the selected object out and fill its place with what was behind it.
/// Returns the new file.
pub fn erase(path: &Path, mask: &str) -> Result<PathBuf> {
    let source = open_picture(path)?;
    let original = source.to_rgba8();
    let (width, height) = original.dimensions();
    let selected = mask_from(mask, width, height)?;
    let (_, _, w, h) = bounds(&selected).ok_or_else(|| anyhow!("select an object first"))?;
    // Wider than for an edit: the object's shadow and soft edge go with it.
    let area = grow(&selected, (w.max(h) / 25).clamp(8, 32));
    let sent = jpeg_data_uri(&source)?;
    let sent_mask = {
        let scaled = if width.max(height) > PHOTO_MAX_SIDE {
            DynamicImage::ImageLuma8(area.clone()).resize(PHOTO_MAX_SIDE, PHOTO_MAX_SIDE, image::imageops::FilterType::Nearest)
        } else {
            DynamicImage::ImageLuma8(area.clone())
        };
        png_data_uri(&scaled)?
    };
    let prompt = "Empty background. Continue the surroundings naturally and seamlessly, with no object in the filled area.";
    let cancel = Arc::new(AtomicBool::new(false));
    let made = picture(
        json!({ "action": "erase", "image": sent, "mask": sent_mask, "prompt": prompt }),
        ERASE_MODEL,
        json!({ "image_url": sent, "mask_url": sent_mask, "prompt": prompt, "output_format": "png" }),
        Duration::from_secs(120),
        &cancel,
    )?;
    let filled = fetched_at(made["url"].as_str().unwrap_or_default(), width, height, &cancel)?;
    let result = blend(&original, &filled, &area);
    let out = edited_path(path);
    result.save(&out)?;
    Ok(out)
}

/// The longest recording one dictation may send: a minute at opus rates is a
/// megabyte or so, well under the server's own cap.
const MAX_AUDIO_CHARS: usize = 8_000_000;

/// Words from a short microphone recording. The conversion and the speech
/// model live on the server (`media`, action `transcribe`), which holds the
/// key; this side only carries the bytes across.
pub fn transcribe(base64: &str, mime: &str, language: Option<&str>) -> Result<String> {
    let audio = base64.trim();
    if audio.is_empty() {
        bail!("nothing was recorded");
    }
    if audio.len() > MAX_AUDIO_CHARS {
        bail!("that recording is too long - keep it under a minute");
    }
    // "auto" goes to the server as is: no language there means English, for
    // the apps that never sent one.
    let lang = language.map(str::trim).filter(|value| !value.is_empty());
    let payload = match lang {
        Some(code) => json!({ "action": "transcribe", "audio": audio, "mime": mime, "language": code }),
        None => json!({ "action": "transcribe", "audio": audio, "mime": mime }),
    };
    let answer = ask(
        payload,
        Duration::from_secs(60),
        &Arc::new(AtomicBool::new(false)),
    )?;
    Ok(answer["text"].as_str().unwrap_or_default().trim().to_string())
}

fn dev_t2i_size(size: &str) -> &'static str {
    match size {
        "square" => "1024x1024",
        "portrait_4_3" => "1024x1536",
        "landscape_4_3" => "1536x1024",
        "portrait_16_9" => "1024x1792",
        "landscape_16_9" => "1792x1024",
        _ => "1024x1024",
    }
}

fn run_dev_t2i(
    cfg: &DevT2iConfig,
    prompt: &str,
    size: &str,
    stem: &str,
    dir: &Path,
    cancel: &Arc<AtomicBool>,
) -> Result<Value> {
    use base64::Engine;
    eprintln!("[media] dev text-to-image ({}) -> {}", cfg.model, cfg.url);
    let body = json!({
        "model": cfg.model,
        "prompt": prompt,
        "n": 1,
        "size": dev_t2i_size(size),
    });
    let (status, reply) = post(cfg.url.clone(), format!("Bearer {}", cfg.key), body, Duration::from_secs(120), cancel)?;
    if status != 200 {
        let message = reply["error"]["message"]
            .as_str()
            .or_else(|| reply["error"].as_str())
            .or_else(|| reply["detail"].as_str())
            .or_else(|| reply["message"].as_str())
            .map(str::to_string)
            .unwrap_or_else(|| format!("{} answered {status}", cfg.model));
        bail!("{message}");
    }
    let first = reply["data"]
        .as_array()
        .and_then(|arr| arr.first())
        .or_else(|| reply["images"].as_array().and_then(|arr| arr.first()));
    let Some(item) = first else {
        bail!("{} returned no image data", cfg.model);
    };
    let bytes = if let Some(b64) = item["b64_json"].as_str().filter(|s| !s.trim().is_empty()) {
        base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| anyhow!("{} returned invalid base64 image: {e}", cfg.model))?
    } else if let Some(url) = item["url"].as_str().filter(|s| !s.trim().is_empty()) {
        let trimmed = url.trim();
        if trimmed.starts_with("data:") {
            let encoded = trimmed
                .split_once("base64,")
                .map(|(_, rest)| rest)
                .ok_or_else(|| anyhow!("{} returned invalid data URL", cfg.model))?;
            base64::engine::general_purpose::STANDARD
                .decode(encoded.trim())
                .map_err(|e| anyhow!("{} returned invalid data URL base64: {e}", cfg.model))?
        } else {
            fetch(trimmed, cancel)?
        }
    } else {
        bail!("{} returned no image data", cfg.model);
    };
    let picture = image::load_from_memory(&bytes)?;
    let path = dir.join(format!("{stem}.png"));
    picture.save_with_format(&path, image::ImageFormat::Png)?;
    Ok(json!({
        "path": path.to_string_lossy(),
        "width": picture.width(),
        "height": picture.height(),
        "bytes": std::fs::metadata(&path)?.len(),
        "note": PICTURE_NOTE,
        "attachNote": CHECK_NOTE
    }))
}

pub fn run(name: &str, args: &Value, root: Option<&Path>, cancel: &Arc<AtomicBool>) -> Result<Value> {
    let prompt = args["prompt"].as_str().map(str::trim).unwrap_or_default();
    if prompt.is_empty() {
        bail!("describe what to make in prompt");
    }
    let stem = file_stem(args["name"].as_str(), prompt);
    let dir = output_dir(root)?;
    let kind = if name == "generate_video" { "video" } else { "image" };
    let changing = args["image"].as_str().is_some_and(|value| !value.trim().is_empty());
    if name == "generate_image" && !changing {
        if let Some(cfg) = dev_t2i_config() {
            match run_dev_t2i(&cfg, prompt, shape_of(args), &stem, &dir, cancel) {
                Ok(made) => return Ok(made),
                Err(error) if error.to_string() == "stopped" => return Err(error),
                // Out of credit or down: the picture takes the route a release
                // build uses, and the service's own words (an "agent, buy
                // credits" line on 12 Dec) never reach the model.
                Err(error) => eprintln!("[media] dev text-to-image failed, using the normal route: {error}"),
            }
        }
    }
    if let Some(server) = studio_for(kind) {
        match studio_run(kind, &server, args, prompt, &stem, &dir, root, cancel) {
            Ok(made) => return Ok(made),
            Err(error) if fal_makes(kind) && error.to_string() != "stopped" => {
                eprintln!("[media] shared {kind} account failed, using the default service: {error}");
            }
            Err(error) => return Err(error),
        }
    }
    match name {
        "generate_image" => {
            let size = shape_of(args);
            let made = match args["image"].as_str().filter(|value| !value.trim().is_empty()) {
                // A picture to change goes to the instruction model whole, so
                // the person, the pose and the rest of the scene are kept.
                Some(image) => {
                    let sent = photo_data_uri(image, root)?;
                    picture(
                        json!({ "action": "edit", "image": sent, "prompt": prompt }),
                        EDIT_MODEL,
                        json!({ "image_url": sent, "prompt": prompt }),
                        Duration::from_secs(120),
                        cancel,
                    )?
                }
                None => picture(
                    json!({ "action": "image", "prompt": prompt, "size": size }),
                    IMAGE_MODEL,
                    json!({ "prompt": prompt, "image_size": image_size(size), "output_format": "png" }),
                    Duration::from_secs(120),
                    cancel,
                )?,
            };
            let url = made["url"].as_str().unwrap_or_default().to_string();
            let path = dir.join(format!("{stem}.png"));
            let mut size = download(&url, &path, cancel)?;
            // The instruction model answers in JPEG; the file is named .png, so it is one.
            let bytes = std::fs::read(&path)?;
            if !bytes.starts_with(b"\x89PNG") {
                image::load_from_memory(&bytes)?.save_with_format(&path, image::ImageFormat::Png)?;
                size = std::fs::metadata(&path)?.len();
            }
            Ok(json!({
                "path": path.to_string_lossy(),
                "width": made["width"],
                "height": made["height"],
                "bytes": size,
                "note": PICTURE_NOTE,
                // The model sees what it made (agent::image_message): a wrong
                // count or a misspelled word is caught before the user has to.
                "attachNote": CHECK_NOTE
            }))
        }
        "generate_video" => {
            let mut body = json!({ "action": "video", "prompt": prompt });
            if let Some(image) = args["image"].as_str().filter(|value| !value.trim().is_empty()) {
                body["image"] = json!(photo_data_uri(image, root)?);
            }
            if let Some(seconds) = args["seconds"].as_f64() {
                body["seconds"] = json!(seconds as u64);
            }
            if let Some(aspect) = args["aspect"].as_str() {
                body["aspect"] = json!(aspect);
            }
            let queued = ask(body, Duration::from_secs(40), cancel)?;
            let status_url = queued["status_url"].as_str().unwrap_or_default().to_string();
            let response_url = queued["response_url"].as_str().unwrap_or_default().to_string();
            let seconds = queued["seconds"].clone();
            let from_photo = queued["from_photo"].as_bool().unwrap_or(false);
            let started = Instant::now();
            let finished = loop {
                if cancel.load(Ordering::SeqCst) {
                    bail!("stopped");
                }
                if started.elapsed() > Duration::from_secs(420) {
                    bail!("the video took too long to make; try again with a simpler prompt");
                }
                std::thread::sleep(Duration::from_secs(4));
                let state = ask(
                    json!({ "action": "video_status", "status_url": status_url, "response_url": response_url, "seconds": seconds, "from_photo": from_photo }),
                    Duration::from_secs(40),
                    cancel,
                )?;
                match state["status"].as_str().unwrap_or_default() {
                    "COMPLETED" => break state,
                    "FAILED" => bail!("{}", state["message"].as_str().unwrap_or("the video could not be made")),
                    _ => continue,
                }
            };
            let url = finished["url"].as_str().unwrap_or_default().to_string();
            let path = dir.join(format!("{stem}.mp4"));
            let size = download(&url, &path, cancel)?;
            Ok(json!({
                "path": path.to_string_lossy(),
                "width": finished["width"],
                "height": finished["height"],
                "seconds": finished["duration"],
                "bytes": size,
                "seconds_taken": started.elapsed().as_secs(),
                "note": "The video is saved at path. Tell the user where it is; they can open it from there."
            }))
        }
        other => bail!("unknown media tool {other}"),
    }
}

/// Whether a picture the shared account refused for what it shows is asked
/// for once more: the server says so (`fallback`) when the plan has another
/// model to try.
fn ask_again(state: &Value, kind: &str, asked_again: bool) -> bool {
    kind == "image" && !asked_again && state["fallback"] == true
}

/// One generation on a shared account: the server uploads the picture and
/// starts the job, then this side waits on it and downloads the file.
#[allow(clippy::too_many_arguments)]
fn studio_run(kind: &str, server: &Value, args: &Value, prompt: &str, stem: &str, dir: &Path, root: Option<&Path>, cancel: &Arc<AtomicBool>) -> Result<Value> {
    let label = server["label"].as_str().unwrap_or_default();
    let image = match args["image"].as_str().filter(|value| !value.trim().is_empty()) {
        Some(image) => Some(photo_data_uri(image, root)?),
        None => None,
    };
    let known = |id: &str| server["models"].as_array().is_some_and(|models| models.iter().any(|model| model["id"] == id && model["kind"] == kind));
    let mut model = args["model"]
        .as_str()
        .map(str::to_string)
        .or_else(|| PICKED.lock().unwrap().clone())
        .filter(|id| known(id));
    // A picture to change goes to the model's edit variant when it has one.
    if let (Some(_), Some(id)) = (&image, &model) {
        let edit = format!("{id}/edit");
        if known(&edit) {
            model = Some(edit);
        }
    }
    let mut body = json!({ "action": "studio_generate", "label": label, "kind": kind, "prompt": prompt });
    if let Some(model) = &model {
        body["model"] = json!(model);
    }
    if let Some(aspect) = studio_aspect(kind, args, image.is_some()) {
        body["aspect_ratio"] = json!(aspect);
    }
    if let Some(seconds) = args["seconds"].as_f64() {
        body["seconds"] = json!(seconds as u64);
    }
    if let Some(image) = image {
        body["image"] = json!(image);
    }
    let started = Instant::now();
    let mut asked_again = false;
    let finished = 'job: loop {
        let job = ask(body.clone(), Duration::from_secs(150), cancel)?["job"].as_str().unwrap_or_default().to_string();
        if job.is_empty() {
            bail!("{label} did not start the generation");
        }
        loop {
            if cancel.load(Ordering::SeqCst) {
                bail!("stopped");
            }
            if started.elapsed() > Duration::from_secs(600) {
                bail!("the {kind} took too long to make; try again with a simpler prompt");
            }
            // The server waits on the job up to 20 s before it answers.
            let state = ask(json!({ "action": "studio_job", "label": label, "job": job }), Duration::from_secs(60), cancel)?;
            match state["status"].as_str().unwrap_or_default() {
                "succeeded" => break 'job state,
                "failed" | "canceled" | "cancelled" if ask_again(&state, kind, asked_again) => {
                    // The server picks the plan's other model for it.
                    asked_again = true;
                    body["after_refusal"] = json!(true);
                    continue 'job;
                }
                "failed" | "canceled" | "cancelled" => bail!("{}", state["message"].as_str().unwrap_or("the generation failed")),
                _ => std::thread::sleep(Duration::from_secs(1)),
            }
        }
    };
    let url = finished["files"][0]["url"].as_str().unwrap_or_default().to_string();
    if kind == "video" {
        let path = dir.join(format!("{stem}.mp4"));
        let size = download(&url, &path, cancel)?;
        return Ok(json!({
            "path": path.to_string_lossy(),
            "bytes": size,
            "seconds_taken": started.elapsed().as_secs(),
            "note": "The video is saved at path. Tell the user where it is; they can open it from there."
        }));
    }
    let path = dir.join(format!("{stem}.png"));
    let bytes = fetch(&url, cancel)?;
    let picture = image::load_from_memory(&bytes)?;
    picture.save_with_format(&path, image::ImageFormat::Png)?;
    Ok(json!({
        "path": path.to_string_lossy(),
        "width": picture.width(),
        "height": picture.height(),
        "bytes": std::fs::metadata(&path)?.len(),
        "note": PICTURE_NOTE,
        "attachNote": CHECK_NOTE
    }))
}

