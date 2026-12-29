#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! plyr.fm in a window of its own. It opens the site itself, so there is no copy to keep up to date.
//! start/index.html is the only page it carries: it waits for a connection, then opens the site.

use tauri::{webview::NewWindowResponse, AppHandle, Url, WebviewWindowBuilder};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_opener::OpenerExt;

const SITE: &str = "https://plyr.fm";
/// the drawing pad the icon packs page shows in a frame
const DRAWING_PAD: &str = "https://doodl.waow.tech";

/// the page the app carries; its address is http://tauri.localhost on Windows
fn is_start(url: &Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

/// what the window itself may show: the site, and what the site makes or frames
fn stays(site: &Url, url: &Url) -> bool {
    matches!(url.scheme(), "about" | "blob" | "data")
        || is_start(url)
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

/// a page of the site, by way of the start page while that one still waits for a connection
fn way_to(page: Url, now: &Url) -> Url {
    if !is_start(now) {
        return page;
    }
    let mut start = now.clone();
    start
        .query_pairs_mut()
        .clear()
        .append_pair("open", page.as_str());
    start
}

fn main() {
    let app = tauri::Builder::default();
    // Windows and Linux start the app a second time for a link; that one hands it to the first and quits
    #[cfg(not(target_os = "macos"))]
    let app = app.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        use tauri::Manager;
        if let Some(window) = app.webview_windows().values().next() {
            let _ = window.set_focus();
        }
    }));
    app.plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            let site: Url = SITE.parse()?;
            let (here, links, tabs) = (site.clone(), app.handle().clone(), app.handle().clone());
            let window = WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .initialization_script(format!("window.plyrSite = {SITE:?};"))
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
                    let page = match window.url() {
                        Ok(now) => way_to(page, &now),
                        Err(_) => page,
                    };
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
            "tauri://localhost",
            "http://tauri.localhost/",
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
    #[test]
    fn a_sign_in_link_that_starts_the_app_waits_for_a_connection() {
        let page = || url("https://plyr.fm/oauth/callback?state=one&code=two%2Bthree");
        assert_eq!(way_to(page(), &url("https://plyr.fm/library")), page());
        let start = way_to(page(), &url("tauri://localhost/"));
        assert!(is_start(&start));
        let (_, open) = start.query_pairs().next().unwrap();
        assert_eq!(url(&open), page());
    }
}
