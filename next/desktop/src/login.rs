use crate::{Player, catalog, home::Page};
use gpui::{AppContext, Context};
use smol::{
    Timer, channel, future,
    io::BufReader,
    prelude::*,
    process::{Command, Stdio},
};
use std::{
    ffi::{CStr, CString, c_char, c_void},
    time::Duration,
};

type Reply = extern "C" fn(*mut c_void, *const c_char);
unsafe extern "C" {
    fn plyr_prompt(ctx: *mut c_void, reply: Reply, search: bool);
    fn plyr_authorize(
        url: *const c_char,
        scheme: *const c_char,
        handle: *const c_char,
        ctx: *mut c_void,
        reply: Reply,
    );
}

extern "C" fn reply(ctx: *mut c_void, value: *const c_char) {
    let sender = unsafe { Box::from_raw(ctx.cast::<channel::Sender<String>>()) };
    if !value.is_null() {
        let _ = sender.try_send(
            unsafe { CStr::from_ptr(value) }
                .to_string_lossy()
                .into_owned(),
        );
    }
}

fn prompt(search: bool) -> channel::Receiver<String> {
    let (sender, receiver) = channel::bounded::<String>(1);
    unsafe { plyr_prompt(Box::into_raw(Box::new(sender)).cast(), reply, search) };
    receiver
}

async fn authorize(url: &str, scheme: &str, handle: &str) -> Option<String> {
    let (url, scheme, handle) = (
        CString::new(url).ok()?,
        CString::new(scheme).ok()?,
        CString::new(handle).ok()?,
    );
    let (sender, receiver) = channel::bounded::<String>(1);
    unsafe {
        plyr_authorize(
            url.as_ptr(),
            scheme.as_ptr(),
            handle.as_ptr(),
            Box::into_raw(Box::new(sender)).cast(),
            reply,
        )
    };
    receiver.recv().await.ok()
}

#[derive(serde::Deserialize)]
struct Response {
    url: Option<String>,
    scheme: Option<String>,
    did: Option<String>,
    error: Option<bool>,
}

async fn response(
    lines: &mut smol::io::Lines<BufReader<smol::process::ChildStdout>>,
) -> Option<Response> {
    let line = future::race(async { lines.next().await?.ok() }, async {
        Timer::after(Duration::from_secs(30)).await;
        None
    })
    .await?;
    let response: Response = serde_json::from_str(&line).ok()?;
    (!response.error.unwrap_or(false)).then_some(response)
}

async fn session(op: &str, handle: &str) -> Result<Option<String>, &'static str> {
    let failed = "account unavailable · retry";
    let mut child = Command::new(catalog::bun())
        .arg(catalog::script("auth").ok_or(failed)?)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| failed)?;
    let mut input = child.stdin.take().ok_or(failed)?;
    let mut lines = BufReader::new(child.stdout.take().ok_or(failed)?).lines();
    let request = serde_json::json!({"op":op,"handle":handle});
    input
        .write_all(format!("{request}\n").as_bytes())
        .await
        .map_err(|_| failed)?;
    let first = response(&mut lines).await.ok_or(if op == "login" {
        "check your handle · retry"
    } else {
        failed
    })?;
    if op != "login" {
        return Ok(first.did);
    }
    let callback = authorize(
        &first.url.ok_or(failed)?,
        &first.scheme.ok_or(failed)?,
        handle,
    )
    .await
    .ok_or("sign-in cancelled")?;
    if callback.contains(['\r', '\n']) {
        return Err(failed);
    }
    input
        .write_all(format!("{callback}\n").as_bytes())
        .await
        .map_err(|_| failed)?;
    let did = response(&mut lines)
        .await
        .and_then(|r| r.did)
        .ok_or("sign-in expired · retry")?;
    Ok(Some(did))
}

impl Player {
    pub fn search(&mut self, cx: &mut Context<Self>) {
        let query = prompt(true);
        cx.spawn(async move |this, cx| {
            if let Ok(term) = query.recv().await {
                if !term.trim().is_empty() {
                    this.update(cx, |p, cx| {
                        p.browse(Page::Search(term.trim().to_owned()), cx)
                    })
                    .ok();
                }
            }
        })
        .detach();
    }

    pub fn account(&mut self, op: &'static str, cx: &mut Context<Self>) {
        if self.signing {
            return;
        }
        self.signing = true;
        self.notice = "";
        let handle = (op == "login").then(|| prompt(false));
        cx.spawn(async move |this, cx| {
            let result = match handle {
                Some(input) => match input.recv().await {
                    Ok(handle) => session(op, handle.trim()).await,
                    Err(_) => Err(""),
                },
                None => session(op, "").await,
            };
            this.update(cx, |p, cx| {
                p.signing = false;
                match result {
                    Ok(did) => {
                        p.did = did;
                        if op == "logout" {
                            crate::audio::stop();
                            p.generation += 1;
                            p.tracks.clear();
                            p.order.clear();
                            p.covers.clear();
                            p.queue_open = false;
                            p.index = 0;
                            p.state = crate::State::Ready;
                            p.browse(Page::Home, cx);
                        } else if op == "login" || p.page == Page::Library {
                            p.browse(Page::Library, cx);
                        }
                    }
                    Err(message) => p.notice = message,
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }
}
