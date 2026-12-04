fn main() {
    #[cfg(target_os = "windows")]
    {
        println!("cargo:rerun-if-changed=desktop-pet.manifest");
        let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
        if target_env == "msvc" {
            // Use relative path from manifest dir (Cargo sets CWD to package root) to avoid
            // MSVC link.exe issues with spaces/Unicode in absolute paths.
            println!("cargo:rustc-link-arg-bins=/MANIFEST:EMBED");
            println!("cargo:rustc-link-arg-bins=/MANIFESTINPUT:desktop-pet.manifest");
        }
    }
}
