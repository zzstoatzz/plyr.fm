mod audio;
mod catalog;
mod home;
mod login;
mod queue;
mod queue_panel;
mod view;

use audio::State;
use catalog::Track;
use gpui::{prelude::*, *};
use std::{sync::Arc, time::Duration};

struct Player {
    tracks: Vec<Track>,
    order: Vec<usize>,
    worker: Option<queue::Worker>,
    editing: bool,
    queue_error: bool,
    message: &'static str,
    index: usize,
    generation: u64,
    state: State,
    elapsed: f64,
    duration: f64,
    feed: home::Feed,
    page: home::Page,
    revision: u64,
    covers: std::collections::HashMap<String, Arc<Image>>,
    queue_open: bool,
    collapsed: bool,
    signing: bool,
    did: Option<String>,
    notice: &'static str,
    volume: f32,
    focus: FocusHandle,
    scroll: ScrollHandle,
}

impl Player {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        let mut player = Self {
            tracks: vec![],
            order: vec![],
            worker: None,
            editing: false,
            queue_error: false,
            message: "",
            index: 0,
            generation: 0,
            state: State::Ready,
            elapsed: 0.,
            duration: 0.,
            feed: home::Feed::default(),
            page: home::Page::Home,
            revision: 0,
            covers: Default::default(),
            queue_open: false,
            collapsed: false,
            signing: false,
            did: None,
            notice: "",
            volume: 1.,
            focus,
            scroll: ScrollHandle::new(),
        };
        player.browse(home::Page::Home, cx);
        player.account("restore", cx);
        player
    }

    fn select(&mut self, index: usize, play: bool, cx: &mut Context<Self>) {
        let Some(track) = self.order.get(index).map(|&slot| &self.tracks[slot]) else {
            return;
        };
        audio::stop();
        self.generation += 1;
        let generation = self.generation;
        self.index = index;
        self.scroll.scroll_to_item(index);
        self.elapsed = 0.;
        self.duration = track.duration.unwrap_or_default();
        self.state = State::Ready;
        cx.notify();
        if !play {
            return;
        }
        self.state = State::Loading;
        let id = track.id.clone();
        let task = cx.background_spawn(async move { catalog::query::<String>(Some(id)) });
        cx.spawn(async move |this, cx| {
            let url = task.await;
            let started = this.update(cx, |player, cx| {
                if player.generation != generation {
                    return false;
                }
                player.state = url.as_deref().map(audio::start).unwrap_or(State::Failed);
                audio::volume(player.volume);
                cx.notify();
                player.state == State::Loading
            });
            if !matches!(started, Ok(true)) {
                return;
            }
            loop {
                cx.background_executor()
                    .timer(Duration::from_millis(250))
                    .await;
                if !matches!(
                    this.update(cx, |player, cx| {
                        if player.generation != generation {
                            return false;
                        }
                        player.tick(cx)
                    }),
                    Ok(true)
                ) {
                    break;
                }
            }
        })
        .detach();
    }

    fn tick(&mut self, cx: &mut Context<Self>) -> bool {
        if self.state == State::Paused {
            return true;
        }
        let (state, elapsed, duration) = audio::snapshot();
        self.elapsed = elapsed;
        if duration.is_finite() && duration > 0. {
            self.duration = duration
        }
        self.state = state;
        cx.notify();
        if state == State::Ended {
            audio::stop();
            self.elapsed = self.duration;
            self.select(self.index + 1, true, cx);
            return false;
        }
        state != State::Failed
    }

    fn toggle(&mut self, cx: &mut Context<Self>) {
        match self.state {
            State::Playing => {
                audio::pause(true);
                self.state = State::Paused;
            }
            State::Paused => {
                audio::pause(false);
                self.state = State::Loading;
            }
            State::Loading => {
                audio::stop();
                self.generation += 1;
                self.state = State::Ready;
            }
            _ => self.select(self.index, true, cx),
        }
        cx.notify();
    }

    fn seek(&mut self, seconds: f64, cx: &mut Context<Self>) {
        if matches!(self.state, State::Playing | State::Paused) && self.duration > 0. {
            self.elapsed = seconds.clamp(0., self.duration);
            audio::seek(self.elapsed);
            cx.notify();
        }
    }
}

fn main() {
    gpui_platform::application().run(|cx| {
        cx.text_system()
            .add_fonts(vec![
                include_bytes!("../../web/static/fonts/ComicNeue-Regular.ttf")
                    .as_slice()
                    .into(),
                include_bytes!("../../web/static/fonts/ComicNeue-Bold.ttf")
                    .as_slice()
                    .into(),
            ])
            .expect("bundled typeface");
        cx.on_window_closed(|cx, _| cx.quit()).detach();
        let bounds = Bounds::centered(None, size(px(1240.), px(720.)), cx);
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_min_size: Some(size(px(820.), px(520.))),
                titlebar: Some(TitlebarOptions {
                    title: Some("plyr.fm".into()),
                    ..Default::default()
                }),
                ..Default::default()
            },
            |window, cx| cx.new(|cx| Player::new(window, cx)),
        )
        .detach_and_log_err(cx);
        cx.activate(true);
    });
}
