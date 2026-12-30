mod avscan;
mod tag_norm;
mod video_attrs;
use avscan::{AvscanFrameRequest, AvscanFrameResult};
mod config;
mod db;
mod dedup;
mod intake;
mod settings;
mod sidecar;
mod thumbs;

use config::AppConfig;
use db::faces::{
    self, FacePersonStat, FaceSample, FaceSearchResult, SplitResult, UpdatePersonProfileRequest,
};
use db::{
    ActorStat, ApplyMediaIdentityRequest, BatchAssignActorRequest, ChangeCount, LibraryStats,
    MediaSearchResult, SearchParams, TagStat, UpdateMediaMetadataRequest,
};
use settings::{SearchApiStatus, TagVocabEntry};
use sidecar::{
    AiTaskRequest, AiTaskResult, ApplyPersonAvatarRequest, ApplyPersonAvatarResult,
    CommitManualFacesRequest, CommitManualFacesResult, ExtractFaceCandidatesRequest,
    ExtractFaceCandidatesResult, LookupUnnamedPersonResult, Runner, SearchPersonAvatarsRequest,
    SearchPersonAvatarsResult,
};
use std::{fs, io::Write, path::PathBuf, process::Command, time::SystemTime};
use tauri::{AppHandle, Manager, State, WindowEvent};

fn startup_log(message: &str) {
    let Some(dir) = dirs::data_local_dir().map(|p| p.join(config::APP_DIR)) else {
        return;
    };
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    if let Ok(mut file) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("startup.log"))
    {
        let time = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default();
        let _ = writeln!(
            file,
            "{} pid={} {message}",
            time.as_millis(),
            std::process::id()
        );
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_app_config() -> Result<AppConfig, String> {
    startup_log("frontend requested configuration");
    config::load()
}

#[tauri::command]
fn save_app_config(config: AppConfig) -> Result<AppConfig, String> {
    config::save(config)
}

#[tauri::command]
async fn get_search_api_status() -> Result<SearchApiStatus, String> {
    blocking(|| settings::api_status(&settings::records()?)).await
}

#[tauri::command]
async fn save_search_api_keys(
    serper_key: Option<String>,
    tavily_key: Option<String>,
    clear_serper: Option<bool>,
    clear_tavily: Option<bool>,
    append: Option<bool>,
    remove_serper_index: Option<usize>,
    remove_tavily_index: Option<usize>,
) -> Result<SearchApiStatus, String> {
    blocking(move || {
        settings::save_keys(
            &settings::records()?,
            serper_key,
            tavily_key,
            clear_serper.unwrap_or(false),
            clear_tavily.unwrap_or(false),
            settings::KeyEdit {
                append: append.unwrap_or(false),
                remove_serper_index,
                remove_tavily_index,
            },
        )
    })
    .await
}

#[tauri::command]
async fn get_tag_vocab() -> Result<Vec<TagVocabEntry>, String> {
    blocking(|| settings::vocab(&settings::records()?)).await
}

#[tauri::command]
async fn save_tag_vocab(vocab: Vec<TagVocabEntry>) -> Result<ChangeCount, String> {
    blocking(move || settings::save_vocab(&settings::records()?, vocab)).await
}

#[tauri::command]
async fn pick_folder() -> Option<String> {
    tokio::task::spawn_blocking(|| {
        rfd::FileDialog::new()
            .pick_folder()
            .map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn get_library_stats(roots: Option<Vec<String>>) -> Result<LibraryStats, String> {
    blocking(move || db::stats(config::load()?.db_path, roots.unwrap_or_default())).await
}

#[tauri::command]
async fn list_all_actors(roots: Option<Vec<String>>) -> Result<Vec<ActorStat>, String> {
    blocking(move || db::list_actors(&config::load()?.db_path, roots.unwrap_or_default())).await
}

#[tauri::command]
async fn list_all_tags(roots: Option<Vec<String>>) -> Result<Vec<TagStat>, String> {
    blocking(move || db::list_tags(&config::load()?.db_path, roots.unwrap_or_default())).await
}

#[tauri::command]
async fn search_media(params: SearchParams) -> Result<MediaSearchResult, String> {
    blocking(move || db::search(&config::load()?.db_path, params)).await
}

#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleStatus {
    pub has_external: bool,
    pub subtitle_paths: Vec<String>,
}

fn external_subtitles(path: PathBuf) -> SubtitleStatus {
    if !path.is_file() || db::media_kind(&path) != "video" {
        return SubtitleStatus::default();
    }
    let subtitle_paths = video_attrs::external_subtitles(&path);
    SubtitleStatus {
        has_external: !subtitle_paths.is_empty(),
        subtitle_paths,
    }
}

#[tauri::command]
async fn check_media_subtitles(path: String) -> Result<SubtitleStatus, String> {
    blocking(move || Ok(external_subtitles(path.into()))).await
}

#[tauri::command]
async fn get_media_thumbnail(full_path: String, file_type: String) -> Option<String> {
    thumbs::get(full_path, file_type).await
}

#[tauri::command]
async fn get_media_preview(
    path: String,
    kind: String,
) -> Result<thumbs::MediaPreviewResult, String> {
    thumbs::preview(path, kind).await
}

#[tauri::command]
async fn extract_video_frame(
    req: thumbs::ExtractVideoFrameRequest,
) -> Result<thumbs::VideoFrameResult, String> {
    thumbs::extract_video_frame(req).await
}

#[tauri::command]
async fn search_frame_avscan(req: AvscanFrameRequest) -> Result<AvscanFrameResult, String> {
    avscan::search_frame_avscan(req).await
}

#[tauri::command]
async fn rename_media_file(
    req: db::RenameMediaFileRequest,
) -> Result<db::RenameMediaFileResult, String> {
    blocking(move || db::rename_media_file(&config::load()?.db_path, req)).await
}

#[tauri::command]
async fn add_manual_tags(
    content_keys: Vec<String>,
    tags: Vec<String>,
) -> Result<ChangeCount, String> {
    blocking(move || db::edit(&config::load()?.db_path, content_keys, tags, true)).await
}

#[tauri::command]
async fn remove_manual_tags(
    content_keys: Vec<String>,
    tags: Vec<String>,
) -> Result<ChangeCount, String> {
    blocking(move || db::edit(&config::load()?.db_path, content_keys, tags, false)).await
}

fn media_path(path: String) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    if !path.is_absolute() || db::media_kind(&path) == "other" || !path.is_file() {
        return Err("请选择有效的媒体文件".into());
    }
    Ok(path)
}

#[tauri::command]
async fn open_file(full_path: String) -> Result<(), String> {
    blocking(move || open::that(media_path(full_path)?).map_err(|e| e.to_string())).await
}

fn hidden(command: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    command
}

fn reveal_path(path: String) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(std::path::Component::Prefix(prefix))
        if matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return Err("请选择本地磁盘上的文件或目录".into());
    }
    if !path.is_absolute() || !(path.is_file() || path.is_dir()) {
        return Err("文件或目录不存在".into());
    }
    Ok(path)
}

#[test]
fn check_media_subtitles_matches_stem_and_language_and_handles_offline_files() {
    let tmp = tempfile::tempdir().unwrap();
    let video = tmp.path().join("Clip.01.MKV");
    let check = |path: &std::path::Path| {
        tauri::async_runtime::block_on(check_media_subtitles(path.to_string_lossy().into_owned()))
            .unwrap()
    };
    let expected = [
        "CLIP.01.sRt",
        "clip.01.zh.ASS",
        "clip.01.en.vtt",
        "Clip.01.ja.ssa",
        "clip.01.cht.srt",
        "clip.01.CHS.srt",
        "clip.01.zh-Hans.srt",
    ];
    for name in expected.into_iter().chain([
        "clip.010.srt",
        "clip.01.2.srt",
        "clip.01.trailer.srt",
        "clip.01.en.txt",
        "clip.01srt",
        "clip.01.srt.bak",
    ]) {
        fs::write(tmp.path().join(name), []).unwrap();
    }
    fs::create_dir(tmp.path().join("clip.01.fr.srt")).unwrap();
    for missing in [&video, &tmp.path().join("offline/video.mp4")] {
        let status = check(missing);
        assert!(!status.has_external && status.subtitle_paths.is_empty());
    }
    fs::write(&video, []).unwrap();
    let status = serde_json::json!(check(&video));
    let mut paths = expected.map(|s| tmp.path().join(s).to_string_lossy().into_owned());
    paths.sort();
    assert_eq!(
        status,
        serde_json::json!({"hasExternal":true,"subtitlePaths":paths})
    );
}

#[test]
fn reveal_accepts_local_directories_and_non_media_without_opening_them() {
    let tmp = tempfile::tempdir().unwrap();
    let doc = tmp.path().join("a,b.zip");
    std::fs::write(&doc, b"test").unwrap();
    for path in [tmp.path(), doc.as_path()] {
        let input = path.to_string_lossy().into_owned();
        assert_eq!(reveal_path(input.clone()).unwrap(), path);
        let canonical = path.canonicalize().unwrap();
        assert_eq!(
            reveal_path(canonical.to_string_lossy().into_owned()).unwrap(),
            canonical
        );
        assert!(media_path(input).is_err());
    }
    assert!(reveal_path(".".into()).is_err());
    assert!(reveal_path(tmp.path().join("missing").to_string_lossy().into_owned()).is_err());
}

#[tauri::command]
async fn reveal_in_explorer(full_path: String) -> Result<(), String> {
    blocking(move || {
        let path = reveal_path(full_path)?;
        #[cfg(windows)]
        {
            let exe = PathBuf::from(std::env::var_os("SystemRoot").ok_or("找不到 Windows 目录")?)
                .join("explorer.exe");
            let mut command = Command::new(exe);
            if !path.is_dir() {
                command.arg("/select,");
            }
            hidden(&mut command)
                .arg(path)
                .spawn()
                .map_err(|e| e.to_string())?;
            Ok(())
        }
        #[cfg(not(windows))]
        open::that(path.parent().unwrap_or(&path)).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn list_face_persons(
    roots: Option<Vec<String>>,
    query: Option<String>,
) -> Result<Vec<FacePersonStat>, String> {
    blocking(move || {
        faces::list_face_persons(&config::load()?.db_path, roots.unwrap_or_default(), query)
    })
    .await
}

#[tauri::command]
async fn get_face_thumbnail(thumb_path: String) -> Option<String> {
    tokio::task::spawn_blocking(move || thumbs::face(&config::load().ok()?, &thumb_path))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
async fn list_person_media(
    person_id: i64,
    roots: Option<Vec<String>>,
    limit: Option<usize>,
    offset: Option<usize>,
) -> Result<MediaSearchResult, String> {
    blocking(move || {
        faces::list_person_media(
            &config::load()?.db_path,
            person_id,
            roots.unwrap_or_default(),
            limit,
            offset,
        )
    })
    .await
}

#[tauri::command]
async fn list_person_faces(
    person_id: i64,
    limit: Option<usize>,
) -> Result<Vec<FaceSample>, String> {
    blocking(move || faces::list_person_faces(&config::load()?.db_path, person_id, limit)).await
}

#[tauri::command]
async fn set_media_rating(content_key: String, rating: i32) -> Result<ChangeCount, String> {
    blocking(move || db::set_media_rating(&config::load()?.db_path, &content_key, rating)).await
}

#[tauri::command]
async fn set_person_rating(person_id: i64, rating: i32) -> Result<ChangeCount, String> {
    blocking(move || faces::set_person_rating(&config::load()?.db_path, person_id, rating)).await
}

#[tauri::command]
async fn update_person_profile(req: UpdatePersonProfileRequest) -> Result<ChangeCount, String> {
    blocking(move || faces::update_person_profile(&config::load()?.db_path, req)).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportFaceResult {
    ok: bool,
    exported_path: String,
    opened_url: bool,
    summary: String,
}

#[tauri::command]
async fn export_person_face_for_lookup(
    person_id: i64,
    open_url: Option<bool>,
) -> Result<ExportFaceResult, String> {
    let path = blocking(move || {
        faces::export_person_face_for_lookup(&config::load()?, person_id, &std::env::temp_dir())
    })
    .await?;
    let exported_path = path.to_string_lossy().into_owned();
    let revealed = reveal_in_explorer(exported_path.clone()).await.is_ok();
    let requested = open_url.unwrap_or(true);
    let opened_url = requested
        && blocking(|| {
            open::that("https://xslist.org/zh/searchByImage").map_err(|e| e.to_string())
        })
        .await
        .is_ok();
    let mut summary = String::from("已导出头像，请手动拖入识图页面");
    if !revealed {
        summary.push_str("，未能在资源管理器中定位文件");
    }
    if requested && !opened_url {
        summary.push_str("，未能打开识图页面");
    }
    Ok(ExportFaceResult {
        ok: true,
        exported_path,
        opened_url,
        summary,
    })
}

#[tauri::command]
async fn lookup_unnamed_person(
    app: AppHandle,
    runner: State<'_, Runner>,
    person_id: i64,
) -> Result<LookupUnnamedPersonResult, String> {
    let runner = runner.inner().clone();
    blocking(move || runner.lookup_unnamed_person(Some(app), &config::load()?, person_id)).await
}

#[tauri::command]
async fn set_face_person_cover(person_id: i64, face_id: i64) -> Result<ChangeCount, String> {
    blocking(move || faces::set_face_person_cover(&config::load()?.db_path, person_id, face_id))
        .await
}

#[tauri::command]
async fn delete_face_person(
    person_id: i64,
    ignore_dir: Option<bool>,
) -> Result<ChangeCount, String> {
    blocking(move || faces::delete_face_person(&config::load()?.db_path, person_id, ignore_dir))
        .await
}

#[tauri::command]
async fn delete_face_samples(face_ids: Vec<i64>) -> Result<ChangeCount, String> {
    blocking(move || faces::delete_face_samples(&config::load()?.db_path, face_ids)).await
}

#[tauri::command]
async fn clear_face_data(mode: String) -> Result<ChangeCount, String> {
    blocking(move || faces::clear_face_data(&config::load()?.db_path, &mode)).await
}

#[tauri::command]
async fn apply_media_identity(req: ApplyMediaIdentityRequest) -> Result<ChangeCount, String> {
    blocking(move || db::apply_media_identity(&config::load()?.db_path, req)).await
}

#[tauri::command]
async fn update_media_metadata(req: UpdateMediaMetadataRequest) -> Result<ChangeCount, String> {
    blocking(move || db::update_media_metadata(&config::load()?.db_path, req)).await
}

#[tauri::command]
async fn remove_missing_media_item(
    content_key: String,
    path: String,
) -> Result<ChangeCount, String> {
    blocking(move || db::remove_missing_media_item(&config::load()?.db_path, &content_key, &path))
        .await
}

#[tauri::command]
async fn purge_missing_media_items(roots: Option<Vec<String>>) -> Result<ChangeCount, String> {
    blocking(move || {
        db::purge_missing_media_items(&config::load()?.db_path, roots.unwrap_or_default())
    })
    .await
}

#[tauri::command]
async fn batch_assign_actor(req: BatchAssignActorRequest) -> Result<ChangeCount, String> {
    blocking(move || db::batch_assign_actor(&config::load()?.db_path, req)).await
}

#[tauri::command]
async fn rename_face_person(
    person_id: i64,
    name: String,
    sync_to_media_actor: Option<bool>,
) -> Result<ChangeCount, String> {
    blocking(move || {
        faces::rename_face_person(
            &config::load()?.db_path,
            person_id,
            name,
            sync_to_media_actor.unwrap_or(true),
        )
    })
    .await
}

#[tauri::command]
async fn merge_face_persons(
    target_person_id: i64,
    source_person_ids: Vec<i64>,
) -> Result<ChangeCount, String> {
    blocking(move || {
        faces::merge_face_persons(
            &config::load()?.db_path,
            target_person_id,
            source_person_ids,
        )
    })
    .await
}

#[tauri::command]
async fn split_faces_to_new_person(
    face_ids: Vec<i64>,
    new_name: Option<String>,
) -> Result<SplitResult, String> {
    blocking(move || faces::split_faces_to_new_person(&config::load()?.db_path, face_ids, new_name))
        .await
}

#[tauri::command]
async fn clear_auto_tags(roots: Option<Vec<String>>) -> Result<ChangeCount, String> {
    blocking(move || faces::clear_auto_tags(&config::load()?.db_path, roots.unwrap_or_default()))
        .await
}

#[tauri::command]
async fn pick_image_file() -> Option<String> {
    tokio::task::spawn_blocking(|| {
        rfd::FileDialog::new()
            .add_filter("图片", &["jpg", "jpeg", "png", "webp", "bmp"])
            .pick_file()
            .map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn search_by_face_image(
    app: AppHandle,
    runner: State<'_, Runner>,
    image_path: String,
    roots: Option<Vec<String>>,
    min_sim: Option<f64>,
    limit: Option<usize>,
) -> Result<FaceSearchResult, String> {
    let runner = runner.inner().clone();
    blocking(move || {
        runner.search_faces(
            app,
            config::load()?,
            image_path,
            roots.unwrap_or_default(),
            min_sim,
            limit,
        )
    })
    .await
}

#[tauri::command]
async fn extract_face_candidates(
    app: AppHandle,
    runner: State<'_, Runner>,
    req: ExtractFaceCandidatesRequest,
) -> Result<ExtractFaceCandidatesResult, String> {
    let runner = runner.inner().clone();
    blocking(move || runner.extract_face_candidates(Some(app), &config::load()?, req)).await
}

#[tauri::command]
async fn commit_manual_faces(
    app: AppHandle,
    runner: State<'_, Runner>,
    req: CommitManualFacesRequest,
) -> Result<CommitManualFacesResult, String> {
    let runner = runner.inner().clone();
    blocking(move || runner.commit_manual_faces(Some(app), &config::load()?, req)).await
}

#[tauri::command]
async fn search_person_avatars(
    app: AppHandle,
    runner: State<'_, Runner>,
    req: SearchPersonAvatarsRequest,
) -> Result<SearchPersonAvatarsResult, String> {
    let runner = runner.inner().clone();
    blocking(move || runner.search_person_avatars(Some(app), &config::load()?, req)).await
}

#[tauri::command]
async fn apply_person_avatar(
    app: AppHandle,
    runner: State<'_, Runner>,
    req: ApplyPersonAvatarRequest,
) -> Result<ApplyPersonAvatarResult, String> {
    let runner = runner.inner().clone();
    blocking(move || runner.apply_person_avatar(Some(app), &config::load()?, req)).await
}

#[tauri::command]
async fn run_ai_task(
    app: AppHandle,
    runner: State<'_, Runner>,
    task: AiTaskRequest,
) -> Result<AiTaskResult, String> {
    let runner = runner.inner().clone();
    blocking(move || runner.run(app, config::load()?, task)).await
}

#[tauri::command]
fn cancel_ai_task(runner: State<'_, Runner>) -> Result<(), String> {
    runner.cancel()
}

pub fn run() {
    // Tauri creates configured windows before our setup callback and panics on failure.
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if info
            .payload_as_str()
            .is_some_and(|s| s.starts_with("Failed to setup app"))
        {
            startup_log(&info.to_string());
        } else if let Some(location) = info.location() {
            startup_log(&format!("panic at {location}"));
        }
        previous(info);
    }));
    startup_log("starting");
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.unminimize();
                let _ = main.show();
                let _ = main.set_focus();
            }
        }))
        .manage(Runner::default())
        .setup(|app| {
            let main = app
                .get_webview_window("main")
                .ok_or("main window was not created")?;
            main.show()?;
            main.unminimize()?;
            if let Err(error) = main.set_focus() {
                startup_log(&format!("focus failed: {error}"));
            }
            startup_log("main shown");
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    WindowEvent::CloseRequested { .. } => startup_log("main close requested"),
                    WindowEvent::Destroyed => startup_log("main destroyed"),
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_app_config,
            save_app_config,
            get_search_api_status,
            save_search_api_keys,
            get_tag_vocab,
            save_tag_vocab,
            pick_folder,
            get_library_stats,
            list_all_tags,
            list_all_actors,
            search_media,
            check_media_subtitles,
            get_media_thumbnail,
            get_media_preview,
            extract_video_frame,
            search_frame_avscan,
            rename_media_file,
            add_manual_tags,
            remove_manual_tags,
            list_face_persons,
            get_face_thumbnail,
            list_person_media,
            list_person_faces,
            set_media_rating,
            set_person_rating,
            update_person_profile,
            export_person_face_for_lookup,
            lookup_unnamed_person,
            set_face_person_cover,
            delete_face_person,
            delete_face_samples,
            clear_face_data,
            apply_media_identity,
            update_media_metadata,
            remove_missing_media_item,
            purge_missing_media_items,
            batch_assign_actor,
            rename_face_person,
            merge_face_persons,
            split_faces_to_new_person,
            clear_auto_tags,
            pick_image_file,
            search_by_face_image,
            extract_face_candidates,
            commit_manual_faces,
            search_person_avatars,
            apply_person_avatar,
            open_file,
            reveal_in_explorer,
            run_ai_task,
            dedup::run_dedup_scan,
            dedup::run_dedup_ai_analyze,
            dedup::compare_dedup_images,
            dedup::execute_dedup_quarantine,
            dedup::list_quarantine_batches,
            dedup::restore_quarantine_batch,
            intake::get_intake_state,
            intake::run_intake_plan,
            intake::run_intake_chat,
            intake::apply_intake_pending,
            intake::update_intake_plans,
            intake::execute_intake_plans,
            intake::reset_intake_session,
            cancel_ai_task
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|error| {
            startup_log(&format!("startup failed: {error}"));
            panic!("无法启动 Czkawka Smart Organizer: {error}");
        });
}
