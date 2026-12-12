use crate::{Player, State, audio, home::Page};
use gpui::{prelude::*, *};
use std::{cell::Cell, rc::Rc};

pub const ACCENT: u32 = 0x6a9fff;
pub const MUTED: u32 = 0xb0b0b0;
pub const PANEL: u32 = 0x141414;
const LINE: u32 = 0x282828;

pub fn clock(seconds: f64) -> String {
    let s = seconds as u64;
    format!("{}:{:02}", s / 60, s % 60)
}

pub fn icon(name: &str, side: f32) -> Svg {
    let source = include_str!("../../web/src/lib/ui/Icon.svelte");
    let path = source
        .split_once(&format!("\t{name}: '"))
        .and_then(|(_, s)| s.split_once('\''))
        .map(|(p, _)| p)
        .unwrap_or_default();
    let size = if name.starts_with("ph_") { 256 } else { 24 };
    let style = if size == 256 || matches!(name, "play" | "pause") {
        "fill='black'"
    } else {
        "fill='none' stroke='black' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'"
    };
    let content = format!(
        "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 {size} {size}'><path {style} d='{path}'/></svg>"
    );
    svg()
        .text_color(rgb(0xe8e8e8))
        .data(content.as_bytes())
        .size(px(side))
        .flex_none()
}

fn control(id: &'static str, name: &str) -> Stateful<Div> {
    div()
        .id(id)
        .flex()
        .items_center()
        .justify_center()
        .size(px(32.))
        .rounded_full()
        .cursor_pointer()
        .hover(|s| s.text_color(rgb(ACCENT)))
        .child(icon(name, 19.))
}

fn meter(
    id: &'static str,
    fraction: f64,
    apply: fn(&mut Player, f64, &mut Context<Player>),
    cx: &mut Context<Player>,
) -> impl IntoElement {
    let bounds = Rc::new(Cell::new(Bounds::<Pixels>::default()));
    let measure = bounds.clone();
    div()
        .on_children_prepainted(move |items, _, _| {
            if let Some(bar) = items.first() {
                measure.set(*bar)
            }
        })
        .id(id)
        .flex_1()
        .py_2()
        .cursor_pointer()
        .on_click(cx.listener(move |p, e: &ClickEvent, _, cx| {
            let bar = bounds.get();
            let part = (e.position().x - bar.origin.x) / bar.size.width;
            apply(p, f64::from(part.clamp(0., 1.)), cx);
        }))
        .child(
            div().h(px(4.)).rounded_full().bg(rgb(0x393939)).child(
                div()
                    .h_full()
                    .rounded_full()
                    .bg(rgb(ACCENT))
                    .w(relative(fraction.clamp(0., 1.) as f32)),
            ),
        )
}

impl Player {
    fn set_volume(&mut self, level: f64, cx: &mut Context<Self>) {
        self.volume = level as f32;
        audio::volume(self.volume);
        cx.notify();
    }

    fn dock(&self, track: &crate::catalog::Track, cx: &mut Context<Self>) -> Div {
        let fraction = if self.duration > 0. {
            self.elapsed / self.duration
        } else {
            0.
        };
        let subtitle = match self.state {
            State::Loading => "connecting…".to_string(),
            State::Failed => "can’t play · retry".to_string(),
            _ => track.artist.clone(),
        };
        let play = match self.state {
            State::Playing => "pause",
            State::Loading => "x",
            _ => "play",
        };
        div()
            .flex()
            .flex_none()
            .h(px(76.))
            .items_center()
            .px_5()
            .border_t_1()
            .border_color(rgb(LINE))
            .bg(rgb(PANEL))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_3()
                    .w(relative(0.3))
                    .min_w_0()
                    .child(self.art(track, 48.))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(
                                div()
                                    .truncate()
                                    .font_weight(FontWeight::BOLD)
                                    .child(track.title.clone()),
                            )
                            .child(
                                div()
                                    .text_sm()
                                    .truncate()
                                    .text_color(rgb(MUTED))
                                    .child(subtitle),
                            ),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .items_center()
                    .flex_1()
                    .px_3()
                    .child(
                        div()
                            .flex()
                            .gap_3()
                            .items_center()
                            .child(
                                control("prev", "prev")
                                    .when(self.index == 0, |s| s.opacity(0.35))
                                    .on_click(cx.listener(|p, _, _, cx| {
                                        if p.index > 0 {
                                            p.select(p.index - 1, true, cx)
                                        }
                                    })),
                            )
                            .child(
                                div()
                                    .id("play")
                                    .flex()
                                    .size(px(34.))
                                    .rounded_full()
                                    .bg(rgb(0xe8e8e8))
                                    .text_color(rgb(0x0a0a0a))
                                    .items_center()
                                    .justify_center()
                                    .cursor_pointer()
                                    .hover(|s| s.bg(rgb(ACCENT)))
                                    .child(icon(play, 21.).text_color(rgb(0x0a0a0a)))
                                    .on_click(cx.listener(|p, _, _, cx| p.toggle(cx))),
                            )
                            .child(
                                control("next", "next")
                                    .when(self.index + 1 == self.order.len(), |s| s.opacity(0.35))
                                    .on_click(
                                        cx.listener(|p, _, _, cx| p.select(p.index + 1, true, cx)),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .w_full()
                            .text_xs()
                            .text_color(rgb(MUTED))
                            .child(clock(self.elapsed))
                            .child(meter(
                                "seek",
                                fraction,
                                |p, f, cx| p.seek(f * p.duration, cx),
                                cx,
                            ))
                            .child(clock(self.duration)),
                    ),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_end()
                    .gap_2()
                    .w(relative(0.3))
                    .child(
                        control("queue", "queue")
                            .when(self.queue_open, |s| s.text_color(rgb(ACCENT)))
                            .on_click(cx.listener(|p, _, _, cx| {
                                p.queue_open = !p.queue_open;
                                cx.notify()
                            })),
                    )
                    .child(
                        control("volume", if self.volume > 0. { "volume" } else { "mute" })
                            .on_click(cx.listener(|p, _, _, cx| {
                                p.set_volume(if p.volume > 0. { 0. } else { 1. }, cx)
                            })),
                    )
                    .child(div().w(px(90.)).flex().child(meter(
                        "level",
                        self.volume.into(),
                        Self::set_volume,
                        cx,
                    ))),
            )
    }

    fn sidebar(&self, small: bool, cx: &mut Context<Self>) -> Div {
        let link = |name: &'static str, symbol: &str, active: bool| {
            div()
                .id(name)
                .flex()
                .items_center()
                .gap_3()
                .px_3()
                .rounded_lg()
                .h(px(40.))
                .cursor_pointer()
                .when(active, |s| {
                    s.bg(rgb(0x192132))
                        .text_color(rgb(ACCENT))
                        .font_weight(FontWeight::BOLD)
                })
                .when(!active, |s| s.hover(|s| s.bg(rgb(0x202020))))
                .child(icon(symbol, 20.).text_color(rgb(if active { ACCENT } else { 0xe8e8e8 })))
                .when(!small, |s| s.child(name))
        };
        let mut nav = div()
            .flex()
            .flex_col()
            .flex_none()
            .gap_1()
            .p_3()
            .border_r_1()
            .border_color(rgb(LINE))
            .w(px(if small { 72. } else { 212. }))
            .bg(rgb(0x0d0d0d))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .px_1()
                    .h(px(48.))
                    .mb_2()
                    .when(!small, |s| {
                        s.child(
                            div()
                                .flex()
                                .items_center()
                                .gap_3()
                                .child(div().text_color(rgb(ACCENT)).text_xl().child("✳"))
                                .child(
                                    div()
                                        .font_weight(FontWeight::BOLD)
                                        .text_size(px(24.))
                                        .child("plyr.fm"),
                                ),
                        )
                    })
                    .child(
                        control("collapse", "sidebar").on_click(cx.listener(|p, _, _, cx| {
                            p.collapsed = !p.collapsed;
                            cx.notify()
                        })),
                    ),
            )
            .child(
                link("search", "ph_search", matches!(self.page, Page::Search(_)))
                    .bg(rgb(0x1a1a1a))
                    .mb_2()
                    .when(!small, |s| {
                        s.child(div().flex_1())
                            .child(div().text_xs().text_color(rgb(MUTED)).child("⌘K"))
                    })
                    .on_click(cx.listener(|p, _, _, cx| p.search(cx))),
            )
            .child(
                link("home", "ph_home_f", self.page == Page::Home)
                    .on_click(cx.listener(|p, _, _, cx| p.browse(Page::Home, cx))),
            )
            .child(
                link("library", "ph_library", self.page == Page::Library)
                    .on_click(cx.listener(|p, _, _, cx| p.browse(Page::Library, cx))),
            )
            .when(!small, |s| {
                s.child(
                    div()
                        .mt_4()
                        .px_3()
                        .text_sm()
                        .text_color(rgb(MUTED))
                        .child("explore"),
                )
            });
        for (name, symbol) in [
            ("radio", "ph_radio"),
            ("atlas", "ph_atlas"),
            ("stats", "ph_stats"),
        ] {
            nav = nav.child(
                link(name, symbol, false)
                    .when(!small, |s| {
                        s.child(div().flex_1())
                            .child(div().text_xs().text_color(rgb(MUTED)).child("↗"))
                    })
                    .on_click(move |_, _, cx| cx.open_url(&format!("https://next.plyr.fm/{name}"))),
            );
        }
        let signed = self.did.is_some();
        nav.child(div().flex_1())
            .when(!self.notice.is_empty(), |s| {
                s.child(div().text_sm().px_2().child(self.notice))
            })
            .when(!small && signed, |s| {
                s.child(
                    div()
                        .px_3()
                        .truncate()
                        .text_sm()
                        .text_color(rgb(MUTED))
                        .child(
                            self.feed
                                .handle
                                .clone()
                                .or_else(|| self.did.clone())
                                .unwrap_or_default(),
                        ),
                )
            })
            .child(
                link(
                    if self.signing {
                        "connecting…"
                    } else if signed {
                        "sign out"
                    } else {
                        "sign in"
                    },
                    "ph_user",
                    false,
                )
                .on_click(cx.listener(move |p, _, _, cx| {
                    p.account(if signed { "logout" } else { "login" }, cx)
                })),
            )
    }
}
impl Render for Player {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let width = f32::from(window.viewport_size().width);
        let small = self.collapsed || (self.queue_open && width < 1100.);
        let content =
            width - if small { 72. } else { 212. } - if self.queue_open { 400. } else { 0. };
        let body = div()
            .flex()
            .flex_1()
            .min_h_0()
            .child(self.sidebar(small, cx))
            .child(self.home(content, cx))
            .when(self.queue_open, |r| r.child(self.queue(cx)));
        div()
            .size_full()
            .flex()
            .flex_col()
            .font_family("Comic Neue")
            .text_size(px(16.))
            .bg(rgb(0x0a0a0a))
            .text_color(rgb(0xe8e8e8))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|p, e: &KeyDownEvent, window, cx| {
                match e.keystroke.key.as_str() {
                    "space" if !p.tracks.is_empty() => p.toggle(cx),
                    "left" => p.seek(p.elapsed - 10., cx),
                    "right" => p.seek(p.elapsed + 10., cx),
                    "escape" => {
                        p.queue_open = false;
                        cx.notify()
                    }
                    "k" if e.keystroke.modifiers.platform => p.search(cx),
                    "b" if e.keystroke.modifiers.platform => {
                        p.collapsed = !p.collapsed;
                        cx.notify()
                    }
                    "q" if e.keystroke.modifiers.platform => cx.quit(),
                    "w" if e.keystroke.modifiers.platform => window.remove_window(),
                    _ => {}
                }
            }))
            .child(body)
            .when_some(self.current(), |root, t| root.child(self.dock(t, cx)))
    }
}

#[cfg(test)]
mod tests {
    use super::{clock, control};
    #[test]
    fn build_play_button_without_duplicate_hover_style() {
        let _button = control("play", "play");
    }
    #[test]
    fn inline_svg_has_explicit_paint_color() {
        use gpui::Styled;
        assert!(super::icon("play", 22.).style().text.color.is_some());
    }
    #[test]
    fn clock_handles_long_sets() {
        assert_eq!(clock(0.), "0:00");
        assert_eq!(clock(3663.9), "61:03");
    }
}
