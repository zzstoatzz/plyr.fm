use crate::{
    Player,
    queue::Edit,
    view::{ACCENT, MUTED, clock},
};
use gpui::{prelude::*, *};
fn button(name: &'static str, label: &'static str) -> Stateful<Div> {
    div()
        .id(name)
        .flex()
        .justify_center()
        .items_center()
        .h(px(32.))
        .px_3()
        .rounded_full()
        .bg(rgb(0x242424))
        .cursor_pointer()
        .hover(|s| s.bg(rgb(0x383838)))
        .child(label)
}

impl Player {
    pub fn queue(&self, cx: &mut Context<Self>) -> impl IntoElement {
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
                .child(self.art(t, 34.))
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
            .w(px(400.))
            .flex_none()
            .border_l_1()
            .border_color(rgb(0x282828))
            .px_2()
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
