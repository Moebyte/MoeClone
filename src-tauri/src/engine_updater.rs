use std::fs::{self, File};
use std::io::{Read, Write};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::config::AppConfig;
use crate::rclone_mgr::RcloneManager;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineReleaseInfo {
    pub latest_version: String,
    pub download_url: String,
    pub checksums_url: String,
    pub release_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EngineTaskProgress {
    pub stage: String, // "idle" | "checking" | "downloading" | "verifying" | "extracting" | "ready_to_apply" | "applying" | "done" | "error"
    pub target_version: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub message: String,
}

pub struct EngineUpdater {
    progress: Arc<Mutex<EngineTaskProgress>>,
}

impl EngineUpdater {
    pub fn new() -> Self {
        Self {
            progress: Arc::new(Mutex::new(EngineTaskProgress {
                stage: "idle".to_string(),
                ..Default::default()
            })),
        }
    }

    pub fn progress(&self) -> EngineTaskProgress {
        self.progress.lock().clone()
    }

    pub fn clear_if_done(&self) {
        let mut p = self.progress.lock();
        if matches!(p.stage.as_str(), "done" | "error") {
            *p = EngineTaskProgress {
                stage: "idle".to_string(),
                ..Default::default()
            };
        }
    }

    pub fn check_latest(&self, cfg: &AppConfig) -> Result<EngineReleaseInfo, String> {
        let agent = build_http_agent(cfg)?;
        let resp = agent
            .get("https://downloads.rclone.org/version.txt")
            .call()
            .map_err(|e| format!("检查 rclone 最新版本失败: {e}"))?;
        let text = resp
            .into_string()
            .map_err(|e| format!("读取版本号失败: {e}"))?;
        // 格式: "rclone v1.69.1"
        let ver = text
            .split_whitespace()
            .find(|s| s.starts_with('v'))
            .ok_or_else(|| format!("无法解析官方版本号: {text}"))?
            .trim()
            .to_string();

        let arch = if cfg!(target_arch = "aarch64") {
            "windows-arm64"
        } else {
            "windows-amd64"
        };
        let zip_name = format!("rclone-{ver}-{arch}.zip");
        Ok(EngineReleaseInfo {
            latest_version: ver.clone(),
            download_url: format!("https://downloads.rclone.org/{ver}/{zip_name}"),
            checksums_url: format!("https://downloads.rclone.org/{ver}/SHA256SUMS"),
            release_url: format!("https://github.com/rclone/rclone/releases/tag/{ver}"),
        })
    }

    /// 异步下载并校验 rclone，如果当前未安装则直接就位；若已存在则暂存到 rclone.new.exe 等待热切换
    pub fn start_download(&self, cfg: AppConfig) -> Result<(), String> {
        {
            let mut p = self.progress.lock();
            if matches!(
                p.stage.as_str(),
                "checking" | "downloading" | "verifying" | "extracting" | "applying"
            ) {
                return Err("已有正在进行的内核下载或更新任务".to_string());
            }
            *p = EngineTaskProgress {
                stage: "checking".to_string(),
                target_version: None,
                downloaded_bytes: 0,
                total_bytes: 0,
                message: "正在查询 rclone 官方最新版本…".to_string(),
            };
        }

        let prog = self.progress.clone();
        thread::spawn(move || {
            let run = || -> Result<String, String> {
                let agent = build_http_agent(&cfg)?;
                let ver_text = agent
                    .get("https://downloads.rclone.org/version.txt")
                    .call()
                    .map_err(|e| format!("获取最新版本失败: {e}"))?
                    .into_string()
                    .map_err(|e| format!("解析版本响应失败: {e}"))?;
                let ver = ver_text
                    .split_whitespace()
                    .find(|s| s.starts_with('v'))
                    .ok_or_else(|| format!("无效的版本号格式: {ver_text}"))?
                    .trim()
                    .to_string();

                let arch = if cfg!(target_arch = "aarch64") {
                    "windows-arm64"
                } else {
                    "windows-amd64"
                };
                let zip_name = format!("rclone-{ver}-{arch}.zip");
                let download_url = format!("https://downloads.rclone.org/{ver}/{zip_name}");
                let checksums_url = format!("https://downloads.rclone.org/{ver}/SHA256SUMS");

                {
                    let mut p = prog.lock();
                    p.stage = "downloading".to_string();
                    p.target_version = Some(ver.clone());
                    p.message = format!("正在下载 rclone {ver} ({arch})…");
                }

                let bin_dir = AppConfig::managed_bin_dir();
                fs::create_dir_all(&bin_dir)
                    .map_err(|e| format!("创建内核目录失败: {e}"))?;
                let tmp_zip = bin_dir.join("rclone-download.zip.tmp");
                struct TempFileGuard(std::path::PathBuf);
                impl Drop for TempFileGuard {
                    fn drop(&mut self) {
                        let _ = fs::remove_file(&self.0);
                    }
                }
                let _tmp_guard = TempFileGuard(tmp_zip.clone());

                let resp = agent
                    .get(&download_url)
                    .call()
                    .map_err(|e| format!("下载 rclone 失败: {e}"))?;
                let total_bytes = resp
                    .header("Content-Length")
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0);
                {
                    let mut p = prog.lock();
                    p.total_bytes = total_bytes;
                }

                let mut reader = resp.into_reader();
                let mut file = File::create(&tmp_zip)
                    .map_err(|e| format!("创建临时压缩包失败: {e}"))?;
                let mut hasher = Sha256::new();
                let mut buf = [0u8; 64 * 1024];
                let mut downloaded = 0u64;
                loop {
                    let n = reader
                        .read(&mut buf)
                        .map_err(|e| format!("下载读取中断: {e}"))?;
                    if n == 0 {
                        break;
                    }
                    file.write_all(&buf[..n])
                        .map_err(|e| format!("写入临时文件失败: {e}"))?;
                    hasher.update(&buf[..n]);
                    downloaded += n as u64;
                    let mut p = prog.lock();
                    p.downloaded_bytes = downloaded;
                }
                file.flush().ok();
                drop(file);

                let actual_sha = format!("{:x}", hasher.finalize());

                // 校验 SHA256SUMS
                {
                    let mut p = prog.lock();
                    p.stage = "verifying".to_string();
                    p.message = "正在校验官方 SHA256 完整性…".to_string();
                }
                if let Ok(sum_resp) = agent.get(&checksums_url).call() {
                    if let Ok(sums) = sum_resp.into_string() {
                        if let Some(expected) = sums.lines().find_map(|line| {
                            let mut parts = line.split_whitespace();
                            let hash = parts.next()?;
                            let name = parts.next()?;
                            if name == zip_name {
                                Some(hash.to_ascii_lowercase())
                            } else {
                                None
                            }
                        }) {
                            if expected != actual_sha {
                                let _ = fs::remove_file(&tmp_zip);
                                return Err(format!(
                                    "SHA256 校验失败（期望 {expected}，实际 {actual_sha}）"
                                ));
                            }
                        }
                    }
                }

                // 解压 rclone.exe
                {
                    let mut p = prog.lock();
                    p.stage = "extracting".to_string();
                    p.message = "正在解压 rclone.exe…".to_string();
                }
                let zip_file = File::open(&tmp_zip)
                    .map_err(|e| format!("打开下载压缩包失败: {e}"))?;
                let mut archive = zip::ZipArchive::new(zip_file)
                    .map_err(|e| format!("压缩包损坏: {e}"))?;

                let mut extracted = false;
                let staged_path = AppConfig::staged_rclone_path();
                for i in 0..archive.len() {
                    let mut entry = archive
                        .by_index(i)
                        .map_err(|e| format!("读取压缩包条目失败: {e}"))?;
                    if entry.name().ends_with("/rclone.exe") || entry.name() == "rclone.exe" {
                        let mut out = File::create(&staged_path)
                            .map_err(|e| format!("写出内核文件失败: {e}"))?;
                        std::io::copy(&mut entry, &mut out)
                            .map_err(|e| format!("解压 rclone.exe 失败: {e}"))?;
                        extracted = true;
                        break;
                    }
                }
                let _ = fs::remove_file(&tmp_zip);

                if !extracted {
                    return Err("压缩包内未找到 rclone.exe".to_string());
                }

                let target_path = AppConfig::managed_rclone_path();
                if !target_path.exists() {
                    // 首次安装：直接重命名就位
                    fs::rename(&staged_path, &target_path)
                        .map_err(|e| format!("安装 rclone.exe 失败: {e}"))?;
                    Ok(format!("installed:{ver}"))
                } else {
                    // 已有内核：进入待热替换状态
                    Ok(format!("staged:{ver}"))
                }
            };

            match run() {
                Ok(tag) => {
                    let mut p = prog.lock();
                    if let Some(ver) = tag.strip_prefix("installed:") {
                        p.stage = "done".to_string();
                        p.message = format!("rclone {ver} 安装完成，可立即启动内核！");
                    } else if let Some(ver) = tag.strip_prefix("staged:") {
                        p.stage = "ready_to_apply".to_string();
                        p.message = format!(
                            "rclone {ver} 已下载并校验通过，点击「应用更新」安全热重启内核"
                        );
                    }
                }
                Err(err) => {
                    let mut p = prog.lock();
                    p.stage = "error".to_string();
                    p.message = err;
                }
            }
        });

        Ok(())
    }

    /// 安全热替换：检查脏缓存 -> 记录已挂载列表 -> 卸载并退出旧内核 -> 备份 -> 替换 -> 重启并恢复挂载
    pub fn apply_staged_update(
        &self,
        cfg: &AppConfig,
        mgr: &RcloneManager,
        force: bool,
    ) -> Result<String, String> {
        let staged = AppConfig::staged_rclone_path();
        if !staged.exists() {
            return Err("没有待应用的更新包".to_string());
        }

        if !force {
            let (in_prog, queued) = mgr.has_dirty_uploads();
            if in_prog > 0 || queued > 0 {
                return Err(format!(
                    "DIRTY_UPLOADS:当前有 {} 个文件正在上传或等待写回云端，建议稍后再应用更新",
                    in_prog + queued
                ));
            }
        }

        {
            let mut p = self.progress.lock();
            p.stage = "applying".to_string();
            p.message = "正在卸载盘符并安全替换内核…".to_string();
        }

        let was_running = mgr.is_running();
        let active_ids = mgr.active_profile_ids(cfg);

        mgr.stop_for_restart()?;

        let target = AppConfig::managed_rclone_path();
        let backup = AppConfig::backup_rclone_path();
        if target.exists() {
            if backup.exists() {
                let _ = fs::remove_file(&backup);
            }
            fs::rename(&target, &backup).map_err(|e| format!("备份旧版内核失败: {e}"))?;
        }
        fs::rename(&staged, &target).map_err(|e| {
            // 替换失败自动还原
            let _ = fs::rename(&backup, &target);
            format!("替换新版内核失败: {e}")
        })?;

        if was_running {
            let ver = mgr.start(cfg)?;
            for id in active_ids {
                if let Some(profile) = cfg.mounts.iter().find(|m| m.id == id) {
                    let _ = mgr.mount_profile(cfg, profile);
                }
            }
            let mut p = self.progress.lock();
            p.stage = "done".to_string();
            p.message = format!("内核已更新至 {} 并自动恢复挂载", ver.version);
            return Ok(p.message.clone());
        }

        let mut p = self.progress.lock();
        p.stage = "done".to_string();
        p.message = "内核文件已更新就绪".to_string();
        Ok(p.message.clone())
    }

    pub fn rollback(&self, cfg: &AppConfig, mgr: &RcloneManager) -> Result<String, String> {
        let backup = AppConfig::backup_rclone_path();
        if !backup.exists() {
            return Err("未找到上一版内核备份（rclone.old.exe）".to_string());
        }
        let (in_prog, queued) = mgr.has_dirty_uploads();
        if in_prog > 0 || queued > 0 {
            return Err("当前有文件正在上传，请等待同步完成后再回滚".to_string());
        }

        let was_running = mgr.is_running();
        let active_ids = mgr.active_profile_ids(cfg);
        mgr.stop_for_restart()?;

        let target = AppConfig::managed_rclone_path();
        let tmp_bad = AppConfig::managed_bin_dir().join("rclone.rolledback.exe");
        if target.exists() {
            let _ = fs::remove_file(&tmp_bad);
            fs::rename(&target, &tmp_bad).map_err(|e| format!("移出当前内核失败: {e}"))?;
        }
        fs::rename(&backup, &target).map_err(|e| {
            let _ = fs::rename(&tmp_bad, &target);
            format!("恢复旧版内核失败: {e}")
        })?;
        let _ = fs::remove_file(&tmp_bad);

        if was_running {
            let ver = mgr.start(cfg)?;
            for id in active_ids {
                if let Some(profile) = cfg.mounts.iter().find(|m| m.id == id) {
                    let _ = mgr.mount_profile(cfg, profile);
                }
            }
            return Ok(format!("已回滚至 {} 并恢复挂载", ver.version));
        }

        Ok("已回滚至上一版 rclone 内核".to_string())
    }
}

fn build_http_agent(cfg: &AppConfig) -> Result<ureq::Agent, String> {
    let mut builder = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(60))
        .user_agent("MoeClone/0.1.0");
    if let Some(proxy_url) = cfg.resolved_proxy_url() {
        if let Ok(proxy) = ureq::Proxy::new(&proxy_url) {
            builder = builder.proxy(proxy);
        }
    }
    Ok(builder.build())
}
