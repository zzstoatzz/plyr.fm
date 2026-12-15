use std::ffi::{c_char, c_void, CStr, CString};
use tauri::Url;
use tokio::sync::oneshot;

const SCHEME: &str = "fm.plyr.next";
const CLIENT: &str = "https://next.plyr.fm/oauth-native-client-metadata.json";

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
        && one("client_id").as_deref() == Some(CLIENT)
        && one("request_uri").is_some_and(|uri| !uri.is_empty())
}

fn callback(raw: &str) -> Option<String> {
    let (base, query) = raw.split_once('?')?;
    if base != format!("{SCHEME}:/oauth/callback") || query.contains('#') {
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
    let scheme = CString::new(SCHEME).map_err(|_| ())?;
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
            "https://id.example/oauth/authorize?client_id={CLIENT}&request_uri=urn:example"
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
    fn pass_only_native_callback_parameters_to_the_sdk() {
        let base = "fm.plyr.next:/oauth/callback";
        for query in [
            "state=a&code=b%2Bc&iss=https%3A%2F%2Fid.example",
            "state=a&error=access_denied",
        ] {
            assert_eq!(callback(&format!("{base}?{query}")).as_deref(), Some(query));
        }
        for raw in [
            "other:/oauth/callback?state=a&code=b",
            "fm.plyr.next://other/oauth/callback?state=a&code=b",
            "fm.plyr.next:/oauth/callback?code=b",
            "fm.plyr.next:/oauth/callback?state=a&code=b#error",
        ] {
            assert_eq!(callback(raw), None);
        }
    }
}
