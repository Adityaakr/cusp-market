//! CUSP Node tray app. A thin shell around the `cusp-node` sidecar (the same single-file binary `install.sh`
//! installs): every action is a `cusp-node` subcommand, so the app and the terminal always agree.
//!
//! - Start/Stop: when the login service is installed (`cusp-node service install`, or quickstart), the app starts
//!   and stops that service, so the node keeps running with the app closed. Otherwise the app runs
//!   `cusp-node start` as its own child and stops it on quit.
//! - Status: `cusp-node status --json` every 10 s, shown in the tray menu, tooltip and window.
//! - Model picker: `cusp-node engines --json`, then `cusp-node init` for the chosen model and a restart.
//! - Key backup: a folder picker, then `cusp-node backup --out <folder>`.
//! - Start at login: the autostart plugin (a launch agent on macOS), launching hidden in the tray.

use std::{fs::OpenOptions, io::Write, path::PathBuf, sync::Mutex, time::Duration};

use serde_json::{json, Value};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, RunEvent, WindowEvent, Wry,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};

#[derive(Default)]
struct NodeState {
    /// `cusp-node start` run by the app itself (only when no login service is installed).
    child: Mutex<Option<CommandChild>>,
    status_item: Mutex<Option<MenuItem<Wry>>>,
}

struct CliOut {
    code: i32,
    stdout: String,
    stderr: String,
}

async fn cli(app: &AppHandle, args: &[&str]) -> Result<CliOut, String> {
    let out = app
        .shell()
        .sidecar("cusp-node")
        .map_err(|e| e.to_string())?
        .args(args)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    Ok(CliOut {
        code: out.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    })
}

/// The first JSON value in a command's stdout (a CLI may print a line before it).
fn first_json(s: &str) -> Value {
    s.find(|c| c == '{' || c == '[')
        .and_then(|i| serde_json::Deserializer::from_str(&s[i..]).into_iter::<Value>().next())
        .and_then(Result::ok)
        .unwrap_or(Value::Null)
}

fn ok_or_err(o: CliOut) -> Result<String, String> {
    if o.code == 0 {
        Ok(o.stdout.trim().to_string())
    } else {
        Err(format!("{}{}", o.stderr.trim(), o.stdout.trim()))
    }
}

async fn service_installed(app: &AppHandle) -> bool {
    match cli(app, &["service", "status"]).await {
        Ok(o) => first_json(&o.stdout).get("installed").and_then(Value::as_bool).unwrap_or(false),
        Err(_) => false,
    }
}

fn log_path(app: &AppHandle) -> Option<PathBuf> {
    let home = std::env::var_os("CUSP_NODE_HOME")
        .map(PathBuf::from)
        .or_else(|| app.path().home_dir().ok().map(|h| h.join(".cusp").join("node")))?;
    let dir = home.join("logs");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("desktop-node.log"))
}

async fn status_inner(app: &AppHandle) -> Value {
    let node = match cli(app, &["status", "--json"]).await {
        Ok(o) => first_json(&o.stdout),
        Err(e) => json!({ "error": e }),
    };
    let service = match cli(app, &["service", "status"]).await {
        Ok(o) => first_json(&o.stdout),
        Err(_) => Value::Null,
    };
    let app_running = app.state::<NodeState>().child.lock().map(|c| c.is_some()).unwrap_or(false);
    json!({ "node": node, "service": service, "appRunning": app_running })
}

fn pick<'a>(v: &'a Value, paths: &[&str]) -> Option<&'a Value> {
    paths.iter().find_map(|p| v.pointer(p)).filter(|x| !x.is_null())
}

/// Start the node at launch only when it is set up and nothing runs it yet (this app, the login service or a terminal).
fn should_autostart(v: &Value) -> bool {
    let n = &v["node"];
    let configured = !n["config"].is_null();
    let phase = n["state"]["link"]["phase"].as_str().unwrap_or("stopped");
    let running = v["appRunning"].as_bool().unwrap_or(false) || v["service"]["running"].as_bool().unwrap_or(false) || phase != "stopped";
    configured && !running
}

/// One line for the tray: connection phase and today's earnings, from `cusp-node status --json`
/// (`{ config, state }`, node/src/cli.ts and node/src/state.ts).
fn tray_label(v: &Value) -> String {
    let n = &v["node"];
    if n["config"].is_null() && !n.is_null() && n.get("error").is_none() {
        return "Node: not set up (run cusp-node quickstart)".into();
    }
    let conn = pick(n, &["/state/link/phase"]).and_then(Value::as_str).unwrap_or("not running").to_string();
    let status = pick(n, &["/state/link/status"]).and_then(Value::as_str).map(|s| format!(" ({s})")).unwrap_or_default();
    let earned = pick(n, &["/state/today/earnedMicro"])
        .and_then(|x| x.as_str().map(str::to_string).or_else(|| x.as_u64().map(|u| u.to_string())))
        .and_then(|s| s.parse::<u64>().ok())
        .map(|m| format!(" · ${:.4} today", m as f64 / 1e6))
        .unwrap_or_default();
    format!("Node: {conn}{status}{earned}")
}

#[tauri::command]
async fn status(app: AppHandle) -> Result<Value, String> {
    Ok(status_inner(&app).await)
}

#[tauri::command]
async fn start(app: AppHandle) -> Result<String, String> {
    if service_installed(&app).await {
        return ok_or_err(cli(&app, &["service", "start"]).await?);
    }
    let state = app.state::<NodeState>();
    if state.child.lock().map_err(|e| e.to_string())?.is_some() {
        return Ok("already running".into());
    }
    let (mut rx, child) = app
        .shell()
        .sidecar("cusp-node")
        .map_err(|e| e.to_string())?
        .args(["start"])
        .spawn()
        .map_err(|e| e.to_string())?;
    *state.child.lock().map_err(|e| e.to_string())? = Some(child);
    let handle = app.clone();
    let log = log_path(&app);
    tauri::async_runtime::spawn(async move {
        let mut file = log.and_then(|p| OpenOptions::new().create(true).append(true).open(p).ok());
        while let Some(ev) = rx.recv().await {
            match ev {
                CommandEvent::Stdout(line) | CommandEvent::Stderr(line) => {
                    if let Some(f) = file.as_mut() {
                        let _ = f.write_all(&line);
                        if !line.ends_with(b"\n") {
                            let _ = f.write_all(b"\n");
                        }
                    }
                }
                CommandEvent::Terminated(_) => {
                    if let Ok(mut c) = handle.state::<NodeState>().child.lock() {
                        *c = None;
                    }
                    break;
                }
                _ => {}
            }
        }
    });
    Ok("started".into())
}

#[tauri::command]
async fn stop(app: AppHandle) -> Result<String, String> {
    let child = app.state::<NodeState>().child.lock().map_err(|e| e.to_string())?.take();
    if let Some(c) = child {
        c.kill().map_err(|e| e.to_string())?;
        return Ok("stopped".into());
    }
    if service_installed(&app).await {
        return ok_or_err(cli(&app, &["service", "stop"]).await?);
    }
    Ok("not running".into())
}

#[tauri::command]
async fn engines(app: AppHandle) -> Result<Value, String> {
    let o = cli(&app, &["engines", "--json"]).await?;
    if o.code != 0 {
        return Err(o.stderr);
    }
    Ok(first_json(&o.stdout))
}

/// `cusp-node init --engine` names: the setup commands report a generic OpenAI-compatible server as "openai".
fn init_engine_kind(kind: &str) -> &str {
    match kind {
        "openai" | "" => "openai-compatible",
        k => k,
    }
}

/// `cusp-node init` arguments for serving `engine_model` from the engine at `engine_url`, mapped to the CUSP model
/// `model` when given (otherwise init matches the engine's models to the catalogue itself).
/// The current gateway (`api`) is passed on: without `--api`, init would reset it to the built-in default.
fn init_args(engine_url: &str, engine_kind: &str, engine_model: &str, model: Option<&str>, api: Option<&str>) -> Vec<String> {
    let mut args: Vec<String> = ["init", "--engine-url", engine_url, "--engine", init_engine_kind(engine_kind), "--force"].iter().map(|s| s.to_string()).collect();
    if let Some(a) = api.filter(|a| !a.is_empty()) {
        args.push("--api".into());
        args.push(a.into());
    }
    if let Some(m) = model.filter(|m| !m.is_empty()) {
        args.push("--map".into());
        args.push(format!("{engine_model}={m}"));
    }
    args
}

/// Re-run `cusp-node init` for the chosen engine model (keys are kept), then restart the node if it was running.
#[tauri::command]
async fn set_model(app: AppHandle, engine_url: String, engine_kind: String, engine_model: String, model: Option<String>) -> Result<String, String> {
    let s = status_inner(&app).await;
    let api = s["node"]["config"]["api"].as_str().map(str::to_string);
    let was_running = s["appRunning"].as_bool().unwrap_or(false) || s["service"]["running"].as_bool().unwrap_or(false);
    if was_running {
        stop(app.clone()).await?;
    }
    let args = init_args(&engine_url, &engine_kind, &engine_model, model.as_deref(), api.as_deref());
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = ok_or_err(cli(&app, &refs).await?)?;
    if was_running {
        start(app.clone()).await?;
    }
    Ok(out)
}

#[tauri::command]
async fn backup(app: AppHandle) -> Result<String, String> {
    let Some(folder) = app.dialog().file().set_title("Choose a folder for the CUSP node key backup").blocking_pick_folder() else {
        return Err("cancelled".into());
    };
    let path = folder.into_path().map_err(|e| e.to_string())?;
    let dir = path.join("cusp-node-backup");
    ok_or_err(cli(&app, &["backup", "--out", &dir.to_string_lossy()]).await?)
}

#[tauri::command]
fn autostart_get(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn autostart_set(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let a = app.autolaunch();
    if enabled { a.enable() } else { a.disable() }.map_err(|e| e.to_string())?;
    a.is_enabled().map_err(|e| e.to_string())
}

fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn kill_child(app: &AppHandle) {
    if let Ok(mut c) = app.state::<NodeState>().child.lock() {
        if let Some(child) = c.take() {
            let _ = child.kill();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let hidden = std::env::args().any(|a| a == "--hidden");
    // Launched at login (`--hidden`, by the autostart entry) or with `--start`: start the node unless it already runs.
    let start_node = hidden || std::env::args().any(|a| a == "--start");
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_window(app)))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .manage(NodeState::default())
        .invoke_handler(tauri::generate_handler![status, start, stop, engines, set_model, backup, autostart_get, autostart_set])
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let status_item = MenuItem::with_id(app, "status", "Node: checking…", false, None::<&str>)?;
            let open = MenuItem::with_id(app, "open", "Open CUSP Node…", true, None::<&str>)?;
            let start_item = MenuItem::with_id(app, "start", "Start node", true, None::<&str>)?;
            let stop_item = MenuItem::with_id(app, "stop", "Stop node", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit CUSP Node", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&status_item, &PredefinedMenuItem::separator(app)?, &open, &start_item, &stop_item, &PredefinedMenuItem::separator(app)?, &quit],
            )?;
            *app.state::<NodeState>().status_item.lock().unwrap() = Some(status_item);

            TrayIconBuilder::with_id("main")
                .icon_templated(Image::from_bytes(include_bytes!("../icons/tray.png"))?)
                .tooltip("CUSP Node")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| {
                    let app = app.clone();
                    match ev.id().as_ref() {
                        "open" => show_window(&app),
                        "start" => {
                            tauri::async_runtime::spawn(async move {
                                let _ = start(app).await;
                            });
                        }
                        "stop" => {
                            tauri::async_runtime::spawn(async move {
                                let _ = stop(app).await;
                            });
                        }
                        "quit" => app.exit(0),
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                        show_window(tray.app_handle());
                    }
                })
                .build(app)?;

            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                let v = tauri::async_runtime::block_on(status_inner(&handle));
                let label = tray_label(&v);
                if let Ok(item) = handle.state::<NodeState>().status_item.lock() {
                    if let Some(item) = item.as_ref() {
                        let _ = item.set_text(&label);
                    }
                }
                if let Some(tray) = handle.tray_by_id("main") {
                    let _ = tray.set_tooltip(Some(&label));
                }
                std::thread::sleep(Duration::from_secs(10));
            });

            if start_node {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let v = status_inner(&handle).await;
                    if should_autostart(&v) {
                        let _ = start(handle).await;
                    }
                });
            }
            if !hidden {
                show_window(app.handle());
            }
            Ok(())
        })
        .on_window_event(|w, ev| {
            if let WindowEvent::CloseRequested { api, .. } = ev {
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to start the CUSP Node app")
        .run(|app, ev| {
            if let RunEvent::Exit = ev {
                kill_child(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_json_skips_a_banner() {
        assert_eq!(first_json("cusp-node 0.1\n{\"a\":1}\ntrailing"), json!({"a": 1}));
        assert_eq!(first_json("nothing"), Value::Null);
    }

    #[test]
    fn autostart_only_when_set_up_and_idle() {
        assert!(should_autostart(&json!({ "node": { "config": {}, "state": null } })));
        assert!(should_autostart(&json!({ "node": { "config": {}, "state": { "link": { "phase": "stopped" } } } })));
        assert!(!should_autostart(&json!({ "node": { "config": null, "state": null } })));
        assert!(!should_autostart(&json!({ "node": { "config": {}, "state": { "link": { "phase": "connected" } } } })));
        assert!(!should_autostart(&json!({ "service": { "running": true }, "node": { "config": {}, "state": null } })));
    }

    #[test]
    fn init_args_follow_the_node_cli() {
        assert_eq!(
            init_args("http://127.0.0.1:11434", "ollama", "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M", Some("qwen/qwen3-8b"), Some("http://127.0.0.1:8787")),
            vec!["init", "--engine-url", "http://127.0.0.1:11434", "--engine", "ollama", "--force", "--api", "http://127.0.0.1:8787", "--map", "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M=qwen/qwen3-8b"]
        );
        assert_eq!(init_args("http://127.0.0.1:1234", "openai", "x", None, None), vec!["init", "--engine-url", "http://127.0.0.1:1234", "--engine", "openai-compatible", "--force"]);
    }

    #[test]
    fn tray_label_reads_connection_and_earnings() {
        let v = json!({ "node": { "config": { "api": "x" }, "state": { "link": { "phase": "connected", "status": "unregistered" }, "today": { "earnedMicro": "12500" } } } });
        assert_eq!(tray_label(&v), "Node: connected (unregistered) · $0.0125 today");
        assert_eq!(tray_label(&json!({ "node": null })), "Node: not running");
        assert_eq!(tray_label(&json!({ "node": { "config": null, "state": null } })), "Node: not set up (run cusp-node quickstart)");
        assert_eq!(tray_label(&json!({ "node": { "config": {}, "state": { "link": { "phase": "backoff" } } } })), "Node: backoff");
    }
}
