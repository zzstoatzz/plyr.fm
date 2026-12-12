use crate::{Player, State, queue::Edit};
use gpui::{prelude::*, *};
use std::{cell::Cell, rc::Rc};

const ACCENT: u32 = 0xb4cfff;
const MUTED: u32 = 0xa5a5ad;
const PANEL: u32 = 0x141414;
pub const LOADING: &str = "finding new tracks…";

fn clock(seconds: f64) -> String {
    let s = seconds as u64;
    format!("{}:{:02}", s / 60, s % 60)
}

fn button_base(name: &'static str, label: &'static str) -> Stateful<Div> {
    div()
        .id(name)
        .flex()
        .justify_center()
        .items_center()
        .h(px(40.))
        .px_4()
        .rounded_full()
        .bg(rgb(0x242424))
        .cursor_pointer()
        .child(label)
}

fn button(name: &'static str, label: &'static str) -> Stateful<Div> {
    button_base(name, label).hover(|s| s.bg(rgb(0x383838)))
}

fn play_button(label: &'static str) -> Stateful<Div> {
    button_base("play", label)
        .w(px(88.))
        .bg(rgb(ACCENT))
        .text_color(rgb(PANEL))
        .hover(|s| s.bg(rgb(0xd4e4ff)))
}

impl Player {
    fn deck(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let track = &self.tracks[self.order[self.index]];
        let seek_bounds = Rc::new(Cell::new(Bounds::<Pixels>::default()));
        let measure = seek_bounds.clone();
        let fraction = if self.duration > 0. {
            (self.elapsed / self.duration).clamp(0., 1.)
        } else {
            0.
        };
        let label = match self.state {
            State::Playing => "pause",
            State::Failed => "retry",
            State::Loading => "cancel",
            State::Ended => "replay",
            _ => "play",
        };
        let cover = div()
            .size(px(260.))
            .rounded_xl()
            .overflow_hidden()
            .bg(rgb(0x222831))
            .flex()
            .items_center()
            .justify_center()
            .text_color(rgb(ACCENT))
            .text_3xl();
        let cover = match &self.cover {
            Some(image) => cover.child(img(image.clone()).size_full().object_fit(ObjectFit::Cover)),
            None => cover.child("plyr.fm"),
        };
        div()
            .flex()
            .flex_col()
            .flex_none()
            .items_center()
            .justify_center()
            .w(px(324.))
            .gap_3()
            .bg(rgb(PANEL))
            .child(cover)
            .child(
                div()
                    .w(px(260.))
                    .child(
                        div()
                            .truncate()
                            .font_weight(FontWeight::BOLD)
                            .text_lg()
                            .child(track.title.clone()),
                    )
                    .child(
                        div()
                            .truncate()
                            .text_sm()
                            .text_color(rgb(MUTED))
                            .child(track.artist.clone()),
                    ),
            )
            .child(
                div()
                    .w(px(260.))
                    .child(
                        div()
                            .on_children_prepainted(move |bounds, _, _| {
                                if let Some(bar) = bounds.first() {
                                    measure.set(*bar)
                                }
                            })
                            .id("seek")
                            .py_2()
                            .cursor_pointer()
                            .on_click(cx.listener(move |p, e: &ClickEvent, _, cx| {
                                let bounds = seek_bounds.get();
                                let fraction =
                                    (e.position().x - bounds.origin.x) / bounds.size.width;
                                p.seek(f64::from(fraction) * p.duration, cx);
                            }))
                            .child(
                                div()
                                    .flex()
                                    .h(px(5.))
                                    .rounded_full()
                                    .bg(rgb(0x393939))
                                    .child(
                                        div()
                                            .h_full()
                                            .rounded_full()
                                            .bg(rgb(ACCENT))
                                            .w(relative(fraction as f32)),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .mt_1()
                            .flex()
                            .justify_between()
                            .text_xs()
                            .text_color(rgb(MUTED))
                            .child(clock(self.elapsed))
                            .child(match self.state {
                                State::Loading => "connecting…",
                                State::Failed => "can’t play track",
                                _ => "",
                            })
                            .child(clock(self.duration)),
                    ),
            )
            .child(
                div()
                    .flex()
                    .gap_2()
                    .items_center()
                    .child(
                        button("prev", "prev")
                            .when(self.index == 0, |s| s.opacity(0.35).cursor_default())
                            .on_click(cx.listener(|p, _, _, cx| {
                                if p.index > 0 {
                                    p.select(p.index - 1, true, cx)
                                }
                            })),
                    )
                    .child(play_button(label).on_click(cx.listener(|p, _, _, cx| p.toggle(cx))))
                    .child(
                        button("next", "next")
                            .when(self.index + 1 == self.order.len(), |s| {
                                s.opacity(0.35).cursor_default()
                            })
                            .on_click(cx.listener(|p, _, _, cx| p.select(p.index + 1, true, cx))),
                    ),
            )
            .child(
                div()
                    .text_xs()
                    .text_color(rgb(MUTED))
                    .child("space  play / pause       ←  →  seek 10s"),
            )
    }

    fn queue(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let rows = self.order.iter().enumerate().map(|(i, &slot)| {
            let t = &self.tracks[slot];
            let selected = self.index == i;
            div()
                .id(("track", i))
                .flex()
                .flex_none()
                .items_center()
                .gap_3()
                .px_3()
                .h(px(60.))
                .rounded_lg()
                .cursor_pointer()
                .when(selected, |s| s.bg(rgb(0x1a263b)).text_color(rgb(ACCENT)))
                .when(!selected, |s| s.hover(|s| s.bg(rgb(0x202020))))
                .child(
                    div()
                        .text_xs()
                        .text_color(rgb(if selected { ACCENT } else { MUTED }))
                        .w(px(20.))
                        .child(format!("{:02}", i + 1)),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(
                            div()
                                .truncate()
                                .font_weight(FontWeight::MEDIUM)
                                .child(t.title.clone()),
                        )
                        .child(
                            div()
                                .truncate()
                                .text_sm()
                                .text_color(rgb(MUTED))
                                .child(t.artist.clone()),
                        ),
                )
                .child(
                    div()
                        .text_xs()
                        .text_color(rgb(MUTED))
                        .child(t.duration.map(clock).unwrap_or_default()),
                )
                .when(i > self.index + 1, |row| {
                    row.child(
                        div()
                            .id(("next", i))
                            .text_xs()
                            .text_color(rgb(ACCENT))
                            .px_2()
                            .py_1()
                            .rounded_md()
                            .hover(|s| s.bg(rgb(0x303845)))
                            .child("play next")
                            .on_click(cx.listener(move |p, _, _, cx| {
                                cx.stop_propagation();
                                p.edit(Edit::Next { at: i }, cx);
                            })),
                    )
                })
                .when(i == self.index + 1, |row| {
                    row.child(
                        div()
                            .text_xs()
                            .text_color(rgb(ACCENT))
                            .px_2()
                            .child("up next"),
                    )
                })
                .when(i > self.index, |row| {
                    row.child(
                        div()
                            .id(("remove", i))
                            .text_lg()
                            .text_color(rgb(MUTED))
                            .px_2()
                            .rounded_md()
                            .hover(|s| s.bg(rgb(0x383838)).text_color(rgb(0xffffff)))
                            .child("×")
                            .on_click(cx.listener(move |p, _, _, cx| {
                                cx.stop_propagation();
                                p.edit(Edit::Remove { at: i }, cx);
                            })),
                    )
                })
                .on_click(cx.listener(move |p, _, _, cx| {
                    if p.index == i {
                        p.toggle(cx)
                    } else {
                        p.select(i, true, cx)
                    }
                }))
        });
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_w_0()
            .px_4()
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .p_3()
                    .child(
                        div()
                            .child(div().text_lg().font_weight(FontWeight::BOLD).child("queue"))
                            .child(div().text_xs().text_color(rgb(MUTED)).child(
                                if self.queue_error {
                                    "edit failed · try again".to_owned()
                                } else {
                                    format!("{} remaining", self.order.len() - self.index - 1)
                                },
                            )),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .text_sm()
                            .when(self.order.len() > self.index + 2, |bar| {
                                bar.child(
                                    button("shuffle", "shuffle").on_click(
                                        cx.listener(|p, _, _, cx| p.edit(Edit::Shuffle, cx)),
                                    ),
                                )
                            })
                            .child(
                                button("restore", "restore")
                                    .on_click(cx.listener(|p, _, _, cx| p.edit(Edit::Restore, cx))),
                            ),
                    ),
            )
            .child(
                div()
                    .id("list")
                    .flex_1()
                    .overflow_y_scroll()
                    .track_scroll(&self.scroll)
                    .children(rows),
            )
    }
}

impl Render for Player {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let root = div()
            .size_full()
            .flex()
            .text_color(rgb(0xe8e8e8))
            .text_size(px(15.))
            .bg(rgb(0x0a0a0a))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|p, e: &KeyDownEvent, window, cx| {
                match e.keystroke.key.as_str() {
                    "space" if !p.tracks.is_empty() => p.toggle(cx),
                    "left" => p.seek(p.elapsed - 10., cx),
                    "right" => p.seek(p.elapsed + 10., cx),
                    "q" if e.keystroke.modifiers.platform => cx.quit(),
                    "w" if e.keystroke.modifiers.platform => window.remove_window(),
                    _ => {}
                }
            }));
        if self.tracks.is_empty() {
            return root
                .flex_col()
                .gap_3()
                .items_center()
                .justify_center()
                .child(self.message)
                .when(self.message != LOADING, |s| {
                    s.child(
                        button("retry", "try again")
                            .on_click(cx.listener(|p, _, _, cx| p.load(cx))),
                    )
                });
        }
        root.child(self.deck(cx)).child(self.queue(cx))
    }
}

#[cfg(test)]
mod tests {
    use super::{clock, play_button};

    #[test]
    fn build_play_button_without_duplicate_hover_style() {
        let _button = play_button("play");
    }

    #[test]
    fn clock_handles_long_sets() {
        assert_eq!(clock(0.), "0:00");
        assert_eq!(clock(3663.9), "61:03");
    }
}
