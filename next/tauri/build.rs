fn main() {
    // must match the PUBLIC_SITE_URL the web bundle was built with (build-web.sh)
    println!("cargo:rerun-if-env-changed=PUBLIC_SITE_URL");
    let site = std::env::var("PUBLIC_SITE_URL").unwrap_or_else(|_| "https://plyr.fm".into());
    println!("cargo:rustc-env=PLYR_SITE_URL={site}");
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
