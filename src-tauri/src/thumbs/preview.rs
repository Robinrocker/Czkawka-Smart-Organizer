use super::*;
use image::{ImageFormat, RgbImage};
use serde::{Deserialize, Serialize};
use std::io::Cursor;

static PREVIEW_VIDEO_SLOTS: Semaphore = Semaphore::const_new(1);
static PREVIEW_IMAGE_SLOTS: Semaphore = Semaphore::const_new(2);
const TIMEOUT: Duration = Duration::from_secs(25);
const WIDTH: u32 = 426;
const HEIGHT: u32 = 240;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractVideoFrameRequest {
    pub path: String,
    pub timestamp_sec: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoFrameResult {
    pub path: String,
    pub timestamp_sec: f64,
    pub duration: f64,
    pub data_url: String,
    pub width: u32,
    pub height: u32,
}

pub async fn extract_video_frame(
    req: ExtractVideoFrameRequest,
) -> Result<VideoFrameResult, String> {
    // Include queue time. The worker retains the permit until its child is reaped.
    let deadline = Instant::now() + Duration::from_secs(12);
    tokio::time::timeout_at(deadline.into(), async move {
        let permit = PREVIEW_VIDEO_SLOTS
            .acquire()
            .await
            .map_err(|e| e.to_string())?;
        crate::blocking(move || {
            let _permit = permit;
            extract_frame(req, deadline)
        })
        .await
    })
    .await
    .map_err(|_| "视频抽帧超时")?
}

fn frame_timestamp(requested: Option<f64>, duration: f64) -> Result<f64, String> {
    let seconds = requested.unwrap_or_else(|| (duration * 0.1).min(30.0));
    if !seconds.is_finite() {
        return Err("抽帧时间无效".into());
    }
    Ok(if seconds >= duration {
        (duration - 0.5).max(0.0)
    } else {
        seconds.max(0.0)
    })
}

fn extract_frame(
    req: ExtractVideoFrameRequest,
    deadline: Instant,
) -> Result<VideoFrameResult, String> {
    let remaining = || {
        deadline
            .checked_duration_since(Instant::now())
            .ok_or("视频抽帧超时")
    };
    let file = media_path(req.path.clone())?;
    if crate::db::media_kind(&file) != "video" {
        return Err("请选择有效的视频文件".into());
    }
    let exe = FFMPEG.get_or_init(ffmpeg).as_ref().ok_or("未找到 FFmpeg")?;
    let (duration, frames) =
        probe(exe, &file, remaining()?).ok_or("无法读取视频时长，请检查视频和 ffprobe")?;
    let mut timestamp_sec = frame_timestamp(req.timestamp_sec, duration)?;
    let seek = |seconds| {
        jpeg_frame(
            &file,
            "scale='min(iw,1280)':'min(ih,1280)':force_original_aspect_ratio=decrease",
            remaining().ok()?,
            seconds,
            "2",
        )
    };
    // Seeking between the last frame and EOF can yield no output, even on valid clips.
    let jpeg = seek(timestamp_sec)
        .or_else(|| {
            let last = (duration - duration / frames.max(1.0)).max(0.0);
            if timestamp_sec <= last {
                return None;
            }
            timestamp_sec = last;
            seek(timestamp_sec)
        })
        .ok_or("视频抽帧失败或超时")?;
    let (width, height) = ImageReader::with_format(Cursor::new(&jpeg), ImageFormat::Jpeg)
        .into_dimensions()
        .map_err(|_| "抽帧图片无效")?;
    Ok(VideoFrameResult {
        path: req.path,
        timestamp_sec,
        duration,
        data_url: format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg)),
        width,
        height,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaPreviewResult {
    pub path: String,
    pub kind: String,
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    pub frame_count: u32,
    pub cached: bool,
}

pub async fn preview(path: String, kind: String) -> Result<MediaPreviewResult, String> {
    let slots = match kind.as_str() {
        "image" => &PREVIEW_IMAGE_SLOTS,
        "video" => &PREVIEW_VIDEO_SLOTS,
        _ => return Err("不支持的预览类型".into()),
    };
    let permit = slots.acquire().await.map_err(|e| e.to_string())?;
    crate::blocking(move || {
        let _permit = permit;
        let dir = dirs::data_local_dir().map(|root| root.join(APP_DIR).join("previews"));
        get_preview(path, kind, dir.as_deref())
    })
    .await
}

fn get_preview(
    path: String,
    kind: String,
    dir: Option<&Path>,
) -> Result<MediaPreviewResult, String> {
    let file = media_path(path.clone())?;
    if crate::db::media_kind(&file) != kind {
        return Err("媒体类型与文件不匹配".into());
    }
    let dest =
        dir.and_then(|d| Some(d.join(format!("{}.preview", cache_key(&file, &kind, "v2")?))));
    let result = |jpeg: &[u8], count: u8, cached: bool| {
        if !jpeg.ends_with(&[0xff, 0xd9]) {
            return None;
        }
        let (width, height) = ImageReader::with_format(Cursor::new(jpeg), ImageFormat::Jpeg)
            .into_dimensions()
            .ok()?;
        Some(MediaPreviewResult {
            path: path.clone(),
            kind: kind.clone(),
            data_url: format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg)),
            width,
            height,
            frame_count: count.into(),
            cached,
        })
    };
    // A one-byte count and the JPEG are published together, including short clips.
    if let Some(bytes) = dest.as_ref().and_then(|p| fs::read(p).ok()) {
        if let Some((&count @ 1..=9, jpeg)) = bytes.split_first() {
            if let Some(hit) = result(jpeg, count, true) {
                return Ok(hit);
            }
        }
    }
    let (jpeg, count, cacheable) = if kind == "image" {
        (picture(&file, 1600, 88).ok_or("图片解码失败")?, 1, true)
    } else {
        video(&file, Instant::now() + TIMEOUT)
            .ok_or("视频预览失败或超时，请检查 FFmpeg 和视频文件")?
    };
    let preview = result(&jpeg, count, false).ok_or("预览图编码失败")?;
    if let Some(dest) = dest.filter(|_| cacheable) {
        let _ = publish(&dest, &[&[count][..], &jpeg].concat());
    }
    Ok(preview)
}

pub(super) fn probe(exe: &Path, path: &Path, budget: Duration) -> Option<(f64, f64)> {
    let mut cmd = Command::new(exe.with_file_name(if cfg!(windows) {
        "ffprobe.exe"
    } else {
        "ffprobe"
    }));
    cmd.args([
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-select_streams",
        "V:0",
        "-show_entries",
        "stream=duration,nb_frames,avg_frame_rate:format=duration",
        "-of",
        "json",
        "-i",
    ])
    .arg(path);
    let out = timed_output(&mut cmd, budget.min(Duration::from_secs(4)))?;
    let info: serde_json::Value = serde_json::from_slice(&out).ok()?;
    let stream = &info["streams"][0];
    let positive = |val: &serde_json::Value| {
        val.as_str()?
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite() && *n > 0.0)
    };
    let duration =
        positive(&stream["duration"]).or_else(|| positive(&info["format"]["duration"]))?;
    let frames = positive(&stream["nb_frames"])
        .or_else(|| {
            let (n, d) = stream["avg_frame_rate"].as_str()?.split_once('/')?;
            let fps = n.parse::<f64>().ok()? / d.parse::<f64>().ok()?;
            (fps.is_finite() && fps > 0.0).then(|| (duration * fps).round())
        })
        .unwrap_or(9.0);
    Some((duration, frames))
}

fn video(path: &Path, deadline: Instant) -> Option<(Vec<u8>, u8, bool)> {
    let exe = FFMPEG.get_or_init(ffmpeg).as_ref()?;
    // Reserve time for a full-size first frame even when a seek stalls.
    let grid_deadline = deadline - Duration::from_secs(5);
    let info = probe(
        exe,
        path,
        grid_deadline.checked_duration_since(Instant::now())?,
    );
    if let Some((duration, frames)) = info {
        let count = frames.clamp(1.0, 9.0) as u8;
        if count > 1 {
            if let Some(jpeg) = grid(exe, path, duration, frames, count, grid_deadline) {
                return Some((jpeg, count, true));
            }
        }
    }
    // A temporary probe/seek failure should not permanently hide the grid.
    let jpeg = frame_with_timeout(
        path,
        "scale=1280:720:force_original_aspect_ratio=decrease",
        deadline.checked_duration_since(Instant::now())?,
    )?;
    Some((jpeg, 1, info.is_some_and(|(_, frames)| frames <= 1.0)))
}

fn grid(
    exe: &Path,
    path: &Path,
    duration: f64,
    frames: f64,
    count: u8,
    deadline: Instant,
) -> Option<Vec<u8>> {
    let mut sheet = RgbImage::new(WIDTH * 3, HEIGHT * 3);
    let filter = format!("scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=decrease,pad={WIDTH}:{HEIGHT}:(ow-iw)/2:(oh-ih)/2,setsar=1");
    for i in 0..u32::from(count) {
        // For clips of just a few frames seek just before each target timestamp.
        let fraction = if frames < 13.0 {
            (f64::from(i) * (frames - 1.0) / f64::from(count - 1)).round() / frames * 0.999
        } else {
            0.08 + 0.84 * f64::from(i) / f64::from(count - 1)
        };
        let mut cmd = Command::new(exe);
        cmd.args([
            "-v",
            "error",
            "-nostdin",
            "-protocol_whitelist",
            "file,pipe",
            "-threads",
            "2",
            "-ss",
            &format!("{:.6}", duration * fraction),
            "-i",
        ])
        .arg(path)
        .args([
            "-map",
            "0:V:0",
            "-frames:v",
            "1",
            "-an",
            "-sn",
            "-vf",
            &filter,
            "-pix_fmt",
            "rgb24",
            "-f",
            "rawvideo",
            "pipe:1",
        ]);
        // Sequential input seeks bound decoder memory independently of movie length.
        let raw = timed_output(&mut cmd, deadline.checked_duration_since(Instant::now())?)?;
        let tile = RgbImage::from_raw(WIDTH, HEIGHT, raw)?;
        image::imageops::replace(
            &mut sheet,
            &tile,
            (WIDTH * (i % 3)).into(),
            (HEIGHT * (i / 3)).into(),
        );
    }
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, 88)
        .encode_image(&sheet)
        .ok()?;
    Some(jpeg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_seek_bounds_and_input_validation() {
        assert_eq!(frame_timestamp(None, 900.0).unwrap(), 30.0);
        assert_eq!(frame_timestamp(None, 60.0).unwrap(), 6.0);
        assert_eq!(frame_timestamp(Some(-1.0), 60.0).unwrap(), 0.0);
        assert_eq!(frame_timestamp(Some(60.0), 60.0).unwrap(), 59.5);
        assert_eq!(frame_timestamp(Some(1.0), 0.2).unwrap(), 0.0);
        assert!(frame_timestamp(Some(f64::NAN), 60.0).is_err());
        let tmp = tempfile::tempdir().unwrap();
        let img = tmp.path().join("test.jpg");
        fs::write(&img, b"not a video").unwrap();
        for path in [
            img,
            tmp.path().join("missing.mp4"),
            PathBuf::from("relative.mp4"),
        ] {
            assert!(tauri::async_runtime::block_on(extract_video_frame(
                ExtractVideoFrameRequest {
                    path: path.to_string_lossy().into_owned(),
                    timestamp_sec: None
                }
            ))
            .is_err());
        }
    }

    #[test]
    fn real_extract_video_frame_seeks_and_limits_long_edge_without_upscaling() {
        let Some(exe) = ffmpeg() else { return };
        let tmp = tempfile::tempdir().unwrap();
        for (size, dimensions) in [("160x90", (160, 90)), ("720x1440", (640, 1280))] {
            let path = tmp.path().join(format!("测试 {size}.mp4"));
            let mut cmd = Command::new(&exe);
            cmd.args([
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                &format!("color=black:s={size}:r=10,geq=lum='16+10*N':cb=128:cr=128"),
                "-frames:v",
                "20",
                "-c:v",
                "mpeg4",
            ])
            .arg(&path);
            timed_output(&mut cmd, Duration::from_secs(10)).expect("create test video");
            let original = fs::read(&path).unwrap();
            let mut levels = vec![];
            for (timestamp_sec, expected) in [(None, 0.2), (Some(1.0), 1.0), (Some(20.0), 1.5)] {
                let frame =
                    tauri::async_runtime::block_on(extract_video_frame(ExtractVideoFrameRequest {
                        path: path.to_string_lossy().into_owned(),
                        timestamp_sec,
                    }))
                    .unwrap();
                assert_eq!((frame.timestamp_sec, frame.duration), (expected, 2.0));
                assert_eq!((frame.width, frame.height), dimensions);
                let jpeg = STANDARD
                    .decode(
                        frame
                            .data_url
                            .strip_prefix("data:image/jpeg;base64,")
                            .unwrap(),
                    )
                    .unwrap();
                let img = image::load_from_memory(&jpeg).unwrap().to_luma8();
                assert_eq!(img.dimensions(), dimensions);
                levels.push(img.get_pixel(10, 10)[0]);
            }
            assert!(levels.windows(2).all(|p| p[0] < p[1]), "{levels:?}");
            assert_eq!(fs::read(path).unwrap(), original);
        }
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 2);
    }

    #[test]
    fn image_preview_caches_without_upscaling_and_rejects_wrong_input() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("测试.png");
        let dir = tmp.path().join("previews");
        let get =
            |p: &Path, kind: &str| get_preview(p.to_str().unwrap().into(), kind.into(), Some(&dir));
        RgbImage::new(2000, 1000).save(&path).unwrap();
        let first = get(&path, "image").unwrap();
        assert_eq!(
            (first.width, first.height, first.frame_count, first.cached),
            (1600, 800, 1, false)
        );
        let hit = get(&path, "image").unwrap();
        assert!(hit.cached && hit.data_url == first.data_url);
        assert!(hit.data_url.starts_with("data:image/jpeg;base64,/9j/"));
        RgbImage::new(80, 120).save(&path).unwrap();
        let resized = get(&path, "image").unwrap();
        assert_eq!(
            (resized.width, resized.height, resized.cached),
            (80, 120, false)
        );
        assert!(get(&path, "video").is_err());
        let folder = tmp.path().join("folder.jpg");
        fs::create_dir(&folder).unwrap();
        assert!(get(&folder, "image").is_err());
        let text = tmp.path().join("file.txt");
        fs::copy(&path, &text).unwrap();
        assert!(get(&text, "image").is_err());
    }

    #[test]
    fn real_video_grid_samples_in_order_and_counts_short_clips() {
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
        for count in [100, 3, 1] {
            let file = tmp.path().join(format!("视频 {count}.mp4"));
            // A monotone ramp makes nine copies of the first frame fail the test.
            let mut cmd = Command::new(&exe);
            cmd.args([
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                "color=black:s=160x90:r=10,geq=lum='16+2*N':cb=128:cr=128",
                "-frames:v",
                &count.to_string(),
                "-c:v",
                "mpeg4",
            ])
            .arg(&file);
            timed_output(&mut cmd, Duration::from_secs(10)).expect("generate preview fixture");
            let get = || {
                get_preview(
                    file.to_str().unwrap().into(),
                    "video".into(),
                    Some(tmp.path()),
                )
                .unwrap()
            };
            let first = get();
            assert_eq!(first.frame_count, count.min(9));
            assert!(!first.cached);
            if count == 100 {
                assert_eq!((first.width, first.height), (1278, 720));
                let jpeg = STANDARD
                    .decode(first.data_url.split_once(',').unwrap().1)
                    .unwrap();
                let img = image::load_from_memory(&jpeg).unwrap().to_luma8();
                let levels: Vec<_> = (0..9)
                    .map(|i| {
                        img.get_pixel(WIDTH * (i % 3) + WIDTH / 2, HEIGHT * (i / 3) + HEIGHT / 2)[0]
                    })
                    .collect();
                assert!(
                    levels.windows(2).all(|pair| pair[0] < pair[1]),
                    "{levels:?}"
                );
            }
            let hit = get();
            assert!(
                hit.cached
                    && hit.frame_count == first.frame_count
                    && hit.data_url == first.data_url
            );
        }
    }
}
