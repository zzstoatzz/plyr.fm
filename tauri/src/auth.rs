use std::ffi::{c_char, c_void, CStr, CString};
use tauri::Url;
use tokio::sync::oneshot;

// the site the bundled web client signs in as; build.rs and build-web.sh read the same PUBLIC_SITE_URL
const SITE: &str = env!("PLYR_SITE_URL");

/// atproto native clients redirect to their client_id host reversed: plyr.fm → fm.plyr
fn scheme() -> String {
    let host = SITE.split_once("://").map_or(SITE, |(_, rest)| rest);
    host.trim_end_matches('/')
        .rsplit('.')
        .collect::<Vec<_>>()
        .join(".")
}

fn client() -> String {
    format!(
        "{}/oauth-native-client-metadata.json",
        SITE.trim_end_matches('/')
    )
}

fn valid_request(url: &Url) -> bool {
    let one = |name: &str| {
        let mut values = url.query_pairs().filter(|(key, _)| key == name);
        let first = values.next()?.1.into_owned();
        values.next().is_none().then_some(first)
    };
    url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && one("client_id") == Some(client())
        && one("request_uri").is_some_and(|uri| !uri.is_empty())
}

fn callback(raw: &str) -> Option<String> {
    let (base, query) = raw.split_once('?')?;
    if base != format!("{}:/oauth/callback", scheme()) || query.contains('#') {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    let count = |name: &str| {
        url.query_pairs()
            .filter(|(k, v)| k == name && !v.is_empty())
            .count()
    };
    (count("state") == 1 && count("code") + count("error") == 1).then(|| query.to_owned())
}

type Sender = oneshot::Sender<Option<String>>;
extern "C" fn finish(ctx: *mut c_void, raw: *const c_char) {
    // The AppKit session returns ownership once, including on cancellation.
    let sender = unsafe { Box::from_raw(ctx.cast::<Sender>()) };
    let result = if raw.is_null() {
        None
    } else {
        unsafe { CStr::from_ptr(raw) }
            .to_str()
            .ok()
            .and_then(callback)
    };
    let _ = sender.send(result);
}

extern "C" {
    fn plyr_authenticate(
        window: *mut c_void,
        url: *const c_char,
        scheme: *const c_char,
        ctx: *mut c_void,
        reply: extern "C" fn(*mut c_void, *const c_char),
    );
}

#[tauri::command]
pub async fn authenticate(window: tauri::WebviewWindow, url: String) -> Result<String, ()> {
    let source = window.url().map_err(|_| ())?;
    let target = Url::parse(&url).map_err(|_| ())?;
    if !super::allow_navigation(&source) || !valid_request(&target) {
        return Err(());
    }
    let url = CString::new(target.as_str()).map_err(|_| ())?;
    let scheme = CString::new(scheme()).map_err(|_| ())?;
    let (tx, rx) = oneshot::channel::<Option<String>>();
    let player = window.clone();
    window
        .run_on_main_thread(move || {
            if let Ok(parent) = player.ns_window() {
                unsafe {
                    plyr_authenticate(
                        parent,
                        url.as_ptr(),
                        scheme.as_ptr(),
                        Box::into_raw(Box::new(tx)).cast(),
                        finish,
                    )
                };
            }
        })
        .map_err(|_| ())?;
    rx.await.map_err(|_| ())?.ok_or(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_native_pushed_requests_go_to_the_browser() {
        let url = format!(
            "https://id.example/oauth/authorize?client_id={}&request_uri=urn:example",
            client()
        );
        assert!(valid_request(&url.parse().unwrap()));
        for invalid in [
            url.replace("https://id", "http://id"),
            url.replace("native-", ""),
            url.replace("request_uri", "other"),
            format!("{url}&client_id=other"),
        ] {
            assert!(!valid_request(&invalid.parse().unwrap()));
        }
    }

    #[test]
    fn sign_in_as_plyr_fm_by_default() {
        assert_eq!(SITE, "https://plyr.fm");
        assert_eq!(
            client(),
            "https://plyr.fm/oauth-native-client-metadata.json"
        );
        assert_eq!(scheme(), "fm.plyr");
    }

    #[test]
    fn pass_only_native_callback_parameters_to_the_sdk() {
        let base = format!("{}:/oauth/callback", scheme());
        for query in [
            "state=a&code=b%2Bc&iss=https%3A%2F%2Fid.example",
            "state=a&error=access_denied",
        ] {
            assert_eq!(callback(&format!("{base}?{query}")).as_deref(), Some(query));
        }
        for raw in [
            "other:/oauth/callback?state=a&code=b".to_owned(),
            format!("{}://other/oauth/callback?state=a&code=b", scheme()),
            format!("{base}?code=b"),
            format!("{base}?state=a&code=b#error"),
        ] {
            assert_eq!(callback(&raw), None);
        }
    }
}
