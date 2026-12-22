// CruzCode: the desktop app (macOS and Windows). It starts the CruzCode engine (a bundled single executable), waits for the address it prints,
// and opens the window on it. The engine asks for native dialogs with "@@{json}" lines on stdout and gets the
// answers as JSON lines on stdin; when the app quits, stdin closes and the engine exits.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::UpdaterExt;

/// Report a Problem, Suggest a Feature and Message the Developer: greyed out unless there's a form to send to (FEEDBACK_FORM in engine/feedback.ts).
const FEEDBACK_ON: bool = false;

struct Engine {
    child: Mutex<Option<Child>>,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
}

/// Set once the app is closing, so the engine ending then isn't reported as a failure.
#[derive(Default)]
struct Quitting(AtomicBool);

/// A lock that survives a panic in another thread (the data is still usable; never take the app down over it).
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The ports of the app previews the engine is running (Web App and Mobile App projects). The window may show those
/// pages in a frame, and no others; each preview's address is http://127.0.0.1:<port>.
#[derive(Default, Clone)]
struct Previews(Arc<Mutex<std::collections::HashSet<u16>>>);

fn is_preview(u: &tauri::Url, ports: &std::collections::HashSet<u16>) -> bool {
    u.scheme() == "http" && u.host_str() == Some("127.0.0.1") && u.username().is_empty() && u.password().is_none() && u.port().is_some_and(|p| ports.contains(&p))
}

/// Start a program without a console window flashing up on Windows.
fn quiet(c: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

fn home_dir() -> PathBuf {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default()
}

fn engine_command(app: &AppHandle) -> Result<Command, String> {
    // Development: CRUZ_ENGINE="node /path/to/bin/cruz.js" runs the engine from source.
    if let Ok(cmd) = std::env::var("CRUZ_ENGINE") {
        let mut parts = cmd.split_whitespace();
        let mut c = Command::new(parts.next().unwrap_or("node"));
        c.args(parts);
        return Ok(c);
    }
    let exe = std::env::current_exe().map_err(|e| format!("Couldn't find CruzCode's own location: {e}"))?;
    let dir = exe.parent().ok_or("Couldn't find CruzCode's folder")?.to_path_buf();
    let name = if cfg!(windows) { "cruz-engine.exe" } else { "cruz-engine" };
    let path = dir.join(name);
    if !path.exists() {
        return Err(format!("The CruzCode engine is missing ({}). Reinstall CruzCode.", path.display()));
    }
    let mut c = Command::new(path);
    quiet(&mut c);
    if let Ok(res) = app.path().resource_dir() {
        // Windows resource paths can carry the \\?\ prefix, which Node handles but other tools don't
        let s = res.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        c.env("CRUZ_RESOURCES", s);
    }
    Ok(c)
}

fn send(stdin: &Arc<Mutex<Option<ChildStdin>>>, v: serde_json::Value) {
    if let Some(s) = lock(stdin).as_mut() {
        let _ = writeln!(s, "{}", v);
        let _ = s.flush();
    }
}

/// Updates: the engine passes a manifest address (its own local copy of the user's update feed); the updater
/// checks the release signature against the public key built into the app before installing anything.
fn handle_update(app: &AppHandle, stdin: Arc<Mutex<Option<ChildStdin>>>, req: serde_json::Value) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let id = req.get("id").cloned().unwrap_or(serde_json::Value::Null);
        let install = req.get("kind").and_then(|k| k.as_str()) == Some("installUpdate");
        let url = req.get("url").and_then(|u| u.as_str()).unwrap_or("");
        let reply = async {
            let endpoint = url.parse().map_err(|e| format!("bad update address: {e}"))?;
            let updater = app.updater_builder().endpoints(vec![endpoint]).map_err(|e| e.to_string())?.build().map_err(|e| e.to_string())?;
            let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
                return Ok::<_, String>(serde_json::json!({ "update": null }));
            };
            let info = serde_json::json!({ "version": update.version, "current": update.current_version, "notes": update.body, "date": update.date.map(|d| d.to_string()) });
            if !install {
                return Ok(serde_json::json!({ "update": info }));
            }
            update.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
            Ok(serde_json::json!({ "update": info, "installed": true }))
        }
        .await;
        let installed = matches!(&reply, Ok(v) if v.get("installed").is_some());
        match reply {
            Ok(mut v) => {
                v["id"] = id;
                send(&stdin, v);
            }
            Err(e) => send(&stdin, serde_json::json!({ "id": id, "error": e })),
        }
        if installed {
            // give the engine a moment to tell the window, then start the new version
            std::thread::sleep(std::time::Duration::from_millis(800));
            app.restart();
        }
    });
}

/// A dialog the engine asked for: answer with {"id", "path"} (path null when cancelled).
fn handle_request(app: &AppHandle, stdin: Arc<Mutex<Option<ChildStdin>>>, req: serde_json::Value) {
    if matches!(req.get("kind").and_then(|k| k.as_str()), Some("checkUpdate") | Some("installUpdate")) {
        return handle_update(app, stdin, req);
    }
    // an app preview is starting: let the window show its address
    if req.get("kind").and_then(|k| k.as_str()) == Some("previewOrigin") {
        if let Some(p) = req.get("port").and_then(|p| p.as_u64()).and_then(|p| u16::try_from(p).ok()) {
            lock(&app.state::<Previews>().0).insert(p);
        }
        return send(&stdin, serde_json::json!({ "id": req.get("id").cloned().unwrap_or(serde_json::Value::Null) }));
    }
    // the engine put a backup of the user's data back: start again so everything is read fresh
    if req.get("kind").and_then(|k| k.as_str()) == Some("relaunch") {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            app.restart();
        });
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let id = req.get("id").cloned().unwrap_or(serde_json::Value::Null);
        let kind = req.get("kind").and_then(|k| k.as_str()).unwrap_or("");
        let home = home_dir();
        let path: Option<String> = match kind {
            "pickFolder" => {
                let title = req.get("title").and_then(|t| t.as_str()).unwrap_or("Choose a folder").to_string();
                app.dialog()
                    .file()
                    .set_title(&title)
                    .set_can_create_directories(true)
                    .set_directory(&home)
                    .blocking_pick_folder()
                    .and_then(|p| p.into_path().ok())
                    .map(|p| p.to_string_lossy().into_owned())
            }
            "saveFile" => {
                let name = req.get("name").and_then(|t| t.as_str()).unwrap_or("Untitled").to_string();
                app.dialog()
                    .file()
                    .set_file_name(&name)
                    .set_directory(home.join("Downloads"))
                    .set_can_create_directories(true)
                    .blocking_save_file()
                    .and_then(|p| p.into_path().ok())
                    .map(|p| p.to_string_lossy().into_owned())
            }
            _ => None,
        };
        send(&stdin, serde_json::json!({ "id": id, "path": path }));
    });
}

fn start_engine(app: &AppHandle) -> Result<(), String> {
    let mut cmd = engine_command(app)?;
    cmd.arg("--gui-server")
        .env("CRUZ_HOST", "tauri")
        .env("CRUZ_GUI_APP", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    let mut child = cmd.spawn().map_err(|e| format!("Couldn't start the CruzCode engine: {e}"))?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stdin = Arc::new(Mutex::new(child.stdin.take()));
    app.manage(Engine { child: Mutex::new(Some(child)), stdin: stdin.clone() });

    let app2 = app.clone();
    std::thread::spawn(move || {
        let mut opened = false;
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            if let Some(url) = line.strip_prefix("CRUZ_GUI_URL=") {
                if !opened {
                    opened = true;
                    let url = url.trim().to_string();
                    let app3 = app2.clone();
                    let _ = app2.run_on_main_thread(move || open_window(&app3, &url));
                }
            } else if let Some(json) = line.strip_prefix("@@") {
                if let Ok(req) = serde_json::from_str::<serde_json::Value>(json) {
                    handle_request(&app2, stdin.clone(), req);
                }
            } else if !line.trim().is_empty() {
                eprintln!("[engine] {line}");
            }
        }
        // The engine ended. If it never came up, say so; otherwise the app has nothing left to show.
        let app3 = app2.clone();
        let _ = app2.run_on_main_thread(move || {
            if app3.state::<Quitting>().0.load(Ordering::SeqCst) {
                return;
            }
            let app4 = app3.clone();
            if !opened {
                app3.dialog()
                    .message("The CruzCode engine stopped before it started. Reinstall CruzCode, or run it from Terminal to see the error.")
                    .title("CruzCode couldn't start")
                    .show(move |_| app4.exit(1));
                return;
            }
            app3.dialog()
                .message("CruzCode's engine stopped unexpectedly. Your chats are saved. Restart to carry on.")
                .title("CruzCode stopped")
                .buttons(MessageDialogButtons::OkCancelCustom("Restart".into(), "Quit".into()))
                .show(move |yes| if yes { app4.restart() } else { app4.exit(1) });
        });
    });
    Ok(())
}

/// The same scheme, host and port as the engine's page, with no user name or password in the address.
fn same_origin(u: &tauri::Url, engine: &tauri::Url) -> bool {
    u.scheme() == engine.scheme()
        && u.host_str() == engine.host_str()
        && u.port_or_known_default() == engine.port_or_known_default()
        && u.username().is_empty()
        && u.password().is_none()
}

/// Pages that exist to be shown inside another page.
fn is_embed(u: &tauri::Url) -> bool {
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.port().is_some() {
        return false;
    }
    let p = u.path();
    match u.host_str().unwrap_or("") {
        "www.youtube.com" | "www.youtube-nocookie.com" | "open.spotify.com" => p.starts_with("/embed/"),
        "player.vimeo.com" => p.starts_with("/video/"),
        "www.google.com" => p.starts_with("/maps/embed") || p.starts_with("/recaptcha/"),
        "maps.google.com" => u.query().is_some_and(|q| q.contains("output=embed")),
        "www.openstreetmap.org" => p.starts_with("/export/embed"),
        "w.soundcloud.com" => p.starts_with("/player"),
        "js.stripe.com" | "hooks.stripe.com" | "challenges.cloudflare.com" => true,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::{is_embed, is_preview, same_origin};
    #[test]
    fn only_pages_made_for_embedding() {
        let ok = |s: &str| s.parse::<tauri::Url>().map(|u| is_embed(&u)).unwrap_or(false);
        assert!(ok("https://www.youtube.com/embed/abc?x=1"));
        assert!(ok("https://www.google.com/maps/embed?pb=1"));
        assert!(!ok("https://www.youtube.com/watch?v=abc"));
        assert!(!ok("http://www.youtube.com/embed/abc"));
        assert!(!ok("https://www.youtube.com@evil.example/embed/abc"));
        assert!(!ok("https://www.youtube.com.evil.example/embed/abc"));
    }
    #[test]
    fn only_registered_previews() {
        let ports = std::collections::HashSet::from([5199u16]);
        let ok = |s: &str| s.parse::<tauri::Url>().map(|u| is_preview(&u, &ports)).unwrap_or(false);
        assert!(ok("http://127.0.0.1:5199/a?b#c"));
        assert!(!ok("http://127.0.0.1:5198/"));
        assert!(!ok("http://127.0.0.1/"));
        assert!(!ok("https://127.0.0.1:5199/"));
        assert!(!ok("http://localhost:5199/"));
        assert!(!ok("http://127.0.0.1:5199@evil.example/"));
        assert!(!ok("http://x@127.0.0.1:5199/"));
    }
    #[test]
    fn only_the_engines_own_pages() {
        let engine: tauri::Url = "http://127.0.0.1:47317/?token=abc".parse().unwrap();
        let ok = |s: &str| s.parse::<tauri::Url>().map(|u| same_origin(&u, &engine)).unwrap_or(false);
        assert!(ok("http://127.0.0.1:47317/"));
        assert!(ok("http://127.0.0.1:47317/p/t/c/index.html"));
        assert!(!ok("http://127.0.0.1:47317@evil.example/"));
        assert!(!ok("http://127.0.0.1:473170/"));
        assert!(!ok("http://127.0.0.1:47318/"));
        assert!(!ok("https://127.0.0.1:47317/"));
        assert!(!ok("http://localhost:47317/"));
        assert!(!ok("http://user@127.0.0.1:47317/"));
        assert!(!ok("data:text/html,hi"));
    }
}

fn open_window(app: &AppHandle, url: &str) {
    let Ok(parsed) = url.parse::<tauri::Url>() else { return };
    let engine = parsed.clone();
    let previews = app.state::<Previews>().inner().clone();
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed));
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Visible);
    let w = builder
        .title("CruzCode")
        .theme(Some(tauri::Theme::Dark)) // dark only: title bar and native controls too
        .background_color(tauri::window::Color(38, 38, 36, 255))
        .inner_size(1320.0, 860.0)
        .min_inner_size(760.0, 520.0)
        .disable_drag_drop_handler() // let the page take dropped files
        .on_navigation(move |u| {
            // stay on the engine's page
            // compared as parsed parts, so an address like http://127.0.0.1:47317@elsewhere/ can't pass for the engine's
            let s = u.as_str();
            if same_origin(u, &engine) || is_preview(u, &lock(&previews.0)) || s.starts_with("about:blank") || u.scheme() == "blob" {
                return true;
            }
            // a map, video or payment box inside an app's preview: this hook can't tell a frame from the window, so only
            // the addresses made for embedding may load
            if s.starts_with("about:srcdoc") || (!lock(&previews.0).is_empty() && is_embed(u)) {
                return true;
            }
            // links open in the default browser through the engine, once the user clicks one: a page can't do it by itself
            false
        })
        .build();
    match w {
        Ok(w) => {
            let _ = w.set_focus();
        }
        Err(e) => {
            app.dialog().message(format!("Couldn't open the CruzCode window: {e}")).title("CruzCode").blocking_show();
            app.exit(1);
        }
    }
}

fn command(app: &AppHandle, cmd: &str) {
    if cmd == "quit" {
        app.exit(0);
        return;
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.eval(&format!("window.cruzCommand && window.cruzCommand({:?})", cmd));
        let _ = w.set_focus();
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, label: &str, accel: Option<&str>| MenuItem::with_id(app, id, label, true, accel);
    let feedback = |id: &str, label: &str| MenuItem::with_id(app, id, label, FEEDBACK_ON, None::<&str>);
    let sep = || PredefinedMenuItem::separator(app);
    let app_menu = Submenu::with_items(
        app,
        "CruzCode",
        true,
        &[
            &item("about", "About CruzCode", None)?,
            &sep()?,
            &item("updates", "Check for Updates…", None)?,
            &item("settings", "Settings…", Some("CmdOrCtrl+,"))?,
            &sep()?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::services(app, None)?,
            #[cfg(target_os = "macos")]
            &sep()?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::hide(app, None)?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::hide_others(app, None)?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::show_all(app, None)?,
            #[cfg(target_os = "macos")]
            &sep()?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &item("new", "New Chat", Some("CmdOrCtrl+N"))?,
            &item("newProject", "New Project…", Some("CmdOrCtrl+Shift+O"))?,
            &sep()?,
            &item("search", "Search Chats…", Some("CmdOrCtrl+K"))?,
            &sep()?,
            &item("package", if cfg!(windows) { "Package as App…" } else { "Package as Mac App (DMG)…" }, None)?,
            &sep()?,
            &PredefinedMenuItem::close_window(app, None)?,
            #[cfg(not(target_os = "macos"))]
            &sep()?,
            #[cfg(not(target_os = "macos"))]
            &item("quit", "Quit CruzCode", Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &sep()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &item("toggleSidebar", "Toggle Sidebar", Some("CmdOrCtrl+B"))?,
            &item("togglePanel", "Toggle Artifacts Panel", Some("CmdOrCtrl+\\"))?,
            &sep()?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    let chat = Submenu::with_items(
        app,
        "Chat",
        true,
        &[
            &item("regenerate", "Regenerate Reply", Some("CmdOrCtrl+R"))?,
            &item("copyLast", "Copy Last Reply", Some("CmdOrCtrl+Shift+C"))?,
            &item("stop", "Stop", Some("CmdOrCtrl+."))?,
        ],
    )?;
    let window = Submenu::with_items(app, "Window", true, &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::maximize(app, None)?])?;
    let help = Submenu::with_items(
        app,
        "Help",
        true,
        &[&item("tour", "Take the Tour", None)?, &item("help", "CruzCode Help", None)?, &sep()?, &item("shortcuts", "Keyboard Shortcuts", Some("CmdOrCtrl+/"))?, &sep()?, &feedback("report", "Report a Problem…")?, &feedback("suggest", "Suggest a Feature…")?, &feedback("message", "Message the Developer…")?, &item("diagnostics", "Export Diagnostics…", None)?, #[cfg(not(target_os = "macos"))] &item("updates", "Check for Updates…", None)?],
    )?;
    Menu::with_items(app, &[&app_menu, &file, &edit, &view, &chat, &window, &help])
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .manage(Previews::default())
        .manage(Quitting::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .menu(build_menu)
        .on_menu_event(|app, e| command(app, e.id().as_ref()))
        .setup(|app| {
            if let Err(e) = start_engine(app.handle()) {
                app.dialog().message(e).title("CruzCode couldn't start").blocking_show();
                std::process::exit(1);
            }
            Ok(())
        })
        .build(tauri::generate_context!());
    let app = match app {
        Ok(a) => a,
        Err(e) => {
            eprintln!("CruzCode couldn't start: {e}");
            std::process::exit(1);
        }
    };

    app.run(|app, event| match event {
        RunEvent::Exit => {
            app.state::<Quitting>().0.store(true, Ordering::SeqCst);
            if let Some(engine) = app.try_state::<Engine>() {
                lock(&engine.stdin).take(); // closing stdin tells the engine to exit
                if let Some(mut child) = lock(&engine.child).take() {
                    for _ in 0..20 {
                        if let Ok(Some(_)) = child.try_wait() {
                            return;
                        }
                        std::thread::sleep(std::time::Duration::from_millis(50));
                    }
                    let _ = child.kill();
                }
            }
        }
        // the close button quits CruzCode, the same as Quit (⌘Q / Ctrl+Q); RunEvent::Exit then stops the engine
        RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { .. }, .. } if label == "main" => {
            app.exit(0);
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }
        _ => {}
    });
}
