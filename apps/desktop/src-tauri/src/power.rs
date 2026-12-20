//! Keeps the display and the computer awake while presenting.
//!
//! macOS: an IOKit power assertion (`PreventUserIdleDisplaySleep`), the same mechanism as
//! `caffeinate -d`. Windows: `SetThreadExecutionState` held by a dedicated thread, because
//! the request belongs to the thread that made it. Both are released when the guard drops,
//! and by the system if the process ends, so a crash never leaves the computer awake.

use std::sync::Mutex;

const REASON: &str = "Presenting with HPPT";

/// An active keep-awake request. Dropping it releases the request.
pub struct Awake {
    #[cfg(target_os = "macos")]
    id: u32,
    #[cfg(windows)]
    stop: Option<(std::sync::mpsc::Sender<()>, std::thread::JoinHandle<()>)>,
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::c_void;

    pub const LEVEL_ON: u32 = 255;

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        pub fn IOPMAssertionCreateWithName(kind: *const c_void, level: u32, name: *const c_void, id: *mut u32) -> i32;
        pub fn IOPMAssertionRelease(id: u32) -> i32;
    }
}

#[cfg(windows)]
mod win {
    pub const ES_CONTINUOUS: u32 = 0x8000_0000;
    pub const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
    pub const ES_DISPLAY_REQUIRED: u32 = 0x0000_0002;

    #[link(name = "kernel32")]
    extern "system" {
        pub fn SetThreadExecutionState(flags: u32) -> u32;
    }
}

impl Awake {
    /// Asks the system to keep the display on. `None` if the request was refused or the
    /// platform has no such request.
    pub fn acquire() -> Option<Self> {
        #[cfg(target_os = "macos")]
        {
            use objc2_foundation::NSString;
            let kind = NSString::from_str("PreventUserIdleDisplaySleep");
            let name = NSString::from_str(REASON);
            let mut id = 0u32;
            // SAFETY: NSString is toll-free bridged to CFStringRef; both strings outlive the call.
            let status = unsafe {
                mac::IOPMAssertionCreateWithName(
                    &*kind as *const NSString as *const _,
                    mac::LEVEL_ON,
                    &*name as *const NSString as *const _,
                    &mut id,
                )
            };
            (status == 0).then_some(Awake { id })
        }
        #[cfg(windows)]
        {
            let (stop, wait) = std::sync::mpsc::channel::<()>();
            let (started, ok) = std::sync::mpsc::channel::<bool>();
            let thread = std::thread::Builder::new()
                .name("hppt-keep-awake".into())
                .spawn(move || {
                    // SAFETY: plain Win32 call with constant flags.
                    let previous = unsafe {
                        win::SetThreadExecutionState(
                            win::ES_CONTINUOUS | win::ES_DISPLAY_REQUIRED | win::ES_SYSTEM_REQUIRED,
                        )
                    };
                    let _ = started.send(previous != 0);
                    let _ = wait.recv();
                    // SAFETY: as above; clears this thread's request.
                    unsafe { win::SetThreadExecutionState(win::ES_CONTINUOUS) };
                })
                .ok()?;
            let _ = REASON;
            if ok.recv().unwrap_or(false) {
                Some(Awake { stop: Some((stop, thread)) })
            } else {
                drop(stop);
                let _ = thread.join();
                None
            }
        }
        #[cfg(not(any(target_os = "macos", windows)))]
        {
            let _ = REASON;
            None
        }
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        #[cfg(target_os = "macos")]
        // SAFETY: `id` came from a successful IOPMAssertionCreateWithName and is released once.
        unsafe {
            mac::IOPMAssertionRelease(self.id);
        }
        #[cfg(windows)]
        if let Some((stop, thread)) = self.stop.take() {
            drop(stop);
            let _ = thread.join();
        }
    }
}

/// The app's single keep-awake request, if any.
#[derive(Default)]
pub struct KeepAwake(Mutex<Option<Awake>>);

impl KeepAwake {
    /// Turns the request on or off. Returns whether the computer is now kept awake.
    pub fn set(&self, on: bool) -> bool {
        let mut current = self.0.lock().unwrap();
        if !on {
            *current = None;
        } else if current.is_none() {
            *current = Awake::acquire();
        }
        current.is_some()
    }

    pub fn release(&self) {
        self.set(false);
    }
}

/// Keeps the display awake while presenting. Returns whether the request is active.
#[tauri::command]
pub fn keep_awake(on: bool, state: tauri::State<'_, KeepAwake>) -> bool {
    state.set(on)
}

/// Query only. HPPT never changes the computer's power settings.
#[tauri::command]
pub fn low_power() -> bool {
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn hppt_low_power() -> bool;
        }
        // SAFETY: no parameters, reads NSProcessInfo on supported macOS versions.
        unsafe { hppt_low_power() }
    }
    #[cfg(not(target_os = "macos"))]
    false
}

/// A bounded hint, never part of opening a deck. Do not unpack media or
/// prompt for a password. Playback recovery is independent of this heuristic.
#[tauri::command(async)]
pub fn power_hint(path: String) -> Option<&'static str> {
    use std::io::Read;
    if path == "hppt:sample/welcome" {
        return Some("graphics");
    }
    let path = std::path::Path::new(&path);
    let kind = crate::deck_kind(path)?;
    let file = std::fs::File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut data = Vec::new();
    let limit = 2 * 1024 * 1024;
    match kind {
        crate::DeckKind::Html => {
            file.take(limit).read_to_end(&mut data).ok()?;
        }
        _ => {
            let mut zip = zip::ZipArchive::new(file).ok()?;
            let entry = zip.by_name("index.html").ok()?;
            entry.take(limit).read_to_end(&mut data).ok()?;
        }
    };
    data.make_ascii_lowercase();
    let html = String::from_utf8_lossy(&data);
    if html.contains("<video") || html.contains("video/mp4") || html.contains("video/webm") {
        Some("video")
    } else if html.contains("webgl") || html.contains("<canvas") {
        Some("graphics")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hints_for_media_and_graphics_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("deck.html");
        for (html, hint) in
            [("<VIDEO playsinline>", Some("video")), ("<canvas>", Some("graphics")), ("<h1>A</h1>", None)]
        {
            std::fs::write(&path, html).unwrap();
            assert_eq!(power_hint(path.to_string_lossy().into_owned()), hint);
        }
    }

    #[test]
    fn turns_on_and_off_idempotently() {
        let keep = KeepAwake::default();
        let supported = cfg!(any(target_os = "macos", windows));
        assert_eq!(keep.set(true), supported);
        assert_eq!(keep.set(true), supported);
        assert!(!keep.set(false));
        assert!(!keep.set(false));
        assert_eq!(keep.set(true), supported);
        keep.release();
        assert!(keep.0.lock().unwrap().is_none());
    }
}
