use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MountProfile {
    pub id: String,
    pub name: String,
    pub remote_name: String,
    #[serde(default)]
    pub remote_path: String,
    pub mount_point: String,
    #[serde(default)]
    pub volume_name: String,
    #[serde(default = "default_true")]
    pub auto_mount: bool,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default = "default_preset")]
    pub preset: String, // "office" | "media" | "minimal" | "custom"
    #[serde(default = "default_vfs_cache_mode")]
    pub vfs_cache_mode: String, // "off" | "minimal" | "writes" | "full"
    #[serde(default = "default_vfs_cache_max_size")]
    pub vfs_cache_max_size: String,
    #[serde(default = "default_vfs_cache_max_age")]
    pub vfs_cache_max_age: String,
    #[serde(default = "default_dir_cache_time")]
    pub dir_cache_time: String,
    #[serde(default = "default_chunk_size")]
    pub vfs_read_chunk_size: String,
    #[serde(default)]
    pub network_mode: bool,
}

impl MountProfile {
    pub fn apply_preset_if_needed(&mut self) {
        match self.preset.as_str() {
            "office" => {
                self.vfs_cache_mode = "full".to_string();
                self.vfs_cache_max_size = "10G".to_string();
                self.vfs_cache_max_age = "24h".to_string();
                self.dir_cache_time = "5m".to_string();
                self.vfs_read_chunk_size = "32M".to_string();
            }
            "media" => {
                self.vfs_cache_mode = "full".to_string();
                self.vfs_cache_max_size = "20G".to_string();
                self.vfs_cache_max_age = "6h".to_string();
                self.dir_cache_time = "15m".to_string();
                self.vfs_read_chunk_size = "64M".to_string();
            }
            "minimal" => {
                self.vfs_cache_mode = "writes".to_string();
                self.vfs_cache_max_size = "2G".to_string();
                self.vfs_cache_max_age = "1h".to_string();
                self.dir_cache_time = "5m".to_string();
                self.vfs_read_chunk_size = "16M".to_string();
            }
            _ => {}
        }
    }

    pub fn sanitize(&mut self) {
        self.name = self.name.trim().to_string();
        self.remote_name = self.remote_name.trim().trim_end_matches(':').to_string();
        self.remote_path = self.remote_path.trim().trim_start_matches('/').to_string();
        self.mount_point = self.mount_point.trim().to_string();
        if self.mount_point.len() == 1 && self.mount_point.chars().all(|c| c.is_ascii_alphabetic())
        {
            self.mount_point = format!("{}:", self.mount_point.to_ascii_uppercase());
        } else if self.mount_point.len() == 2 && self.mount_point.ends_with(':') {
            self.mount_point = self.mount_point.to_ascii_uppercase();
        }
        if self.volume_name.trim().is_empty() {
            self.volume_name = if self.name.is_empty() {
                self.remote_name.clone()
            } else {
                self.name.clone()
            };
        }
        self.apply_preset_if_needed();
    }

    pub fn fs_spec(&self) -> String {
        if self.remote_path.is_empty() {
            format!("{}:", self.remote_name)
        } else {
            format!("{}:{}", self.remote_name, self.remote_path)
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncJob {
    pub id: String,
    pub name: String,
    #[serde(default = "default_sync_direction")]
    pub direction: String, // "upload" (本地->云端) | "download" (云端->本地) | "bisync" (双向) | "cloud_to_cloud" (云端->云端)
    #[serde(default)]
    pub local_path: String,
    #[serde(default)]
    pub source_remote_name: String, // 仅 cloud_to_cloud 使用
    #[serde(default)]
    pub source_remote_path: String, // 仅 cloud_to_cloud 使用
    pub remote_name: String,
    #[serde(default)]
    pub remote_path: String,
    #[serde(default = "default_sync_mode")]
    pub mode: String, // "sync" | "copy" (bisync 模式下忽略)
    #[serde(default = "default_true")]
    pub backup_deleted: bool,
    #[serde(default = "default_excludes")]
    pub excludes: Vec<String>,
    #[serde(default = "default_schedule_kind")]
    pub schedule_kind: String, // "manual" | "interval" | "daily"
    #[serde(default = "default_interval_mins")]
    pub interval_mins: u32,
    #[serde(default = "default_daily_time")]
    pub daily_time: String, // "HH:MM"
    #[serde(default = "default_true")]
    pub enabled: bool,
}

impl SyncJob {
    pub fn sanitize(&mut self) {
        self.name = self.name.trim().to_string();
        if !matches!(
            self.direction.as_str(),
            "upload" | "download" | "bisync" | "cloud_to_cloud"
        ) {
            self.direction = "upload".to_string();
        }
        self.local_path = self.local_path.trim().to_string();
        self.source_remote_name = self.source_remote_name.trim().trim_end_matches(':').to_string();
        self.source_remote_path = self
            .source_remote_path
            .trim()
            .trim_start_matches('/')
            .trim_end_matches('/')
            .to_string();
        self.remote_name = self.remote_name.trim().trim_end_matches(':').to_string();
        self.remote_path = self
            .remote_path
            .trim()
            .trim_start_matches('/')
            .trim_end_matches('/')
            .to_string();
        if !matches!(self.mode.as_str(), "sync" | "copy") {
            self.mode = "sync".to_string();
        }
        if !matches!(self.schedule_kind.as_str(), "manual" | "interval" | "daily") {
            self.schedule_kind = "manual".to_string();
        }
        self.interval_mins = self.interval_mins.clamp(5, 1440);
        if self.daily_time.trim().len() != 5 || !self.daily_time.contains(':') {
            self.daily_time = "23:00".to_string();
        }
        self.excludes = self
            .excludes
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
    }

    pub fn remote_spec(&self) -> String {
        if self.remote_path.is_empty() {
            format!("{}:", self.remote_name)
        } else {
            format!("{}:{}", self.remote_name, self.remote_path)
        }
    }

    pub fn source_remote_spec(&self) -> String {
        if self.source_remote_path.is_empty() {
            format!("{}:", self.source_remote_name)
        } else {
            format!("{}:{}", self.source_remote_name, self.source_remote_path)
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default = "default_theme")]
    pub theme: String, // "system" | "light" | "dark"
    #[serde(default = "default_language")]
    pub language: String, // "system" | "zh_cn" | "en_us"
    #[serde(default)]
    pub auto_start: bool,
    #[serde(default = "default_true")]
    pub auto_start_engine: bool,
    #[serde(default)]
    pub explorer_menu: bool,
    #[serde(default = "default_true")]
    pub dirty_upload_warning: bool,
    #[serde(default)]
    pub onboarding_completed: bool,
    #[serde(default)]
    pub custom_rclone_path: String,
    #[serde(default)]
    pub custom_rclone_conf_path: String,
    #[serde(default)]
    pub cache_dir: String,
    #[serde(default = "default_go_mem_limit")]
    pub go_mem_limit_mb: u32,
    #[serde(default = "default_buffer_size")]
    pub global_buffer_size: String,
    #[serde(default)]
    pub bwlimit: String, // "" 或 "off" = 不限速，否则如 "5M"
    #[serde(default = "default_proxy_mode")]
    pub proxy_mode: String, // "system" | "direct" | "custom"
    #[serde(default)]
    pub custom_proxy_url: String,
    #[serde(default = "default_update_repo")]
    pub update_repo: String,
    #[serde(default)]
    pub update_mirror: String,
    #[serde(default)]
    pub mounts: Vec<MountProfile>,
    #[serde(default)]
    pub sync_jobs: Vec<SyncJob>,
}

fn default_true() -> bool {
    true
}
fn default_theme() -> String {
    "system".to_string()
}
fn default_language() -> String {
    "system".to_string()
}
fn default_preset() -> String {
    "office".to_string()
}
fn default_vfs_cache_mode() -> String {
    "full".to_string()
}
fn default_vfs_cache_max_size() -> String {
    "10G".to_string()
}
fn default_vfs_cache_max_age() -> String {
    "24h".to_string()
}
fn default_dir_cache_time() -> String {
    "5m".to_string()
}
fn default_chunk_size() -> String {
    "32M".to_string()
}
fn default_go_mem_limit() -> u32 {
    128
}
fn default_buffer_size() -> String {
    "16M".to_string()
}
fn default_proxy_mode() -> String {
    "system".to_string()
}
fn default_update_repo() -> String {
    "Moebyte/MoeClone".to_string()
}
fn default_sync_direction() -> String {
    "upload".to_string()
}
fn default_sync_mode() -> String {
    "sync".to_string()
}
fn default_schedule_kind() -> String {
    "manual".to_string()
}
fn default_interval_mins() -> u32 {
    30
}
fn default_daily_time() -> String {
    "23:00".to_string()
}
fn default_excludes() -> Vec<String> {
    vec![
        "~$*".to_string(),
        "*.tmp".to_string(),
        "Thumbs.db".to_string(),
        ".DS_Store".to_string(),
    ]
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            language: default_language(),
            auto_start: false,
            auto_start_engine: true,
            explorer_menu: false,
            dirty_upload_warning: true,
            onboarding_completed: false,
            custom_rclone_path: String::new(),
            custom_rclone_conf_path: String::new(),
            cache_dir: String::new(),
            go_mem_limit_mb: default_go_mem_limit(),
            global_buffer_size: default_buffer_size(),
            bwlimit: String::new(),
            proxy_mode: default_proxy_mode(),
            custom_proxy_url: String::new(),
            update_repo: default_update_repo(),
            update_mirror: String::new(),
            mounts: Vec::new(),
            sync_jobs: Vec::new(),
        }
    }
}

impl AppConfig {
    pub fn sanitize(&mut self) {
        if !matches!(self.theme.as_str(), "system" | "light" | "dark") {
            self.theme = "system".to_string();
        }
        if !matches!(self.language.as_str(), "system" | "zh_cn" | "en_us") {
            self.language = "system".to_string();
        }
        if !matches!(self.proxy_mode.as_str(), "system" | "direct" | "custom") {
            self.proxy_mode = "system".to_string();
        }
        self.go_mem_limit_mb = self.go_mem_limit_mb.clamp(64, 4096);
        if self.global_buffer_size.trim().is_empty() {
            self.global_buffer_size = "16M".to_string();
        }
        self.bwlimit = self.bwlimit.trim().to_string();
        self.custom_rclone_path = self.custom_rclone_path.trim().to_string();
        self.custom_rclone_conf_path = self.custom_rclone_conf_path.trim().to_string();
        self.cache_dir = self.cache_dir.trim().to_string();
        self.custom_proxy_url = self.custom_proxy_url.trim().to_string();
        if self.update_repo.trim().is_empty() {
            self.update_repo = default_update_repo();
        }
        self.update_mirror = self.update_mirror.trim().to_string();
        for m in &mut self.mounts {
            m.sanitize();
        }
        for j in &mut self.sync_jobs {
            j.sanitize();
        }
    }

    pub fn data_dir() -> PathBuf {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                if dir.join("portable").exists() || dir.join("portable.txt").exists() {
                    return dir.join("data");
                }
            }
        }
        dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("MoeClone")
    }

    pub fn is_portable() -> bool {
        std::env::current_exe()
            .ok()
            .and_then(|p| {
                p.parent()
                    .map(|d| d.join("portable").exists() || d.join("portable.txt").exists())
            })
            .unwrap_or(false)
    }

    pub fn config_path() -> PathBuf {
        Self::data_dir().join("config.toml")
    }

    pub fn managed_bin_dir() -> PathBuf {
        Self::data_dir().join("bin")
    }

    pub fn managed_rclone_path() -> PathBuf {
        Self::managed_bin_dir().join("rclone.exe")
    }

    pub fn backup_rclone_path() -> PathBuf {
        Self::managed_bin_dir().join("rclone.old.exe")
    }

    pub fn staged_rclone_path() -> PathBuf {
        Self::managed_bin_dir().join("rclone.new.exe")
    }

    pub fn effective_rclone_path(&self) -> PathBuf {
        if !self.custom_rclone_path.is_empty() {
            PathBuf::from(&self.custom_rclone_path)
        } else {
            Self::managed_rclone_path()
        }
    }

    pub fn effective_rclone_conf_path(&self) -> PathBuf {
        if !self.custom_rclone_conf_path.is_empty() {
            PathBuf::from(&self.custom_rclone_conf_path)
        } else {
            Self::data_dir().join("rclone.conf")
        }
    }

    pub fn effective_cache_dir(&self) -> PathBuf {
        if !self.cache_dir.is_empty() {
            PathBuf::from(&self.cache_dir)
        } else {
            Self::data_dir().join("cache")
        }
    }

    pub fn resolved_proxy_url(&self) -> Option<String> {
        match self.proxy_mode.as_str() {
            "direct" => None,
            "custom" => {
                let s = self.custom_proxy_url.trim();
                if s.is_empty() {
                    None
                } else {
                    Some(s.to_string())
                }
            }
            _ => crate::theme::read_system_proxy(),
        }
    }

    pub fn load() -> Self {
        let path = Self::config_path();
        let mut cfg = fs::read_to_string(&path)
            .ok()
            .and_then(|s| toml::from_str::<Self>(&s).ok())
            .unwrap_or_default();
        cfg.sanitize();
        cfg
    }

    pub fn save(&self) -> Result<(), String> {
        let path = Self::config_path();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
        }
        let content =
            toml::to_string_pretty(self).map_err(|e| format!("序列化配置失败: {e}"))?;
        fs::write(&path, content).map_err(|e| format!("写入配置文件失败: {e}"))
    }
}
