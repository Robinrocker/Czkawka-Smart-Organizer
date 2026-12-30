use crate::{config::APP_DIR, hidden, media_path};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{codecs::jpeg::JpegEncoder, ImageReader};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::OnceLock,
    time::{Duration, Instant, UNIX_EPOCH},
};
use tokio::sync::Semaphore;

mod preview;
pub use preview::{
    extract_video_frame, preview, ExtractVideoFrameRequest, MediaPreviewResult, VideoFrameResult,
};

// Many simultaneous requests arrive as a page of cards enters the viewport.
static IMAGE_SLOTS: Semaphore = Semaphore::const_new(4);
static VIDEO_SLOTS: Semaphore = Semaphore::const_new(2);
static FFMPEG: OnceLock<Option<PathBuf>> = OnceLock::new();

fn ffmpeg() -> Option<PathBuf> {
    let name = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    if let Some(exe) = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|p| p.is_absolute())
        .map(|p| p.join(name))
        .find(|p| p.is_file())
    {
        return Some(exe);
    }
    let packages = dirs::data_local_dir()?.join("Microsoft/WinGet/Packages");
    let mut stack: Vec<_> = fs::read_dir(packages)
        .ok()?
        .flatten()
        .filter(|p| p.file_name().to_string_lossy().starts_with("Gyan.FFmpeg"))
        .map(|p| p.path())
        .collect();
    while let Some(dir) = stack.pop() {
        let exe = dir.join("bin").join(name);
        if exe.is_file() {
            return Some(exe);
        }
        if let Ok(files) = fs::read_dir(dir) {
            stack.extend(
                files
                    .flatten()
                    .filter(|p| p.file_type().is_ok_and(|t| t.is_dir()))
                    .map(|p| p.path()),
            );
        }
    }
    None
}

pub(crate) fn ffprobe() -> Option<PathBuf> {
    let name = if cfg!(windows) {
        "ffprobe.exe"
    } else {
        "ffprobe"
    };
    FFMPEG
        .get_or_init(ffmpeg)
        .as_ref()
        .map(|p| p.with_file_name(name))
        .filter(|p| p.is_file())
        .or_else(|| {
            env::split_paths(&env::var_os("PATH").unwrap_or_default())
                .filter(|p| p.is_absolute())
                .map(|p| p.join(name))
                .find(|p| p.is_file())
        })
}

fn timed_output(cmd: &mut Command, timeout: Duration) -> Option<Vec<u8>> {
    cancellable_output(cmd, timeout, || false)
}

pub(crate) fn cancellable_output(
    cmd: &mut Command,
    timeout: Duration,
    cancelled: impl Fn() -> bool,
) -> Option<Vec<u8>> {
    let deadline = Instant::now() + timeout;
    // A pipe can fill before the process exits. Spool to an anonymous file so
    // waiting for the deadline never blocks on stdout or stderr.
    let mut output = tempfile::tempfile().ok()?;
    let mut child = hidden(cmd)
        .stdin(Stdio::null())
        .stdout(output.try_clone().ok()?)
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return None,
            Ok(None) if !remaining.is_zero() && !cancelled() => {
                std::thread::sleep(remaining.min(Duration::from_millis(20)))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    output.rewind().ok()?;
    let mut bytes = Vec::new();
    output.read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

fn frame(path: &Path, scale: &str) -> Option<Vec<u8>> {
    frame_with_timeout(path, scale, Duration::from_secs(15))
}

fn frame_with_timeout(path: &Path, scale: &str, timeout: Duration) -> Option<Vec<u8>> {
    frame_at(path, scale, timeout, 0.0)
}

fn frame_at(path: &Path, scale: &str, timeout: Duration, seconds: f64) -> Option<Vec<u8>> {
    jpeg_frame(path, scale, timeout, seconds, "4")
}

fn jpeg_frame(
    path: &Path,
    scale: &str,
    timeout: Duration,
    seconds: f64,
    quality: &str,
) -> Option<Vec<u8>> {
    let exe = FFMPEG.get_or_init(ffmpeg).as_ref()?;
    let mut cmd = Command::new(exe);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-protocol_whitelist",
        "file,pipe",
        "-threads",
        "2",
    ]);
    if seconds > 0.0 {
        cmd.args(["-ss", &format!("{seconds:.6}")]);
    }
    cmd.arg("-i").arg(path);
    if crate::db::media_kind(path) == "video" {
        cmd.args(["-map", "0:V:0"]);
    }
    cmd.args([
        "-frames:v",
        "1",
        "-an",
        "-sn",
        "-vf",
        scale,
        "-q:v",
        quality,
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "pipe:1",
    ]);
    let out = timed_output(&mut cmd, timeout)?;
    (out.starts_with(&[0xff, 0xd8]) && out.ends_with(&[0xff, 0xd9])).then_some(out)
}

fn thumbnail_frame(
    duration: Option<f64>,
    mut extract: impl FnMut(f64) -> Option<Vec<u8>>,
) -> Option<Vec<u8>> {
    if let Some(seconds) = duration.filter(|d| d.is_finite() && *d >= 2.0) {
        if let Some(jpeg) = extract((seconds * 0.1).min(60.0)) {
            return Some(jpeg);
        }
    }
    extract(0.0)
}

fn video_thumbnail(path: &Path) -> Option<Vec<u8>> {
    let exe = FFMPEG.get_or_init(ffmpeg).as_ref()?;
    let deadline = Instant::now() + Duration::from_secs(15);
    let duration = preview::probe(exe, path, Duration::from_secs(4)).map(|(duration, _)| duration);
    thumbnail_frame(duration, |seconds| {
        // Leave five seconds for frame zero if seeking stalls on a corrupt file.
        let end = if seconds > 0.0 {
            deadline - Duration::from_secs(5)
        } else {
            deadline
        };
        frame_at(
            path,
            "scale=360:-2",
            end.checked_duration_since(Instant::now())?,
            seconds,
        )
    })
}

pub(crate) fn picture(path: &Path, edge: u32, quality: u8) -> Option<Vec<u8>> {
    let reader = ImageReader::open(path).ok()?.with_guessed_format().ok()?;
    let img = reader.decode().ok().or_else(|| {
        // Some v1 formats (e.g. HEIF) need an optional system decoder.
        let jpeg = frame(
            path,
            &format!(
                "scale='min(iw,{edge})':'min(ih,{edge})':force_original_aspect_ratio=decrease"
            ),
        )?;
        image::load_from_memory(&jpeg).ok()
    })?;
    let small = if img.width() > edge || img.height() > edge {
        img.thumbnail(edge, edge)
    } else {
        img
    };
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, quality)
        .encode_image(&small.to_rgb8())
        .ok()?;
    Some(jpeg)
}

fn cache_key(path: &Path, kind: &str, version: &str) -> Option<String> {
    let meta = path.metadata().ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let key = Sha256::digest(format!(
        "{version}|{}|{kind}|{}|{mtime}",
        path.display(),
        meta.len()
    ));
    Some(format!("{key:x}")[..40].to_owned())
}

// Atomic publication; a read-only cache must not prevent previewing.
fn publish(dest: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = dest.parent().expect("cache entry has a parent");
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(bytes)?;
    tmp.persist(dest)?;
    Ok(())
}

fn cached(path: &Path, kind: &str, dir: &Path) -> Option<String> {
    let version = if kind == "video" { "v3" } else { "v2" };
    let dest = dir.join(format!("{}.jpg", cache_key(path, kind, version)?));
    let bytes = match fs::read(&dest) {
        Ok(bytes) if bytes.starts_with(&[0xff, 0xd8]) && bytes.ends_with(&[0xff, 0xd9]) => bytes,
        _ => {
            let bytes = if kind == "image" {
                picture(path, 360, 80)
            } else {
                video_thumbnail(path)
            }?;
            let _ = publish(&dest, &bytes);
            bytes
        }
    };
    Some(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
}

pub async fn get(full_path: String, file_type: String) -> Option<String> {
    let slots = match file_type.as_str() {
        "image" => &IMAGE_SLOTS,
        "video" => &VIDEO_SLOTS,
        _ => return None,
    };
    let permit = slots.acquire().await.ok()?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let path = media_path(full_path).ok()?;
        if crate::db::media_kind(&path) != file_type {
            return None;
        }
        let dir = dirs::data_local_dir()?.join(APP_DIR).join("thumbs");
        cached(&path, &file_type, &dir)
    })
    .await
    .ok()
    .flatten()
}

pub fn face(config: &crate::config::AppConfig, path: &str) -> Option<String> {
    let path = Path::new(path);
    let allowed_ext = |p: &Path| {
        matches!(
            p.extension()
                .and_then(|s| s.to_str())
                .map(str::to_ascii_lowercase)
                .as_deref(),
            Some("jpg" | "jpeg" | "png" | "webp")
        )
    };
    if !path.is_absolute() || !allowed_ext(path) {
        return None;
    }
    let path = path.canonicalize().ok()?;
    let roots = [
        Path::new(&config.engine_dir)
            .join("整理记录")
            .join("人脸头像"),
        Path::new(&config.db_path).parent()?.join("人脸头像"),
        crate::config::config_path().ok()?.parent()?.to_path_buf(),
    ];
    if !allowed_ext(&path)
        || !roots.iter().any(|root| {
            root.is_absolute() && root.canonicalize().is_ok_and(|base| path.starts_with(base))
        })
    {
        return None;
    }
    let meta = path.metadata().ok()?;
    if !meta.is_file() || meta.len() > 8 * 1024 * 1024 {
        return None;
    }
    // Decode before returning any bytes. Strip metadata and encode non-JPEG inputs as JPEG.
    let data = fs::read(path).ok()?;
    let image = image::load_from_memory(&data).ok()?;
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, 90)
        .encode_image(&image.to_rgb8())
        .ok()?;
    Some(format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn face_thumbnail_is_confined_and_reencoded() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let config = crate::config::AppConfig {
            engine_dir: root.to_string_lossy().into_owned(),
            db_path: root.join("custom/db.sqlite").to_string_lossy().into_owned(),
            python_exe: String::new(),
            roots: vec![],
            theme: String::new(),
        };
        let dir = root.join("整理记录/人脸头像");
        fs::create_dir_all(&dir).unwrap();
        let image = image::RgbImage::new(8, 8);
        let get = |p: &Path| face(&config, p.to_str().unwrap());
        image.save(dir.join("头像.png")).unwrap();
        assert!(get(&dir.join("头像.png"))
            .unwrap()
            .starts_with("data:image/jpeg;base64,/9j/"));
        image.save(dir.join("test.bmp")).unwrap();
        assert!(get(&dir.join("test.bmp")).is_none());
        image.save(root.join("outside.jpg")).unwrap();
        assert!(get(&dir.join("../../outside.jpg")).is_none());
        fs::write(dir.join("bad.jpg"), "not an image").unwrap();
        assert!(get(&dir.join("bad.jpg")).is_none());
    }

    #[test]
    fn thumbnail_seek_and_fallback() {
        for (duration, expected) in [
            (None, 0.0),
            (Some(1.99), 0.0),
            (Some(2.0), 0.2),
            (Some(100.0), 10.0),
            (Some(1200.0), 60.0),
        ] {
            let mut calls = Vec::new();
            let jpeg = thumbnail_frame(duration, |s| {
                calls.push(s);
                (s == 0.0).then_some(vec![1])
            });
            assert_eq!(jpeg, Some(vec![1]));
            if expected == 0.0 {
                assert_eq!(calls, [0.0]);
            } else {
                assert_eq!(calls, [expected, 0.0]);
            }
        }
        assert_eq!(
            thumbnail_frame(Some(10.0), |s| {
                assert_eq!(s, 1.0);
                Some(vec![2])
            }),
            Some(vec![2])
        );
    }

    #[test]
    fn video_thumbnail_skips_dark_intro_and_obsolete_cache() {
        let Some(exe) = ffmpeg() else { return };
        if !exe
            .with_file_name(if cfg!(windows) {
                "ffprobe.exe"
            } else {
                "ffprobe"
            })
            .is_file()
        {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("片头.mp4");
        let mut cmd = Command::new(exe);
        cmd.args([
            "-nostdin",
            "-f",
            "lavfi",
            "-i",
            "color=white:s=128x64:r=10:d=4,drawbox=color=black:t=fill:enable='lt(t,0.3)'",
            "-c:v",
            "mpeg4",
        ])
        .arg(&path);
        timed_output(&mut cmd, Duration::from_secs(15)).expect("synthetic dark intro");
        let first = frame(&path, "scale=360:-2").unwrap();
        let brightness = |data: &[u8]| {
            image::load_from_memory(data)
                .unwrap()
                .to_luma8()
                .get_pixel(10, 10)[0]
        };
        assert!(brightness(&first) < 20);
        let entry = |version| {
            tmp.path().join(format!(
                "{}.jpg",
                cache_key(&path, "video", version).unwrap()
            ))
        };
        fs::write(entry("v2"), &first).unwrap();
        cached(&path, "video", tmp.path()).unwrap();
        assert!(brightness(&fs::read(entry("v3")).unwrap()) > 230);
        assert_eq!(fs::read(entry("v2")).unwrap(), first);
    }

    #[test]
    fn ffmpeg_extracts_a_real_frame_when_installed() {
        let Some(exe) = ffmpeg() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("样例.mp4");
        let mut cmd = Command::new(exe);
        cmd.args([
            "-nostdin",
            "-f",
            "lavfi",
            "-i",
            "color=blue:s=640x320",
            "-frames:v",
            "1",
            "-c:v",
            "mpeg4",
        ])
        .arg(&path);
        timed_output(&mut cmd, Duration::from_secs(15)).expect("generate local test video");
        let jpeg = frame(&path, "scale=360:-2").expect("extract JPEG");
        let img = image::load_from_memory(&jpeg).unwrap();
        assert_eq!((img.width(), img.height()), (360, 180));
    }

    #[test]
    fn child_timeout_and_large_frame() {
        let mut cmd = Command::new("python");
        cmd.args(["-I", "-B", "-c", "import time; time.sleep(10)"]);
        let start = Instant::now();
        assert!(timed_output(&mut cmd, Duration::from_millis(150)).is_none());
        assert!(start.elapsed() < Duration::from_secs(5));
        let mut cmd = Command::new("python");
        cmd.args([
            "-I",
            "-B",
            "-c",
            "import sys; sys.stdout.buffer.write(b'X'*200000)",
        ]);
        assert_eq!(
            timed_output(&mut cmd, Duration::from_secs(5))
                .unwrap()
                .len(),
            200000
        );
    }

    #[test]
    fn video_slots_do_not_block_images() {
        let _first = VIDEO_SLOTS.try_acquire().unwrap();
        let _second = VIDEO_SLOTS.try_acquire().unwrap();
        assert!(VIDEO_SLOTS.try_acquire().is_err());
        assert_eq!(IMAGE_SLOTS.available_permits(), 4);
    }
    #[test]
    fn png_to_cached_jpeg() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("图片.png");
        image::RgbaImage::new(800, 400).save(&path).unwrap();
        let dir = tmp.path().join("thumbs");
        let uri = cached(&path, "image", &dir).unwrap();
        assert!(uri.starts_with("data:image/jpeg;base64,"));
        assert_eq!(cached(&path, "image", &dir).unwrap(), uri);
        let file = fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
        assert_eq!(image::image_dimensions(file).unwrap(), (360, 180));
    }
}
