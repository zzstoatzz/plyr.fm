mod audio;
mod catalog;
mod queue;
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
    cover: Option<Arc<Image>>,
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
            cover: None,
            focus,
            scroll: ScrollHandle::new(),
        };
        player.load(cx);
        player
    }

    fn load(&mut self, cx: &mut Context<Self>) {
        self.message = view::LOADING;
        let task = cx.background_spawn(async { catalog::query::<Vec<Track>>(None) });
        cx.spawn(async move |this, cx| {
            let result = task.await;
            this.update(cx, |player, cx| {
                match result {
                    Some(tracks) if !tracks.is_empty() => {
                        player.order = (0..tracks.len()).collect();
                        player.tracks = tracks;
                        player.select(0, false, cx);
                    }
                    Some(_) => player.message = "no public tracks right now",
                    None => player.message = "couldn’t load tracks",
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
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
        self.cover = None;
        if let Some(url) = track.cover.clone() {
            let task = cx.background_spawn(async move { catalog::cover(url) });
            cx.spawn(async move |this, cx| {
                let cover = task.await;
                this.update(cx, |player, cx| {
                    if player.generation == generation {
                        player.cover = cover;
                        cx.notify();
                    }
                })
                .ok();
            })
            .detach();
        }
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
        cx.on_window_closed(|cx, _| cx.quit()).detach();
        let bounds = Bounds::centered(None, size(px(940.), px(610.)), cx);
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_min_size: Some(size(px(780.), px(520.))),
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
