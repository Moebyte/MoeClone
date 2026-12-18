use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

use crate::config::{AppConfig, MountProfile};
use crate::ipc::generate_session_token;
use crate::rclone_rc::{
    ActiveMount, CoreTransferStats, CoreVersionInfo, RcloneRcClient, VfsCacheSummary,
};
use crate::winfsp::{self, WinFspStatus};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Windows Job Object 守护：只要主守护进程退出或崩溃，系统内核自动终止绑定的 rclone 子进程
struct JobObjectGuard(HANDLE);

unsafe impl Send for JobObjectGuard {}
unsafe impl Sync for JobObjectGuard {}

impl JobObjectGuard {
    fn new_kill_on_close() -> Option<Self> {
        unsafe {
            let job = CreateJobObjectW(None, None).ok()?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok.is_err() {
                let _ = CloseHandle(job);
                return None;
            }
            Some(Self(job))
        }
    }

    fn assign_child(&self, child: &Child) {
        let raw = child.as_raw_handle();
        unsafe {
            let _ = AssignProcessToJobObject(self.0, HANDLE(raw));
        }
    }
}

impl Drop for JobObjectGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

struct RunningRclone {
    child: Child,
    _job: Option<JobObjectGuard>,
    rc: RcloneRcClient,
    port: u16,
    pid: u32,
    version: Option<CoreVersionInfo>,
    started_at: Instant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MountRuntimeState {
    pub profile_id: String,
    pub status: String, // "mounted" | "mounting" | "unmounted" | "error"
    pub error: Option<String>,
    pub mounted_on: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineOverview {
    pub rclone_exists: bool,
    pub rclone_path: String,
    pub is_managed_rclone: bool,
    pub has_backup_rclone: bool,
    pub has_staged_update: bool,
    pub rclone_conf_path: String,
    pub cache_dir: String,
    pub cache_disk_bytes: u64,
    pub running: bool,
    pub pid: Option<u32>,
    pub rc_port: Option<u16>,
    pub uptime_secs: u64,
    pub version: Option<CoreVersionInfo>,
    pub winfsp: WinFspStatus,
    pub stats: CoreTransferStats,
    pub vfs: VfsCacheSummary,
    pub active_mounts: Vec<ActiveMount>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OAuthTaskState {
    pub status: String, // "idle" | "running" | "done" | "error"
    pub remote_type: String,
    pub token_json: Option<String>,
    pub auth_url: Option<String>,
    pub message: String,
}

pub struct RcloneManager {
    inner: Mutex<Option<RunningRclone>>,
    mount_states: Mutex<HashMap<String, MountRuntimeState>>,
    last_error: Mutex<Option<String>>,
    oauth_state: Arc<Mutex<OAuthTaskState>>,
}

impl RcloneManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
            mount_states: Mutex::new(HashMap::new()),
            last_error: Mutex::new(None),
            oauth_state: Arc::new(Mutex::new(OAuthTaskState {
                status: "idle".to_string(),
                ..Default::default()
            })),
        }
    }

    pub fn rc_client(&self) -> Result<RcloneRcClient, String> {
        let mut guard = self.inner.lock();
        if let Some(ref mut r) = *guard {
            if let Ok(Some(_)) = r.child.try_wait() {
                *guard = None;
                return Err("rclone 内核进程已意外退出，请重新启动内核".to_string());
            }
            return Ok(r.rc.clone());
        }
        Err("rclone 内核尚未启动".to_string())
    }

    pub fn is_running(&self) -> bool {
        let mut guard = self.inner.lock();
        if let Some(ref mut r) = *guard {
            if let Ok(Some(_)) = r.child.try_wait() {
                *guard = None;
                return false;
            }
            return true;
        }
        false
    }

    pub fn start(&self, cfg: &AppConfig) -> Result<CoreVersionInfo, String> {
        if self.is_running() {
            if let Ok(rc) = self.rc_client() {
                if let Ok(ver) = rc.version() {
                    return Ok(ver);
                }
            }
        }

        let rclone_exe = cfg.effective_rclone_path();
        if !rclone_exe.exists() {
            let msg = format!("未找到 rclone 内核文件: {}", rclone_exe.display());
            *self.last_error.lock() = Some(msg.clone());
            return Err(msg);
        }

        let conf_path = cfg.effective_rclone_conf_path();
        if let Some(parent) = conf_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if !conf_path.exists() {
            let _ = fs::write(&conf_path, "");
        }

        let cache_dir = cfg.effective_cache_dir();
        let _ = fs::create_dir_all(&cache_dir);

        let port = pick_free_port()?;
        let user = "moeclone";
        let pass = generate_session_token();

        let mut cmd = Command::new(&rclone_exe);
        cmd.args([
            "rcd",
            "--rc-addr",
            &format!("127.0.0.1:{port}"),
            "--rc-user",
            user,
            "--rc-pass",
            &pass,
            "--config",
            &conf_path.to_string_lossy(),
            "--cache-dir",
            &cache_dir.to_string_lossy(),
            "--buffer-size",
            &cfg.global_buffer_size,
            "--use-mmap",
        ]);
        cmd.env("GOMEMLIMIT", format!("{}MiB", cfg.go_mem_limit_mb));
        if let Some(proxy) = cfg.resolved_proxy_url() {
            cmd.env("HTTP_PROXY", &proxy);
            cmd.env("HTTPS_PROXY", &proxy);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);

        let child = cmd
            .spawn()
            .map_err(|e| format!("启动 rclone 内核失败: {e}"))?;
        let pid = child.id();

        let job = JobObjectGuard::new_kill_on_close();
        if let Some(ref j) = job {
            j.assign_child(&child);
        }

        let rc = RcloneRcClient::new(port, user, &pass);

        // 等待 rclone rcd 就绪（最多 8 秒）
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut version = None;
        while Instant::now() < deadline {
            if let Ok(v) = rc.version() {
                version = Some(v);
                break;
            }
            thread::sleep(Duration::from_millis(120));
        }

        let Some(ver) = version else {
            let mut c = child;
            let _ = c.kill();
            let _ = c.wait();
            let msg = "rclone 内核启动超时，未响应 RC API".to_string();
            *self.last_error.lock() = Some(msg.clone());
            return Err(msg);
        };

        *self.last_error.lock() = None;
        *self.inner.lock() = Some(RunningRclone {
            child,
            _job: job,
            rc,
            port,
            pid,
            version: Some(ver.clone()),
            started_at: Instant::now(),
        });

        Ok(ver)
    }

    pub fn has_dirty_uploads(&self) -> (u64, u64) {
        if let Ok(rc) = self.rc_client() {
            if let Ok(vfs) = rc.vfs_stats(None) {
                return (vfs.uploads_in_progress, vfs.uploads_queued);
            }
        }
        (0, 0)
    }

    pub fn stop(&self) -> Result<(), String> {
        let running = self.inner.lock().take();
        if let Some(mut r) = running {
            let _ = r.rc.unmount_all();
            thread::sleep(Duration::from_millis(250));
            let _ = r.rc.quit();

            let deadline = Instant::now() + Duration::from_secs(4);
            let mut exited = false;
            while Instant::now() < deadline {
                if let Ok(Some(_)) = r.child.try_wait() {
                    exited = true;
                    break;
                }
                thread::sleep(Duration::from_millis(100));
            }
            if !exited {
                let _ = r.child.kill();
                let _ = r.child.wait();
            }
            // Drop r._job ensures kernel cleanup of any stray child handles
        }

        let mut states = self.mount_states.lock();
        for st in states.values_mut() {
            st.status = "unmounted".to_string();
            st.mounted_on = None;
        }
        Ok(())
    }

    pub fn mount_profile(&self, cfg: &AppConfig, profile: &MountProfile) -> Result<(), String> {
        let wf = winfsp::check_winfsp();
        if !wf.installed {
            let err = "未检测到 WinFsp 驱动，请先在「内核与环境」页面安装 WinFsp".to_string();
            self.set_mount_state(&profile.id, "error", Some(err.clone()), None);
            return Err(err);
        }

        if !self.is_running() {
            self.start(cfg)?;
        }

        // 若挂载目标不是盘符而是本地目录，确保父目录存在且目标空目录不存在（WinFsp 要求目录挂载点不存在，由它创建）
        let mp = profile.mount_point.trim();
        let is_drive_letter = mp.len() == 2 && mp.ends_with(':');
        if !is_drive_letter {
            let p = Path::new(mp);
            if p.exists() {
                // 如果目录为空，删除它让 WinFsp 创建挂载点；若非空则报错保护数据
                let is_empty = fs::read_dir(p)
                    .map(|mut it| it.next().is_none())
                    .unwrap_or(false);
                if is_empty {
                    let _ = fs::remove_dir(p);
                } else {
                    let err = format!("目录挂载点 {mp} 不为空，请选择空目录或不存在的新路径");
                    self.set_mount_state(&profile.id, "error", Some(err.clone()), None);
                    return Err(err);
                }
            } else if let Some(parent) = p.parent() {
                let _ = fs::create_dir_all(parent);
            }
        }

        self.set_mount_state(&profile.id, "mounting", None, None);
        let rc = self.rc_client()?;
        match rc.mount(profile) {
            Ok(()) => {
                self.set_mount_state(&profile.id, "mounted", None, None);
                Ok(())
            }
            Err(e) => {
                self.set_mount_state(&profile.id, "error", Some(e.clone()), None);
                Err(e)
            }
        }
    }

    pub fn unmount_profile(&self, profile: &MountProfile) -> Result<(), String> {
        let rc = self.rc_client()?;
        rc.unmount(&profile.mount_point)?;
        self.set_mount_state(&profile.id, "unmounted", None, None);
        Ok(())
    }

    pub fn unmount_all(&self) -> Result<(), String> {
        if let Ok(rc) = self.rc_client() {
            rc.unmount_all()?;
        }
        let mut states = self.mount_states.lock();
        for st in states.values_mut() {
            st.status = "unmounted".to_string();
            st.mounted_on = None;
        }
        Ok(())
    }

    pub fn auto_mount_all(&self, cfg: &AppConfig) {
        if !cfg.auto_start_engine {
            return;
        }
        if !cfg.effective_rclone_path().exists() {
            return;
        }
        if self.start(cfg).is_err() {
            return;
        }
        let wf = winfsp::check_winfsp();
        if !wf.installed {
            return;
        }
        for profile in &cfg.mounts {
            if profile.auto_mount {
                let _ = self.mount_profile(cfg, profile);
            }
        }
    }

    pub fn active_profile_ids(&self, cfg: &AppConfig) -> Vec<String> {
        let Ok(rc) = self.rc_client() else {
            return Vec::new();
        };
        let Ok(mounts) = rc.list_mounts() else {
            return Vec::new();
        };
        cfg.mounts
            .iter()
            .filter(|p| {
                mounts
                    .iter()
                    .any(|m| m.mount_point.eq_ignore_ascii_case(&p.mount_point))
            })
            .map(|p| p.id.clone())
            .collect()
    }

    pub fn mount_states_snapshot(&self, cfg: &AppConfig) -> Vec<MountRuntimeState> {
        let active_mounts = self
            .rc_client()
            .ok()
            .and_then(|rc| rc.list_mounts().ok())
            .unwrap_or_default();

        let states = self.mount_states.lock();
        cfg.mounts
            .iter()
            .map(|p| {
                if let Some(am) = active_mounts
                    .iter()
                    .find(|m| m.mount_point.eq_ignore_ascii_case(&p.mount_point))
                {
                    MountRuntimeState {
                        profile_id: p.id.clone(),
                        status: "mounted".to_string(),
                        error: None,
                        mounted_on: Some(am.mounted_on.clone()),
                    }
                } else if let Some(prev) = states.get(&p.id) {
                    if prev.status == "mounted" {
                        MountRuntimeState {
                            profile_id: p.id.clone(),
                            status: "unmounted".to_string(),
                            error: None,
                            mounted_on: None,
                        }
                    } else {
                        prev.clone()
                    }
                } else {
                    MountRuntimeState {
                        profile_id: p.id.clone(),
                        status: "unmounted".to_string(),
                        error: None,
                        mounted_on: None,
                    }
                }
            })
            .collect()
    }

    pub fn overview(&self, cfg: &AppConfig) -> EngineOverview {
        let rclone_path = cfg.effective_rclone_path();
        let rclone_exists = rclone_path.exists();
        let is_managed_rclone = cfg.custom_rclone_path.trim().is_empty();
        let cache_dir = cfg.effective_cache_dir();

        let (running, pid, rc_port, uptime_secs, cached_ver, rc_opt) = {
            let mut guard = self.inner.lock();
            if let Some(ref mut r) = *guard {
                if let Ok(Some(_)) = r.child.try_wait() {
                    *guard = None;
                    (false, None, None, 0, None, None)
                } else {
                    (
                        true,
                        Some(r.pid),
                        Some(r.port),
                        r.started_at.elapsed().as_secs(),
                        r.version.clone(),
                        Some(r.rc.clone()),
                    )
                }
            } else {
                (false, None, None, 0, None, None)
            }
        };

        let (stats, vfs, active_mounts) = if let Some(rc) = rc_opt {
            let s = rc.core_stats().unwrap_or_default();
            let v = rc.vfs_stats(None).unwrap_or_default();
            let m = rc.list_mounts().unwrap_or_default();
            (s, v, m)
        } else {
            (
                CoreTransferStats::default(),
                VfsCacheSummary::default(),
                Vec::new(),
            )
        };

        let cache_disk_bytes = if vfs.bytes_used > 0 {
            vfs.bytes_used
        } else {
            dir_size_fast(&cache_dir)
        };

        EngineOverview {
            rclone_exists,
            rclone_path: rclone_path.display().to_string(),
            is_managed_rclone,
            has_backup_rclone: AppConfig::backup_rclone_path().exists(),
            has_staged_update: AppConfig::staged_rclone_path().exists(),
            rclone_conf_path: cfg.effective_rclone_conf_path().display().to_string(),
            cache_dir: cache_dir.display().to_string(),
            cache_disk_bytes,
            running,
            pid,
            rc_port,
            uptime_secs,
            version: cached_ver,
            winfsp: winfsp::check_winfsp(),
            stats,
            vfs,
            active_mounts,
            last_error: self.last_error.lock().clone(),
        }
    }

    pub fn clear_cache(&self, cfg: &AppConfig) -> Result<u64, String> {
        let (in_prog, queued) = self.has_dirty_uploads();
        if in_prog > 0 || queued > 0 {
            return Err(format!(
                "仍有 {} 个文件正在上传或排队写回，暂不能清理缓存",
                in_prog + queued
            ));
        }
        let cache_dir = cfg.effective_cache_dir();
        let freed = dir_size_fast(&cache_dir);
        if cache_dir.exists() {
            let _ = fs::remove_dir_all(&cache_dir);
            let _ = fs::create_dir_all(&cache_dir);
        }
        Ok(freed)
    }

    pub fn start_oauth_authorize(&self, cfg: &AppConfig, remote_type: String) -> Result<(), String> {
        let rclone_exe = cfg.effective_rclone_path();
        if !rclone_exe.exists() {
            return Err("请先下载或配置 rclone 内核".to_string());
        }

        {
            let mut st = self.oauth_state.lock();
            if st.status == "running" {
                return Err("已有正在进行的 OAuth 授权流程，请在浏览器中完成或稍候".to_string());
            }
            *st = OAuthTaskState {
                status: "running".to_string(),
                remote_type: remote_type.clone(),
                token_json: None,
                auth_url: None,
                message: "正在拉起浏览器进行 OAuth 授权，请在浏览器中点击允许…".to_string(),
            };
        }

        let state_arc = self.oauth_state.clone();
        let proxy = cfg.resolved_proxy_url();
        thread::spawn(move || {
            let mut cmd = Command::new(&rclone_exe);
            cmd.args(["authorize", &remote_type])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .creation_flags(CREATE_NO_WINDOW);
            if let Some(p) = proxy {
                cmd.env("HTTP_PROXY", &p);
                cmd.env("HTTPS_PROXY", &p);
            }

            let mut child = match cmd.spawn() {
                Ok(c) => c,
                Err(e) => {
                    let mut st = state_arc.lock();
                    st.status = "error".to_string();
                    st.message = format!("启动授权进程失败: {e}");
                    return;
                }
            };

            let stderr_state = state_arc.clone();
            if let Some(stderr) = child.stderr.take() {
                thread::spawn(move || {
                    let reader = BufReader::new(stderr);
                    for line in reader.lines().map_while(Result::ok) {
                        if let Some(idx) = line.find("http://127.0.0.1:") {
                            let url = line[idx..].split_whitespace().next().unwrap_or("").to_string();
                            if !url.is_empty() {
                                let mut st = stderr_state.lock();
                                st.auth_url = Some(url);
                            }
                        }
                    }
                });
            }

            let mut full_out = String::new();
            if let Some(stdout) = child.stdout.take() {
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    full_out.push_str(&line);
                    full_out.push('\n');
                }
            }

            let status = child.wait();
            if let Some(token) = extract_rclone_token(&full_out) {
                let mut st = state_arc.lock();
                st.status = "done".to_string();
                st.token_json = Some(token);
                st.message = "OAuth 授权成功，已自动填入令牌！".to_string();
            } else {
                let mut st = state_arc.lock();
                st.status = "error".to_string();
                st.message = match status {
                    Ok(s) if !s.success() => "授权未完成或被取消".to_string(),
                    _ => "未能从 rclone 输出中提取到有效 Token".to_string(),
                };
            }
        });

        Ok(())
    }

    pub fn get_oauth_status(&self) -> OAuthTaskState {
        self.oauth_state.lock().clone()
    }

    pub fn reset_oauth_status(&self) {
        let mut st = self.oauth_state.lock();
        if st.status != "running" {
            *st = OAuthTaskState {
                status: "idle".to_string(),
                ..Default::default()
            };
        }
    }

    fn set_mount_state(
        &self,
        id: &str,
        status: &str,
        error: Option<String>,
        mounted_on: Option<String>,
    ) {
        let mut states = self.mount_states.lock();
        states.insert(
            id.to_string(),
            MountRuntimeState {
                profile_id: id.to_string(),
                status: status.to_string(),
                error,
                mounted_on,
            },
        );
    }
}

fn extract_rclone_token(output: &str) -> Option<String> {
    // rclone authorize 输出格式:
    // Paste the following into your remote machine --->
    // {"access_token":"..."}
    // <---End paste
    if let Some(start) = output.find("--->") {
        let after = &output[start + 4..];
        let segment = if let Some(end) = after.find("<---") {
            &after[..end]
        } else {
            after
        };
        let trimmed = segment.trim();
        if trimmed.starts_with('{') && trimmed.ends_with('}') {
            return Some(trimmed.to_string());
        }
    }
    for line in output.lines() {
        let t = line.trim();
        if t.starts_with("{\"access_token\"") && t.ends_with('}') {
            return Some(t.to_string());
        }
    }
    None
}

fn pick_free_port() -> Result<u16, String> {
    let listener =
        TcpListener::bind("127.0.0.1:0").map_err(|e| format!("分配本地 RC 端口失败: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("获取本地端口失败: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

fn dir_size_fast(dir: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                total = total.saturating_add(meta.len());
            } else if meta.is_dir() {
                total = total.saturating_add(dir_size_fast(&entry.path()));
            }
        }
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_rclone_token() {
        let sample = "Paste the following into your remote machine --->\n{\"access_token\":\"abc123\",\"expiry\":\"2026-12-31T00:00:00Z\"}\n<---End paste\n";
        assert_eq!(
            extract_rclone_token(sample),
            Some("{\"access_token\":\"abc123\",\"expiry\":\"2026-12-31T00:00:00Z\"}".to_string())
        );
    }
}
