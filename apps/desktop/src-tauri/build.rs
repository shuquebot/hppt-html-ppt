fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/video.m");
        cc::Build::new().file("src/video.m").flag("-fobjc-arc").compile("hppt_video");
    }
    tauri_build::build()
}
