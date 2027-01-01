// flyDive widget — engine start/stop control.
//
// The settings dialog can start/stop the flyDive bun engine
// (apps/bun-engine/main.ts, WebSocket on 127.0.0.1:3001) directly:
//   - engine_status: is the engine port listening? (works even when the
//     engine was started by the DXT plugin host, not by the widget)
//   - engine_start:  spawn `bun run main.ts` detached, logging to
//     %APPDATA%\com.flydive.widget\engine.log
//   - engine_stop:   kill the engine we spawned, else kill whatever is
//     listening on the engine port (found via netstat), so the button
//     always works regardless of who started the engine.

use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

pub const ENGINE_PORT: u16 = 3001;

#[derive(Default)]
pub struct EngineState {
    /// The engine process we spawned ourselves (None if started elsewhere).
    child: Option<Child>,
    /// Last error text from start/stop, surfaced in the settings UI.
    last_error: Option<String>,
}

/// Is something accepting TCP connections on the engine port?
fn engine_port_listening() -> bool {
    let addr = format!("127.0.0.1:{ENGINE_PORT}");
    match addr.to_socket_addrs() {
        Ok(mut addrs) => addrs
            .next()
            .map(|sa| TcpStream::connect_timeout(&sa, Duration::from_millis(400)).is_ok())
            .unwrap_or(false),
        Err(_) => false,
    }
}

/// Locate the bun engine entry point (main.ts).
/// 1. FLYDIVE_ENGINE_MAIN env override.
/// 2. Relative to this exe: <exe>\..\..\..\..\apps\bun-engine\main.ts
///    (release -> target -> src-tauri -> tauri-widget -> apps -> flyDive).
/// 3. Fallback: the dev checkout path.
fn engine_main_path() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("FLYDIVE_ENGINE_MAIN") {
        let pb = PathBuf::from(p);
        if pb.is_file() {
            return Some(pb);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir
                .join("..")
                .join("..")
                .join("..")
                .join("..")
                .join("apps")
                .join("bun-engine")
                .join("main.ts");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    let fallback = PathBuf::from(r"D:\DXT-Projects\dxtcli\plugins\flyDive\apps\bun-engine\main.ts");
    if fallback.is_file() {
        return Some(fallback);
    }
    None
}

/// Locate bun.exe: PATH first, then the common user install location.
fn bun_path() -> Option<PathBuf> {
    if let Ok(out) = Command::new("where").arg("bun").output() {
        if out.status.success() {
            let first = String::from_utf8_lossy(&out.stdout)
                .lines()
                .next()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if let Some(p) = first {
                let pb = PathBuf::from(p);
                if pb.is_file() {
                    return Some(pb);
                }
            }
        }
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let candidate = PathBuf::from(profile).join(r".bun\bin\bun.exe");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// PID listening on the engine port, via `netstat -ano` (Windows).
#[cfg(target_os = "windows")]
fn port_listener_pid() -> Option<u32> {
    let out = Command::new("netstat")
        .args(["-ano", "-p", "TCP"])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let needle = format!(":{ENGINE_PORT}");
    for line in text.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        // TCP  127.0.0.1:3001  0.0.0.0:0  LISTENING  1234
        if cols.len() >= 5 && cols[1].ends_with(&needle) && cols[3].eq_ignore_ascii_case("LISTENING")
        {
            if let Ok(pid) = cols[4].parse::<u32>() {
                return Some(pid);
            }
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn port_listener_pid() -> Option<u32> {
    None
}

fn log_path() -> Option<PathBuf> {
    std::env::var("APPDATA")
        .ok()
        .map(|a| PathBuf::from(a).join("com.flydive.widget").join("engine.log"))
}

/// Tauri command: current engine state for the settings UI.
#[tauri::command]
pub fn engine_status(state: tauri::State<'_, Mutex<EngineState>>) -> serde_json::Value {
    let st = state.lock().unwrap();
    let running = engine_port_listening();
    serde_json::json!({
        "running": running,
        "managed": st.child.is_some(),
        "lastError": st.last_error,
    })
}

/// Tauri command: start the engine (detached bun process).
#[tauri::command]
pub fn engine_start(state: tauri::State<'_, Mutex<EngineState>>) -> Result<(), String> {
    let mut st = state.lock().unwrap();
    st.last_error = None;

    if engine_port_listening() {
        return Err("engine is already running".into());
    }
    let main_ts = engine_main_path().ok_or_else(|| {
        "engine entry not found (apps/bun-engine/main.ts). Set FLYDIVE_ENGINE_MAIN.".to_string()
    })?;
    let bun = bun_path().ok_or_else(|| "bun.exe not found on PATH or ~/.bun/bin".to_string())?;

    // Reap a previously spawned child that already exited.
    if let Some(mut child) = st.child.take() {
        let _ = child.try_wait();
    }

    let log = log_path();
    let log_file = log.as_ref().and_then(|p| {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(p)
            .ok()
    });

    let mut cmd = Command::new(&bun);
    cmd.arg("run")
        .arg(&main_ts)
        .current_dir(main_ts.parent().unwrap_or(std::path::Path::new(".")))
        .stdin(Stdio::null());
    match log_file {
        Some(f) => {
            // Duplicate the log file handle for stdout and stderr.
            let out = match f.try_clone() {
                Ok(c) => Stdio::from(c),
                Err(_) => Stdio::null(),
            };
            cmd.stdout(out).stderr(Stdio::from(f));
        }
        None => {
            cmd.stdout(Stdio::null()).stderr(Stdio::null());
        }
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    match cmd.spawn() {
        Ok(child) => {
            st.child = Some(child);
            Ok(())
        }
        Err(e) => {
            let msg = format!("failed to start engine: {e}");
            st.last_error = Some(msg.clone());
            Err(msg)
        }
    }
}

/// Tauri command: stop the engine.
#[tauri::command]
pub fn engine_stop(state: tauri::State<'_, Mutex<EngineState>>) -> Result<(), String> {
    let mut st = state.lock().unwrap();
    st.last_error = None;

    // 1. Engine we spawned: kill the tracked child.
    if let Some(mut child) = st.child.take() {
        match child.try_wait() {
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Ok(());
            }
            Ok(_) => {} // already exited; fall through to port check
            Err(_) => {
                let _ = child.kill();
            }
        }
    }

    // 2. Engine started elsewhere: kill the PID listening on the port.
    if engine_port_listening() {
        #[cfg(target_os = "windows")]
        {
            if let Some(pid) = port_listener_pid() {
                let out = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/F"])
                    .output();
                match out {
                    Ok(o) if o.status.success() => return Ok(()),
                    Ok(o) => {
                        let msg = format!(
                            "taskkill failed for PID {pid}: {}",
                            String::from_utf8_lossy(&o.stderr).trim()
                        );
                        st.last_error = Some(msg.clone());
                        return Err(msg);
                    }
                    Err(e) => {
                        let msg = format!("taskkill not runnable: {e}");
                        st.last_error = Some(msg.clone());
                        return Err(msg);
                    }
                }
            }
            let msg = "engine port is listening but no listener PID found".to_string();
            st.last_error = Some(msg.clone());
            return Err(msg);
        }
        #[cfg(not(target_os = "windows"))]
        {
            let msg = "engine stop is only implemented on Windows".to_string();
            st.last_error = Some(msg.clone());
            return Err(msg);
        }
    }

    Ok(())
}