// SPDX-License-Identifier: AGPL-3.0-or-later
//! The speech model file: which one this computer uses, and a verified, resumable download.

use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

struct Model {
    file: &'static str,
    bytes: u64,
    sha256: &'static str,
}

/// Best quality; fast enough only with a GPU, which every Apple silicon Mac has.
#[cfg(target_os = "macos")]
const MODEL: Model = Model {
    file: "ggml-large-v3-turbo-q5_0.bin",
    bytes: 574_041_195,
    sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
};
/// Smaller, for transcribing on the processor. The 8-bit format is larger than the 5-bit one
/// but about 1.5 times as fast there.
#[cfg(not(target_os = "macos"))]
const MODEL: Model = Model {
    file: "ggml-small-q8_0.bin",
    bytes: 264_464_607,
    sha256: "49c8fb02b65e6049d5fa6c04f81f53b867b5ec9540406812c643f177317f779f",
};

/// whisper.cpp's own model repository (MIT), pinned to one revision.
const SOURCE: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/\
                      5359861c739e955e79d9a303bcbc70fb988958b1";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum ModelState {
    #[serde(rename_all = "camelCase")]
    Missing {
        megabytes: u64,
    },
    Downloading {
        percent: u64,
    },
    Loading,
    Ready,
    Failed {
        message: String,
    },
}

static STATE: Mutex<ModelState> = Mutex::new(ModelState::Loading);

pub fn state() -> ModelState {
    STATE.lock().unwrap_or_else(PoisonError::into_inner).clone()
}

pub fn set_state(state: ModelState) {
    *STATE.lock().unwrap_or_else(PoisonError::into_inner) = state;
}

pub fn missing() -> ModelState {
    ModelState::Missing {
        megabytes: MODEL.bytes / 1_000_000,
    }
}

/// `SWAR_MODEL` if set, else this computer's model in `<app data>/models`.
pub fn path(app: &AppHandle) -> PathBuf {
    if let Ok(p) = std::env::var("SWAR_MODEL") {
        return PathBuf::from(p);
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("models")
        .join(MODEL.file)
}

/// Starts the download unless one is running, then calls `on_done`.
pub fn download(target: PathBuf, on_done: impl FnOnce() + Send + 'static) {
    {
        let mut state = STATE.lock().unwrap_or_else(PoisonError::into_inner);
        if !matches!(
            *state,
            ModelState::Missing { .. } | ModelState::Failed { .. }
        ) {
            return;
        }
        *state = ModelState::Downloading { percent: 0 };
    }
    std::thread::spawn(move || {
        let url = format!("{SOURCE}/{}", MODEL.file);
        let progress = |bytes: u64| {
            set_state(ModelState::Downloading {
                percent: (bytes * 100 / MODEL.bytes).min(100),
            });
        };
        match fetch(&url, &target, MODEL.bytes, MODEL.sha256, progress) {
            Ok(()) => on_done(),
            Err(message) => set_state(ModelState::Failed { message }),
        }
    });
}

/// Downloads to `<target>.part`, continuing an earlier attempt, and moves the file into place
/// only when its checksum is right.
fn fetch(
    url: &str,
    target: &Path,
    size: u64,
    sha256: &str,
    progress: impl Fn(u64),
) -> Result<(), String> {
    let text = |e: std::io::Error| e.to_string();
    if let Some(dir) = target.parent() {
        std::fs::create_dir_all(dir).map_err(text)?;
    }
    let part = target.with_extension("part");
    let mut have = std::fs::metadata(&part).map_or(0, |m| m.len());
    if have > size {
        have = 0;
    }
    if have < size {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_secs(20)))
            .timeout_recv_response(Some(Duration::from_secs(30)))
            .build()
            .into();
        let mut request = agent.get(url);
        if have > 0 {
            request = request.header("Range", format!("bytes={have}-"));
        }
        let response = request.call().map_err(|e| e.to_string())?;
        // Anything but 206 means the server sent the whole file.
        let resumed = response.status().as_u16() == 206;
        if !resumed {
            have = 0;
        }
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .append(resumed)
            .truncate(!resumed)
            .open(&part)
            .map_err(text)?;
        // Never write more than expected, whatever the server sends.
        let mut body = response.into_body().into_reader().take(size - have);
        let mut buffer = vec![0; 256 * 1024];
        loop {
            let n = body.read(&mut buffer).map_err(text)?;
            if n == 0 {
                break;
            }
            file.write_all(&buffer[..n]).map_err(text)?;
            have += n as u64;
            progress(have);
        }
        file.sync_all().map_err(text)?;
    }
    if have < size {
        return Err("the connection closed early; try again to continue".into());
    }
    if checksum(&part).map_err(text)? != sha256 {
        let _ = std::fs::remove_file(&part);
        return Err("the downloaded file was damaged; try again".into());
    }
    std::fs::rename(&part, target).map_err(text)
}

fn checksum(path: &Path) -> std::io::Result<String> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 1024 * 1024];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    const BODY: &[u8] = b"pretend this is a speech model";

    /// Serves `BODY` once, honouring a Range header, and returns the URL.
    fn serve() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/m.bin", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut from = None;
            for line in BufReader::new(stream.try_clone().unwrap()).lines() {
                let line = line.unwrap().to_lowercase();
                if let Some(range) = line.strip_prefix("range: bytes=") {
                    from = range.trim_end_matches('-').parse::<usize>().ok();
                }
                if line.is_empty() {
                    break;
                }
            }
            let status = if from.is_some() {
                "206 Partial Content"
            } else {
                "200 OK"
            };
            let body = &BODY[from.unwrap_or(0)..];
            let length = body.len();
            write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            stream.write_all(body).unwrap();
        });
        url
    }

    fn target(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("swar-model-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("m.bin")
    }

    fn body_sha() -> String {
        Sha256::digest(BODY)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }

    #[test]
    fn downloads_and_resumes() {
        for already in [0, 10, BODY.len()] {
            let target = target(&format!("resume{already}"));
            std::fs::write(target.with_extension("part"), &BODY[..already]).unwrap();
            fetch(&serve(), &target, BODY.len() as u64, &body_sha(), |_| {}).unwrap();
            assert_eq!(std::fs::read(&target).unwrap(), BODY);
            assert!(!target.with_extension("part").exists());
        }
    }

    #[test]
    fn rejects_a_damaged_file_and_starts_over() {
        let target = target("damaged");
        std::fs::write(target.with_extension("part"), b"XXXXXXXXXX").unwrap();
        assert!(fetch(&serve(), &target, BODY.len() as u64, &body_sha(), |_| {}).is_err());
        assert!(!target.exists() && !target.with_extension("part").exists());
    }

    #[test]
    fn keeps_a_short_download_for_later() {
        let target = target("short");
        let size = BODY.len() as u64 + 5;
        assert!(fetch(&serve(), &target, size, &body_sha(), |_| {}).is_err());
        assert!(!target.exists() && target.with_extension("part").exists());
    }

    /// Downloads the real model: `cargo test -p swar-desktop -- --ignored`.
    #[test]
    #[ignore = "downloads hundreds of megabytes"]
    fn downloads_the_real_model() {
        let target = target("real");
        let url = format!("{SOURCE}/{}", MODEL.file);
        fetch(&url, &target, MODEL.bytes, MODEL.sha256, |_| {}).unwrap();
        std::fs::remove_file(&target).unwrap();
    }
}
