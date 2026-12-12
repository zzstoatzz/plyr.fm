fn main() {
    println!("cargo:rerun-if-changed=src/audio.m");
    println!("cargo:rerun-if-changed=src/login.m");
    cc::Build::new()
        .file("src/audio.m")
        .file("src/login.m")
        .flag("-fobjc-arc")
        .compile("audio");
    for framework in [
        "AVFoundation",
        "Foundation",
        "CoreMedia",
        "AppKit",
        "AuthenticationServices",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
