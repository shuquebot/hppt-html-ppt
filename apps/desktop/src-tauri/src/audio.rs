//! Sound and microphone support on the native side.
//!
//! Deck sound is routed inside the deck by the bridge (`setSinkId`); the player never changes
//! the system's default output or input. What lives here:
//! - reading the names of the current macOS defaults without opening either device;
//! - webview permissions for host capture. Camera and screen capture are always refused;
//! - opening the system's Sound or microphone privacy settings, for when a deck cannot choose
//!   its output on this computer and the user has to change the system output themselves.
//!
//! The host grants a sample stream to the audience frame only after the presenter
//! confirms and the deck declares microphone use. Frames have no direct capture permission.

use tauri::webview::{PermissionKind, PermissionResponse};

// WebKit may hide the system defaults, even with microphone permission. Read their
// display names from Core Audio without opening a stream or changing system settings.
#[cfg(target_os = "macos")]
mod mac {
    use objc2::rc::Retained;
    use objc2_foundation::NSString;
    use std::{ffi::c_void, mem::size_of_val, ptr};

    #[repr(C)]
    struct Address {
        selector: u32,
        scope: u32,
        element: u32,
    }

    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioObjectGetPropertyData(
            object: u32,
            address: *const Address,
            qualifier_size: u32,
            qualifier: *const c_void,
            size: *mut u32,
            data: *mut c_void,
        ) -> i32;
    }

    pub fn default_name(input: bool) -> Option<String> {
        let mut address = Address {
            selector: u32::from_be_bytes(if input { *b"dIn " } else { *b"dOut" }),
            scope: u32::from_be_bytes(*b"glob"),
            element: 0,
        };
        let mut device = 0u32;
        let mut size = size_of_val(&device) as u32;
        // SAFETY: the system object (1) returns one AudioDeviceID for either selector.
        let status = unsafe {
            AudioObjectGetPropertyData(1, &address, 0, ptr::null(), &mut size, ptr::addr_of_mut!(device).cast())
        };
        if status != 0 || device == 0 {
            return None;
        }
        address.selector = u32::from_be_bytes(*b"lnam");
        let mut name: *mut NSString = ptr::null_mut();
        size = size_of_val(&name) as u32;
        // SAFETY: kAudioObjectPropertyName returns an owned CFStringRef, toll-free
        // bridged to NSString. Retained releases it after the copy.
        unsafe {
            let status =
                AudioObjectGetPropertyData(device, &address, 0, ptr::null(), &mut size, ptr::addr_of_mut!(name).cast());
            if status != 0 {
                return None;
            }
            Retained::from_raw(name).map(|s| s.to_string())
        }
    }
}

#[tauri::command(async)]
pub fn audio_defaults() -> (Option<String>, Option<String>) {
    #[cfg(target_os = "macos")]
    return (mac::default_name(false), mac::default_name(true));
    #[cfg(not(target_os = "macos"))]
    (None, None)
}

/// The answer to a webview permission request, the same for every window.
pub fn decide(kind: PermissionKind) -> PermissionResponse {
    match kind {
        PermissionKind::Microphone => PermissionResponse::Allow,
        PermissionKind::Camera | PermissionKind::DisplayCapture => PermissionResponse::Deny,
        PermissionKind::Autoplay => PermissionResponse::Allow,
        _ => PermissionResponse::Default,
    }
}

#[derive(serde::Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum SettingsPane {
    /// Sound output (and input) devices.
    Sound,
    /// Which apps may use the microphone.
    Microphone,
}

/// The program and arguments that open a settings pane, or `None` on other platforms.
fn settings_command(pane: SettingsPane) -> Option<(&'static str, Vec<&'static str>)> {
    #[cfg(target_os = "macos")]
    {
        let url = match pane {
            SettingsPane::Sound => "x-apple.systempreferences:com.apple.Sound-Settings.extension",
            SettingsPane::Microphone => "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
        };
        Some(("open", vec![url]))
    }
    #[cfg(windows)]
    {
        let url = match pane {
            SettingsPane::Sound => "ms-settings:sound",
            SettingsPane::Microphone => "ms-settings:privacy-microphone",
        };
        Some(("explorer.exe", vec![url]))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = pane;
        None
    }
}

/// Opens the system's Sound settings or microphone privacy settings.
#[tauri::command]
pub fn open_sound_settings(pane: SettingsPane) -> Result<(), String> {
    let (program, args) = settings_command(pane).ok_or_else(|| "unsupported".to_string())?;
    // explorer.exe exits with status 1 even when it succeeds, so only a failed start counts.
    std::process::Command::new(program).args(args).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grants_only_the_microphone() {
        assert!(matches!(decide(PermissionKind::Microphone), PermissionResponse::Allow));
        assert!(matches!(decide(PermissionKind::Camera), PermissionResponse::Deny));
        assert!(matches!(decide(PermissionKind::DisplayCapture), PermissionResponse::Deny));
        assert!(matches!(decide(PermissionKind::Geolocation), PermissionResponse::Default));
        assert!(matches!(decide(PermissionKind::Notifications), PermissionResponse::Default));
    }

    #[test]
    fn reads_settings_panes() {
        let pane: SettingsPane = serde_json::from_str("\"sound\"").unwrap();
        assert_eq!(pane, SettingsPane::Sound);
        let pane: SettingsPane = serde_json::from_str("\"microphone\"").unwrap();
        assert_eq!(pane, SettingsPane::Microphone);
        assert!(serde_json::from_str::<SettingsPane>("\"display\"").is_err());
    }

    #[cfg(any(target_os = "macos", windows))]
    #[test]
    fn opens_the_system_settings_pages() {
        let (program, args) = settings_command(SettingsPane::Sound).unwrap();
        assert!(!program.is_empty());
        assert_eq!(args.len(), 1);
        assert!(args[0].contains("ound"), "{}", args[0]);
        let (_, args) = settings_command(SettingsPane::Microphone).unwrap();
        assert!(args[0].contains("icrophone"), "{}", args[0]);
    }
}
