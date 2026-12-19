#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
mod auth;
use tauri::{Url, WebviewUrl, WebviewWindowBuilder};

fn allow_navigation(url: &Url) -> bool {
    url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none()
}

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.invoke_handler(tauri::generate_handler![auth::authenticate]);
    builder
        .setup(|app| {
            WebviewWindowBuilder::new(app, "player", WebviewUrl::App("index.html".into()))
                .title("plyr.fm")
                .inner_size(1240., 760.)
                .min_inner_size(800., 520.)
                .center()
                .disable_drag_drop_handler()
                .initialization_script(include_str!("desktop.js"))
                .on_navigation(allow_navigation)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("could not launch plyr.fm");
}

#[test]
fn keep_the_player_on_the_bundled_origin() {
    assert!(allow_navigation(
        &"tauri://localhost/oauth/callback".parse().unwrap()
    ));
    for url in [
        "file:///tmp/x",
        "https://id.example/",
        "tauri://localhost.example/",
    ] {
        assert!(!allow_navigation(&url.parse().unwrap()));
    }
}
