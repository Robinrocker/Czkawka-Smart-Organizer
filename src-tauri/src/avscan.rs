use crate::{db, thumbs};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{multipart, Client, Response, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::LazyLock;
use std::{path::Path, time::Duration};
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvscanFrameRequest {
    pub data_url: Option<String>,
    pub path: Option<String>,
    pub time_sec: Option<f64>,
    pub limit: Option<u32>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvscanMatchItem {
    pub video_code: String,
    pub similarity: f64,
    pub timestamp: String,
    pub thumb_url: String,
    pub thumb_data_url: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvscanFrameResult {
    pub ok: bool,
    pub results: Vec<AvscanMatchItem>,
    pub error: Option<String>,
}

const AVSCAN_MAX_BYTES: usize = 8 * 1024 * 1024;
const AVSCAN_TIMEOUT: &str = "AVScan 帧搜番超时";

fn decode_frame_url(url: &str) -> Result<Vec<u8>, String> {
    let invalid = "请提供有效的 Base64 图片";
    let (format, data) = url
        .strip_prefix("data:image/")
        .and_then(|s| s.split_once(";base64,"))
        .ok_or(invalid)?;
    if format.is_empty()
        || !format
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".+-".contains(&b))
        || data.is_empty()
    {
        return Err(invalid.into());
    }
    // Check before allocating, then account for padding in the final Base64 group.
    if data.len() > AVSCAN_MAX_BYTES.div_ceil(3) * 4 {
        return Err("图片不能超过 8 MiB".into());
    }
    let bytes = STANDARD.decode(data).map_err(|_| invalid)?;
    if bytes.len() > AVSCAN_MAX_BYTES {
        return Err("图片不能超过 8 MiB".into());
    }
    Ok(bytes)
}

impl AvscanFrameRequest {
    async fn frame(self) -> Result<(Vec<u8>, u32), String> {
        let limit = self.limit.unwrap_or(8);
        if !(1..=20).contains(&limit) {
            return Err("AVScan 返回数量须在 1 到 20 之间".into());
        }
        let url = if let Some(url) = self.data_url {
            url
        } else {
            let path = self.path.ok_or("请提供图片数据或媒体路径")?;
            match db::media_kind(Path::new(&path)) {
                "video" => {
                    thumbs::extract_video_frame(thumbs::ExtractVideoFrameRequest {
                        path,
                        timestamp_sec: self.time_sec,
                    })
                    .await?
                    .data_url
                }
                "image" => {
                    return crate::blocking(move || {
                        // Only send the rendered pixels, without original file metadata.
                        let file = crate::media_path(path)?;
                        if file.metadata().map_err(|e| e.to_string())?.len()
                            > AVSCAN_MAX_BYTES as u64
                        {
                            return Err("图片不能超过 8 MiB".into());
                        }
                        let jpeg = thumbs::picture(&file, 1280, 92).ok_or("无法读取图片")?;
                        Ok((jpeg, limit))
                    })
                    .await;
                }
                _ => return Err("请提供有效的视频或图片路径".into()),
            }
        };
        crate::blocking(move || {
            let data = decode_frame_url(&url)?;
            if data.starts_with(&[0xff, 0xd8, 0xff]) {
                return Ok((data, limit));
            }
            let image = image::load_from_memory(&data).map_err(|_| "图片无法识别或已损坏")?;
            let image = if image.width() > 1280 || image.height() > 1280 {
                image.thumbnail(1280, 1280)
            } else {
                image
            };
            let mut jpeg = Vec::new();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 88)
                .encode_image(&image.to_rgb8())
                .map_err(|_| "无法转换图片")?;
            Ok((jpeg, limit))
        })
        .await
    }
}

const SITE: &str = "https://avscan.cc";
const TIMEOUT: Duration = Duration::from_secs(25);

fn number(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse().ok())
        .filter(|n| n.is_finite())
}

fn parse_results(data: &Value, limit: u32) -> Result<Vec<AvscanMatchItem>, String> {
    static STAMP: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?:^|[^\d])(\d{1,2})-([0-5]\d)-([0-5]\d)(?:\.\w+)?$").unwrap()
    });
    let rows = data["results"]
        .as_array()
        .ok_or("AVScan 返回内容异常：缺少 results")?;
    let mut items: Vec<_> = rows
        .iter()
        .filter_map(|row| {
            let video_code = row["video_code"]
                .as_str()?
                .split_whitespace()
                .collect::<String>()
                .to_uppercase();
            if video_code.is_empty() {
                return None;
            }
            let frame = &row["frames"][0];
            let timestamp = frame["image_name"]
                .as_str()
                .and_then(|s| STAMP.captures(s))
                .map(|m| format!("{:0>2}:{}:{}", &m[1], &m[2], &m[3]))
                .unwrap_or_default();
            let thumb = frame["thumb"].as_str().unwrap_or_default().trim();
            let thumb_url = if thumb.starts_with('/') {
                format!("{SITE}{thumb}")
            } else if Url::parse(thumb).is_ok_and(|url| matches!(url.scheme(), "http" | "https")) {
                thumb.into()
            } else {
                String::new()
            };
            // AVScan already reports percentages. A score below 1 is still a percentage.
            let similarity = (number(&row["best_similarity"])
                .unwrap_or_default()
                .clamp(0., 100.)
                * 100.)
                .round_ties_even()
                / 100.;
            Some(AvscanMatchItem {
                video_code,
                similarity,
                timestamp,
                thumb_url,
                thumb_data_url: String::new(),
            })
        })
        .collect();
    items.sort_by(|a, b| b.similarity.total_cmp(&a.similarity));
    items.truncate(limit as usize);
    Ok(items)
}

fn network_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        AVSCAN_TIMEOUT.into()
    } else {
        "AVScan 网络连接失败".into()
    }
}

async fn read_limited(mut response: Response, max: usize) -> Result<Vec<u8>, String> {
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if chunk.len() > max - data.len() {
            return Err("AVScan 返回内容异常：内容过大".into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

async fn http_error(response: Response) -> String {
    let status = response.status().as_u16();
    let reason = match status {
        403 => "拒绝访问",
        413 => "图片过大",
        429 => {
            let header = response
                .headers()
                .get("retry-after")
                .and_then(|s| s.to_str().ok())
                .and_then(|s| s.trim().parse::<f64>().ok())
                .filter(|n| n.is_finite());
            let body = read_limited(response, 4096).await.unwrap_or_default();
            let wait = serde_json::from_slice::<Value>(&body)
                .ok()
                .and_then(|v| number(&v["retry_after"]))
                .or(header)
                .unwrap_or(3.)
                .clamp(1., 15.)
                .ceil();
            return format!("AVScan 请求过于频繁，请在 {wait} 秒后重试（HTTP 429）");
        }
        500.. => "服务暂时不可用",
        _ => "请求失败",
    };
    format!("AVScan {reason}（HTTP {status}）")
}

async fn thumbnail(client: &Client, url: &str) -> Option<String> {
    let url = Url::parse(url).ok()?;
    // Server-supplied URLs must not direct requests at local services.
    if url.scheme() != "https"
        || !url.host_str()?.eq_ignore_ascii_case("avscan.cc")
        || url.port().is_some()
    {
        return None;
    }
    let response = client
        .get(url.clone())
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .ok()?;
    if response.status() != 200 {
        return None;
    }
    let mime = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .split(';')
        .next()?
        .trim()
        .to_ascii_lowercase();
    let kind = match mime.as_str() {
        "image/jpeg" | "image/jpg" => "jpeg",
        "image/webp" => "webp",
        "image/png" => "png",
        "" | "application/octet-stream" | "binary/octet-stream" => {
            match url.path().rsplit('.').next()?.to_ascii_lowercase().as_str() {
                "jpg" | "jpeg" => "jpeg",
                "webp" => "webp",
                "png" => "png",
                _ => return None,
            }
        }
        _ => return None,
    };
    let bytes = read_limited(response, 256 * 1024).await.ok()?;
    (!bytes.is_empty()).then(|| format!("data:image/{kind};base64,{}", STANDARD.encode(bytes)))
}

async fn upload(
    client: &Client,
    endpoint: &str,
    frame: Vec<u8>,
    limit: u32,
) -> Result<Vec<AvscanMatchItem>, String> {
    if frame.len() > AVSCAN_MAX_BYTES {
        return Err("图片不能超过 8 MiB".into());
    }
    let file = multipart::Part::bytes(frame)
        .file_name("frame.jpg")
        .mime_str("image/jpeg")
        .map_err(network_error)?;
    let response = client
        .post(endpoint)
        .header("Accept", "application/json")
        .multipart(multipart::Form::new().part("file", file))
        .send()
        .await
        .map_err(network_error)?;
    if response.status() != 200 {
        return Err(http_error(response).await);
    }
    let bytes = read_limited(response, 4 * 1024 * 1024).await?;
    let data =
        serde_json::from_slice(&bytes).map_err(|_| "AVScan 返回内容异常：不是有效的 JSON")?;
    parse_results(&data, limit)
}

async fn search(
    req: AvscanFrameRequest,
    client: Client,
    endpoint: &str,
    budget: Duration,
) -> Result<AvscanFrameResult, String> {
    let deadline = tokio::time::Instant::now() + budget;
    let response = tokio::time::timeout_at(deadline, async {
        let (frame, limit) = req.frame().await?;
        Ok::<_, String>(upload(&client, endpoint, frame, limit).await)
    })
    .await
    .map_err(|_| AVSCAN_TIMEOUT)??;
    let mut results = match response {
        Ok(rows) => rows,
        Err(error) => {
            return Ok(AvscanFrameResult {
                ok: false,
                results: vec![],
                error: Some(error),
            })
        }
    };
    // A missing or slow thumbnail never invalidates a successful search.
    let mut jobs = tokio::task::JoinSet::new();
    for (i, row) in results.iter().take(6).enumerate() {
        if row.thumb_url.is_empty() {
            continue;
        }
        let client = client.clone();
        let url = row.thumb_url.clone();
        jobs.spawn(async move { (i, thumbnail(&client, &url).await) });
    }
    while let Ok(Some(job)) = tokio::time::timeout_at(deadline, jobs.join_next()).await {
        if let Ok((i, Some(data))) = job {
            results[i].thumb_data_url = data;
        }
    }
    Ok(AvscanFrameResult {
        ok: true,
        results,
        error: None,
    })
}

pub async fn search_frame_avscan(req: AvscanFrameRequest) -> Result<AvscanFrameResult, String> {
    let client = Client::builder()
        .timeout(TIMEOUT)
        .user_agent("Mozilla/5.0")
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(network_error)?;
    search(req, client, "https://avscan.cc/search", TIMEOUT).await
}

#[cfg(test)]
mod tests;
