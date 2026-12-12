use crate::{Player, catalog};
use gpui::{AppContext, Context};
use serde::Serialize;
use smol::{
    Timer, future,
    io::BufReader,
    prelude::*,
    process::{Child, ChildStdout, Command, Stdio},
};
use std::time::Duration;

#[derive(Serialize, Clone, Copy)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum Edit {
    Next { at: usize },
    Remove { at: usize },
    Shuffle,
    Restore,
}

pub struct Worker {
    child: Child,
    output: BufReader<ChildStdout>,
}

impl Worker {
    fn start() -> Option<Self> {
        let mut child = Command::new(catalog::bun())
            .arg(catalog::script("queue")?)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .ok()?;
        let output = BufReader::new(child.stdout.take()?);
        Some(Self { child, output })
    }

    async fn request(
        &mut self,
        edit: Edit,
        order: &[usize],
        index: usize,
        count: usize,
    ) -> Option<Vec<usize>> {
        let mut request = serde_json::to_value(edit).ok()?;
        request["order"] = serde_json::json!(order);
        request["index"] = index.into();
        request["count"] = count.into();
        let line = format!("{request}\n");
        self.child
            .stdin
            .as_mut()?
            .write_all(line.as_bytes())
            .await
            .ok()?;
        let mut reply = String::new();
        (&mut self.output)
            .take(4096)
            .read_line(&mut reply)
            .await
            .ok()?;
        let result: Vec<usize> = serde_json::from_str(&reply).ok()?;
        if !reply.ends_with('\n')
            || !result.starts_with(&order[..=index])
            || result.len() > count
            || result.iter().any(|&slot| slot >= count)
        {
            return None;
        }
        Some(result)
    }
}

impl Player {
    pub fn edit(&mut self, edit: Edit, cx: &mut Context<Self>) {
        if self.editing {
            return;
        }
        self.editing = true;
        self.queue_error = false;
        let worker = self.worker.take();
        let order = self.order.clone();
        let index = self.index;
        let generation = self.generation;
        let count = self.tracks.len();
        let task = cx.background_spawn(async move {
            let mut worker = worker.or_else(Worker::start)?;
            let result = future::race(worker.request(edit, &order, index, count), async {
                Timer::after(Duration::from_secs(3)).await;
                None
            })
            .await?;
            Some((worker, result))
        });
        cx.spawn(async move |this, cx| {
            let response = task.await;
            this.update(cx, |player, cx| {
                player.editing = false;
                if let Some((worker, order)) = response {
                    player.worker = Some(worker);
                    if player.generation == generation && player.index == index {
                        player.order = order;
                        if matches!(edit, Edit::Next { .. }) {
                            player.scroll.scroll_to_top_of_item(index);
                        }
                    }
                } else {
                    player.queue_error = true;
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::{Edit, Worker};

    #[test]
    fn edits_cross_the_same_worker_without_restarting_playback() {
        smol::block_on(async {
            let mut worker = Worker::start().unwrap();
            let moved = worker
                .request(Edit::Next { at: 3 }, &[0, 1, 2, 3], 1, 4)
                .await
                .unwrap();
            assert_eq!(moved, [0, 1, 3, 2]);
            let removed = worker
                .request(Edit::Remove { at: 2 }, &moved, 1, 4)
                .await
                .unwrap();
            assert_eq!(removed, [0, 1, 2]);
            assert!(
                worker
                    .request(Edit::Remove { at: 0 }, &removed, 1, 4)
                    .await
                    .is_none()
            );
            assert_eq!(
                worker.request(Edit::Restore, &removed, 1, 4).await.unwrap(),
                [0, 1, 2, 3]
            );
        });
    }
}
