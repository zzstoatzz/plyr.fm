use crate::{
    Player,
    catalog::{self, Track},
    view::{ACCENT, MUTED, PANEL, clock, icon},
};
use gpui::{prelude::*, *};
use serde::Deserialize;

#[derive(Clone, PartialEq)]
pub enum Page {
    Home,
    Library,
    Search(String),
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Feed {
    latest: Vec<Track>,
    chart: Vec<Track>,
    featured: Vec<Track>,
    pub handle: Option<String>,
}

#[derive(Clone, Copy)]
enum Source {
    Latest,
    Chart,
    Featured,
}

impl Feed {
    fn list(&self, source: Source) -> &[Track] {
        match source {
            Source::Latest => &self.latest,
            Source::Chart => &self.chart,
            Source::Featured => &self.featured,
        }
    }
}

impl Player {
    pub fn browse(&mut self, page: Page, cx: &mut Context<Self>) {
        if page == Page::Library && self.did.is_none() {
            self.account("login", cx);
            return;
        }
        let request = match &page {
            Page::Home => "page:home".to_owned(),
            Page::Search(term) => format!("page:search:{term}"),
            Page::Library => format!("page:library:{}", self.did.as_deref().unwrap_or_default()),
        };
        self.page = page;
        self.revision += 1;
        let revision = self.revision;
        self.message = "loading…";
        self.feed = Feed::default();
        let task = cx.background_spawn(async move { catalog::query::<Feed>(Some(request)) });
        cx.spawn(async move |this, cx| {
            let result = task.await;
            this.update(cx, |p, cx| {
                if revision != p.revision {
                    return;
                }
                if let Some(feed) = result {
                    p.message = if feed.latest.is_empty() {
                        "no tracks found"
                    } else {
                        ""
                    };
                    p.feed = feed;
                    p.artwork(cx);
                } else {
                    p.message = "couldn’t load tracks"
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn artwork(&mut self, cx: &mut Context<Self>) {
        let revision = self.revision;
        let mut urls = Vec::new();
        for t in self
            .feed
            .featured
            .iter()
            .chain(&self.feed.latest)
            .chain(&self.feed.chart)
        {
            if let Some(url) = &t.cover {
                if !urls.contains(url) {
                    urls.push(url.clone())
                }
            }
        }
        self.covers.retain(|url, _| {
            urls.contains(url) || self.tracks.iter().any(|t| t.cover.as_ref() == Some(url))
        });
        urls.retain(|url| !self.covers.contains_key(url));
        for offset in 0..4 {
            let batch: Vec<_> = urls.iter().skip(offset).step_by(4).cloned().collect();
            cx.spawn(async move |this, cx| {
                for url in batch {
                    let src = url.clone();
                    let image = smol::unblock(move || catalog::cover(src)).await;
                    if !matches!(
                        this.update(cx, |p, cx| {
                            if p.revision != revision {
                                return false;
                            }
                            if let Some(image) = image {
                                p.covers.insert(url, image);
                                cx.notify()
                            }
                            true
                        }),
                        Ok(true)
                    ) {
                        break;
                    }
                }
            })
            .detach();
        }
    }

    fn start_list(&mut self, source: Source, slot: usize, cx: &mut Context<Self>) {
        let list = self.feed.list(source);
        let Some(track) = list.get(slot) else { return };
        if self.current().is_some_and(|t| t.id == track.id) {
            self.toggle(cx);
            return;
        }
        if self
            .tracks
            .iter()
            .map(|t| &t.id)
            .eq(list.iter().map(|t| &t.id))
        {
            if let Some(i) = self.order.iter().position(|&n| n == slot) {
                self.select(i, true, cx);
                return;
            }
        }
        self.tracks = list.to_vec();
        self.order = (0..list.len()).collect();
        self.select(slot, true, cx);
    }

    pub fn current(&self) -> Option<&Track> {
        self.order.get(self.index).and_then(|&n| self.tracks.get(n))
    }

    pub fn art(&self, t: &Track, side: f32) -> Div {
        let base = div()
            .flex_none()
            .size(px(side))
            .rounded_md()
            .overflow_hidden()
            .bg(rgb(0x202020))
            .flex()
            .items_center()
            .justify_center()
            .text_color(rgb(MUTED));
        match t.cover.as_ref().and_then(|url| self.covers.get(url)) {
            Some(image) => base.child(
                img(image.clone())
                    .size_full()
                    .rounded_md()
                    .object_fit(ObjectFit::Cover),
            ),
            None => base.child("♫"),
        }
    }

    fn rows(&self, source: Source, details: bool, cx: &mut Context<Self>) -> Div {
        let chart = matches!(source, Source::Chart);
        let rows = self.feed.list(source).iter().enumerate().map(|(i, t)| {
            let active = self.current().is_some_and(|now| now.id == t.id);
            div()
                .id((if chart { "chart" } else { "feed" }, i))
                .flex()
                .items_center()
                .gap_3()
                .h(px(if chart { 56. } else { 64. }))
                .rounded_md()
                .cursor_pointer()
                .hover(|s| s.bg(rgb(0x1f1f1f)))
                .when(chart, |r| {
                    r.child(
                        div()
                            .w(px(20.))
                            .text_right()
                            .text_xs()
                            .text_color(rgb(MUTED))
                            .child((i + 1).to_string()),
                    )
                })
                .child(self.art(t, if chart { 40. } else { 52. }))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(
                            div()
                                .truncate()
                                .font_weight(FontWeight::BOLD)
                                .when(active, |s| s.text_color(rgb(ACCENT)))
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
                .when(details && !chart, |r| {
                    r.child(
                        div()
                            .flex()
                            .gap_2()
                            .items_center()
                            .text_xs()
                            .text_color(rgb(MUTED))
                            .child(icon("play", 12.).text_color(rgb(MUTED)))
                            .child(t.plays.unwrap_or_default().to_string())
                            .child(icon("heart", 14.).text_color(rgb(MUTED)))
                            .child(t.likes.unwrap_or_default().to_string())
                            .child(
                                div()
                                    .ml_3()
                                    .w(px(65.))
                                    .child(t.created.clone().unwrap_or_default()),
                            ),
                    )
                })
                .when(!chart, |r| {
                    r.child(
                        div()
                            .w(px(46.))
                            .text_right()
                            .text_xs()
                            .text_color(rgb(MUTED))
                            .child(t.duration.map(clock).unwrap_or_default()),
                    )
                })
                .on_click(cx.listener(move |p, _, _, cx| p.start_list(source, i, cx)))
        });
        div().children(rows)
    }

    pub fn home(&self, width: f32, cx: &mut Context<Self>) -> impl IntoElement {
        let rail = width >= 840. && self.page == Page::Home && !self.feed.chart.is_empty();
        let title = match &self.page {
            Page::Home => "latest".into(),
            Page::Library => "library · liked tracks".into(),
            Page::Search(q) => format!("search · {q}"),
        };
        let mut content = div().flex_1().min_w_0();
        if let Some(top) = self.feed.featured.first() {
            let cover = top
                .cover
                .as_ref()
                .and_then(|url| self.covers.get(url))
                .cloned();
            content = content.child(
                div()
                    .id("featured")
                    .flex()
                    .items_center()
                    .h(px(202.))
                    .bg(rgb(PANEL))
                    .border_1()
                    .border_color(rgb(0x282828))
                    .rounded_2xl()
                    .overflow_hidden()
                    .mb_8()
                    .cursor_pointer()
                    .on_click(cx.listener(|p, _, _, cx| p.start_list(Source::Featured, 0, cx)))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .pl_6()
                            .flex()
                            .flex_col()
                            .gap_3()
                            .child(
                                div()
                                    .text_color(rgb(ACCENT))
                                    .font_weight(FontWeight::BOLD)
                                    .text_sm()
                                    .child("artist of the week"),
                            )
                            .child(
                                div()
                                    .truncate()
                                    .text_size(px(31.))
                                    .font_weight(FontWeight::BOLD)
                                    .child(top.artist.clone()),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .rounded_full()
                                    .size(px(44.))
                                    .bg(rgb(ACCENT))
                                    .text_color(rgb(0x080808))
                                    .child(icon("play", 22.).text_color(rgb(0x080808))),
                            ),
                    )
                    .when_some(cover, |r, im| {
                        r.child(
                            img(im)
                                .w(relative(0.46))
                                .h_full()
                                .rounded_2xl()
                                .object_fit(ObjectFit::Cover),
                        )
                    }),
            );
        }
        content = content
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .mb_3()
                    .child(div().truncate().font_weight(FontWeight::BOLD).child(title))
                    .when(self.page == Page::Home, |r| {
                        r.child(div().text_xs().text_color(rgb(MUTED)).child("newest first"))
                    }),
            )
            .when(!self.message.is_empty(), |r| {
                r.child(div().text_color(rgb(MUTED)).child(self.message))
            })
            .when(self.message == "couldn’t load tracks", |r| {
                r.child(
                    div()
                        .id("reload")
                        .cursor_pointer()
                        .text_color(rgb(ACCENT))
                        .child("try again")
                        .on_click(cx.listener(|p, _, _, cx| p.browse(p.page.clone(), cx))),
                )
            })
            .child(self.rows(Source::Latest, width > if rail { 900. } else { 540. }, cx));
        let mut body = div()
            .flex()
            .gap_8()
            .p(if width < 580. { px(18.) } else { px(34.) })
            .child(content);
        if rail {
            body = body.child(
                div()
                    .w(px(280.))
                    .flex_none()
                    .child(
                        div()
                            .flex()
                            .justify_between()
                            .items_center()
                            .mb_4()
                            .child(div().font_weight(FontWeight::BOLD).child("top tracks"))
                            .child(div().text_sm().text_color(rgb(ACCENT)).child("past month")),
                    )
                    .child(self.rows(Source::Chart, false, cx)),
            );
        } else if !self.feed.chart.is_empty() {
            body = body
                .flex_col()
                .child(div().font_weight(FontWeight::BOLD).child("top tracks"))
                .child(self.rows(Source::Chart, false, cx));
        }
        div()
            .id(("home", self.revision as usize))
            .flex_1()
            .min_w_0()
            .overflow_y_scroll()
            .child(body)
    }
}
