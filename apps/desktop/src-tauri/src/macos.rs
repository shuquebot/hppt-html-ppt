//! macOS window chrome: centers the traffic-light buttons in the shelf and presenter toolbars.
//!
//! Tauri's `trafficLightPosition` is applied from a view redraw callback that rarely runs
//! once a webview covers the window, so the buttons are placed here instead, and again
//! whenever AppKit may have laid them out anew (resize, focus, theme, full screen).

use objc2_app_kit::{NSWindow, NSWindowButton};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

/// Register once per web view, before a presentation can create its frames.
pub fn install_video(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| {
        extern "C" {
            fn hppt_install_video(view: *mut std::ffi::c_void, script: *const std::ffi::c_char);
        }
        let script = concat!(include_str!("video.js"), "\0");
        // SAFETY: Tauri provides a live WKWebView on the main thread. The
        // null-terminated source has static lifetime and is copied by WebKit.
        unsafe { hppt_install_video(webview.inner(), script.as_ptr().cast()) };
    });
}

/// Match --toolbar-height and --space-6 in the desktop UI.
const TOOLBAR_HEIGHT: f64 = 64.0;
const LIGHTS_X: f64 = 24.0;

pub fn place_traffic_lights<R: tauri::Runtime>(window: &tauri::Window<R>) {
    if window.label() != "main" {
        return;
    }
    align(window);

    // AppKit can reset the buttons after delivering a focus or resize event.
    // Repeat once after layout settles, coalescing a burst of resize events.
    static REVISION: AtomicUsize = AtomicUsize::new(0);
    let revision = REVISION.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
    let target = window.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if REVISION.load(Ordering::Relaxed) == revision {
            align(&target);
        }
    });
}

fn align<R: tauri::Runtime>(window: &tauri::Window<R>) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        // In full screen the title bar is managed by the system.
        if target.is_fullscreen().unwrap_or(false) {
            return;
        }
        let Ok(ptr) = target.ns_window() else { return };
        // SAFETY: Tauri returns a valid NSWindow pointer for the lifetime of the window,
        // and this closure runs on the main thread as AppKit requires.
        let ns_window = unsafe { &*(ptr as *const NSWindow) };
        place(ns_window);
    });
}

fn place(window: &NSWindow) {
    let buttons = [
        window.standardWindowButton(NSWindowButton::CloseButton),
        window.standardWindowButton(NSWindowButton::MiniaturizeButton),
        window.standardWindowButton(NSWindowButton::ZoomButton),
    ];
    let [Some(close), Some(minimize), Some(zoom)] = buttons else { return };
    // close -> NSTitlebarView -> NSTitlebarContainerView
    // SAFETY: superview only reads the view hierarchy; called on the main thread.
    let Some(container) = (unsafe { close.superview() }).and_then(|v| unsafe { v.superview() }) else { return };

    let mut bar = container.frame();
    bar.size.height = TOOLBAR_HEIGHT;
    bar.origin.y = window.frame().size.height - TOOLBAR_HEIGHT;
    container.setFrame(bar);
    container.layoutSubtreeIfNeeded();

    let spacing = minimize.frame().origin.x - close.frame().origin.x;
    for (i, button) in [close, minimize, zoom].iter().enumerate() {
        let mut origin = button.frame().origin;
        origin.x = LIGHTS_X + i as f64 * spacing;
        origin.y = ((TOOLBAR_HEIGHT - button.frame().size.height) / 2.0).round();
        button.setFrameOrigin(origin);
    }
}
