fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/session.m");
        cc::Build::new()
            .file("src/session.m")
            .flag("-fobjc-arc")
            .compile("session");
        println!("cargo:rustc-link-lib=framework=AuthenticationServices");
    }
    tauri_build::build()
}
