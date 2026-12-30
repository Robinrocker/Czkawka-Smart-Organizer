use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const APP_DIR: &str = "CzkawkaSmartOrganizerV2";
const V1: &str = "20261220_Czkawka整理助手_v1";

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub db_path: String,
    pub python_exe: String,
    pub engine_dir: String,
    pub roots: Vec<String>,
    pub theme: String,
}

pub(crate) fn config_path() -> Result<PathBuf, String> {
    // Allow an isolated profile for smoke tests without opening the user's library.
    if let Some(path) = std::env::var_os("CZKAWKA_V2_CONFIG") {
        let path = PathBuf::from(path);
        if !path.is_absolute() || !path.is_file() {
            return Err("CZKAWKA_V2_CONFIG 必须指向已有配置文件的绝对路径".into());
        }
        return Ok(path);
    }
    Ok(dirs::config_dir()
        .ok_or("找不到应用配置目录")?
        .join(APP_DIR)
        .join("config.json"))
}

fn defaults() -> AppConfig {
    let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join(V1);
    let exe = std::env::current_exe().ok();
    let engine = exe
        .as_deref()
        .into_iter()
        .flat_map(Path::ancestors)
        .skip(1)
        .map(|dir| dir.join(V1))
        .find(|p| p.join("media_tag_engine.py").is_file())
        .unwrap_or(dev);
    AppConfig {
        db_path: engine
            .join("整理记录")
            .join("语义索引.sqlite")
            .to_string_lossy()
            .into_owned(),
        python_exe: engine
            .join("20261220_EXE构建_v1")
            .join("env")
            .join("Scripts")
            .join("python.exe")
            .to_string_lossy()
            .into_owned(),
        engine_dir: engine.to_string_lossy().into_owned(),
        roots: Vec::new(),
        theme: "light".into(),
    }
}

pub fn load() -> Result<AppConfig, String> {
    let path = config_path()?;
    match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("配置解析失败：{e}")),
        Err(e)
            if e.kind() == std::io::ErrorKind::NotFound
                && std::env::var_os("CZKAWKA_V2_CONFIG").is_none() =>
        {
            save(defaults())
        }
        Err(e) => Err(e.to_string()),
    }
}

pub fn save(config: AppConfig) -> Result<AppConfig, String> {
    persist(&config_path()?, &config).map_err(|e| e.to_string())?;
    Ok(config)
}

pub(crate) fn persist(path: &Path, config: &impl Serialize) -> std::io::Result<()> {
    let parent = path.parent().unwrap();
    fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer_pretty(file.as_file_mut(), config)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

#[cfg(test)]
#[test]
fn config_round_trip() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("config.json");
    let mut config = AppConfig {
        db_path: "mock.sqlite".into(),
        python_exe: "python".into(),
        engine_dir: ".".into(),
        roots: Vec::new(),
        theme: "light".into(),
    };
    persist(&path, &config).unwrap();
    config.roots.push("D:\\示例".into());
    persist(&path, &config).unwrap();
    let bytes = fs::read(path).unwrap();
    assert_eq!(config, serde_json::from_slice::<AppConfig>(&bytes).unwrap());
    assert!(String::from_utf8(bytes).unwrap().contains("pythonExe"));
}
