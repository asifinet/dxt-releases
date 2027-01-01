// flyDive widget — floating pill HUD.
//
// Two platform behaviours beyond the default Tauri window:
//   1. Capture exclusion: the widget must never appear in screen recordings
//      or screenshots taken by other apps.
//        - Windows: SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)
//        - macOS:   NSWindow.sharingType = NSWindowSharingNone
//   2. Kill-switch global hotkey (Ctrl+Shift+Esc by default) that exits the
//      widget instantly, even when it has focus stolen by another app.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod engine_ctl;
mod provider_config;

use tauri::Manager;

/// Resize the widget window to `height` (logical px), keeping its top-left
/// corner anchored so the pill stays put and extra space grows downward.
/// The frontend calls this when the pill expands/collapses so a collapsed
/// widget does not leave a large transparent region swallowing desktop clicks.
#[tauri::command]
fn set_widget_height(window: tauri::WebviewWindow, height: f64) -> Result<(), String> {
    // Keep the current width, clamp the requested height to a sane range.
    let width = window
        .inner_size()
        .map(|s| s.width as f64)
        .unwrap_or(440.0);
    let h = height.clamp(84.0, 900.0);
    window
        .set_size(tauri::LogicalSize::new(width, h))
        .map_err(|e| e.to_string())
}

/// Windows: toggle whole-window click-through. When `ignore` is true the
/// window is marked WS_EX_TRANSPARENT so every mouse event passes through to
/// whatever is beneath it (the transparent 440x560 rectangle stops blocking
/// the desktop). The frontend calls this with `false` while the pointer is
/// over the visible orb/controls so those stay draggable/clickable.
#[cfg(target_os = "windows")]
fn set_window_ignore_cursor(window: &tauri::WebviewWindow, ignore: bool) {
    #[link(name = "user32")]
    extern "system" {
        fn GetWindowLongPtrW(hwnd: *mut std::ffi::c_void, index: i32) -> isize;
        fn SetWindowLongPtrW(hwnd: *mut std::ffi::c_void, index: i32, value: isize) -> isize;
    }

    // GWL_EXSTYLE = -20
    const GWL_EXSTYLE: i32 = -20;
    // WS_EX_TRANSPARENT = 0x20, WS_EX_LAYERED = 0x80000
    const WS_EX_TRANSPARENT: isize = 0x20;
    const WS_EX_LAYERED: isize = 0x0008_0000;

    unsafe {
        if let Ok(hwnd) = window.hwnd() {
            let ptr = hwnd.0 as *mut std::ffi::c_void;
            if ptr.is_null() {
                return;
            }
            let style = GetWindowLongPtrW(ptr, GWL_EXSTYLE);
            let mut next = style;
            // Layered is required for WS_EX_TRANSPARENT to take effect on a
            // hit-test basis; the transparent window is already layered.
            next |= WS_EX_LAYERED;
            if ignore {
                next |= WS_EX_TRANSPARENT;
            } else {
                next &= !WS_EX_TRANSPARENT;
            }
            if next != style {
                SetWindowLongPtrW(ptr, GWL_EXSTYLE, next);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn set_window_ignore_cursor(_window: &tauri::WebviewWindow, _ignore: bool) {}

/// Frontend command: enable/disable click-through for the whole window.
#[tauri::command]
fn set_ignore_cursor_events(window: tauri::WebviewWindow, ignore: bool) -> Result<(), String> {
    set_window_ignore_cursor(&window, ignore);
    Ok(())
}

/// Shared hit-area state: the visible content rectangle in WINDOW-relative
/// coordinates (x, y, w, h). The frontend updates this whenever the orb moves
/// (drag) or expands/collapses; the poller converts it to screen space using
/// the live window rect and decides click-through.
///
/// `force_interactive` is set while a modal overlay (settings dialog) is open:
/// the poller then keeps the window interactive regardless of cursor position,
/// so every dialog click lands on the dialog instead of falling through.
struct HitArea {
    active: bool,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    force_interactive: bool,
}

static HIT_AREA: std::sync::OnceLock<std::sync::Mutex<HitArea>> = std::sync::OnceLock::new();

fn hit_area() -> &'static std::sync::Mutex<HitArea> {
    HIT_AREA.get_or_init(|| {
        std::sync::Mutex::new(HitArea {
            active: false,
            x: 0,
            y: 0,
            w: 0,
            h: 0,
            force_interactive: false,
        })
    })
}

/// Frontend command: report the visible content rectangle (window-relative).
/// Called on mount, on drag-move, and on expand/collapse. The poller uses this
/// to decide whether the pointer is over the orb (interactive) or over the
/// transparent padding (click-through).
///
/// `force`: when true, the poller keeps the window interactive regardless of
/// cursor position (used while the settings dialog is open).
#[tauri::command]
fn set_hit_area(x: i32, y: i32, w: i32, h: i32, force: Option<bool>) -> Result<(), String> {
    let mut area = hit_area().lock().unwrap();
    area.active = w > 0 && h > 0;
    area.x = x;
    area.y = y;
    area.w = w;
    area.h = h;
    area.force_interactive = force.unwrap_or(false);
    Ok(())
}

/// Windows: poll the global cursor position and toggle click-through so the
/// widget is interactive ONLY while the pointer is over its visible content,
/// and fully click-through everywhere else.
///
/// Why a poller and not DOM hover events: once the window is marked
/// WS_EX_TRANSPARENT the webview receives no pointer events at all, so the
/// frontend can never detect "mouse entered the orb" to flip itself back to
/// interactive. A native cursor poll sidesteps that chicken-and-egg trap.
///
/// The hit area is the *visible* content box reported by the frontend (orb +
/// controls, tracked through drag/expand), not the whole 440x560 transparent
/// rectangle, so transparent padding never blocks clicks.
#[cfg(target_os = "windows")]
fn spawn_cursor_poller(window: tauri::WebviewWindow) {
    use std::time::{Duration, Instant};

    const POLL_MS: u64 = 24;
    const DEBOUNCE_MS: u64 = 60;

    std::thread::spawn(move || {
        #[link(name = "user32")]
        extern "system" {
            fn GetCursorPos(pt: *mut POINT) -> i32;
            fn GetWindowRect(hwnd: *mut std::ffi::c_void, rect: *mut RECT) -> i32;
            fn GetDpiForWindow(hwnd: *mut std::ffi::c_void) -> u32;
        }
        #[link(name = "shcore")]
        extern "system" {
            fn SetProcessDpiAwareness(awareness: i32) -> i32;
        }

        #[repr(C)]
        struct POINT { x: i32, y: i32 }
        #[repr(C)]
        struct RECT { left: i32, top: i32, right: i32, bottom: i32 }

        // Ensure the process is per-monitor DPI aware so GetWindowRect returns
        // physical pixels matching GetCursorPos. Without this, Windows virtualises
        // the coordinates and the hit-test is wrong on any scaled display.
        unsafe { SetProcessDpiAwareness(2); /* PROCESS_PER_MONITOR_DPI_AWARE = 2 */ };

        let mut interactive = false;
        let mut last_toggle = Instant::now();

        loop {
            std::thread::sleep(Duration::from_millis(POLL_MS));

            let hwnd = match window.hwnd() {
                Ok(h) => h.0 as *mut std::ffi::c_void,
                Err(_) => continue,
            };
            if hwnd.is_null() {
                continue;
            }

            let mut cur = POINT { x: 0, y: 0 };
            let mut wr = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            unsafe {
                if GetCursorPos(&mut cur) == 0 {
                    continue;
                }
                if GetWindowRect(hwnd, &mut wr) == 0 {
                    continue;
                }
            }

            // Read the frontend-reported content rect (CSS/logical pixels).
            let (active, cx, cy, cw, ch, force) = {
                let a = hit_area().lock().unwrap();
                (a.active, a.x, a.y, a.w, a.h, a.force_interactive)
            };

            // Modal overlay (settings dialog) is open → always interactive,
            // regardless of cursor position. Without this the poller could
            // flip the window click-through while the user is clicking a
            // dialog button, making it impossible to interact with or close.
            if force {
                if !interactive {
                    interactive = true;
                    last_toggle = Instant::now();
                    set_window_ignore_cursor(&window, false);
                }
                continue;
            }

            if !active {
                // No content rect yet → stay click-through so the window never
                // blocks the desktop before the frontend has mounted.
                if interactive {
                    interactive = false;
                    last_toggle = Instant::now();
                    set_window_ignore_cursor(&window, true);
                }
                continue;
            }

            // Convert CSS/logical pixels to physical pixels using the window's
            // actual DPI. GetDpiForWindow returns the DPI the window is rendered
            // at; 96 = 100 % scale. This makes the hit-test correct on any
            // display scaling (125 %, 150 %, 200 %, …).
            let dpi = unsafe { GetDpiForWindow(hwnd) };
            let scale = if dpi > 0 { dpi as f64 / 96.0 } else { 1.0 };
            let cx_phys = (cx as f64 * scale) as i32;
            let cy_phys = (cy as f64 * scale) as i32;
            let cw_phys = (cw as f64 * scale) as i32;
            let ch_phys = (ch as f64 * scale) as i32;

            // Convert window-relative physical content rect to screen space.
            let sl = wr.left + cx_phys;
            let st = wr.top + cy_phys;
            let inside = cur.x >= sl && cur.x <= sl + cw_phys
                        && cur.y >= st && cur.y <= st + ch_phys;

            if inside != interactive {
                if last_toggle.elapsed() >= Duration::from_millis(DEBOUNCE_MS) {
                    interactive = inside;
                    last_toggle = Instant::now();
                    set_window_ignore_cursor(&window, !inside);
                }
            }
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn spawn_cursor_poller(_window: tauri::WebviewWindow) {}

/// Windows: exclude this window from capture (recordings + screenshots).
#[cfg(target_os = "windows")]
fn exclude_from_capture(window: &tauri::WebviewWindow) {
    #[link(name = "user32")]
    extern "system" {
        fn SetWindowDisplayAffinity(hwnd: *mut std::ffi::c_void, affinity: u32) -> i32;
    }

    const WDA_EXCLUDEFROMCAPTURE: u32 = 0x0000_0011;

    unsafe {
        if let Ok(hwnd) = window.hwnd() {
            let ptr = hwnd.0 as *mut std::ffi::c_void;
            if !ptr.is_null() {
                SetWindowDisplayAffinity(ptr, WDA_EXCLUDEFROMCAPTURE);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn exclude_from_capture(_window: &tauri::WebviewWindow) {}

/// macOS: NSWindow.sharingType = NSWindowSharingNone (0).
#[cfg(target_os = "macos")]
fn exclude_from_capture_macos(window: &tauri::WebviewWindow) {
    // NSWindowSharingNone = 0
    const NS_WINDOW_SHARING_NONE: i64 = 0;

    unsafe {
        #[allow(improper_ctypes)]
        extern "C" {
            fn objc_msgSend(receiver: *mut std::ffi::c_void, sel: *const u8, ...) -> i64;
        }

        let ns_window = match window.ns_window() {
            Ok(p) => p as *mut std::ffi::c_void,
            Err(_) => return,
        };
        if ns_window.is_null() {
            return;
        }
        let sel = b"setSharingType:\0";
        // setSharingType: takes an NSInteger (i64 on 64-bit).
        objc_msgSend(ns_window, sel.as_ptr(), NS_WINDOW_SHARING_NONE);
    }
}

#[cfg(target_os = "macos")]
fn apply_capture_exclusion(window: &tauri::WebviewWindow) {
    exclude_from_capture_macos(window);
}

#[cfg(not(target_os = "macos"))]
fn apply_capture_exclusion(window: &tauri::WebviewWindow) {
    exclude_from_capture(window);
}

/// Frontend command: toggle capture exclusion at runtime (settings modal).
///
/// `exclude = true`  → the widget disappears from screen recordings and
///                     screenshots (Windows: WDA_EXCLUDEFROMCAPTURE,
///                     macOS: NSWindowSharingNone).
/// `exclude = false` → the widget becomes visible in captures again
///                     (Windows: WDA_NONE, macOS: NSWindowSharingReadOnly).
///
/// Returns `true` when the OS call succeeded so the UI can report the real
/// result instead of guessing.
#[tauri::command]
fn set_capture_exclusion(window: tauri::WebviewWindow, exclude: bool) -> Result<bool, String> {
    set_capture_exclusion_impl(&window, exclude)
}

#[cfg(target_os = "windows")]
fn set_capture_exclusion_impl(window: &tauri::WebviewWindow, exclude: bool) -> Result<bool, String> {
    #[link(name = "user32")]
    extern "system" {
        fn SetWindowDisplayAffinity(hwnd: *mut std::ffi::c_void, affinity: u32) -> i32;
    }

    // WDA_NONE = 0x00 (default — fully visible in captures),
    // WDA_EXCLUDEFROMCAPTURE = 0x11 (hidden from captures, still on screen).
    const WDA_NONE: u32 = 0x0000_0000;
    const WDA_EXCLUDEFROMCAPTURE: u32 = 0x0000_0011;

    let affinity = if exclude { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE };
    unsafe {
        if let Ok(hwnd) = window.hwnd() {
            let ptr = hwnd.0 as *mut std::ffi::c_void;
            if ptr.is_null() {
                return Err("window handle is null".to_string());
            }
            // Non-zero return = success; 0 = the call failed (e.g. an old
            // Windows build that doesn't support WDA_EXCLUDEFROMCAPTURE).
            return Ok(SetWindowDisplayAffinity(ptr, affinity) != 0);
        }
    }
    Err("window handle unavailable".to_string())
}

#[cfg(target_os = "macos")]
fn set_capture_exclusion_impl(window: &tauri::WebviewWindow, exclude: bool) -> Result<bool, String> {
    // NSWindowSharingNone = 0 (hidden from captures),
    // NSWindowSharingReadOnly = 1 (default — visible in captures).
    const NS_WINDOW_SHARING_NONE: i64 = 0;
    const NS_WINDOW_SHARING_READ_ONLY: i64 = 1;

    unsafe {
        #[allow(improper_ctypes)]
        extern "C" {
            fn objc_msgSend(receiver: *mut std::ffi::c_void, sel: *const u8, ...) -> i64;
        }

        let ns_window = match window.ns_window() {
            Ok(p) => p as *mut std::ffi::c_void,
            Err(_) => return Err("NSWindow handle unavailable".to_string()),
        };
        if ns_window.is_null() {
            return Err("NSWindow handle is null".to_string());
        }
        let sharing = if exclude { NS_WINDOW_SHARING_NONE } else { NS_WINDOW_SHARING_READ_ONLY };
        let sel = b"setSharingType:\0";
        objc_msgSend(ns_window, sel.as_ptr(), sharing);
    }
    Ok(true)
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn set_capture_exclusion_impl(_window: &tauri::WebviewWindow, _exclude: bool) -> Result<bool, String> {
    Err("capture exclusion is only supported on Windows and macOS".to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(std::sync::Mutex::new(engine_ctl::EngineState::default()))
        .invoke_handler(tauri::generate_handler![
            set_widget_height,
            set_ignore_cursor_events,
            set_hit_area,
            set_capture_exclusion,
            engine_ctl::engine_status,
            engine_ctl::engine_start,
            engine_ctl::engine_stop,
            provider_config::load_provider_config,
            provider_config::save_provider_config,
            provider_config::set_provider_api_key,
            provider_config::get_provider_api_key,
            provider_config::delete_provider_api_key,
            provider_config::list_provider_api_keys,
            provider_config::fetch_provider_models,
            provider_config::fetch_provider_voices,
            provider_config::xtts_clone_voice,
            provider_config::xtts_rename_voice,
            provider_config::xtts_delete_voice,
            provider_config::xtts_list_cloned_voices,
            provider_config::xtts_test_connection,
            audio::transcribe_audio,
            audio::synthesize_speech,
            audio::check_stt_health,
            audio::check_tts_health
        ])
        .setup(|app| {
            use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

            let window = app
                .get_webview_window("main")
                .ok_or("main window missing")?;

            // 1. Never appear in screen recordings / screenshots.
            apply_capture_exclusion(&window);

            // NOTE: A previous "fullscreen on launch" resize was removed here.
            // Sizing this transparent, always-on-top, WS_EX_LAYERED window to
            // cover the whole monitor broke DWM composition for hardware-
            // accelerated content behind it (YouTube video, fullscreen games /
            // apps): the desktop froze black and only a click "woke" it. The
            // widget content is small (orb + 300x460 panel) and the hit-area
            // poller already keeps everything outside the orb click-through, so
            // the window stays at its configured 440x560 and the regression is
            // gone. Do not re-add a full-screen resize without addressing the
            // layered-window composition issue first.

            // 1b. Start click-through: the transparent rectangle must not
            // block the desktop. A native cursor poller flips this off only
            // while the pointer is over the visible content (see set_hit_area
            // + spawn_cursor_poller), so the orb stays draggable/clickable.
            set_window_ignore_cursor(&window, true);
            spawn_cursor_poller(window.clone());

            // 2. Kill-switch hotkey. NOTE: Ctrl+Shift+Esc is RESERVED by
            // Windows (Task Manager) and can never be registered globally, so
            // the default is Ctrl+Shift+Q. Override with FLYDIVE_KILL_KEY
            // (key name only, e.g. "F12"; modifiers stay Ctrl+Shift).
            // A failed registration must not kill the widget: log and continue.
            let key_code = match std::env::var("FLYDIVE_KILL_KEY").ok().as_deref() {
                Some("F1") => Code::F1,
                Some("F2") => Code::F2,
                Some("F3") => Code::F3,
                Some("F4") => Code::F4,
                Some("F5") => Code::F5,
                Some("F6") => Code::F6,
                Some("F7") => Code::F7,
                Some("F8") => Code::F8,
                Some("F9") => Code::F9,
                Some("F10") => Code::F10,
                Some("F11") => Code::F11,
                Some("F12") => Code::F12,
                Some("Space") => Code::Space,
                Some("Escape") | Some("Esc") => Code::Escape,
                _ => Code::KeyQ, // default: Ctrl+Shift+Q
            };
            let kill = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), key_code);
            let win = window.clone();
            if let Err(err) = app.global_shortcut().on_shortcut(kill, move |_app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    let _ = win.close();
                    std::process::exit(0);
                }
            }) {
                eprintln!("[flydive-widget] kill-switch hotkey registration failed ({err}); widget stays alive");
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running flyDive widget");
}