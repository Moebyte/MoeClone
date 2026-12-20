use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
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
    ActiveMount, CoreTransferStats, CoreVersionInfo, RcloneRcClient, RemoteQuota, VfsCacheSummary,
};
use crate::winfsp::{self, WinFspStatus};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MAX_LOG_LINES: usize = 300;
const QUOTA_TTL: Duration = Duration::from_secs(300);

/// Windows Job Object 守护：只要主守护进程退出或崩溃，系统内核自动终止绑定的 rclone 子进程
pub(crate) struct JobObjectGuard(HANDLE);

unsafe impl Send for JobObjectGuard {}
unsafe impl Sync for JobObjectGuard {}

impl JobObjectGuard {
    pub(crate) fn new_kill_on_close() -> Option<Self> {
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

    pub(crate) fn assign_child(&self, child: &Child) {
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
    pub quota: Option<RemoteQuota>,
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
    pub bwlimit: String,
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
    desired_mounted: Mutex<HashSet<String>>,
    user_stopped: AtomicBool,
    last_error: Mutex<Option<String>>,
    oauth_state: Arc<Mutex<OAuthTaskState>>,
    logs: Arc<Mutex<VecDeque<String>>>,
    quotas: Arc<Mutex<HashMap<String, (Instant, Option<RemoteQuota>)>>>,
    quota_inflight: Arc<Mutex<HashSet<String>>>,
}

impl RcloneManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
            mount_states: Mutex::new(HashMap::new()),
            desired_mounted: Mutex::new(HashSet::new()),
            user_stopped: AtomicBool::new(false),
            last_error: Mutex::new(None),
            oauth_state: Arc::new(Mutex::new(OAuthTaskState {
                status: "idle".to_string(),
                ..Default::default()
            })),
            logs: Arc::new(Mutex::new(VecDeque::with_capacity(MAX_LOG_LINES))),
            quotas: Arc::new(Mutex::new(HashMap::new())),
            quota_inflight: Arc::new(Mutex::new(HashSet::new())),
        }
    }

    pub fn remove_profile_state(&self, profile_id: &str) {
        self.mount_states.lock().remove(profile_id);
        self.desired_mounted.lock().remove(profile_id);
        self.quotas.lock().remove(profile_id);
    }

    pub fn push_log(&self, line: impl Into<String>) {
        let mut q = self.logs.lock();
        if q.len() >= MAX_LOG_LINES {
            q.pop_front();
        }
        q.push_back(line.into());
    }

    pub fn get_logs(&self) -> Vec<String> {
        self.logs.lock().iter().cloned().collect()
    }

    pub fn clear_logs(&self) {
        self.logs.lock().clear();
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
        self.user_stopped.store(false, Ordering::Relaxed);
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

        let mut args = vec![
            "rcd".to_string(),
            "--rc-addr".to_string(),
            format!("127.0.0.1:{port}"),
            "--rc-user".to_string(),
            user.to_string(),
            "--rc-pass".to_string(),
            pass.clone(),
            "--config".to_string(),
            conf_path.to_string_lossy().to_string(),
            "--cache-dir".to_string(),
            cache_dir.to_string_lossy().to_string(),
            "--buffer-size".to_string(),
            cfg.global_buffer_size.clone(),
            "--log-level".to_string(),
            "INFO".to_string(),
            "--stats".to_string(),
            "0".to_string(),
            "--use-mmap".to_string(),
        ];
        if !cfg.bwlimit.trim().is_empty() && !cfg.bwlimit.eq_ignore_ascii_case("off") {
            args.push("--bwlimit".to_string());
            args.push(cfg.bwlimit.trim().to_string());
        }

        let mut cmd = Command::new(&rclone_exe);
        cmd.args(&args);
        cmd.env("GOMEMLIMIT", format!("{}MiB", cfg.go_mem_limit_mb));
        if let Some(proxy) = cfg.resolved_proxy_url() {
            cmd.env("HTTP_PROXY", &proxy);
            cmd.env("HTTPS_PROXY", &proxy);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动 rclone 内核失败: {e}"))?;
        let pid = child.id();

        // 后台采集 rclone stderr 日志到内存环形缓冲区（零磁盘写入）
        if let Some(stderr) = child.stderr.take() {
            let logs_ref = self.logs.clone();
            thread::Builder::new()
                .name("rclone-stderr".to_string())
                .spawn(move || {
                    let reader = BufReader::new(stderr);
                    for line in reader.lines().map_while(Result::ok) {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        let mut q = logs_ref.lock();
                        if q.len() >= MAX_LOG_LINES {
                            q.pop_front();
                        }
                        q.push_back(trimmed.to_string());
                    }
                })
                .ok();
        }

        let job = JobObjectGuard::new_kill_on_close();
        if let Some(ref j) = job {
            j.assign_child(&child);
        }

        let rc = RcloneRcClient::new(port, user, &pass);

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
            let _ = child.kill();
            let _ = child.wait();
            let msg = "rclone 内核启动超时，未响应 RC API".to_string();
            *self.last_error.lock() = Some(msg.clone());
            self.push_log(format!("[MoeClone] {msg}"));
            return Err(msg);
        };

        self.push_log(format!(
            "[MoeClone] rclone {} 已启动 (PID {}, RC 127.0.0.1:{}, GOMEMLIMIT={}MiB)",
            ver.version, pid, port, cfg.go_mem_limit_mb
        ));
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
        let (in_prog, queued, _, _) = self.dirty_upload_snapshot();
        (in_prog, queued)
    }

    /// Returns `(uploads_in_progress, uploads_queued, errored_uploads, transfer_speed_bps)`.
    pub fn dirty_upload_snapshot(&self) -> (u64, u64, u64, f64) {
        if let Ok(rc) = self.rc_client() {
            let speed = rc.core_stats().map(|s| s.speed).unwrap_or(0.0);
            if let Ok(mounts) = rc.list_mounts() {
                let mut in_prog = 0u64;
                let mut queued = 0u64;
                let mut errored = 0u64;
                for m in mounts {
                    if let Ok(vfs) = rc.vfs_stats(Some(&m.fs)) {
                        in_prog += vfs.uploads_in_progress;
                        queued += vfs.uploads_queued;
                        errored += vfs.errored_uploads;
                    }
                }
                return (in_prog, queued, errored, speed);
            }
        }
        (0, 0, 0, 0.0)
    }

    pub fn stop(&self) -> Result<(), String> {
        self.user_stopped.store(true, Ordering::Relaxed);
        self.desired_mounted.lock().clear();
        self.stop_internal()
    }

    pub fn stop_for_restart(&self) -> Result<(), String> {
        self.stop_internal()
    }

    fn stop_internal(&self) -> Result<(), String> {
        let running = self.inner.lock().take();
        if let Some(mut r) = running {
            self.push_log("[MoeClone] 正在优雅卸载所有云盘并停止 rclone 内核…");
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

        let mp = profile.mount_point.trim();
        let is_drive_letter = mp.len() == 2 && mp.ends_with(':');
        if !is_drive_letter {
            let p = Path::new(mp);
            if p.exists() {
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
                self.desired_mounted.lock().insert(profile.id.clone());
                self.set_mount_state(&profile.id, "mounted", None, None);
                self.push_log(format!(
                    "[MoeClone] 已挂载 {} ({}) -> {}",
                    profile.name,
                    profile.fs_spec(),
                    profile.mount_point
                ));
                self.trigger_quota_refresh(rc, profile.fs_spec());
                Ok(())
            }
            Err(e) => {
                self.set_mount_state(&profile.id, "error", Some(e.clone()), None);
                self.push_log(format!("[MoeClone] 挂载 {} 失败: {e}", profile.name));
                Err(e)
            }
        }
    }

    pub fn unmount_profile(&self, profile: &MountProfile) -> Result<(), String> {
        self.desired_mounted.lock().remove(&profile.id);
        let rc = self.rc_client()?;
        rc.unmount(&profile.mount_point)?;
        self.set_mount_state(&profile.id, "unmounted", None, None);
        self.push_log(format!(
            "[MoeClone] 已卸载 {} ({})",
            profile.name, profile.mount_point
        ));
        Ok(())
    }

    pub fn unmount_all(&self) -> Result<(), String> {
        self.desired_mounted.lock().clear();
        if let Ok(rc) = self.rc_client() {
            rc.unmount_all()?;
        }
        let mut states = self.mount_states.lock();
        for st in states.values_mut() {
            st.status = "unmounted".to_string();
            st.mounted_on = None;
        }
        self.push_log("[MoeClone] 已卸载全部云盘");
        Ok(())
    }

    pub fn refresh_vfs(&self, fs_spec: Option<&str>) -> Result<(), String> {
        let rc = self.rc_client()?;
        if let Some(fs) = fs_spec {
            rc.vfs_forget(Some(fs))?;
            self.quotas.lock().remove(fs);
            self.trigger_quota_refresh(rc, fs.to_string());
            self.push_log(format!("[MoeClone] 已刷新 {fs} 的目录缓存"));
        } else {
            let mounts = rc.list_mounts()?;
            for m in &mounts {
                let _ = rc.vfs_forget(Some(&m.fs));
            }
            self.quotas.lock().clear();
            for m in mounts {
                self.trigger_quota_refresh(rc.clone(), m.fs);
            }
            self.push_log("[MoeClone] 已刷新全部挂载盘的目录缓存");
        }
        Ok(())
    }

    pub fn set_bwlimit(&self, rate: &str) -> Result<String, String> {
        let rc = self.rc_client()?;
        let applied = rc.set_bwlimit(rate)?;
        self.push_log(format!("[MoeClone] 实时限速已设为: {applied}"));
        Ok(applied)
    }

    /// 休眠唤醒 / 后台心跳自愈：自动拉起崩溃内核并恢复丢失的挂载盘
    pub fn heal_mounts(&self, cfg: &AppConfig, from_power_resume: bool) {
        if self.user_stopped.load(Ordering::Relaxed) {
            return;
        }
        let wanted: Vec<String> = self.desired_mounted.lock().iter().cloned().collect();
        if wanted.is_empty() {
            return;
        }

        let running_ok = self
            .rc_client()
            .ok()
            .and_then(|rc| rc.version().ok())
            .is_some();

        if !running_ok {
            self.push_log(if from_power_resume {
                "[MoeClone] 检测到系统唤醒后内核失联，正在自动重启并恢复挂载…"
            } else {
                "[MoeClone] 检测到 rclone 内核意外退出，正在自动拉起并恢复挂载…"
            });
            let _ = self.stop_internal();
            if self.start(cfg).is_err() {
                return;
            }
            for id in &wanted {
                if let Some(p) = cfg.mounts.iter().find(|m| &m.id == id) {
                    let _ = self.mount_profile(cfg, p);
                }
            }
            return;
        }

        if let Ok(rc) = self.rc_client() {
            if from_power_resume {
                let _ = rc.vfs_forget(None);
                self.push_log("[MoeClone] 系统从休眠恢复，已自动刷新 VFS 目录缓存");
            }
            if let Ok(active) = rc.list_mounts() {
                for id in &wanted {
                    if let Some(p) = cfg.mounts.iter().find(|m| &m.id == id) {
                        let exists = active
                            .iter()
                            .any(|a| a.mount_point.eq_ignore_ascii_case(&p.mount_point));
                        if !exists {
                            self.push_log(format!(
                                "[MoeClone] 检测到 {} ({}) 掉盘，正在自动重新挂载…",
                                p.name, p.mount_point
                            ));
                            let _ = self.mount_profile(cfg, p);
                        }
                    }
                }
            }
        }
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
        let rc_opt = self.rc_client().ok();
        let active_mounts = rc_opt
            .as_ref()
            .and_then(|rc| rc.list_mounts().ok())
            .unwrap_or_default();

        let states = self.mount_states.lock();
        cfg.mounts
            .iter()
            .map(|p| {
                let fs_key = p.fs_spec();
                if let Some(am) = active_mounts
                    .iter()
                    .find(|m| m.mount_point.eq_ignore_ascii_case(&p.mount_point))
                {
                    let quota = self.cached_quota(&fs_key, rc_opt.as_ref());
                    MountRuntimeState {
                        profile_id: p.id.clone(),
                        status: "mounted".to_string(),
                        error: None,
                        mounted_on: Some(am.mounted_on.clone()),
                        quota,
                    }
                } else if let Some(prev) = states.get(&p.id) {
                    if prev.status == "mounted" {
                        MountRuntimeState {
                            profile_id: p.id.clone(),
                            status: "unmounted".to_string(),
                            error: None,
                            mounted_on: None,
                            quota: None,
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
                        quota: None,
                    }
                }
            })
            .collect()
    }

    fn cached_quota(&self, fs_spec: &str, rc_opt: Option<&RcloneRcClient>) -> Option<RemoteQuota> {
        let need_fetch = {
            let map = self.quotas.lock();
            match map.get(fs_spec) {
                Some((ts, q)) if ts.elapsed() < QUOTA_TTL => return q.clone(),
                _ => true,
            }
        };
        if need_fetch {
            if let Some(rc) = rc_opt {
                self.trigger_quota_refresh(rc.clone(), fs_spec.to_string());
            }
        }
        self.quotas
            .lock()
            .get(fs_spec)
            .and_then(|(_, q)| q.clone())
    }

    fn trigger_quota_refresh(&self, rc: RcloneRcClient, fs_spec: String) {
        {
            let mut inflight = self.quota_inflight.lock();
            if !inflight.insert(fs_spec.clone()) {
                return;
            }
        }
        let quotas = self.quotas.clone();
        let inflight = self.quota_inflight.clone();
        thread::spawn(move || {
            let res = rc.remote_about(&fs_spec).ok();
            quotas.lock().insert(fs_spec.clone(), (Instant::now(), res));
            inflight.lock().remove(&fs_spec);
        });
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

        let (stats, vfs, active_mounts, bwlimit) = if let Some(rc) = rc_opt {
            let s = rc.core_stats().unwrap_or_default();
            let m = rc.list_mounts().unwrap_or_default();
            let mut v = VfsCacheSummary::default();
            for mount in &m {
                if let Ok(one) = rc.vfs_stats(Some(&mount.fs)) {
                    v.bytes_used += one.bytes_used;
                    v.files += one.files;
                    v.uploads_in_progress += one.uploads_in_progress;
                    v.uploads_queued += one.uploads_queued;
                    v.errored_uploads += one.errored_uploads;
                }
            }
            let bw = rc.get_bwlimit().unwrap_or_else(|_| "off".to_string());
            (s, v, m, bw)
        } else {
            (
                CoreTransferStats::default(),
                VfsCacheSummary::default(),
                Vec::new(),
                if cfg.bwlimit.is_empty() {
                    "off".to_string()
                } else {
                    cfg.bwlimit.clone()
                },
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
            bwlimit,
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
            let _job = JobObjectGuard::new_kill_on_close();
            if let Some(ref j) = _job {
                j.assign_child(&child);
            }

            let stderr_state = state_arc.clone();
            if let Some(stderr) = child.stderr.take() {
                thread::spawn(move || {
                    let reader = BufReader::new(stderr);
                    for line in reader.lines().map_while(Result::ok) {
                        if let Some(idx) = line.find("http://127.0.0.1:") {
                            let url = line[idx..]
                                .split_whitespace()
                                .next()
                                .unwrap_or("")
                                .to_string();
                            if !url.is_empty() {
                                let mut st = stderr_state.lock();
                                st.auth_url = Some(url);
                            }
                        }
                    }
                });
            }

            let mut full_out = String::new();
            const MAX_OAUTH_STDOUT_BYTES: usize = 64 * 1024;
            if let Some(stdout) = child.stdout.take() {
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    if full_out.len() < MAX_OAUTH_STDOUT_BYTES {
                        full_out.push_str(&line);
                        full_out.push('\n');
                    }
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
                quota: None,
            },
        );
    }
}

fn extract_rclone_token(output: &str) -> Option<String> {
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
