use crate::{
    config::AppConfig,
    db::{
        self,
        faces::{self, FaceHit, FaceSearchResult},
        SearchParams,
    },
    hidden,
};
use serde::{Deserialize, Serialize};
use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTaskRequest {
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    female_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    auto_name: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    actor_root: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    samples_per_actor: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unnamed_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    person_ids: Option<Vec<i64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    overwrite: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(alias = "detectEmbedded")]
    check_embedded: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(alias = "detectHardsub")]
    check_hardsub: Option<bool>,
    paths: Option<Vec<String>>,
    roots: Option<Vec<String>>,
    min_score: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    min_sim: Option<f64>,
    cluster_threshold: Option<f64>,
    scope: Option<String>,
    #[serde(skip_serializing)]
    search_params: Option<SearchParams>,
    allow_web: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_whisper: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    translate_zh: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    use_avscan: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_fallback: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    force: Option<bool>,
    min_plot_chars: Option<usize>,
}

const IDENTIFY_LIMIT: usize = 30;

impl AiTaskRequest {
    fn resolve(&mut self, config: &AppConfig) -> Result<(), String> {
        if self.kind.starts_with("intake_") {
            return Err("请使用专用入库命令".into());
        }
        if self.kind == "identify_media" {
            self.kind = "media_identify".into();
        }
        let identify = self.kind == "media_identify";
        let subtitles = self.kind == "subtitle_generate";
        let backfill = self.kind == "backfill_release_years";
        let attributes = self.kind == "scan_video_attributes";
        let videos_only = identify || subtitles || backfill || attributes;
        if attributes {
            self.allow_web = Some(false);
            self.check_embedded.get_or_insert(true);
            self.check_hardsub.get_or_insert(false);
            self.overwrite.get_or_insert(false);
        } else {
            self.check_embedded = None;
            self.check_hardsub = None;
        }
        if subtitles {
            let web = *self.allow_web.get_or_insert(true);
            let whisper = *self.local_whisper.get_or_insert(true);
            if !web && !whisper {
                return Err("请至少启用联网搜索或本地 Whisper 生成字幕".into());
            }
            self.translate_zh.get_or_insert(true);
            self.overwrite.get_or_insert(false);
        } else {
            self.local_whisper = None;
            self.translate_zh = None;
        }
        if identify {
            self.use_avscan.get_or_insert(true);
        } else {
            self.use_avscan = None;
        }
        if self.kind != "enrich_plot" {
            self.force = None;
        }
        if matches!(self.kind.as_str(), "face_scan" | "face_enroll") {
            self.female_only.get_or_insert(true);
        } else {
            self.female_only = None;
        }
        if self.kind == "face_scan" {
            self.auto_name.get_or_insert(true);
            self.unnamed_only.get_or_insert(true);
        } else {
            self.auto_name = None;
            self.unnamed_only = None;
        }
        if self.kind == "face_enroll" {
            if *self.samples_per_actor.get_or_insert(3) == 0 {
                return Err("每位演员至少需要一个样本".into());
            }
        } else {
            self.actor_root = None;
            self.samples_per_actor = None;
        }
        if identify
            || backfill
            || matches!(
                self.kind.as_str(),
                "face_auto_name" | "face_find_duplicates"
            )
        {
            self.allow_web.get_or_insert(false);
        }
        if self.kind == "face_find_duplicates" {
            let minimum = *self.min_sim.get_or_insert(0.38);
            if !(-1.0..=1.0).contains(&minimum) {
                return Err("minSim 超出范围".into());
            }
        } else {
            self.min_sim = None;
        }
        if matches!(
            self.kind.as_str(),
            "face_fetch_avatars" | "face_fetch_profiles"
        ) {
            if self.person_ids.iter().flatten().any(|id| *id <= 0) {
                return Err("人物 ID 必须为正整数".into());
            }
            self.overwrite.get_or_insert(false);
        } else {
            self.person_ids = None;
            if !subtitles && !attributes {
                self.overwrite = None;
            }
        }
        if matches!(
            self.kind.as_str(),
            "face_recluster"
                | "face_auto_name"
                | "face_enroll"
                | "face_fetch_avatars"
                | "face_fetch_profiles"
                | "face_refresh_covers"
                | "face_find_duplicates"
        ) {
            if !matches!(self.scope.as_deref(), None | Some("roots")) {
                return Err("该人物任务不支持按媒体选择或筛选范围".into());
            }
            self.paths = None;
            self.roots = None;
            return Ok(());
        }
        if self.kind == "normalize_tags" {
            match self.scope.as_deref() {
                Some("roots") => {
                    self.roots.get_or_insert_with(|| config.roots.clone());
                }
                None if self.paths.as_ref().is_none_or(Vec::is_empty) => {}
                _ => return Err("标签清洗仅支持目录范围或全库".into()),
            }
            self.paths = None;
            if self.roots.iter().flatten().any(|r| r.trim().is_empty()) {
                return Err("目录范围无效".into());
            }
            return Ok(());
        }
        let paths_for = |params| {
            if identify {
                db::task_paths(&config.db_path, params, Some(IDENTIFY_LIMIT))
            } else {
                db::matched_paths(&config.db_path, params)
            }
        };
        match self.scope.as_deref() {
            Some("matched") => {
                let params = self
                    .search_params
                    .take()
                    .ok_or("全量匹配任务缺少搜索条件")?;
                self.paths = Some(paths_for(params)?);
                self.roots = None;
            }
            Some("selected") => self.roots = None,
            Some("roots") => {
                self.paths = None;
                let roots = self.roots.get_or_insert_with(|| config.roots.clone());
                if roots.iter().any(|r| r.trim().is_empty()) {
                    return Err("目录范围无效".into());
                }
                if matches!(self.kind.as_str(), "auto_tag" | "face_scan") {
                    return Ok(());
                }
                let params = SearchParams::for_roots(
                    roots.clone(),
                    videos_only || self.kind == "enrich_plot",
                );
                self.paths = Some(paths_for(params)?);
            }
            None if videos_only => self.roots = None,
            None => {
                self.roots.get_or_insert_with(|| config.roots.clone());
                return Ok(());
            }
            _ => return Err("AI 任务范围无效".into()),
        }
        if videos_only {
            let paths = self.paths.get_or_insert_default();
            paths.retain(|p| db::media_kind(Path::new(p)) == "video");
            if paths.is_empty() {
                return Err("任务范围内没有视频文件".into());
            }
            if identify && paths.len() > IDENTIFY_LIMIT {
                return Err(format!(
                    "智能反查单次最多 {IDENTIFY_LIMIT} 个视频，请缩小范围或分批反查"
                ));
            }
        }
        if self.paths.as_ref().is_none_or(Vec::is_empty) {
            return Err("任务范围内没有媒体文件".into());
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPersonAvatarsRequest {
    person_id: i64,
    limit: Option<u32>,
    query_extra: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebAvatarCandidate {
    id: String,
    data_url: String,
    vec_b64: String,
    quality: f64,
    similarity: Option<f64>,
    det_score: f64,
    title: String,
    source_url: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPersonAvatarsResult {
    ok: bool,
    person_id: i64,
    name: String,
    candidates: Vec<WebAvatarCandidate>,
    summary: String,
    error: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyPersonAvatarRequest {
    person_id: i64,
    data_url: String,
    vec_b64: String,
    quality: Option<f64>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyPersonAvatarResult {
    ok: bool,
    person_id: i64,
    cover_face_id: Option<i64>,
    summary: String,
    error: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualFaceCandidate {
    id: String,
    frame_sec: f64,
    bbox: Vec<f64>,
    det_score: f64,
    quality: f64,
    gender: Option<i32>,
    data_url: String,
    vec_b64: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractFaceCandidatesRequest {
    path: String,
    max_frames: Option<u32>,
    timestamps: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    auto_expand: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    burst_radius: Option<f64>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractFaceCandidatesResult {
    ok: bool,
    path: String,
    duration: f64,
    candidates: Vec<ManualFaceCandidate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rounds_used: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    frames_checked: Option<u32>,
    summary: String,
    error: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NameCandidate {
    name: String,
    votes: f64,
    source: String,
    sample_code: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LookupUnnamedPersonResult {
    ok: bool,
    person_id: i64,
    candidates: Vec<NameCandidate>,
    codes_checked: usize,
    summary: String,
    error: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitManualFacesRequest {
    person_id: i64,
    path: String,
    candidates: Vec<ManualFaceCandidate>,
    set_cover: Option<bool>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitManualFacesResult {
    ok: bool,
    added: usize,
    person_id: i64,
    cover_face_id: Option<i64>,
    face_ids: Vec<i64>,
    summary: String,
    error: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct IdentifyMediaCandidate {
    code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    title: String,
    actor: String,
    confidence: serde_json::Value,
    reason: String,
    plot_hint: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct IdentifyMediaItem {
    content_key: String,
    path: String,
    name: String,
    detected_actors: Vec<String>,
    visual_summary: String,
    ocr_code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    ocr_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    candidates: Vec<IdentifyMediaCandidate>,
    best_guess: serde_json::Value,
    status: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicatePersonSummary {
    person_id: i64,
    name: String,
    cover_face_id: Option<i64>,
    media_count: i64,
    face_count: i64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicatePersonPair {
    person_a: DuplicatePersonSummary,
    person_b: DuplicatePersonSummary,
    face_sim: f64,
    name_overlap: bool,
    web_verdict: String,
    web_evidence: String,
    suggested_target_id: i64,
    suggested_name: String,
    aliases: Vec<String>,
    confidence: String,
    reason: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTaskResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    duplicate_pairs: Option<Vec<DuplicatePersonPair>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    identify_items: Option<Vec<IdentifyMediaItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    named: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    skipped: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total_unnamed: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    details: Option<Vec<serde_json::Value>>,
    #[serde(default, skip_serializing)]
    matches: Vec<FaceHit>,
    ok: bool,
    summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(default)]
    cancelled: bool,
    #[serde(flatten)]
    stats: serde_json::Map<String, serde_json::Value>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Progress {
    message: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Event {
    Progress(Progress),
    Done(serde_json::Value),
}

#[cfg(windows)]
mod job {
    use std::{
        io,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::Child,
    };
    use windows_sys::Win32::System::JobObjects::*;

    // The last handle closing also stops model processes if the app exits unexpectedly.
    pub fn attach(child: &Child) -> io::Result<OwnedHandle> {
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: CreateJobObjectW returns an owned non-null handle on success.
        // Both handles and the limits structure stay alive throughout these calls.
        unsafe {
            let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if raw.is_null() {
                return Err(io::Error::last_os_error());
            }
            let handle = OwnedHandle::from_raw_handle(raw);
            if SetInformationJobObject(
                raw,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&info) as u32,
            ) == 0
                || AssignProcessToJobObject(raw, child.as_raw_handle()) == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(handle)
        }
    }

    pub fn terminate(job: &OwnedHandle) -> io::Result<()> {
        // SAFETY: this job is retained until the reader has observed EOF.
        if unsafe { TerminateJobObject(job.as_raw_handle(), 1) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Cancellation {
    Immediate,
    FlushScan,
    Cooperative,
    Protected,
}

impl Cancellation {
    fn for_task(kind: &str) -> Self {
        match kind {
            "face_scan" | "face_recluster" | "face_enroll" | "enrich_plot" => Self::FlushScan,
            "face_auto_name"
            | "extract_face_candidates"
            | "commit_manual_faces"
            | "search_person_avatars"
            | "apply_person_avatar"
            | "face_fetch_avatars"
            | "face_fetch_profiles"
            | "lookup_unnamed_person"
            | "face_refresh_covers"
            | "face_find_duplicates"
            | "media_identify"
            | "backfill_release_years"
            | "subtitle_generate"
            | "scan_video_attributes"
            | "normalize_tags"
            | "intake_plan"
            | "intake_chat"
            | "intake_exec" => Self::Cooperative,
            "dedup_execute" | "dedup_restore" | "intake_apply" | "intake_update"
            | "intake_reset" => Self::Protected,
            _ => Self::Immediate,
        }
    }
}

struct Active {
    cancellation: Cancellation,
    cancel_path: Option<PathBuf>,
    child: Child,
    #[cfg(windows)]
    job: std::os::windows::io::OwnedHandle,
    cancelled: bool,
}

impl Active {
    fn new(mut child: Child) -> Result<Self, String> {
        #[cfg(windows)]
        let job = job::attach(&child).map_err(|e| {
            let _ = child.kill();
            let _ = child.wait();
            format!("无法建立 AI 子进程组：{e}")
        })?;
        Ok(Self {
            cancellation: Cancellation::Immediate,
            cancel_path: None,
            child,
            #[cfg(windows)]
            job,
            cancelled: false,
        })
    }

    fn stop(&mut self) -> std::io::Result<()> {
        #[cfg(windows)]
        return job::terminate(&self.job);
        #[cfg(not(windows))]
        self.child.kill()
    }
}

enum Task {
    Python(Active),
    Native(Arc<AtomicBool>),
}

// Release the shared task slot even if a native worker unwinds.
struct NativeGuard<'a>(&'a Runner);
impl Drop for NativeGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = None;
        }
    }
}

#[derive(Clone, Default)]
pub struct Runner {
    slot: Arc<Mutex<Option<Task>>>,
}

impl Runner {
    fn lock(&self) -> Result<MutexGuard<'_, Option<Task>>, String> {
        self.slot.lock().map_err(|_| "AI 进程状态不可用".to_owned())
    }

    pub fn cancel(&self) -> Result<(), String> {
        let mut slot = self.lock()?;
        if let Some(Task::Native(cancel)) = slot.as_ref() {
            cancel.store(true, Ordering::Relaxed);
            return Ok(());
        }
        if let Some(Task::Python(active)) = slot.as_mut() {
            if active.cancellation == Cancellation::Protected {
                return Err("正在保存变更，请等待本批次结束".into());
            }
            if !active.cancelled {
                // Never force-kill a move or interrupt a dirty subtitle cache flush.
                if active.cancellation == Cancellation::Cooperative {
                    let path = active.cancel_path.as_ref().ok_or("缺少取消标记")?;
                    std::fs::write(path, b"cancel").map_err(|e| e.to_string())?;
                    active.cancelled = true;
                    return Ok(());
                }
                if let Some(path) = active
                    .cancel_path
                    .as_ref()
                    .filter(|p| std::fs::write(p, b"cancel").is_ok())
                {
                    // Give the engine time to flush. Older engines may ignore cancellation.
                    let runner = self.clone();
                    let marker = path.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(5));
                        if let Ok(mut slot) = runner.lock() {
                            if let Some(Task::Python(scan)) = slot.as_mut() {
                                if scan.cancel_path.as_ref() == Some(&marker) {
                                    let _ = scan.stop();
                                }
                            }
                        }
                    });
                } else {
                    active.stop().map_err(|e| e.to_string())?;
                }
                active.cancelled = true;
            }
        }
        Ok(())
    }

    pub fn run(
        &self,
        app: AppHandle,
        config: AppConfig,
        task: AiTaskRequest,
    ) -> Result<AiTaskResult, String> {
        self.run_task(Some(app), config, task)
    }

    fn run_task(
        &self,
        app: Option<AppHandle>,
        config: AppConfig,
        mut task: AiTaskRequest,
    ) -> Result<AiTaskResult, String> {
        let scan = task.kind == "scan_video_attributes" && !task.check_hardsub.unwrap_or(false);
        if !scan && task.kind != "normalize_tags" {
            task.resolve(&config)?;
            return self.dispatch(app, &config, serde_json::json!(task));
        }
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut slot = self.lock()?;
            if slot.is_some() {
                return Err("已有 AI 任务正在运行".into());
            }
            *slot = Some(Task::Native(cancel.clone()));
        }
        let _guard = NativeGuard(self);
        task.resolve(&config)?;
        let report = |message: String| {
            if let Some(app) = &app {
                let _ = app.emit(
                    "ai-task-progress",
                    serde_json::json!({"kind": task.kind, "message": message}),
                );
                let _ = app.emit("ai-progress", Progress { message });
            }
        };
        let total = task.paths.as_ref().map_or(0, Vec::len);
        let outcome = if scan {
            crate::video_attrs::scan(
                &config.db_path,
                task.paths.unwrap_or_default(),
                task.check_embedded.unwrap_or(true),
                task.overwrite.unwrap_or(false),
                &cancel,
                report,
            )
        } else {
            crate::tag_norm::normalize(
                &config.db_path,
                task.roots.unwrap_or_default(),
                &cancel,
                report,
            )
        };
        let result = outcome.unwrap_or_else(|error| {
            let mut result = if scan {
                serde_json::json!({"total":total,"updated":0,"hasSubtitle":0,"noSubtitle":0,
                    "censored":0,"uncensored":0,"unknownMosaic":0,"skipped":0,"failed":0})
            } else {
                serde_json::json!({"scanned":0,"renamed":0,"removed":0,"filesUpdated":0})
            };
            result["ok"] = false.into();
            result["cancelled"] = false.into();
            result["summary"] = error.clone().into();
            result["error"] = error.into();
            result
        });
        serde_json::from_value(result).map_err(|e| e.to_string())
    }

    pub fn extract_face_candidates(
        &self,
        app: Option<AppHandle>,
        config: &AppConfig,
        req: ExtractFaceCandidatesRequest,
    ) -> Result<ExtractFaceCandidatesResult, String> {
        let mut task = serde_json::json!(req);
        task["kind"] = "extract_face_candidates".into();
        self.dispatch(app, config, task)
    }

    pub fn lookup_unnamed_person(
        &self,
        app: Option<AppHandle>,
        config: &AppConfig,
        person_id: i64,
    ) -> Result<LookupUnnamedPersonResult, String> {
        if person_id <= 0 {
            return Err("人物 ID 必须为正整数".into());
        }
        self.dispatch(
            app,
            config,
            serde_json::json!({"kind":"lookup_unnamed_person","personId":person_id}),
        )
    }

    pub fn commit_manual_faces(
        &self,
        app: Option<AppHandle>,
        config: &AppConfig,
        req: CommitManualFacesRequest,
    ) -> Result<CommitManualFacesResult, String> {
        let mut task = serde_json::json!(req);
        task["kind"] = "commit_manual_faces".into();
        self.dispatch(app, config, task)
    }

    pub fn search_person_avatars(
        &self,
        app: Option<AppHandle>,
        config: &AppConfig,
        req: SearchPersonAvatarsRequest,
    ) -> Result<SearchPersonAvatarsResult, String> {
        let mut task = serde_json::json!(req);
        task["kind"] = "search_person_avatars".into();
        self.dispatch(app, config, task)
    }

    pub fn apply_person_avatar(
        &self,
        app: Option<AppHandle>,
        config: &AppConfig,
        req: ApplyPersonAvatarRequest,
    ) -> Result<ApplyPersonAvatarResult, String> {
        let mut task = serde_json::json!(req);
        task["kind"] = "apply_person_avatar".into();
        self.dispatch(app, config, task)
    }

    pub fn search_faces(
        &self,
        app: AppHandle,
        config: AppConfig,
        image_path: String,
        roots: Vec<String>,
        min_sim: Option<f64>,
        limit: Option<usize>,
    ) -> Result<FaceSearchResult, String> {
        if limit == Some(0) || !faces::searchable(&config.db_path)? {
            return Ok(FaceSearchResult {
                ok: true,
                matches: vec![],
                error: None,
            });
        }
        let result: AiTaskResult = self.dispatch(
            Some(app), &config,
            serde_json::json!({
                "kind":"face_search","imagePath":image_path,"roots":roots,"minSim":min_sim,"limit":limit
            }),
        )?;
        if !result.ok {
            return Ok(FaceSearchResult {
                ok: false,
                matches: vec![],
                error: Some(
                    result
                        .error
                        .filter(|s| !s.is_empty())
                        .unwrap_or(result.summary),
                ),
            });
        }
        Ok(FaceSearchResult {
            ok: true,
            matches: faces::hydrate(&config.db_path, roots, result.matches)?,
            error: None,
        })
    }

    pub(crate) fn dispatch<T: serde::de::DeserializeOwned>(
        &self,
        app: Option<AppHandle>,
        config: &AppConfig,
        task: serde_json::Value,
    ) -> Result<T, String> {
        let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("sidecar_bridge.py");
        let script = if cfg!(any(debug_assertions, test)) && dev.is_file() {
            dev
        } else if let Some(app) = &app {
            app.path()
                .resource_dir()
                .map_err(|e| e.to_string())?
                .join("sidecar_bridge.py")
        } else {
            // On Windows bundled resources live next to the application.
            std::env::current_exe()
                .map_err(|e| e.to_string())?
                .with_file_name("sidecar_bridge.py")
        };
        if !script.is_file() {
            return Err("未找到 sidecar_bridge.py".into());
        }
        if !Path::new(&config.python_exe).is_file() {
            return Err("未找到 Python，请检查设置".into());
        }
        let kind = task["kind"].as_str().unwrap_or_default();
        let cancellation = Cancellation::for_task(kind);
        let cancel_dir = if matches!(
            cancellation,
            Cancellation::FlushScan | Cancellation::Cooperative
        ) {
            Some(tempfile::tempdir().map_err(|e| e.to_string())?)
        } else {
            None
        };
        let cancel_path = cancel_dir.as_ref().map(|dir| dir.path().join("cancel"));
        let request = serde_json::to_vec(&serde_json::json!({
            "task":task, "engineDir":config.engine_dir, "dbPath":config.db_path, "cancelPath":cancel_path
        }))
        .map_err(|e| e.to_string())?;
        let mut cmd = Command::new(&config.python_exe);
        cmd.args(["-I", "-B", "-u"]).arg(script);
        let result = self.execute(cmd, &request, cancel_path, cancellation, |progress| {
            if let Some(app) = &app {
                if kind.starts_with("intake_") {
                    let _ = app.emit(
                        "ai-task-progress",
                        serde_json::json!({"kind":kind,"message":progress.message}),
                    );
                }
                let _ = app.emit("ai-progress", progress);
            }
        })?;
        serde_json::from_value(result).map_err(|e| format!("侧车结果无效：{e}"))
    }

    fn execute(
        &self,
        mut cmd: Command,
        request: &[u8],
        cancel_path: Option<PathBuf>,
        cancellation: Cancellation,
        progress: impl Fn(Progress),
    ) -> Result<serde_json::Value, String> {
        let (mut stdin, stdout) = {
            let mut slot = self.lock()?;
            if slot.is_some() {
                return Err("已有 AI 任务正在运行".into());
            }
            let child = hidden(&mut cmd)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("无法启动 Python：{e}"))?;
            let mut active = Active::new(child)?;
            active.cancel_path = cancel_path;
            active.cancellation = cancellation;
            let stdin = active.child.stdin.take().unwrap();
            let stdout = active.child.stdout.take().unwrap();
            *slot = Some(Task::Python(active));
            (stdin, stdout)
        };
        // Do not hold the mutex while writing requests or waiting for progress.
        let stream = (|| -> Result<serde_json::Value, String> {
            stdin.write_all(request).map_err(|e| e.to_string())?;
            drop(stdin);
            let mut done = None;
            for line in BufReader::new(stdout).lines() {
                let line = line.map_err(|e| e.to_string())?;
                match serde_json::from_str::<Event>(&line)
                    .map_err(|e| format!("侧车输出无效：{e}"))?
                {
                    Event::Progress(p) => progress(p),
                    Event::Done(result) => done = Some(result),
                }
            }
            done.ok_or_else(|| "AI 进程退出，未返回结果".into())
        })();

        let mut slot = self.lock()?;
        let Some(Task::Python(mut active)) = slot.take() else {
            unreachable!("only the reader removes the running child")
        };
        if stream.is_err() {
            let _ = active.stop();
        }
        let status = active.child.wait().map_err(|e| e.to_string())?;
        if active.cancelled && active.cancellation != Cancellation::Cooperative {
            return Ok(serde_json::json!({
                "ok":false, "cancelled":true, "error":"已取消",
                "summary":"已取消 AI 任务，已提交的结果保留"
            }));
        }
        let result = stream?;
        if !status.success() && result["ok"] == true {
            return Err(format!("AI 进程异常退出：{status}"));
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scope_resolution_fails_closed_and_replaces_stale_selection() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("tasks.sqlite");
        rusqlite::Connection::open(&db_path).unwrap().execute_batch(
            r"CREATE TABLE content_files(path TEXT,content_key TEXT);
            INSERT INTO content_files VALUES ('C:\in\a.jpg','a'),('C:\in\b.mp4','b'),('C:\outside.mp4','c');"
        ).unwrap();
        let config = AppConfig {
            db_path: db_path.to_string_lossy().into_owned(),
            roots: vec!["C:/in".into()],
            engine_dir: String::new(),
            python_exe: String::new(),
            theme: String::new(),
        };
        let resolve = |input: &str| {
            let mut task: AiTaskRequest = serde_json::from_str(input).unwrap();
            task.resolve(&config)?;
            Ok::<_, String>(serde_json::to_value(task).unwrap())
        };
        let matched = resolve(r#"{"kind":"auto_tag","scope":"matched","paths":["old"],"searchParams":{"roots":["C:/in"],"limit":1,"offset":1}}"#).unwrap();
        assert_eq!(
            matched["paths"],
            serde_json::json!([r"C:\in\a.jpg", r"C:\in\b.mp4"])
        );
        assert!(matched["roots"].is_null() && matched.get("searchParams").is_none());
        let roots =
            resolve(r#"{"kind":"enrich_plot","scope":"roots","paths":["old"],"allowWeb":false,"minPlotChars":120}"#)
                .unwrap();
        assert_eq!(roots["paths"], serde_json::json!([r"C:\in\b.mp4"]));
        assert_eq!(roots["allowWeb"], false);
        assert!(roots.get("localFallback").is_none());
        assert!(roots.get("force").is_none());
        let covers = resolve(r#"{"kind":"face_refresh_covers","scope":"roots","paths":["old"],"roots":["X:/"],"force":true}"#).unwrap();
        assert!(covers["paths"].is_null() && covers["roots"].is_null());
        assert!(covers.get("force").is_none());
        assert_eq!(roots["minPlotChars"], 120);
        let selected =
            resolve(r#"{"kind":"auto_tag","scope":"selected","roots":["X:/"],"paths":["x.jpg"]}"#)
                .unwrap();
        assert!(selected["roots"].is_null());
        let scan = resolve(
            r#"{"kind":"face_scan","scope":"roots","paths":["stale"],"clusterThreshold":0.57}"#,
        )
        .unwrap();
        assert!(scan["paths"].is_null());
        assert_eq!(scan["roots"], serde_json::json!(["C:/in"]));
        assert_eq!(scan["clusterThreshold"], 0.57);
        assert_eq!(scan["femaleOnly"], true);
        assert_eq!(scan["autoName"], true);
        assert_eq!(scan["unnamedOnly"], true);
        assert_eq!(
            resolve(r#"{"kind":"face_scan","unnamedOnly":false}"#).unwrap()["unnamedOnly"],
            false
        );
        let enroll =
            resolve(r#"{"kind":"face_enroll","actorRoot":"D:/actors","paths":["old"]}"#).unwrap();
        assert_eq!(enroll["samplesPerActor"], 3);
        assert_eq!(enroll["actorRoot"], "D:/actors");
        assert_eq!(enroll["femaleOnly"], true);
        assert!(enroll["paths"].is_null());
        assert!(resolve(r#"{"kind":"face_enroll","samplesPerActor":0}"#).is_err());
        let scan = resolve(r#"{"kind":"face_scan","femaleOnly":false,"autoName":false}"#).unwrap();
        assert_eq!(scan["femaleOnly"], false);
        assert_eq!(scan["autoName"], false);
        let naming =
            resolve(r#"{"kind":"face_auto_name","paths":["stale"],"autoName":true}"#).unwrap();
        assert_eq!(naming["allowWeb"], false);
        assert!(naming["paths"].is_null() && naming.get("autoName").is_none());
        assert!(resolve(r#"{"kind":"face_auto_name","scope":"selected","paths":["a"]}"#).is_err());
        let duplicates =
            resolve(r#"{"kind":"face_find_duplicates","scope":"roots","paths":["old"]}"#).unwrap();
        assert_eq!(duplicates["allowWeb"], false);
        assert_eq!(duplicates["minSim"], 0.38);
        assert!(duplicates["paths"].is_null() && duplicates["roots"].is_null());
        assert!(resolve(r#"{"kind":"face_find_duplicates","scope":"matched"}"#).is_err());
        assert!(resolve(r#"{"kind":"face_find_duplicates","minSim":1.1}"#).is_err());
        for input in [
            r#"{"kind":"media_identify","scope":"matched","searchParams":{"roots":["C:/in"]}}"#,
            r#"{"kind":"media_identify","scope":"roots","paths":["old.mp4"]}"#,
            r#"{"kind":"media_identify","scope":"selected","paths":["a.png","C:\\in\\b.mp4"]}"#,
        ] {
            let identify = resolve(input).unwrap();
            assert_eq!(identify["paths"], serde_json::json!([r"C:\in\b.mp4"]));
            assert_eq!(identify["allowWeb"], false);
        }
        assert!(resolve(
            r#"{"kind":"media_identify","scope":"matched","searchParams":{"fileType":"image"}}"#
        )
        .is_err());
        for count in [30, 31] {
            let paths: Vec<_> = (0..count).map(|i| format!("{i}.mp4")).collect();
            let task = serde_json::json!({"kind":"media_identify","scope":"selected","paths":paths,"allowWeb":true});
            let result = resolve(&task.to_string());
            if count == 30 {
                assert_eq!(result.unwrap()["allowWeb"], true);
            } else {
                assert!(result.unwrap_err().contains("30"));
            }
        }
        let cluster =
            resolve(r#"{"kind":"face_recluster","scope":"roots","paths":["stale"]}"#).unwrap();
        assert!(cluster["paths"].is_null() && cluster["roots"].is_null());
        for input in [
            r#"{"kind":"auto_tag","scope":"matched"}"#,
            r#"{"kind":"auto_tag","scope":"matched","searchParams":{"query":"none"}}"#,
            r#"{"kind":"auto_tag","scope":"selected","paths":[]}"#,
            r#"{"kind":"auto_tag","scope":"unknown"}"#,
        ] {
            assert!(resolve(input).is_err());
        }
    }

    #[test]
    fn video_attributes_resolve_offline_scopes_and_round_trip_counts() {
        use serde_json::json;
        let (tmp, config) = bridge_fixture();
        let db = rusqlite::Connection::open(&config.db_path).unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch(
            "INSERT INTO content_files VALUES ('a','C:/in/a.jpg'),('b','C:/in/b.MKV'),('c','C:/out/c.mp4');
             INSERT INTO media_meta(content_key,subtitle_status,mosaic_status) VALUES
             ('b','none','uncensored'),('c','external','uncensored');"
        ).unwrap();
        let resolve = |mut input: serde_json::Value| {
            input["kind"] = json!("scan_video_attributes");
            let mut task: AiTaskRequest = serde_json::from_value(input).unwrap();
            task.resolve(&config)?;
            Ok::<_, String>(json!(task))
        };
        assert!(Cancellation::for_task("scan_video_attributes") == Cancellation::Cooperative);
        for input in [
            json!({"scope":"selected","paths":["C:/in/a.jpg","C:/in/b.MKV"],"allowWeb":true}),
            json!({"scope":"matched","searchParams":{"subtitleStatus":"none","mosaicStatus":"uncensored",
                "limit":1,"offset":100},"paths":["old.mp4"]}),
            json!({"scope":"roots","roots":["C:/in"],"paths":["old.mp4"]}),
        ] {
            let task = resolve(input).unwrap();
            assert_eq!(task["paths"], json!(["C:/in/b.MKV"]));
            assert_eq!(task["allowWeb"], false);
            assert_eq!(task["checkEmbedded"], true);
            assert_eq!(task["checkHardsub"], false);
            assert_eq!(task["overwrite"], false);
        }
        assert!(resolve(json!({"scope":"selected","paths":["only.png"]})).is_err());
        assert!(resolve(json!({"scope":"matched","paths":["stale.mp4"]})).is_err());
        std::fs::write(
            tmp.path().join("media_tag_engine.py"),
            r#"
def scan_video_attributes(host, db, paths, *, check_embedded, check_hardsub, overwrite,
                          progress_cb, cancel_event):
    assert paths == ["C:/in/b.MKV"] and not cancel_event.is_set()
    assert not check_embedded and check_hardsub and overwrite
    progress_cb(1, 1, "硬字幕")
    return dict(updated=1, has_subtitle=1, no_subtitle=0, censored=0, uncensored=1,
                unknown_mosaic=0, skipped=0, failed=0, summary="扫描完成")
"#,
        )
        .unwrap();
        let task = resolve(
            json!({"scope":"roots","roots":["C:/in"],"checkEmbedded":false,
                                  "checkHardsub":true,"overwrite":true}),
        )
        .unwrap();
        let result = Runner::default()
            .dispatch::<AiTaskResult>(None, &config, task)
            .unwrap();
        assert_eq!(
            json!(result),
            json!({
                "ok":true,"cancelled":false,"error":"","summary":"扫描完成",
                "total":1,"updated":1,"hasSubtitle":1,"noSubtitle":0,"censored":0,
                "uncensored":1,"unknownMosaic":0,"skipped":0,"failed":0
            })
        );
    }

    #[test]
    fn release_year_scope_only_passes_videos_and_defaults_to_offline() {
        use serde_json::json;
        let (tmp, config) = bridge_fixture();
        rusqlite::Connection::open(&config.db_path).unwrap().execute_batch(
            "INSERT INTO content_files(path,content_key) VALUES('C:/in/a.jpg','a'),('C:/in/b.MKV','b');"
        ).unwrap();
        let resolve = |mut req: serde_json::Value| {
            req["kind"] = json!("backfill_release_years");
            let mut task: AiTaskRequest = serde_json::from_value(req).unwrap();
            task.resolve(&config)?;
            Ok::<_, String>(json!(task))
        };
        assert!(Cancellation::for_task("backfill_release_years") == Cancellation::Cooperative);
        for req in [
            json!({"scope":"selected","paths":["a.jpg","C:/in/b.MKV"]}),
            json!({"scope":"matched","searchParams":{"roots":["C:/in"],"limit":1,"offset":1},"paths":["old.mp4"]}),
            json!({"scope":"roots","roots":["C:/in"],"paths":["old.mp4"]}),
        ] {
            let task = resolve(req).unwrap();
            assert_eq!(task["paths"], json!(["C:/in/b.MKV"]));
            assert_eq!(task["allowWeb"], false);
        }
        for req in [
            json!({"scope":"selected","paths":["a.jpg"]}),
            json!({"scope":"matched","searchParams":{"fileType":"image"}}),
            json!({"scope":"matched","paths":["stale.mp4"]}),
            json!({"scope":"roots","roots":[" "]}),
        ] {
            assert!(resolve(req).is_err());
        }
        let paths: Vec<_> = (0..35).map(|i| format!("{i}.mp4")).collect();
        let online = resolve(json!({"scope":"selected","paths":paths,"allowWeb":true})).unwrap();
        assert_eq!(online["paths"], json!(paths));
        assert_eq!(online["allowWeb"], true);

        std::fs::write(
            tmp.path().join("media_tag_engine.py"),
            r#"
def backfill_release_years(host, db, paths, *, allow_web, progress_cb, cancel_event):
    assert paths == ["C:/in/b.MKV"] and not allow_web and not cancel_event.is_set()
    progress_cb(1, 1, "NFO")
    return dict(total=1, updated=1, nfo_filled=1, cache_filled=0, web_filled=0,
                skipped=0, failed=0, summary="补全完成")
"#,
        )
        .unwrap();
        let task = resolve(json!({"scope":"roots","roots":["C:/in"]})).unwrap();
        let result = Runner::default()
            .dispatch::<AiTaskResult>(None, &config, task)
            .unwrap();
        assert_eq!(
            json!(result),
            json!({
                "ok":true, "cancelled":false, "error":"", "summary":"补全完成",
                "total":1, "updated":1, "nfoFilled":1, "cacheFilled":0, "webFilled":0,
                "skipped":0, "failed":0
            })
        );
    }

    #[test]
    fn subtitle_scope_filters_videos_and_enforces_options() {
        use serde_json::json;
        let (_tmp, config) = bridge_fixture();
        rusqlite::Connection::open(&config.db_path).unwrap().execute_batch(
            "INSERT INTO content_files(path,content_key) VALUES('C:/in/a.jpg','a'),('C:/in/b.MKV','b'),('C:/out/c.mp4','c');"
        ).unwrap();
        let resolve = |mut value: serde_json::Value| {
            value["kind"] = json!("subtitle_generate");
            let mut task: AiTaskRequest = serde_json::from_value(value).unwrap();
            task.resolve(&config)?;
            Ok::<_, String>(json!(task))
        };
        assert!(Cancellation::for_task("subtitle_generate") == Cancellation::Cooperative);
        for req in [
            json!({"scope":"roots","roots":["C:/in"],"paths":["old.mp4"]}),
            json!({"scope":"matched","searchParams":{"roots":["C:/in"],"limit":1},"paths":["old.mp4"]}),
            json!({"scope":"selected","paths":["a.png","C:/in/b.MKV"]}),
        ] {
            let task = resolve(req).unwrap();
            assert_eq!(task["paths"], json!(["C:/in/b.MKV"]));
            for key in ["allowWeb", "localWhisper", "translateZh"] {
                assert_eq!(task[key], true);
            }
            assert_eq!(task["overwrite"], false);
        }
        let paths: Vec<_> = (0..35).map(|i| format!("{i}.mp4")).collect();
        let opts = resolve(json!({"scope":"selected","paths":paths,"allowWeb":false,
                                "translateZh":false,"overwrite":true}))
        .unwrap();
        assert_eq!(opts["paths"], json!(paths));
        assert_eq!(opts["allowWeb"], false);
        assert_eq!(opts["translateZh"], false);
        assert_eq!(opts["overwrite"], true);
        assert!(resolve(
            json!({"scope":"selected","paths":["x.mp4"],"allowWeb":false,"localWhisper":false})
        )
        .unwrap_err()
        .contains("Whisper"));
        for req in [
            json!({"scope":"selected","paths":["a.jpg"]}),
            json!({"scope":"matched"}),
            json!({"scope":"matched","searchParams":{"fileType":"image"}}),
            json!({"scope":"roots","roots":[" "]}),
        ] {
            assert!(resolve(req).is_err());
        }
    }

    fn bridge_fixture() -> (tempfile::TempDir, AppConfig) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let tmp = tempfile::tempdir_in(root.join("tests")).unwrap();
        let base = tmp.path();
        let python = root
            .join("../../20261220_Czkawka整理助手_v1/20261220_EXE构建_v1/env/Scripts/python.exe");
        let config = AppConfig {
            engine_dir: base.to_string_lossy().into_owned(),
            python_exe: python.to_string_lossy().into_owned(),
            db_path: base.join("fixture.sqlite").to_string_lossy().into_owned(),
            roots: vec![],
            theme: String::new(),
        };
        let db = rusqlite::Connection::open(&config.db_path).unwrap();
        db.execute_batch(
            "CREATE TABLE content_files(content_key TEXT, path TEXT);
                          INSERT INTO content_files VALUES('key','test.mp4')",
        )
        .unwrap();
        std::fs::write(base.join("20261220_Czkawka整理助手_v1.pyw"), "").unwrap();
        (tmp, config)
    }

    #[test]
    fn avscan_batch_switch_round_trips_without_search_keys() {
        use serde_json::json;
        let (tmp, config) = bridge_fixture();
        std::fs::write(
            tmp.path().join("media_tag_engine.py"),
            r#"
def identify_unknown_media(host, db, paths, *, allow_web, use_avscan, web_api_keys):
    assert allow_web and not web_api_keys
    candidates = [dict(code='TEST-12', source='avscan')] if use_avscan else []
    return dict(summary=str(use_avscan).lower(), items=[dict(candidates=candidates)])
"#,
        )
        .unwrap();
        for choice in [None, Some(false), Some(true)] {
            let mut input = json!({"kind":"identify_media","paths":["test.mp4"],"allowWeb":true});
            if let Some(enabled) = choice {
                input["useAvscan"] = enabled.into();
            }
            let mut task: AiTaskRequest = serde_json::from_value(input).unwrap();
            task.resolve(&config).unwrap();
            let wire = json!(task);
            assert_eq!(wire["kind"], "media_identify");
            assert_eq!(wire["useAvscan"], choice.unwrap_or(true));
            let result: AiTaskResult = Runner::default().dispatch(None, &config, wire).unwrap();
            assert!(result.ok);
            assert_eq!(result.summary, choice.unwrap_or(true).to_string());
            let candidates = &json!(result)["identifyItems"][0]["candidates"];
            if choice.unwrap_or(true) {
                assert_eq!(candidates[0]["source"], "avscan");
            } else {
                assert_eq!(candidates, &json!([]));
            }
        }
    }

    #[test]
    fn runner_supports_adaptive_sampling_profiles_and_name_lookup() {
        use serde_json::json;
        let (tmp, config) = bridge_fixture();
        std::fs::write(tmp.path().join("face_engine.py"),r#"
def extract_face_candidates(host, path, *, auto_expand, burst_radius):
    assert auto_expand is False and burst_radius == 1.25
    return dict(path=path, duration=4, rounds_used=2, frames_checked=9, candidates=[])
def fetch_person_profiles(db, *, person_ids, overwrite, web_api_keys, chat_session, cancel_event):
    assert person_ids == [2] and overwrite and callable(chat_session) and not cancel_event.is_set()
    return dict(total_named=1, updated=1, details=[dict(person_id=2, birth_year=1991)])
def lookup_unnamed_person_name(db, person_id, *, web_api_keys, cancel_event):
    if person_id == 3:
        raise RuntimeError('unavailable')
    assert person_id == 2 and not cancel_event.is_set()
    return dict(codes_checked=4, candidates=[dict(name='甲', votes=3.25, source='web', sample_code='T-01')])
"#).unwrap();
        let runner = Runner::default();
        let req = serde_json::from_value(
            json!({"path":"test.mp4","autoExpand":false,"burstRadius":1.25}),
        )
        .unwrap();
        let preview = runner.extract_face_candidates(None, &config, req).unwrap();
        assert!(preview.ok, "{}", preview.summary);
        assert_eq!(
            (preview.rounds_used, preview.frames_checked),
            (Some(2), Some(9))
        );
        let resolve = |value| {
            let mut task: AiTaskRequest = serde_json::from_value(value).unwrap();
            task.resolve(&config)?;
            Ok::<_, String>(json!(task))
        };
        for kind in ["face_fetch_profiles", "lookup_unnamed_person"] {
            assert!(Cancellation::for_task(kind) == Cancellation::Cooperative);
        }
        assert!(resolve(json!({"kind":"face_fetch_profiles","personIds":[0]})).is_err());
        assert!(resolve(json!({"kind":"face_fetch_profiles","scope":"selected"})).is_err());
        let default_task = resolve(json!({"kind":"face_fetch_profiles"})).unwrap();
        assert_eq!(default_task["overwrite"], false);
        let task=resolve(json!({"kind":"face_fetch_profiles","personIds":[2],"overwrite":true,"paths":["stale"]})).unwrap();
        assert!(task["paths"].is_null());
        let result = runner
            .dispatch::<AiTaskResult>(None, &config, task)
            .unwrap();
        assert!(result.ok, "{}", result.summary);
        assert_eq!(json!(result)["details"][0]["birthYear"], 1991);
        assert_eq!(json!(result)["totalNamed"], 1);
        let lookup = runner.lookup_unnamed_person(None, &config, 2).unwrap();
        assert!(lookup.ok, "{}", lookup.summary);
        assert_eq!(lookup.codes_checked, 4);
        assert_eq!(
            json!(lookup)["candidates"][0],
            json!({"name":"甲","votes":3.25,"source":"web","sampleCode":"T-01"})
        );
        assert!(runner.lookup_unnamed_person(None, &config, 0).is_err());
        let err = runner.lookup_unnamed_person(None, &config, 3).unwrap();
        assert!(
            !err.ok && err.person_id == 3 && err.candidates.is_empty() && err.codes_checked == 0
        );
    }

    #[test]
    fn runner_round_trips_selected_manual_faces_through_python() {
        use serde_json::json;
        let (tmp, config) = bridge_fixture();
        std::fs::write(
            tmp.path().join("face_engine.py"),
            r#"
sample = dict(id='candidate', frame_sec=2.25, bbox=[1,2,3,4], det_score=.98,
              quality=.6, gender=None, data_url='data:image/jpeg;base64,YQ==', vec_b64='Yg==')
def extract_face_candidates(host, path, *, max_frames, timestamps, cancel_event):
    assert path == '测试.mp4' and max_frames == 18 and timestamps == [2.25]
    assert not cancel_event.is_set()
    return dict(path=path, duration=20.5, candidates=[sample], summary='预览')
def commit_manual_faces(host, db, pid, path, selected, *, set_cover):
    assert db.name == 'fixture.sqlite' and pid == 7 and path == '测试.mp4'
    assert selected == [sample] and set_cover
    return dict(person_id=pid, added=1, face_ids=[17], cover_face_id=17, summary='已保存')
"#,
        )
        .unwrap();
        for kind in ["extract_face_candidates", "commit_manual_faces"] {
            assert!(Cancellation::for_task(kind) == Cancellation::Cooperative);
        }
        let runner = Runner::default();
        let req = serde_json::from_value(json!({
            "path":"测试.mp4","maxFrames":18,"timestamps":[2.25]
        }))
        .unwrap();
        let preview = runner.extract_face_candidates(None, &config, req).unwrap();
        assert!(preview.ok, "{}", preview.summary);
        assert_eq!(preview.duration, 20.5);
        let candidate = &json!(preview)["candidates"][0];
        assert_eq!(candidate["frameSec"], 2.25);
        assert_eq!(candidate["detScore"], 0.98);
        assert_eq!(candidate["dataUrl"], "data:image/jpeg;base64,YQ==");
        assert_eq!(candidate["vecB64"], "Yg==");
        let req = serde_json::from_value(json!({
            "personId":7,"path":preview.path,"candidates":[candidate],"setCover":true
        }))
        .unwrap();
        let saved = runner.commit_manual_faces(None, &config, req).unwrap();
        assert_eq!(
            json!(saved),
            json!({
                "ok":true,"personId":7,"added":1,"faceIds":[17],"coverFaceId":17,"summary":"已保存","error":""
            })
        );
        let req = serde_json::from_value(json!({"path":"","personId":8,"candidates":[]})).unwrap();
        let rejected = runner.commit_manual_faces(None, &config, req).unwrap();
        assert!(!rejected.ok && rejected.person_id == 8 && rejected.face_ids.is_empty());
    }

    #[test]
    fn runner_round_trips_avatar_candidates_and_applies_the_selection() {
        use serde_json::json;
        let (tmp, config) = bridge_fixture();
        std::fs::write(
            tmp.path().join("face_engine.py"),
            r#"
def search_person_avatar_candidates(db, person_id, *, web_api_keys, limit, query_extra, cancel_event):
    assert person_id == 7 and db.name == 'fixture.sqlite' and not cancel_event.is_set()
    assert limit == 2 and query_extra == '照片' and web_api_keys == {}
    candidates = [dict(id=str(i), data_url='data:image/jpeg;base64,YQ==', vec_b64='Yg==',
                       quality=.6, similarity=sim, det_score=.98, title='照片', source_url='https://example.org/')
                  for i, sim in enumerate([.91, None])]
    return dict(person_id=person_id, name='甲', candidates=candidates, summary='备选')
def apply_person_avatar_candidate(db, person_id, data_url, vec_b64, *, quality):
    assert person_id == 7 and data_url == 'data:image/jpeg;base64,YQ==' and vec_b64 == 'Yg=='
    assert quality == .6
    return dict(person_id=person_id, cover_face_id=22, summary='已保存')
"#,
        ).unwrap();
        for kind in ["search_person_avatars", "apply_person_avatar"] {
            assert!(Cancellation::for_task(kind) == Cancellation::Cooperative);
        }
        let runner = Runner::default();
        let req =
            serde_json::from_value(json!({"personId":7,"limit":2,"queryExtra":"照片"})).unwrap();
        let result = runner.search_person_avatars(None, &config, req).unwrap();
        assert!(result.ok, "{}", result.summary);
        let response = json!(result);
        assert_eq!(response["personId"], 7);
        assert_eq!(response["name"], "甲");
        assert_eq!(response["candidates"][0]["similarity"], 0.91);
        let picked = &response["candidates"][1];
        assert_eq!(
            picked,
            &json!({"id":"1","dataUrl":"data:image/jpeg;base64,YQ==","vecB64":"Yg==",
            "quality":0.6,"similarity":null,"detScore":0.98,"title":"照片","sourceUrl":"https://example.org/"})
        );
        let req = serde_json::from_value(json!({"personId":7,"dataUrl":picked["dataUrl"],
            "vecB64":picked["vecB64"],"quality":picked["quality"]}))
        .unwrap();
        let saved = runner.apply_person_avatar(None, &config, req).unwrap();
        assert_eq!(
            json!(saved),
            json!({"ok":true,"personId":7,"coverFaceId":22,"summary":"已保存","error":""})
        );
        let req = serde_json::from_value(json!({"personId":0})).unwrap();
        let failed = runner.search_person_avatars(None, &config, req).unwrap();
        assert!(!failed.ok && failed.candidates.is_empty() && failed.error.is_some());
        let req = serde_json::from_value(json!({"personId":7,"dataUrl":"","vecB64":""})).unwrap();
        let failed = runner.apply_person_avatar(None, &config, req).unwrap();
        assert!(!failed.ok && failed.person_id == 7 && failed.cover_face_id.is_none());
    }

    #[test]
    fn subtitle_result_round_trips_through_the_bridge() {
        use serde_json::json;
        let (tmp, config) = bridge_fixture();
        std::fs::write(
            tmp.path().join("media_tag_engine.py"),
            r#"
def generate_subtitles(host, db, paths, *, allow_web, local_whisper, translate_zh,
                       overwrite, progress_cb, cancel_event, web_api_keys=None):
    assert paths == ["test.mp4"] and not cancel_event.is_set()
    assert not allow_web and web_api_keys is None and local_whisper
    assert not translate_zh and not overwrite
    progress_cb("生成字幕")
    return dict(total=1, web_found=0, generated=1, skipped=0, failed=0,
                subtitle_paths=["test.srt"], summary="字幕完成")
"#,
        )
        .unwrap();
        let mut task: AiTaskRequest = serde_json::from_value(json!({
            "kind":"subtitle_generate","scope":"roots","allowWeb":false,"translateZh":false
        }))
        .unwrap();
        task.resolve(&config).unwrap();
        let result = Runner::default()
            .dispatch::<AiTaskResult>(None, &config, json!(task))
            .unwrap();
        assert_eq!(
            json!(result),
            json!({
                "ok":true, "cancelled":false, "error":"", "summary":"字幕完成",
                "total":1, "webFound":0, "generated":1, "skipped":0, "failed":0,
                "subtitlePaths":["test.srt"]
            })
        );
    }

    #[test]
    fn normalize_tags_preserves_directory_scope_and_returns_counts() {
        use serde_json::json;
        let (tmp, mut config) = bridge_fixture();
        config.roots = vec!["D:/媒体".into()];
        let resolve = |input| {
            let mut task: AiTaskRequest = serde_json::from_value(input).unwrap();
            task.resolve(&config)?;
            Ok::<_, String>(json!(task))
        };
        assert!(Cancellation::for_task("normalize_tags") == Cancellation::Cooperative);
        let scoped =
            resolve(json!({"kind":"normalize_tags","scope":"roots","paths":["old"]})).unwrap();
        assert_eq!(scoped["roots"], json!(config.roots));
        assert!(scoped["paths"].is_null());
        let all = resolve(json!({"kind":"normalize_tags"})).unwrap();
        assert!(all["paths"].is_null() && all["roots"].is_null());
        assert_eq!(
            resolve(json!({"kind":"normalize_tags","scope":"roots","roots":[]})).unwrap()["roots"],
            json!([])
        );
        for input in [
            json!({"kind":"normalize_tags","scope":"selected","paths":["x"]}),
            json!({"kind":"normalize_tags","scope":"matched"}),
            json!({"kind":"normalize_tags","paths":["x"]}),
            json!({"kind":"normalize_tags","roots":[" "]}),
        ] {
            assert!(resolve(input).is_err());
        }
        std::fs::write(
            tmp.path().join("media_tag_engine.py"),
            r#"
def normalize_existing_tags(db, *, roots, report, cancel_event):
    assert db.name == 'fixture.sqlite' and not cancel_event.is_set()
    assert roots == ['E:/电影', 'F:/图集']
    report('正在清洗')
    return dict(scanned=9, renamed=4, removed=2, files_updated=3, summary='清洗完成')
"#,
        )
        .unwrap();
        let task = resolve(json!({"kind":"normalize_tags","roots":["E:/电影","F:/图集"]})).unwrap();
        let result = Runner::default()
            .dispatch::<AiTaskResult>(None, &config, task)
            .unwrap();
        assert!(result.ok, "{}", result.summary);
        assert_eq!(result.summary, "清洗完成");
        assert_eq!(
            json!(result.stats),
            json!({"scanned":9,"renamed":4,"removed":2,"filesUpdated":3})
        );
    }

    #[test]
    fn runner_dispatches_identity_and_plot_tasks_through_the_python_bridge() {
        use serde_json::json;
        let (tmp, config) = bridge_fixture();
        let base = tmp.path();
        std::fs::write(
            base.join("media_tag_engine.py"),
            r#"
def identify_unknown_media(host, db, paths, *, allow_web, cancel_event):
    assert not allow_web and paths == ['test.mp4'] and not cancel_event.is_set()
    return {'identify_items':[dict(content_key='key', path=paths[0], detected_actors=['演员'],
        candidates=[dict(code='AB-123', plot_hint='简介')], best_guess=None)]}
def enrich_plot_metadata(host, db, paths, *, allow_web, local_fallback, report, cancel_event, force,
                         min_plot_chars, web_sources=(), web_api_keys=None):
    assert paths == ['test.mp4'] and not cancel_event.is_set()
    assert allow_web == bool(web_sources) == bool(web_api_keys)
    assert force is local_fallback
    report('本地音画分析')
    return dict(summary=f'web={allow_web},local={local_fallback}'.lower())
"#,
        )
        .unwrap();
        std::fs::write(
            base.join("face_engine.py"),
            r#"
def refresh_local_covers(db, *, report, cancel_event):
    assert db.name == 'fixture.sqlite' and not cancel_event.is_set()
    report('重评封面')
    return dict(updated=2, total_persons=3)
def auto_name_persons(db, *, host, allow_web, cancel_event):
    assert not allow_web and not cancel_event.is_set()
    return dict(named=1, skipped=0, total_unnamed=1, details=[dict(person_id=5)])
def find_duplicate_persons(db, *, min_sim, allow_web, web_api_keys, report, cancel_event):
    assert min_sim == 0.51 and allow_web and not web_api_keys and not cancel_event.is_set()
    report('查同人')
    return dict(candidates=[dict(
        person_a=dict(person_id=2, name='甲', cover_face_id=9, media_count=3, face_count=5),
        person_b=dict(person_id=3, name='乙', cover_face_id=None, media_count=1, face_count=2),
        face_sim=0.76, name_overlap=False, web_verdict='unknown', web_evidence='',
        suggested_target_id=2, suggested_name='甲', aliases=['乙'], confidence='high', reason='相似')])
def fetch_person_avatars(db, *, person_ids, overwrite, web_api_keys, report, cancel_event):
    assert not web_api_keys and not cancel_event.is_set()
    assert (person_ids, overwrite) in [(None, False), ([5], True)]
    report('下载头像')
    return dict(fetched=1, total_named=2, details=[dict(person_id=5)], replaced=overwrite)
def enroll_known_actors(host, db, *, actor_root, samples_per_actor, female_only, report, cancel_event):
    assert actor_root is None and samples_per_actor == 3 and female_only and not cancel_event.is_set()
    return dict(summary='建档成功', enrolled=2, total_actors=3, skipped=1)
"#,
        )
        .unwrap();
        let runner = Runner::default();
        let run = |task| {
            let mut request: AiTaskRequest = serde_json::from_value(task).unwrap();
            request.resolve(&config)?;
            let result = runner.dispatch::<AiTaskResult>(None, &config, json!(request))?;
            assert!(result.ok, "{}", result.summary);
            Ok::<_, String>(json!(result))
        };
        let names = run(json!({"kind":"face_auto_name"})).unwrap();
        assert!(Cancellation::for_task("face_refresh_covers") == Cancellation::Cooperative);
        let covers = run(json!({"kind":"face_refresh_covers","scope":"roots"})).unwrap();
        assert_eq!(covers["totalPersons"], 3);
        assert_eq!(covers["updated"], 2);
        assert!(run(json!({"kind":"face_refresh_covers","scope":"matched"})).is_err());
        assert_eq!(names["details"][0]["personId"], 5);
        assert_eq!(names["totalUnnamed"], 1);
        assert!(names.get("duplicatePairs").is_none());
        assert!(Cancellation::for_task("face_find_duplicates") == Cancellation::Cooperative);
        let duplicates =
            run(json!({"kind":"face_find_duplicates","allowWeb":true,"minSim":0.51})).unwrap();
        assert_eq!(
            duplicates["duplicatePairs"],
            json!([{
                "personA":{"personId":2,"name":"甲","coverFaceId":9,"mediaCount":3,"faceCount":5},
                "personB":{"personId":3,"name":"乙","coverFaceId":null,"mediaCount":1,"faceCount":2},
                "faceSim":0.76,"nameOverlap":false,"webVerdict":"unknown","webEvidence":"",
                "suggestedTargetId":2,"suggestedName":"甲","aliases":["乙"],"confidence":"high","reason":"相似"
            }])
        );
        assert!(Cancellation::for_task("face_fetch_avatars") == Cancellation::Cooperative);
        let avatars = run(json!({"kind":"face_fetch_avatars","personIds":[]})).unwrap();
        assert_eq!(avatars["totalNamed"], 2);
        assert_eq!(avatars["replaced"], false);
        let avatar =
            run(json!({"kind":"face_fetch_avatars","personIds":[5],"overwrite":true})).unwrap();
        assert_eq!(avatar["details"][0]["personId"], 5);
        assert_eq!(avatar["replaced"], true);
        assert!(run(json!({"kind":"face_fetch_avatars","personIds":[0]})).is_err());
        assert!(run(json!({"kind":"face_fetch_avatars","scope":"selected"})).is_err());
        let enrolled = run(json!({"kind":"face_enroll"})).unwrap();
        assert_eq!(enrolled["summary"], "建档成功");
        assert_eq!(enrolled["enrolled"], 2);
        assert_eq!(enrolled["totalActors"], 3);
        let records = base.join("整理记录");
        std::fs::create_dir(&records).unwrap();
        std::fs::write(
            records.join("搜索API配置.json"),
            r#"{"serper":"serper-fixture"}"#,
        )
        .unwrap();
        assert!(Cancellation::for_task("enrich_plot") == Cancellation::FlushScan);
        for web in [false, true] {
            for local in [false, true] {
                let plot = run(json!({
                    "kind": "enrich_plot", "scope": "selected", "paths": ["test.mp4"],
                    "allowWeb": web, "localFallback": local, "force": local
                }))
                .unwrap();
                assert_eq!(plot["summary"], format!("web={web},local={local}"));
            }
        }
        let task = json!({"kind":"media_identify","scope":"roots"});
        let result = run(task.clone()).unwrap();
        let item = &result["identifyItems"][0];
        assert_eq!(item["contentKey"], "key");
        assert_eq!(item["candidates"][0]["plotHint"], "简介");
        let db = rusqlite::Connection::open(&config.db_path).unwrap();
        db.execute_batch(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<30)
                          INSERT INTO content_files SELECT i,i||'.mp4' FROM n",
        )
        .unwrap();
        assert!(run(task).unwrap_err().contains("30"));
    }

    #[test]
    fn identity_terminal_events_round_trip() {
        for payload in [
            serde_json::json!({"named":2,"skipped":1,"totalUnnamed":3,"details":[{"personId":1,"name":"演员"}]}),
            serde_json::json!({"identifyItems":[{
                "contentKey":"key","name":"a.mp4","path":"D:/a.mp4","visualSummary":"概述","ocrCode":"AB-123",
                "detectedActors":["演员"],"candidates":[{"code":"AB-123","actor":"演员","title":"标题",
                "confidence":0.91,"reason":"字幕","plotHint":"剧情"}],"bestGuess":"AB-123","status":"ok"
            }]}),
        ] {
            let mut event = serde_json::json!({"type":"done","ok":true,"summary":"ok"});
            event
                .as_object_mut()
                .unwrap()
                .extend(payload.as_object().unwrap().clone());
            let Event::Done(result) = serde_json::from_value::<Event>(event).unwrap() else {
                panic!()
            };
            let result =
                serde_json::to_value(serde_json::from_value::<AiTaskResult>(result).unwrap())
                    .unwrap();
            for (key, value) in payload.as_object().unwrap() {
                assert_eq!(&result[key], value);
            }
        }
    }

    #[test]
    fn face_search_terminal_event_keeps_matches() {
        let event: Event=serde_json::from_str(r#"{"type":"done","ok":true,"summary":"ok",
            "matches":[{"contentKey":"test","similarity":0.93,"frameSec":2.5,"thumbPath":"test.jpg"}]}"#).unwrap();
        let Event::Done(result) = event else {
            panic!("expected result")
        };
        let result: AiTaskResult = serde_json::from_value(result).unwrap();
        assert_eq!(result.matches[0].content_key, "test");
        assert_eq!(result.matches[0].similarity, 0.93);
    }

    #[test]
    fn progress_and_terminal_protocol() {
        let mut cmd = Command::new("python");
        cmd.args(["-I","-B","-c",r#"import sys;sys.stdin.read();print('{"type":"progress","message":"p"}');print('{"type":"done","ok":true,"summary":"done"}')"#]);
        let runner = Runner::default();
        let result = runner
            .execute(cmd, b"{}", None, Cancellation::Immediate, |event| {
                assert_eq!(event.message, "p")
            })
            .unwrap();
        assert_eq!(result["ok"], true);
        assert!(runner.lock().unwrap().is_none());
    }

    #[test]
    fn scan_can_flush_before_cancellation() {
        let runner = Runner::default();
        let tmp = tempfile::tempdir().unwrap();
        let marker = tmp.path().join("cancel");
        let flushed = tmp.path().join("flushed");
        let mut cmd = Command::new("python");
        cmd.args([
            "-I",
            "-B",
            "-u",
            "-c",
            r#"import pathlib,sys,time
sys.stdin.read()
print('{"type":"progress","message":"ready"}')
while not pathlib.Path(sys.argv[1]).exists(): time.sleep(.02)
pathlib.Path(sys.argv[2]).touch()
print('{"type":"done","ok":false,"cancelled":true,"summary":"cancelled"}')"#,
        ])
        .arg(&marker)
        .arg(&flushed);
        let result = runner
            .execute(cmd, b"{}", Some(marker), Cancellation::FlushScan, |_| {
                runner.cancel().unwrap()
            })
            .unwrap();
        assert!(result["cancelled"] == true && flushed.exists());
    }

    #[test]
    fn intake_cancel_preserves_the_sidecars_partial_result() {
        let runner = Runner::default();
        let tmp = tempfile::tempdir().unwrap();
        let mut cmd = Command::new("python");
        let marker = tmp.path().join("cancel");
        cmd.args([
            "-I",
            "-B",
            "-u",
            "-c",
            r#"import pathlib,sys,time
sys.stdin.read()
print('{"type":"progress","message":"working"}')
for i in range(100):
    if pathlib.Path(sys.argv[1]).exists(): break
    time.sleep(.02)
else: raise RuntimeError('no cancellation')
print('{"type":"done","ok":false,"cancelled":true,"moved":1,"state":{"plans":[]}}')"#,
        ])
        .arg(&marker);
        let result = runner
            .execute(
                cmd,
                b"{}",
                Some(marker),
                Cancellation::for_task("intake_exec"),
                |_| {
                    runner.cancel().unwrap();
                },
            )
            .unwrap();
        assert_eq!(result["moved"], 1);
        assert_eq!(result["state"]["plans"], serde_json::json!([]));
        assert_eq!(result["cancelled"], true);
    }

    #[test]
    fn cancellation_and_exclusion() {
        let runner = Runner::default();
        let mut cmd = Command::new("python");
        cmd.args(["-I","-B","-u","-c",r#"import sys,time;sys.stdin.read();print('{"type":"progress","message":"ready"}');time.sleep(5)"#]);
        let result = runner
            .execute(cmd, b"{}", None, Cancellation::Immediate, |_| {
                assert!(runner
                    .execute(
                        Command::new("unreachable"),
                        b"{}",
                        None,
                        Cancellation::Immediate,
                        |_| {}
                    )
                    .is_err());
                runner.cancel().unwrap();
            })
            .unwrap();
        assert!(result["cancelled"] == true && result["ok"] == false);
        assert!(runner.lock().unwrap().is_none());
    }

    #[test]
    fn native_routes_need_no_python_and_ocr_still_does() {
        use serde_json::json;
        let (tmp, mut config) = bridge_fixture();
        config.python_exe.clear();
        config.engine_dir.clear();
        let path = tmp.path().join("SSIS-123.mkv");
        std::fs::write(&path, b"x").unwrap();
        let conn = rusqlite::Connection::open(&config.db_path).unwrap();
        conn.execute(
            "INSERT INTO content_files VALUES ('local',?)",
            [path.to_string_lossy()],
        )
        .unwrap();
        let runner = Runner::default();
        let run = |input| {
            runner
                .run_task(None, config.clone(), serde_json::from_value(input).unwrap())
                .map(|r| json!(r))
        };
        for mut input in [
            json!({"scope":"selected","paths":[path]}),
            json!({"scope":"matched","searchParams":{"roots":[tmp.path()]},"checkHardsub":false}),
            json!({"scope":"roots","roots":[tmp.path()],"detectHardsub":false}),
        ] {
            input["kind"] = json!("scan_video_attributes");
            input["checkEmbedded"] = json!(false);
            let r = run(input).unwrap();
            assert_eq!(r["ok"], true, "{r}");
            assert_eq!(r["total"], 1);
            assert_eq!(r["noSubtitle"], 1);
            assert_eq!(r["censored"], 1);
            assert_eq!(r["failed"], 0);
            assert!(runner.lock().unwrap().is_none());
        }
        let result = run(json!({"kind":"normalize_tags"})).unwrap();
        assert_eq!(
            result,
            json!({"ok":true,"error":"","cancelled":false,"summary":"没有需要清洗的标签。","filesUpdated":0,"scanned":0,"renamed":0,"removed":0})
        );
        for field in ["checkHardsub", "detectHardsub"] {
            let mut input = json!({"kind":"scan_video_attributes","paths":[path]});
            input[field] = json!(true);
            assert!(run(input).unwrap_err().contains("Python"));
        }
    }

    #[test]
    fn native_task_exclusion_and_cooperative_cancellation_share_the_runner() {
        let runner = Runner::default();
        let flag = Arc::new(AtomicBool::new(false));
        *runner.lock().unwrap() = Some(Task::Native(flag.clone()));
        assert!(runner
            .execute(
                Command::new("unreachable"),
                b"{}",
                None,
                Cancellation::Immediate,
                |_| {}
            )
            .unwrap_err()
            .contains("已有 AI 任务"));
        runner.cancel().unwrap();
        assert!(flag.load(Ordering::Relaxed));
    }
}
