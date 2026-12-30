//! Typed IPC boundary. Only the sidecar owns the v1 session and its file stamps.
use crate::{blocking, config, sidecar::Runner};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, State};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Files,
    Folders,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Advisor {
    Qwen4,
    Chat4b,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Confidence {
    High,
    Medium,
    Low,
    Review,
    Manual,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntakePlanRequest {
    source_root: String,
    target_root: String,
    mode: Option<Mode>,
    use_face_link: Option<bool>,
    allow_web: Option<bool>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntakeChatRequest {
    message: String,
    advisor_model: Option<Advisor>,
    allow_web: Option<bool>,
    check_hardsub: Option<bool>,
    apply_immediately: Option<bool>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntakeApplyRequest {
    overwrite_manual: Option<bool>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Toggle {
    id: usize,
    selected: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reassign {
    ids: Vec<usize>,
    target_dir: String,
    create_dir: Option<bool>,
    reason: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntakePlanUpdateRequest {
    toggle_ids: Option<Vec<Toggle>>,
    reassign: Option<Reassign>,
    remove_rule_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntakeExecRequest {
    leave_lnk: Option<bool>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IntakePlanItem {
    id: usize,
    source_path: String,
    rel_path: String,
    name: String,
    is_dir: bool,
    size: u64,
    file_count: usize,
    target_dir: String,
    target_rel: String,
    create_dir: bool,
    confidence: Confidence,
    reason: String,
    selected: bool,
    manual: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    face_actor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    subtitle_status: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IntakeCategoryItem {
    path: String,
    rel_path: String,
    name: String,
    count: usize,
}

#[derive(Serialize, Deserialize)]
struct IntakeChatMessage {
    role: String,
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    timestamp: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IntakeRuleItem {
    id: String,
    description: String,
    target_rel: String,
    rule_type: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntakeState {
    has_session: bool,
    source_root: String,
    target_root: String,
    mode: Mode,
    use_face_link: bool,
    plans: Vec<IntakePlanItem>,
    categories: Vec<IntakeCategoryItem>,
    chat_history: Vec<IntakeChatMessage>,
    rules: Vec<IntakeRuleItem>,
    has_pending: bool,
    pending_summary: String,
    face_linked_count: usize,
    summary: String,
}

#[derive(Serialize, Deserialize)]
struct WebBlocked {
    source: String,
    reason: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntakeChatResult {
    ok: bool,
    reply: String,
    state: IntakeState,
    pending_summary: String,
    web_blocked: Vec<WebBlocked>,
    applied_rules_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct IntakeError {
    source: String,
    error: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntakeExecResult {
    ok: bool,
    moved: usize,
    failed: usize,
    skipped: usize,
    created_dirs: Vec<String>,
    summary: String,
    log_path: Option<String>,
    errors: Vec<IntakeError>,
    state: IntakeState,
}

fn decode<T: DeserializeOwned>(kind: &str, mut result: Value) -> Result<T, String> {
    if !result["state"].is_object() {
        return Err(result["error"]
            .as_str()
            .filter(|s| !s.is_empty())
            .or_else(|| result["summary"].as_str())
            .unwrap_or("入库引擎未返回会话")
            .to_owned());
    }
    let payload = match kind {
        "intake_chat" | "intake_exec" => result,
        _ => result["state"].take(),
    };
    serde_json::from_value(payload).map_err(|e| format!("入库结果格式无效：{e}"))
}

async fn dispatch<T: DeserializeOwned + Send + 'static>(
    app: AppHandle,
    runner: State<'_, Runner>,
    kind: &'static str,
    mut task: Value,
) -> Result<T, String> {
    task["kind"] = json!(kind);
    let runner = runner.inner().clone();
    blocking(move || decode(kind, runner.dispatch(Some(app), &config::load()?, task)?)).await
}

#[tauri::command]
pub async fn get_intake_state(
    app: AppHandle,
    runner: State<'_, Runner>,
) -> Result<IntakeState, String> {
    dispatch(app, runner, "intake_state", json!({})).await
}

#[tauri::command]
pub async fn run_intake_plan(
    app: AppHandle,
    runner: State<'_, Runner>,
    req: IntakePlanRequest,
) -> Result<IntakeState, String> {
    dispatch(app, runner, "intake_plan", json!(req)).await
}

#[tauri::command]
pub async fn run_intake_chat(
    app: AppHandle,
    runner: State<'_, Runner>,
    req: IntakeChatRequest,
) -> Result<IntakeChatResult, String> {
    dispatch(app, runner, "intake_chat", json!(req)).await
}

#[tauri::command]
pub async fn apply_intake_pending(
    app: AppHandle,
    runner: State<'_, Runner>,
    req: IntakeApplyRequest,
) -> Result<IntakeState, String> {
    dispatch(app, runner, "intake_apply", json!(req)).await
}

#[tauri::command]
pub async fn update_intake_plans(
    app: AppHandle,
    runner: State<'_, Runner>,
    req: IntakePlanUpdateRequest,
) -> Result<IntakeState, String> {
    dispatch(app, runner, "intake_update", json!(req)).await
}

#[tauri::command]
pub async fn execute_intake_plans(
    app: AppHandle,
    runner: State<'_, Runner>,
    req: IntakeExecRequest,
) -> Result<IntakeExecResult, String> {
    dispatch(app, runner, "intake_exec", json!(req)).await
}

#[tauri::command]
pub async fn reset_intake_session(
    app: AppHandle,
    runner: State<'_, Runner>,
) -> Result<IntakeState, String> {
    dispatch(app, runner, "intake_reset", json!({})).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn camel_case_requests_reject_unknown_modes_and_fields() {
        let plan: IntakePlanRequest = serde_json::from_value(json!({
            "sourceRoot":"in", "targetRoot":"out", "mode":"folders", "useFaceLink":false
        }))
        .unwrap();
        assert_eq!(json!(plan)["useFaceLink"], false);
        assert_eq!(json!(plan)["mode"], "folders");
        assert!(serde_json::from_value::<IntakePlanRequest>(json!({
            "sourceRoot":"in","targetRoot":"out","mode":"all"
        }))
        .is_err());
        assert!(serde_json::from_value::<IntakeChatRequest>(json!({
            "message":"应用", "advisorModel":"remote"
        }))
        .is_err());
        let chat: IntakeChatRequest = serde_json::from_value(json!({
            "message":"预览","advisorModel":"chat4b","checkHardsub":true,"applyImmediately":false
        }))
        .unwrap();
        assert_eq!(json!(chat)["advisorModel"], "chat4b");
        assert_eq!(json!(chat)["checkHardsub"], true);
        let edit: IntakePlanUpdateRequest = serde_json::from_value(json!({
            "toggleIds":[{"id":7,"selected":false}],
            "reassign":{"ids":[4],"targetDir":"new","createDir":true}
        }))
        .unwrap();
        assert_eq!(json!(edit)["reassign"]["createDir"], true);
        assert!(serde_json::from_value::<IntakeExecRequest>(json!({"leave_lnk":true})).is_err());
        assert!(
            serde_json::from_value::<IntakeExecRequest>(json!({"kind":"intake_reset"})).is_err()
        );
    }

    #[test]
    fn bridge_errors_are_not_reported_as_empty_sessions() {
        let error = decode::<IntakeState>("intake_plan", json!({"ok":false,"error":"已取消"}));
        assert_eq!(error.err().as_deref(), Some("已取消"));
        assert!(decode::<IntakeState>("intake_state", json!({"state":{}})).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn runner_round_trip_uses_only_fixture_files() {
        use std::{path::Path, process::Command};
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let tests = root.join("tests");
        let tmp = tempfile::tempdir_in(&tests).unwrap();
        let base = tmp.path();
        let python = root
            .join("../../20261220_Czkawka整理助手_v1/20261220_EXE构建_v1/env/Scripts/python.exe");
        let fixture = Command::new(&python)
            .args(["-I", "-B"])
            .arg(tests.join("test_intake.py"))
            .arg("fixture")
            .arg(base)
            .output()
            .unwrap();
        assert!(
            fixture.status.success(),
            "{}",
            String::from_utf8_lossy(&fixture.stderr)
        );
        let config = config::AppConfig {
            engine_dir: base.to_string_lossy().into_owned(),
            python_exe: python.to_string_lossy().into_owned(),
            db_path: base.join("fixture.sqlite").to_string_lossy().into_owned(),
            roots: vec![],
            theme: String::new(),
        };
        let runner = Runner::default();
        let run = |task: Value| runner.dispatch::<Value>(None, &config, task).unwrap();
        let read = |kind: &str, mut task: Value| {
            task["kind"] = json!(kind);
            decode::<IntakeState>(kind, run(task)).unwrap()
        };
        assert!(!read("intake_state", json!({})).has_session);
        let source = base.join("样本/来源");
        let target = base.join("样本/分类");
        let plan = read(
            "intake_plan",
            json!({"sourceRoot":source,"targetRoot":target}),
        );
        assert_eq!(plan.face_linked_count, 1);
        assert_eq!(json!(plan)["plans"][0]["faceActor"], "張愛");
        assert_eq!(json!(plan)["plans"][0]["confidence"], "high");
        let chat: IntakeChatResult = decode(
            "intake_chat",
            run(json!({"kind":"intake_chat","message":"改派"})),
        )
        .unwrap();
        assert!(chat.ok && chat.state.has_pending);
        let applied = read("intake_apply", json!({"overwriteManual":false}));
        assert!(!applied.has_pending && applied.plans[0].selected);
        assert_eq!(applied.rules.len(), 1);
        let edit = read(
            "intake_update",
            json!({"reassign":{"ids":[1],"targetDir":"新目录","createDir":true}}),
        );
        assert!(edit.plans[0].manual && edit.plans[0].create_dir);
        let result: IntakeExecResult = decode(
            "intake_exec",
            run(json!({"kind":"intake_exec","leaveLnk":false})),
        )
        .unwrap();
        assert!(result.ok && result.errors.is_empty());
        assert_eq!((result.moved, result.failed, result.skipped), (1, 0, 0));
        assert_eq!(result.created_dirs, ["新目录"]);
        assert!(target.join("新目录/alpha.jpg").is_file() && source.join("beta.jpg").is_file());
        assert_eq!(result.state.plans.len(), 2);
        let reset = read("intake_reset", json!({}));
        assert!(!reset.has_session && reset.rules.len() == 1);
    }
}
