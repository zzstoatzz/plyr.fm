#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! plyr.fm in a window of its own. It opens the site itself, so there is no copy to keep up to date.

use tauri::{
    utils::config::FrontendDist, webview::NewWindowResponse, AppHandle, Url, WebviewWindowBuilder,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_opener::OpenerExt;

/// the drawing pad the icon packs page shows in a frame
const DRAWING_PAD: &str = "https://doodl.waow.tech";

/// what the window itself may show: the site, and what the site makes or frames
fn stays(site: &Url, url: &Url) -> bool {
    matches!(url.scheme(), "about" | "blob" | "data")
        || url.origin() == site.origin()
        || url.origin().ascii_serialization() == DRAWING_PAD
}

/// everything else opens where the person's links open, sign-in at their account host included
fn open_outside(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "https" | "http" | "mailto") {
        if let Err(error) = app.opener().open_url(url.as_str(), None::<&str>) {
            eprintln!("could not open {}: {error}", url.scheme());
        }
    }
}

/// the account host sends the browser to fm.plyr:/oauth/callback, and the page at this address finishes signing in
fn sign_in_page(site: &Url, link: &Url) -> Option<Url> {
    if link.scheme() != "fm.plyr" || link.path() != "/oauth/callback" {
        return None;
    }
    let mut page = site.join("/oauth/callback").ok()?;
    page.set_query(link.query());
    Some(page)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            let config = app.config();
            let Some(FrontendDist::Url(site)) = config.build.frontend_dist.clone() else {
                return Err("build.frontendDist has to be the site's address".into());
            };
            let (here, links, tabs) = (site.clone(), app.handle().clone(), app.handle().clone());
            let window = WebviewWindowBuilder::from_config(app, &config.app.windows[0])?
                .initialization_script(include_str!("desktop.js"))
                .on_navigation(move |url| {
                    let stay = stays(&here, url);
                    if !stay {
                        open_outside(&links, url);
                    }
                    stay
                })
                .on_new_window(move |url, _| {
                    open_outside(&tabs, &url);
                    NewWindowResponse::Deny
                })
                // downloads land in the Downloads folder
                .on_download(|_, _| true)
                .build()?;
            app.deep_link().on_open_url(move |event| {
                if let Some(page) = event
                    .urls()
                    .iter()
                    .find_map(|link| sign_in_page(&site, link))
                {
                    let _ = window.navigate(page);
                    let _ = window.set_focus();
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("could not launch plyr.fm");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        text.parse().unwrap()
    }

    #[test]
    fn the_window_stays_on_the_site() {
        let site = url("https://plyr.fm");
        for page in [
            "https://plyr.fm/track/x?t=4",
            "https://doodl.waow.tech/pad",
            "blob:https://plyr.fm/1",
            "about:blank",
        ] {
            assert!(stays(&site, &url(page)), "{page}");
        }
        for page in [
            "https://id.example/oauth/authorize",
            "https://plyr.fm.example/",
            "http://plyr.fm/",
            "https://docs.plyr.fm/",
            "mailto:help@plyr.fm",
            "file:///etc/hosts",
        ] {
            assert!(!stays(&site, &url(page)), "{page}");
        }
    }

    #[test]
    fn a_finished_sign_in_opens_the_page_that_completes_it() {
        let page = |link: &str| sign_in_page(&url("https://plyr.fm"), &url(link)).map(String::from);
        assert_eq!(
            page("fm.plyr:/oauth/callback?state=one&code=two%2Bthree").as_deref(),
            Some("https://plyr.fm/oauth/callback?state=one&code=two%2Bthree")
        );
        assert_eq!(page("fm.plyr:/settings?state=one"), None);
        assert_eq!(page("https://plyr.fm/oauth/callback?code=x"), None);
    }
}
