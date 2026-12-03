use crate::telemetry::{LiveSpeedState, MetricProvenance};
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicI64, Ordering},
        Mutex, OnceLock,
    },
};
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

static APPLIED_MATERIAL: OnceLock<Mutex<HashMap<String, (String, Option<bool>)>>> = OnceLock::new();
static LAST_POPOVER_BLUR_MS: AtomicI64 = AtomicI64::new(0);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusSessionPayload {
    pub provider: String,
    pub session_id: String,
    pub session_path: Option<String>,
}

/// Applies true translucent iOS/macOS 26 Liquid Glass (macOS) or Win11 hardware-accelerated
/// translucent Acrylic (`DWMSBT_TRANSIENTWINDOW`) so wallpaper & behind windows visibly refract through.
/// Skips redundant clear/rebuild when the exact same `(mode, dark)` is already active on that window.
pub fn apply_window_material(window: &WebviewWindow, mode: &str, dark: Option<bool>) {
    let key = (mode.to_string(), dark);
    let cache = APPLIED_MATERIAL.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = cache.lock() {
        if guard.get(window.label()) == Some(&key) {
            return;
        }
        guard.insert(window.label().to_string(), key);
    }
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{
            apply_liquid_glass, apply_vibrancy, clear_liquid_glass, clear_vibrancy,
            LiquidGlassOptions, NSGlassEffectViewStyle, NSVisualEffectMaterial,
            NSVisualEffectState,
        };
        let _ = dark;
        let _ = clear_liquid_glass(window);
        let _ = clear_vibrancy(window);
        match mode {
            "liquid" => {
                // Use Apple's Clear Liquid Glass style for maximum crystal translucency on macOS 26+
                let opts = LiquidGlassOptions::new(NSGlassEffectViewStyle::Clear);
                if apply_liquid_glass(window, opts).is_err() {
                    let _ = apply_vibrancy(
                        window,
                        NSVisualEffectMaterial::HudWindow,
                        Some(NSVisualEffectState::Active),
                        Some(20.0),
                    );
                }
            }
            "balanced" => {
                let _ = apply_vibrancy(
                    window,
                    NSVisualEffectMaterial::Sidebar,
                    Some(NSVisualEffectState::FollowsWindowActiveState),
                    Some(14.0),
                );
            }
            _ => {}
        }
    }

    #[cfg(target_os = "windows")]
    {
        use window_vibrancy::{apply_acrylic, apply_mica, clear_acrylic, clear_mica};
        let _ = window.set_theme(match dark {
            Some(true) => Some(tauri::Theme::Dark),
            Some(false) => Some(tauri::Theme::Light),
            None => None,
        });
        let _ = clear_acrylic(window);
        let _ = clear_mica(window);
        match mode {
            "liquid" => {
                // Ultra-clear translucent frosted acrylic glass (low tint alpha so background visibly refracts!)
                let tint = if dark == Some(true) {
                    Some((12, 16, 26, 56))
                } else {
                    Some((255, 255, 255, 28))
                };
                if apply_acrylic(window, tint).is_err() {
                    let _ = apply_mica(window, dark);
                }
            }
            "balanced" => {
                let _ = apply_mica(window, dark);
            }
            _ => {}
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (window, mode, dark);
    }
}

pub fn setup_tray(app: &AppHandle) -> Result<(), String> {
    let open_popover = MenuItemBuilder::with_id("toggle_popover", "实时状态浮窗")
        .build(app)
        .map_err(|e| e.to_string())?;
    let open_main = MenuItemBuilder::with_id("open_main", "打开 PrismDeck 主工作台")
        .build(app)
        .map_err(|e| e.to_string())?;
    let open_history = MenuItemBuilder::with_id("open_history", "打开用量历史")
        .build(app)
        .map_err(|e| e.to_string())?;
    let toggle_orb = MenuItemBuilder::with_id("toggle_orb", "显示 / 隐藏圆形悬浮球")
        .build(app)
        .map_err(|e| e.to_string())?;
    let toggle_taskbar = MenuItemBuilder::with_id("toggle_taskbar", "显示 / 隐藏嵌入任务栏")
        .build(app)
        .map_err(|e| e.to_string())?;
    let quit = MenuItemBuilder::with_id("quit", "退出 PrismDeck")
        .build(app)
        .map_err(|e| e.to_string())?;

    let menu = MenuBuilder::new(app)
        .items(&[
            &open_popover,
            &open_main,
            &open_history,
            &toggle_orb,
            &toggle_taskbar,
            &quit,
        ])
        .build()
        .map_err(|e| e.to_string())?;

    let mut builder = TrayIconBuilder::with_id("prism-tray")
        .menu(&menu)
        .tooltip("PrismDeck · 液态玻璃 AI Agent 控制台")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "toggle_popover" => {
                let _ = toggle_popover_window(app);
            }
            "open_main" => {
                show_main_window(app);
            }
            "open_history" => {
                open_page_in_main(app, "history");
            }
            "toggle_orb" => {
                let _ = toggle_orb_window(app);
            }
            "toggle_taskbar" => {
                let _ = toggle_taskbar_window(app, 0);
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = toggle_popover_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn update_tray_live_status(app: &AppHandle, live: &LiveSpeedState) {
    let Some(tray) = app.tray_by_id("prism-tray") else {
        return;
    };
    let prefix = if live.speed_provenance == MetricProvenance::Estimated {
        "≈"
    } else {
        ""
    };
    let speed = live.output_tok_per_sec.filter(|_| live.active);
    let label = if let Some(tps) = speed {
        format!("PrismDeck · {} {prefix}{tps:.1} tok/s", live.provider)
    } else if live.active {
        format!("PrismDeck · {} 运行中", live.provider)
    } else {
        format!("PrismDeck · {}", live.note)
    };
    let _ = tray.set_tooltip(Some(&label));

    #[cfg(target_os = "macos")]
    {
        let title = if let Some(tps) = speed {
            format!(" {prefix}{tps:.0} tok/s")
        } else if live.active {
            " ●".to_string()
        } else {
            String::new()
        };
        let _ = tray.set_title(Some(&title));
    }
}

fn set_visible(window: &WebviewWindow, visible: bool) -> Result<(), String> {
    if visible {
        window.show()
    } else {
        window.hide()
    }
    .map_err(|e| e.to_string())?;
    let _ = window.emit_to(window.label(), "prism://window-visible", visible);
    Ok(())
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = set_visible(&win, true);
        let _ = win.set_focus();
    }
}

pub fn open_page_in_main(app: &AppHandle, page: &str) {
    show_main_window(app);
    let _ = app.emit_to("main", "prism://navigate-page", page.to_string());
}

/// Floating Circular Liquid Glass Speedometer Orb (like Agent Speed bottom-right orb!)
pub fn ensure_orb_window(app: &AppHandle, show: bool) -> Result<bool, String> {
    if let Some(orb) = app.get_webview_window("orb") {
        set_visible(&orb, show)?;
        return Ok(show);
    }
    if !show {
        return Ok(false);
    }

    let orb = WebviewWindowBuilder::new(app, "orb", WebviewUrl::App("index.html#orb".into()))
        .title("PrismDeck Orb")
        .inner_size(94.0, 94.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .build()
        .map_err(|e| e.to_string())?;

    // Place cleanly near bottom-right above taskbar
    if let Ok(Some(mon)) = orb.current_monitor() {
        let size = mon.size();
        let scale = mon.scale_factor();
        let orb_px = (94.0 * scale) as i32;
        let margin_x = (28.0 * scale) as i32;
        let margin_y = (78.0 * scale) as i32;
        let x = (size.width as i32 - orb_px - margin_x).max(20);
        let y = (size.height as i32 - orb_px - margin_y).max(20);
        let origin = mon.position();
        let _ = orb.set_position(PhysicalPosition::new(origin.x + x, origin.y + y));
    }
    #[cfg(windows)]
    apply_toolwindow_style(&orb, false);
    Ok(true)
}

pub fn toggle_orb_window(app: &AppHandle) -> Result<bool, String> {
    if let Some(orb) = app.get_webview_window("orb") {
        let visible = !orb.is_visible().map_err(|e| e.to_string())?;
        set_visible(&orb, visible)?;
        return Ok(visible);
    }
    ensure_orb_window(app, true)
}

/// Compact Agent-Speed-style Translucent Liquid Glass Live Popover Panel
pub fn toggle_popover_window(app: &AppHandle) -> Result<bool, String> {
    let now = crate::telemetry::now_ms();
    if let Some(pop) = app.get_webview_window("popover") {
        if pop.is_visible().unwrap_or(false) {
            set_visible(&pop, false)?;
            return Ok(false);
        }
        // Prevent click-bounce when clicking tray/orb while popover just auto-hid on focus loss.
        if now.saturating_sub(LAST_POPOVER_BLUR_MS.load(Ordering::SeqCst)) < 220 {
            return Ok(false);
        }
        // Keep the position chosen by dragging while this window exists.
        set_visible(&pop, true)?;
        pop.set_focus().map_err(|e| e.to_string())?;
        return Ok(true);
    }

    let pop =
        WebviewWindowBuilder::new(app, "popover", WebviewUrl::App("index.html#popover".into()))
            .title("PrismDeck Live")
            .inner_size(368.0, 660.0)
            .min_inner_size(330.0, 480.0)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .build()
            .map_err(|e| e.to_string())?;

    apply_window_material(&pop, "liquid", None);
    position_popover_above_taskbar(&pop);
    let _ = pop.set_focus();
    Ok(true)
}

pub fn hide_popover_on_blur(app: &AppHandle) {
    if let Some(pop) = app.get_webview_window("popover") {
        if pop.is_visible().unwrap_or(false) {
            LAST_POPOVER_BLUR_MS.store(crate::telemetry::now_ms(), Ordering::SeqCst);
            let _ = set_visible(&pop, false);
        }
    }
}

/// Optional Windows frameless integrated titlebar (opt-in; macOS always keeps native traffic lights).
pub fn set_frameless_titlebar(app: &AppHandle, enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        if let Some(main) = app.get_webview_window("main") {
            main.set_decorations(!enabled).map_err(|e| e.to_string())?;
        }
        Ok(enabled)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, enabled);
        Ok(false)
    }
}

fn position_popover_above_taskbar(pop: &WebviewWindow) {
    if let Ok(Some(mon)) = pop.current_monitor() {
        let size = mon.size();
        let scale = mon.scale_factor();
        let w = (368.0 * scale) as i32;
        let h = (660.0 * scale) as i32;
        let margin_x = (18.0 * scale) as i32;
        let margin_y = (62.0 * scale) as i32;
        let x = (size.width as i32 - w - margin_x).max(12);
        let y = (size.height as i32 - h - margin_y).max(16);
        let origin = mon.position();
        let _ = pop.set_position(PhysicalPosition::new(origin.x + x, origin.y + y));
    }
}

/// Windows Taskbar Embedded Slim Glass Pill (docks cleanly inside Windows Taskbar beside TrayNotifyWnd!)
pub fn ensure_taskbar_window(app: &AppHandle, show: bool, offset_x: i32) -> Result<bool, String> {
    #[cfg(not(windows))]
    {
        let _ = (app, show, offset_x);
        return Ok(false);
    }
    #[cfg(windows)]
    {
        if let Some(tb) = app.get_webview_window("taskbar") {
            if show {
                dock_to_windows_taskbar(&tb, offset_x);
            }
            set_visible(&tb, show)?;
            return Ok(show);
        }
        if !show {
            return Ok(false);
        }
        let tb =
            WebviewWindowBuilder::new(app, "taskbar", WebviewUrl::App("index.html#taskbar".into()))
                .title("PrismDeck Taskbar")
                .inner_size(174.0, 38.0)
                .decorations(false)
                .transparent(true)
                .shadow(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .resizable(false)
                .build()
                .map_err(|e| e.to_string())?;

        apply_toolwindow_style(&tb, true);
        dock_to_windows_taskbar(&tb, offset_x);
        Ok(true)
    }
}

pub fn toggle_taskbar_window(app: &AppHandle, offset_x: i32) -> Result<bool, String> {
    if let Some(tb) = app.get_webview_window("taskbar") {
        if tb.is_visible().unwrap_or(false) {
            set_visible(&tb, false)?;
            return Ok(false);
        }
        #[cfg(windows)]
        dock_to_windows_taskbar(&tb, offset_x);
        set_visible(&tb, true)?;
        return Ok(true);
    }
    ensure_taskbar_window(app, true, offset_x)
}

#[cfg(windows)]
pub fn apply_toolwindow_style(win: &WebviewWindow, no_activate: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST,
    };
    if let Ok(hwnd) = win.hwnd() {
        unsafe {
            let mut ex = GetWindowLongPtrW(hwnd.0 as _, GWL_EXSTYLE);
            ex |= (WS_EX_TOOLWINDOW | WS_EX_TOPMOST) as isize;
            if no_activate {
                ex |= WS_EX_NOACTIVATE as isize;
            }
            SetWindowLongPtrW(hwnd.0 as _, GWL_EXSTYLE, ex);
        }
    }
}

#[cfg(windows)]
pub fn dock_to_windows_taskbar(win: &WebviewWindow, offset_x: i32) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::{
        Foundation::RECT,
        UI::WindowsAndMessaging::{
            FindWindowExW, FindWindowW, GetWindow, GetWindowRect, SetWindowPos, GW_HWNDPREV,
            HWND_TOPMOST, SWP_NOACTIVATE,
        },
    };
    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }
    let Ok(hwnd) = win.hwnd() else { return };
    let scale = win.scale_factor().unwrap_or(1.0);
    let w_px = (174.0 * scale) as i32;
    let h_px = (38.0 * scale) as i32;

    unsafe {
        let tray_cls = wide("Shell_TrayWnd");
        let tray_hwnd = FindWindowW(tray_cls.as_ptr(), std::ptr::null());
        if tray_hwnd.is_null() {
            return;
        }
        let mut tray_rect: RECT = std::mem::zeroed();
        if GetWindowRect(tray_hwnd, &mut tray_rect) == 0 {
            return;
        }
        let notify_cls = wide("TrayNotifyWnd");
        let notify_hwnd = FindWindowExW(
            tray_hwnd,
            std::ptr::null_mut(),
            notify_cls.as_ptr(),
            std::ptr::null(),
        );
        let mut anchor_right = tray_rect.right - (220.0 * scale) as i32;
        if !notify_hwnd.is_null() {
            let mut notify_rect: RECT = std::mem::zeroed();
            if GetWindowRect(notify_hwnd, &mut notify_rect) != 0
                && notify_rect.left > tray_rect.left
            {
                anchor_right = notify_rect.left - (8.0 * scale) as i32;
            }
        }
        let tray_h = (tray_rect.bottom - tray_rect.top).max(h_px);
        let x = (anchor_right - w_px).saturating_add(offset_x).max(tray_rect.left + 8);
        let y = tray_rect.top + (tray_h - h_px) / 2;
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetParent,SetParent,GetWindowLongPtrW,SetWindowLongPtrW,GWL_STYLE,WS_CHILD,WS_POPUP,HWND_TOP,SWP_FRAMECHANGED};
        let widget = hwnd.0 as _;
        if GetParent(widget) != tray_hwnd {
            let old=GetWindowLongPtrW(widget,GWL_STYLE);
            SetWindowLongPtrW(widget,GWL_STYLE,(old & !(WS_POPUP as isize)) | WS_CHILD as isize);
            SetParent(widget,tray_hwnd);
            if GetParent(widget)!=tray_hwnd {SetWindowLongPtrW(widget,GWL_STYLE,old);}
        }
        if GetParent(widget)==tray_hwnd {
            let mut current:RECT=std::mem::zeroed();
            if GetWindowRect(widget,&mut current)!=0 && (current.left,current.top,current.right,current.bottom)==(x,y,x+w_px,y+h_px) {return;}
            SetWindowPos(widget,HWND_TOP,x-tray_rect.left,y-tray_rect.top,w_px,h_px,SWP_NOACTIVATE|SWP_FRAMECHANGED);
            return;
        }
        let mut current: RECT = std::mem::zeroed();
        if GetWindowRect(hwnd.0 as _, &mut current) != 0
            && (current.left, current.top, current.right, current.bottom)
                == (x, y, x + w_px, y + h_px)
        {
            // Only restore z-order if Explorer actually moved above the widget.
            let mut above = hwnd.0 as _;
            for _ in 0..256 {
                above = GetWindow(above, GW_HWNDPREV);
                if above.is_null() || above == tray_hwnd {
                    break;
                }
            }
            if above != tray_hwnd {
                return;
            }
        }
        SetWindowPos(hwnd.0 as _, HWND_TOPMOST, x, y, w_px, h_px, SWP_NOACTIVATE);
    }
}

/// Gentle background keeper so the embedded Taskbar pill stays cleanly visible above Windows Taskbar.
pub fn spawn_taskbar_zorder_keeper(
    app: AppHandle,
    offset_x_provider: impl Fn() -> i32 + Send + 'static,
) {
    #[cfg(windows)]
    {
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(3));
            if let Some(tb) = app.get_webview_window("taskbar") {
                if tb.is_visible().unwrap_or(false) {
                    dock_to_windows_taskbar(&tb, offset_x_provider());
                }
            }
        });
    }
    #[cfg(not(windows))]
    {
        let _ = (app, offset_x_provider);
    }
}

pub fn focus_session_in_main(
    app: &AppHandle,
    provider: String,
    session_id: String,
    session_path: Option<String>,
) -> Result<(), String> {
    show_main_window(app);
    app.emit_to(
        "main",
        "prism://focus-session",
        FocusSessionPayload {
            provider,
            session_id,
            session_path,
        },
    )
    .map_err(|e| e.to_string())
}
