//! Displays while presenting: which screen shows the deck to the audience, the audience
//! window itself, and placing the presenter (main) window on its screen.
//!
//! On macOS the audience and optional full-screen presenter use "simple" full screen (a borderless window covering the screen,
//! with the menu bar and Dock hidden) instead of native full screen. Native full screen puts
//! each window in its own Space with a slide animation, cannot be moved between displays
//! without leaving full screen first, and blanks every other display when "Displays have
//! separate Spaces" is off. Simple full screen has none of these problems. Single-screen
//! presentation keeps native full screen, set from the interface.
//!
//! Simple full screen saves and restores the app's presentation options per window, so the
//! windows always leave it in the reverse order they entered it: audience first, then main.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const AUDIENCE: &str = "audience";
const MAIN: &str = "main";

/// A connected display. Position and size are physical pixels in the desktop coordinate space.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Screen {
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

impl Screen {
    fn from_monitor(m: &tauri::Monitor) -> Self {
        Screen {
            name: m.name().cloned().unwrap_or_default(),
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
            scale: m.scale_factor(),
        }
    }

    /// The same physical display: identified by name and where it sits on the desktop.
    pub fn same(&self, other: &Screen) -> bool {
        self.name == other.name && self.x == other.x && self.y == other.y
    }

    fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.width as i32 && y < self.y + self.height as i32
    }
}

/// Which screen the audience sees and which one the presenter keeps.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Plan {
    pub audience: Screen,
    pub presenter: Screen,
}

#[derive(Serialize)]
pub struct Screens {
    pub screens: Vec<Screen>,
    /// Index of the screen the main window is on.
    pub current: Option<usize>,
    /// Whether the audience window is open.
    pub audience: bool,
}

/// Chooses the audience and presenter screens. `None` with fewer than two screens.
///
/// The presenter stays on the screen the main window is on. The audience gets the screen named
/// in `preference` when it is connected; otherwise the first other screen, preferring one that
/// is not the primary display. If the preferred audience screen is the main window's screen,
/// the presenter moves to another one.
pub fn plan(
    screens: &[Screen],
    current: Option<usize>,
    preference: Option<&str>,
    primary: Option<usize>,
) -> Option<Plan> {
    if screens.len() < 2 {
        return None;
    }
    let home = current.or(primary).filter(|&i| i < screens.len()).unwrap_or(0);
    let preferred = match preference.filter(|p| !p.is_empty()) {
        // Never silently project onto another display if the chosen one was unplugged.
        Some(key) if key.starts_with("display:") => {
            Some(screens.iter().position(|s| format!("display:{},{}:{}", s.x, s.y, s.name) == key)?)
        }
        name => name.and_then(|p| screens.iter().position(|s| s.name == p)),
    };
    let (audience, presenter) = match preferred {
        Some(a) if a != home => (a, home),
        Some(a) => {
            // The audience screen is where the main window is; the presenter moves elsewhere.
            let p = primary.filter(|&p| p != a && p < screens.len()).unwrap_or(if a == 0 { 1 } else { 0 });
            (a, p)
        }
        None => {
            let others: Vec<usize> = (0..screens.len()).filter(|&i| i != home).collect();
            let a = others.iter().copied().find(|&i| Some(i) != primary).unwrap_or(others[0]);
            (a, home)
        }
    };
    Some(Plan { audience: screens[audience].clone(), presenter: screens[presenter].clone() })
}

/// The main window's frame before it was moved for the presenter view, restored afterwards.
#[derive(Default)]
pub struct Placement(Mutex<Option<SavedFrame>>);

struct SavedFrame {
    position: tauri::PhysicalPosition<i32>,
    // Tauri set_size takes the client area, excluding Windows borders and title bar.
    client: tauri::PhysicalSize<u32>,
    maximized: bool,
}

fn fit_presenter(client: tauri::PhysicalSize<u32>, source_scale: f64, target: &Screen) -> tauri::LogicalSize<f64> {
    let size = client.to_logical::<f64>(source_scale.max(0.5));
    let scale = target.scale.max(0.5);
    tauri::LogicalSize::new(
        size.width.min((target.width as f64 / scale - 80.0).max(1.0)),
        size.height.min((target.height as f64 / scale - 80.0).max(1.0)),
    )
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn list(window: &WebviewWindow) -> (Vec<Screen>, Option<usize>, Option<usize>) {
    let monitors = window.available_monitors().unwrap_or_default();
    let screens: Vec<Screen> = monitors.iter().map(Screen::from_monitor).collect();
    let find = |m: Option<tauri::Monitor>| {
        m.map(|m| Screen::from_monitor(&m)).and_then(|s| screens.iter().position(|x| x.same(&s)))
    };
    let current = find(window.current_monitor().ok().flatten());
    let primary = find(window.primary_monitor().ok().flatten());
    (screens, current, primary)
}

#[tauri::command]
pub fn screens(window: WebviewWindow) -> Screens {
    let (screens, current, _) = list(&window);
    let audience = window.app_handle().get_webview_window(AUDIENCE).is_some();
    Screens { screens, current, audience }
}

/// The screens to present on, or `None` when only one screen is connected.
#[tauri::command]
pub fn screens_plan(window: WebviewWindow, preference: Option<String>) -> Option<Plan> {
    let (screens, current, primary) = list(&window);
    plan(&screens, current, preference.as_deref(), primary)
}

/// Full screen without a new Space on macOS (see the module notes); borderless elsewhere.
fn set_full(window: &WebviewWindow, on: bool) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    return window.set_simple_fullscreen(on);
    #[cfg(not(target_os = "macos"))]
    return window.set_fullscreen(on);
}

/// Moves a window well inside `screen` so the system assigns it to that screen.
/// macOS positions windows in points, Windows in physical pixels.
fn move_into(window: &WebviewWindow, screen: &Screen) -> tauri::Result<()> {
    let inset = 40.0;
    #[cfg(target_os = "macos")]
    {
        let s = screen.scale.max(0.5);
        window.set_size(tauri::LogicalSize::new(screen.width as f64 / s / 2.0, screen.height as f64 / s / 2.0))?;
        window.set_position(tauri::LogicalPosition::new(screen.x as f64 / s + inset, screen.y as f64 / s + inset))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let inset = (inset * screen.scale) as i32;
        window.set_size(tauri::PhysicalSize::new(screen.width / 2, screen.height / 2))?;
        window.set_position(tauri::PhysicalPosition::new(screen.x + inset, screen.y + inset))
    }
}

/// Ends native full screen (single-screen presentation) and waits for it: a window in
/// native full screen cannot move to another display.
async fn leave_native(window: &WebviewWindow) -> tauri::Result<()> {
    if !window.is_fullscreen().unwrap_or(false) {
        return Ok(());
    }
    window.set_fullscreen(false)?;
    for _ in 0..40 {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        if !window.is_fullscreen().unwrap_or(false) {
            break;
        }
    }
    // Let the exit animation settle before moving.
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    Ok(())
}

/// Puts `window` in full screen on `screen`, leaving full screen first if needed.
fn fill(window: &WebviewWindow, screen: &Screen) -> tauri::Result<()> {
    let _ = set_full(window, false);
    move_into(window, screen)?;
    set_full(window, true)
}

/// Opens the audience window full screen on `screen`, or moves it there if it is open.
#[tauri::command]
pub async fn audience_open(app: AppHandle, screen: Screen) -> Result<(), String> {
    let window = match app.get_webview_window(AUDIENCE) {
        Some(w) => w,
        None => {
            let window = WebviewWindowBuilder::new(&app, AUDIENCE, WebviewUrl::App("index.html".into()))
                .title("HPPT")
                .decorations(false)
                .resizable(false)
                .shadow(false)
                .focused(false)
                .visible(false)
                .skip_taskbar(true)
                .background_color(tauri::window::Color(0, 0, 0, 255))
                .build()
                .map_err(err)?;
            #[cfg(target_os = "macos")]
            crate::macos::install_video(&window);
            window
        }
    };
    let _ = set_full(&window, false);
    move_into(&window, &screen).map_err(err)?;
    // A window must be on screen before macOS can tell which display it is on.
    window.show().map_err(err)?;
    set_full(&window, true).map_err(err)
}

/// Closes the audience window. Safe to call when it is not open.
#[tauri::command]
pub fn audience_close(app: AppHandle) {
    close_audience(&app);
}

pub fn close_audience<R: tauri::Runtime>(app: &impl Manager<R>) {
    if let Some(window) = app.get_webview_window(AUDIENCE) {
        #[cfg(target_os = "macos")]
        let _ = window.set_simple_fullscreen(false);
        let _ = window.destroy();
    }
}

/// Places the main window on `screen` for the presenter view. The window's earlier
/// frame is remembered once and restored by `presenter_restore`.
#[tauri::command]
pub async fn presenter_place(
    window: WebviewWindow,
    screen: Screen,
    fullscreen: bool,
    placement: tauri::State<'_, Placement>,
) -> Result<(), String> {
    if window.label() != MAIN {
        return Err("main window only".into());
    }
    leave_native(&window).await.map_err(err)?;
    let moving = !window.current_monitor().map_err(err)?.is_some_and(|m| Screen::from_monitor(&m).same(&screen));
    if !moving && !fullscreen {
        return Ok(());
    }
    // A maximized Windows window cannot be resized reliably until it is restored.
    let maximized = cfg!(windows) && window.is_maximized().map_err(err)?;
    if maximized {
        window.unmaximize().map_err(err)?;
    }
    let client = window.inner_size().map_err(err)?;
    let position = window.outer_position().map_err(err)?;
    placement.0.lock().unwrap().get_or_insert(SavedFrame { position, client, maximized });
    if fullscreen {
        return fill(&window, &screen).map_err(err);
    }
    let size = fit_presenter(client, window.scale_factor().map_err(err)?, &screen);
    move_into(&window, &screen).map_err(err)?;
    window.set_size(size).map_err(err)?;
    Ok(())
}

/// Leaves the presenter's full screen and puts the main window back where it was.
#[tauri::command]
pub fn presenter_restore(window: WebviewWindow, placement: tauri::State<'_, Placement>) {
    if window.label() != MAIN {
        return;
    }
    let _ = set_full(&window, false);
    let saved = placement.0.lock().unwrap().take();
    let Some(SavedFrame { position, client, maximized }) = saved else { return };
    // Put the window back only if its old place still exists; otherwise leave it on screen.
    let (screens, _, _) = list(&window);
    if screens.iter().any(|s| s.contains(position.x + 40, position.y + 40)) {
        // Move first so a DPI change cannot replace the restored client size.
        let _ = window.set_position(position);
        let _ = window.set_size(client);
        if maximized {
            let _ = window.maximize();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(name: &str, x: i32) -> Screen {
        Screen { name: name.into(), x, y: 0, width: 1920, height: 1080, scale: 1.0 }
    }

    #[test]
    fn selects_a_specific_display_even_if_the_names_match() {
        let s = [screen("Built-in", 0), screen("TV", 1920), screen("TV", 3840)];
        let key = Some("display:3840,0:TV");
        assert_eq!(plan(&s, Some(0), key, None).unwrap().audience, s[2]);
        assert_eq!(plan(&s[..2], Some(0), key, None), None);
    }

    #[test]
    fn fits_windows_client_on_mixed_dpi_and_negative_coordinates() {
        let mut target = screen("Projector", -1920);
        target.scale = 1.25;
        let client = tauri::PhysicalSize::new(1620, 1080);
        assert_eq!(fit_presenter(client, 1.5, &target), tauri::LogicalSize::new(1080.0, 720.0));
        target.scale = 2.0;
        assert_eq!(fit_presenter(client, 1.5, &target), tauri::LogicalSize::new(880.0, 460.0));
        assert!(target.contains(-1900, 40));
    }

    #[test]
    fn needs_two_screens() {
        assert_eq!(plan(&[screen("A", 0)], Some(0), None, Some(0)), None);
        assert_eq!(plan(&[], None, None, None), None);
    }

    #[test]
    fn automatic_puts_audience_on_the_other_screen() {
        let s = [screen("Built-in", 0), screen("Projector", 1920)];
        let p = plan(&s, Some(0), None, Some(0)).unwrap();
        assert_eq!((p.audience.name.as_str(), p.presenter.name.as_str()), ("Projector", "Built-in"));
        // The main window is on the projector: the presenter stays there.
        let p = plan(&s, Some(1), None, Some(0)).unwrap();
        assert_eq!((p.audience.name.as_str(), p.presenter.name.as_str()), ("Built-in", "Projector"));
    }

    #[test]
    fn automatic_prefers_a_non_primary_audience_screen() {
        let s = [screen("Primary", 0), screen("Side", 1920), screen("Projector", 3840)];
        let p = plan(&s, Some(1), None, Some(0)).unwrap();
        assert_eq!(p.audience.name, "Projector");
        assert_eq!(p.presenter.name, "Side");
    }

    #[test]
    fn preference_wins_when_connected() {
        let s = [screen("Built-in", 0), screen("TV", 1920), screen("Projector", 3840)];
        let p = plan(&s, Some(0), Some("TV"), Some(0)).unwrap();
        assert_eq!(p.audience.name, "TV");
        // Not connected: falls back to automatic.
        let p = plan(&s, Some(0), Some("Gone"), Some(0)).unwrap();
        assert_eq!(p.audience.name, "TV");
        assert_eq!(p.presenter.name, "Built-in");
    }

    #[test]
    fn preferred_audience_on_the_main_screen_moves_the_presenter() {
        let s = [screen("Built-in", 0), screen("Projector", 1920)];
        let p = plan(&s, Some(1), Some("Projector"), Some(0)).unwrap();
        assert_eq!(p.audience.name, "Projector");
        assert_eq!(p.presenter.name, "Built-in");
        let p = plan(&s, Some(0), Some("Built-in"), Some(0)).unwrap();
        assert_eq!(p.audience.name, "Built-in");
        assert_eq!(p.presenter.name, "Projector");
    }

    #[test]
    fn unknown_current_screen_uses_the_primary() {
        let s = [screen("Projector", -1920), screen("Built-in", 0)];
        let p = plan(&s, None, None, Some(1)).unwrap();
        assert_eq!(p.presenter.name, "Built-in");
        assert_eq!(p.audience.name, "Projector");
    }

    #[test]
    fn identifies_screens_by_name_and_origin() {
        let a = screen("LG", 1920);
        let mut b = a.clone();
        b.width = 3840;
        assert!(a.same(&b));
        assert!(!a.same(&screen("LG", 0)));
        assert!(a.contains(1920, 0) && !a.contains(1919, 0));
    }
}
