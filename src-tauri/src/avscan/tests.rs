use super::*;
#[test]
fn avscan_frame_validation_and_size_boundary() {
    use serde_json::json;
    for value in [
        json!({}),
        json!({"path":" "}),
        json!({"path":"not-media.txt"}),
        json!({"dataUrl":"data:image/jpeg;base64,YQ==","limit":0}),
        json!({"dataUrl":"data:image/jpeg;base64,YQ==","limit":21}),
    ] {
        let req: AvscanFrameRequest = serde_json::from_value(value).unwrap();
        assert!(tauri::async_runtime::block_on(req.frame()).is_err());
    }
    for url in [
        "",
        "data:text/plain;base64,YQ==",
        "data:image/;base64,YQ==",
        "data:image/jpeg,YQ==",
        "data:image/jpeg;base64,",
        "data:image/jpeg;base64,!!!!",
    ] {
        assert!(decode_frame_url(url).is_err());
    }
    let url = |n| format!("data:image/jpeg;base64,{}", STANDARD.encode(vec![0; n]));
    assert!(decode_frame_url(&url(AVSCAN_MAX_BYTES)).is_ok());
    // One more byte can still fit into the very same encoded length.
    for extra in [1, 2] {
        assert!(decode_frame_url(&url(AVSCAN_MAX_BYTES + extra))
            .unwrap_err()
            .contains("8 MiB"));
    }
}

use serde_json::json;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    thread,
};

fn mock(status: &'static str, body: &'static str) -> (String, thread::JoinHandle<Vec<u8>>) {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}/search", server.local_addr().unwrap());
    let worker = thread::spawn(move || {
        let (mut stream, _) = server.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(&mut stream);
        let mut head = String::new();
        while !head.ends_with("\r\n\r\n") {
            assert!(reader.read_line(&mut head).unwrap() > 0);
        }
        assert!(head.starts_with("POST /search HTTP/1.1"));
        let head = head.to_ascii_lowercase();
        assert!(head.contains("content-type: multipart/form-data; boundary="));
        let len = head
            .lines()
            .find_map(|l| l.strip_prefix("content-length: "))
            .unwrap()
            .parse::<usize>()
            .unwrap();
        let mut bytes = vec![0; len];
        reader.read_exact(&mut bytes).unwrap();
        write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        bytes
    });
    (endpoint, worker)
}

fn run(req: Value, endpoint: &str) -> AvscanFrameResult {
    let req = serde_json::from_value(req).unwrap();
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    tauri::async_runtime::block_on(search(req, client, endpoint, Duration::from_secs(5))).unwrap()
}

#[test]
fn local_multipart_accepts_image_and_data_url_without_path_leak() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("private.png");
    image::RgbImage::new(8, 8).save(&path).unwrap();
    let data = STANDARD.encode(std::fs::read(&path).unwrap());
    for req in [
        json!({"path":path,"limit":20}),
        json!({"dataUrl":format!("data:image/png;base64,{data}"),"path":"missing.mp4","timeSec":1.5}),
    ] {
        let (endpoint, server) = mock(
            "200 OK",
            r#"{"results":[{"video_code":" test-12 ","best_similarity":"97","frames":[{"image_name":"frame-0-00-01.jpg"}]}]}"#,
        );
        let result = run(req, &endpoint);
        let bytes = server.join().unwrap();
        let multipart = String::from_utf8_lossy(&bytes);
        assert!(multipart.contains("name=\"file\"; filename=\"frame.jpg\""));
        assert!(multipart.contains("Content-Type: image/jpeg"));
        assert!(!multipart.contains("private.png"));
        assert!(bytes.windows(3).any(|b| b == [255, 216, 255]));
        assert_eq!(
            json!(result),
            json!({"ok":true,"error":null,"results":[{"videoCode":"TEST-12","similarity":97.0,"timestamp":"00:00:01","thumbUrl":"","thumbDataUrl":""}]})
        );
    }
}

#[test]
fn scores_are_percentages_and_thumbnails_are_normalized() {
    let rows=parse_results(&json!({"results":[null,{},{"video_code":" "},
        {"video_code":"A","best_similarity":0.91},{"video_code":"B","best_similarity":-1},
        {"video_code":" c - 1 ","best_similarity":"93.347","frames":[{"image_name":"x_1-22-33.jpg","thumb":"/a.jpg"}]},
        {"video_code":"D","best_similarity":"NaN","frames":[{"thumb":"file://private"}]},
        {"video_code":"E","best_similarity":103}]}),4).unwrap();
    assert_eq!(rows.len(), 4);
    assert_eq!(
        rows.iter().map(|x| x.similarity).collect::<Vec<_>>(),
        [100., 93.35, 0.91, 0.]
    );
    assert_eq!(rows[1].video_code, "C-1");
    assert_eq!(rows[1].timestamp, "01:22:33");
    assert_eq!(rows[1].thumb_url, "https://avscan.cc/a.jpg");
    assert!(parse_results(&json!({}), 8).is_err());
}

#[test]
fn rate_limit_body_header_and_bad_json_return_friendly_errors() {
    for (status, body, reason) in [
        (
            "429 Too Many Requests\r\nRetry-After: 9",
            r#"{"retry_after":"4.2"}"#,
            "5 秒",
        ),
        ("429 Too Many Requests\r\nRetry-After: 99", "{}", "15 秒"),
        ("429 Too Many Requests", "{}", "3 秒"),
        ("403 Forbidden", "", "拒绝访问"),
        ("200 OK", "garbage", "JSON"),
        ("200 OK", "{}", "results"),
    ] {
        let (endpoint, server) = mock(status, body);
        let result = run(json!({"dataUrl":"data:image/jpeg;base64,/9j/"}), &endpoint);
        server.join().unwrap();
        assert!(!result.ok && result.results.is_empty());
        assert!(result.error.unwrap().contains(reason));
    }
}

#[test]
fn deadline_aborts_stalled_upload_response() {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/search", server.local_addr().unwrap());
    let req = serde_json::from_value(json!({"dataUrl":"data:image/jpeg;base64,/9j/"})).unwrap();
    let client = Client::builder().no_proxy().build().unwrap();
    let result =
        tauri::async_runtime::block_on(search(req, client, &url, Duration::from_millis(120)));
    assert_eq!(result.err().as_deref(), Some(AVSCAN_TIMEOUT));
}

#[test]
fn real_video_timestamp_and_embedded_chinese_track_stay_local() {
    let Some(probe) = thumbs::ffprobe() else {
        return;
    };
    let exe = probe.with_file_name(if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    });
    if !exe.is_file() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("input.srt");
    std::fs::write(&source, "1\n00:00:00,000 --> 00:00:01,500\n测试\n\n").unwrap();
    let path = dir.path().join("video.mkv");
    let mut cmd = std::process::Command::new(exe);
    cmd.args([
        "-nostdin",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=black:s=160x90:r=10:d=2,geq=lum='16+10*N':cb=128:cr=128",
        "-i",
    ])
    .arg(&source)
    .args([
        "-c:v",
        "mpeg4",
        "-c:s",
        "srt",
        "-metadata:s:s:0",
        "language=zho",
    ])
    .arg(&path);
    thumbs::cancellable_output(&mut cmd, Duration::from_secs(10), || false)
        .expect("create synthetic subtitled video");
    let db = dir.path().join("test.sqlite");
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute_batch("CREATE TABLE content_files(path TEXT, content_key TEXT)")
        .unwrap();
    let result = crate::video_attrs::scan(
        db.to_str().unwrap(),
        vec![path.to_string_lossy().into_owned()],
        true,
        false,
        &std::sync::atomic::AtomicBool::new(false),
        |_| {},
    )
    .unwrap();
    assert_eq!(result["hasSubtitle"], 1, "{result}");
    assert_eq!(
        conn.query_row("SELECT subtitle_status FROM media_meta", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "embedded"
    );
    let luminance = |t: f64| {
        let req: AvscanFrameRequest =
            serde_json::from_value(json!({"path":path,"timeSec":t})).unwrap();
        let (jpeg, _) = tauri::async_runtime::block_on(req.frame()).unwrap();
        image::load_from_memory(&jpeg)
            .unwrap()
            .to_luma8()
            .get_pixel(10, 10)[0]
    };
    assert!(luminance(1.) > luminance(0.));
}

#[test]
fn oversized_image_path_is_rejected_before_decode() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("large.jpg");
    std::fs::File::create(&path)
        .unwrap()
        .set_len(AVSCAN_MAX_BYTES as u64 + 1)
        .unwrap();
    let req: AvscanFrameRequest = serde_json::from_value(json!({"path":path})).unwrap();
    assert!(tauri::async_runtime::block_on(req.frame())
        .unwrap_err()
        .contains("8 MiB"));
}
