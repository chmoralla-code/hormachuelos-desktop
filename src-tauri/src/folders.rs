//! Project folders: the names Windows accepts, and the system folder picker
//! (Windows' own, the Mac's through osascript, Linux's GTK chooser).

use anyhow::Result;

/// Names Windows keeps for devices; a folder cannot be called any of them,
/// with or without an extension ("con.txt" is just as refused).
const RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Why Windows would refuse `name` as a folder name, in plain words, or `None`
/// when it is fine. The frontend shows the reason as the user types.
pub fn invalid_folder_name(name: &str) -> Option<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Some("Give the project a name.".into());
    }
    if trimmed == "." || trimmed == ".." {
        return Some("That name is not allowed.".into());
    }
    if let Some(bad) = trimmed
        .chars()
        .find(|c| matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control())
    {
        let shown = if bad.is_control() { "a control character".to_string() } else { format!("“{bad}”") };
        return Some(format!(
            "Windows does not allow {shown} in a folder name. Leave out < > : \" / \\ | ? *"
        ));
    }
    if trimmed.ends_with('.') {
        return Some("A folder name cannot end with a dot.".into());
    }
    let stem = trimmed.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    if RESERVED.contains(&stem.as_str()) {
        return Some(format!("“{trimmed}” is a name Windows keeps for itself. Pick another."));
    }
    if trimmed.chars().count() > 120 {
        return Some("That name is too long. Keep it under 120 characters.".into());
    }
    None
}

/// The Windows folder picker (the same one File Explorer's dialogs use).
/// Returns the chosen folder, or `None` when the user cancels.
#[cfg(windows)]
pub fn pick_folder(owner: Option<isize>, title: &str, start: Option<&str>) -> Result<Option<String>> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
        FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
    };

    let title = title.to_string();
    let start = start.map(str::to_string);
    let worker = std::thread::spawn(move || -> Result<Option<String>> {
        unsafe {
            let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).is_ok();
            let result = (|| -> Result<Option<String>> {
                let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
                let options = dialog.GetOptions()?;
                dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST)?;
                dialog.SetTitle(&HSTRING::from(title.as_str()))?;
                if let Some(start) = start.as_deref().filter(|path| std::path::Path::new(path).is_dir()) {
                    if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(&HSTRING::from(start), None) {
                        let _ = dialog.SetFolder(&item);
                    }
                }
                let owner = owner.map(|handle| HWND(handle as *mut core::ffi::c_void));
                if let Err(error) = dialog.Show(owner) {
                    if error.code() == ERROR_CANCELLED.to_hresult() {
                        return Ok(None);
                    }
                    return Err(error.into());
                }
                let item = dialog.GetResult()?;
                let name = item.GetDisplayName(SIGDN_FILESYSPATH)?;
                let path = name.to_string();
                CoTaskMemFree(Some(name.0 as *const core::ffi::c_void));
                Ok(Some(path?))
            })();
            if initialized {
                CoUninitialize();
            }
            result
        }
    });
    worker
        .join()
        .map_err(|_| anyhow::anyhow!("the folder picker stopped unexpectedly"))?
}

/// The Mac folder picker: the system's own "choose folder" panel, asked for
/// through osascript, which every Mac has - no extra dependency, and the panel
/// is the same one Finder uses. Cancelling is not an error: it answers None,
/// exactly like the Windows picker does.
#[cfg(target_os = "macos")]
pub fn pick_folder(_owner: Option<isize>, title: &str, start: Option<&str>) -> Result<Option<String>> {
    // AppleScript string literals escape backslashes and double quotes.
    let quote = |text: &str| format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""));
    let mut ask = format!("choose folder with prompt {}", quote(title));
    if let Some(start) = start.filter(|path| std::path::Path::new(path).is_dir()) {
        ask.push_str(&format!(" default location (POSIX file {})", quote(start)));
    }
    let output = std::process::Command::new("osascript")
        .arg("-e")
        .arg(format!("POSIX path of ({ask})"))
        .output()?;
    if output.status.success() {
        let picked = String::from_utf8_lossy(&output.stdout).trim().to_string();
        // "/Users/me/Documents/" comes back with a trailing slash; the root
        // itself keeps its one.
        let picked = match picked.trim_end_matches('/') {
            "" => "/".to_string(),
            trimmed => trimmed.to_string(),
        };
        return Ok(if picked.is_empty() { None } else { Some(picked) });
    }
    let error = String::from_utf8_lossy(&output.stderr);
    // -128 is "User canceled."
    if error.contains("-128") {
        return Ok(None);
    }
    anyhow::bail!("the folder picker could not open: {}", error.trim())
}

/// The Linux folder picker: GTK's own chooser, opened by the app on its window.
/// Cancelling answers None, like everywhere else.
#[cfg(target_os = "linux")]
pub fn pick_folder(_owner: Option<isize>, title: &str, start: Option<&str>) -> Result<Option<String>> {
    let start = start
        .filter(|path| std::path::Path::new(path).is_dir())
        .map(str::to_string)
        .or_else(|| std::env::var("HOME").ok())
        .unwrap_or_else(|| "/".into());
    let picked = linux_choose(Pick::Folder(start), title)?.into_iter().next();
    Ok(picked
        .map(|text| text.trim().trim_end_matches('/').to_string())
        .map(|path| if path.is_empty() { "/".to_string() } else { path }))
}

/// The app, for the Linux pickers: they open on its main window.
#[cfg(target_os = "linux")]
static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

#[cfg(target_os = "linux")]
pub fn remember_app(app: &tauri::AppHandle) {
    let _ = APP.set(app.clone());
}

/// What a Linux picker asks for.
#[cfg(target_os = "linux")]
pub(crate) enum Pick {
    /// A folder, starting in this one.
    Folder(String),
    /// Where to save a file of this name, starting in the home folder.
    Save(String),
    /// Any number of existing files.
    Files,
}

/// Ask with GTK's own file chooser, made by the app and set on its main window.
/// A chooser from another program (zenity, kdialog) is a stranger's window to
/// the desktop: it could open behind the app, or fall behind it on the next
/// click while the app sat waiting. This one belongs to the window, so it
/// stays in front of it, on X11 and Wayland alike, and inside a sandbox GTK
/// hands it to the desktop's portal by itself. The answer is the chosen
/// paths; an empty list means the user cancelled.
#[cfg(target_os = "linux")]
pub(crate) fn linux_choose(pick: Pick, title: &str) -> Result<Vec<String>> {
    use gtk::prelude::*;
    use tauri::Manager;

    let app = APP.get().ok_or_else(|| anyhow::anyhow!("the file chooser is not ready yet"))?.clone();
    let title = title.to_string();
    let (answer, answered) = std::sync::mpsc::channel::<Vec<String>>();
    // GTK lives on the main thread. The chooser is shown there and answers
    // through its response signal, so the main loop never runs nested.
    app.clone()
        .run_on_main_thread(move || {
            let parent = app.get_window("main").and_then(|window| window.gtk_window().ok());
            let (action, accept) = match pick {
                Pick::Folder(_) => (gtk::FileChooserAction::SelectFolder, "_Choose"),
                Pick::Save(_) => (gtk::FileChooserAction::Save, "_Save"),
                Pick::Files => (gtk::FileChooserAction::Open, "_Open"),
            };
            let dialog = gtk::FileChooserNative::new(
                Some(&title),
                parent.as_ref().map(|window| window.upcast_ref::<gtk::Window>()),
                action,
                Some(accept),
                Some("_Cancel"),
            );
            dialog.set_modal(true);
            let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
            match &pick {
                Pick::Folder(start) => {
                    dialog.set_current_folder(start);
                }
                Pick::Save(name) => {
                    dialog.set_current_folder(&home);
                    dialog.set_current_name(name);
                    dialog.set_do_overwrite_confirmation(true);
                }
                Pick::Files => {
                    dialog.set_current_folder(&home);
                    dialog.set_select_multiple(true);
                }
            }
            // The chooser must outlive this closure; the handler holds it
            // until the answer and then lets go, so nothing is kept after.
            let held = std::cell::RefCell::new(Some(dialog.clone()));
            dialog.connect_response(move |dialog, response| {
                let chosen = if response == gtk::ResponseType::Accept {
                    dialog.filenames().into_iter().map(|path| path.to_string_lossy().into_owned()).collect()
                } else {
                    Vec::new()
                };
                let _ = answer.send(chosen);
                dialog.destroy();
                held.borrow_mut().take();
            });
            dialog.show();
        })
        .map_err(|error| anyhow::anyhow!("the file chooser could not open: {error}"))?;
    answered.recv().map_err(|_| anyhow::anyhow!("the file chooser closed without an answer"))
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub fn pick_folder(_owner: Option<isize>, _title: &str, _start: Option<&str>) -> Result<Option<String>> {
    anyhow::bail!("the folder picker is not available on this system - type the folder's path instead")
}

