#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{Url, WebviewUrl, WebviewWindowBuilder};

const HOME: &str = "https://next.plyr.fm/";

fn allow_navigation(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str().is_some()
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            WebviewWindowBuilder::new(app, "player", WebviewUrl::External(HOME.parse()?))
                .title("plyr.fm")
                .inner_size(1240., 760.)
                .min_inner_size(800., 520.)
                .center()
                .disable_drag_drop_handler()
                .initialization_script(include_str!("desktop.js"))
                .on_navigation(allow_navigation)
                .on_page_load(|window, page| {
                    let origin = page.url().origin().ascii_serialization();
                    let _ = window.set_title(&format!("plyr.fm  ·  {origin}"));
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("could not launch plyr.fm");
}

#[test]
fn accepts_https_identity_providers_and_rejects_local_schemes() {
    for url in [HOME, "https://provider.example/oauth/authorize"] {
        assert!(allow_navigation(&url.parse().unwrap()));
    }
    for url in [
        "file:///tmp/x",
        "http://next.plyr.fm/",
        "tauri://localhost/",
    ] {
        assert!(!allow_navigation(&url.parse().unwrap()));
    }
}
