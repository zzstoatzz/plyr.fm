fn main() {
    println!("cargo:rerun-if-changed=src/audio.m");
    cc::Build::new()
        .file("src/audio.m")
        .flag("-fobjc-arc")
        .compile("audio");
    for framework in ["AVFoundation", "Foundation", "CoreMedia"] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
