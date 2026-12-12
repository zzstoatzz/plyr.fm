use gpui::{Image, ImageFormat};
use serde::{Deserialize, de::DeserializeOwned};
use std::{path::PathBuf, process::Command, sync::Arc};

#[derive(Deserialize)]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub duration: Option<f64>,
    pub cover: Option<String>,
}

pub fn query<T: DeserializeOwned>(id: Option<String>) -> Option<T> {
    let resources = std::env::current_exe()
        .ok()?
        .parent()?
        .join("../Resources/catalog.js");
    let script = if resources.is_file() {
        resources
    } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("catalog.ts")
    };
    let bun = ["/opt/homebrew/bin/bun", "/usr/local/bin/bun"]
        .into_iter()
        .find(|path| std::path::Path::new(path).is_file())
        .unwrap_or("bun");
    let output = Command::new(bun).arg(script).args(id).output().ok()?;
    if !output.status.success() {
        eprintln!("{}", String::from_utf8_lossy(&output.stderr));
        return None;
    }
    serde_json::from_slice(&output.stdout).ok()
}

pub fn cover(url: String) -> Option<Arc<Image>> {
    let output = Command::new("/usr/bin/curl")
        .args([
            "-fsSL",
            "--proto",
            "=https",
            "--max-time",
            "10",
            "--max-filesize",
            "4194304",
            "--url",
            &url,
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let bytes = output.stdout;
    let format = match bytes.get(..4)? {
        b"RIFF" => ImageFormat::Webp,
        b"\x89PNG" => ImageFormat::Png,
        [0xff, 0xd8, ..] => ImageFormat::Jpeg,
        _ => return None,
    };
    Some(Arc::new(Image::from_bytes(format, bytes)))
}
