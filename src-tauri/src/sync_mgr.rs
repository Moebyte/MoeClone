//! Built-in 4-Direction Folder Sync & Cron Scheduler powered by rclone:
//! - upload         (Local -> Cloud: sync/copy + cloud --backup-dir)
//! - download       (Cloud -> Local: sync/copy + local --backup-dir)
//! - bisync         (Local <-> Cloud: rclone bisync + auto first-run --resync + conflict preservation)
//! - cloud_to_cloud (Cloud -> Cloud: cross-cloud migration & off-site backup)

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use windows::Win32::System::SystemInformation::GetLocalTime;

use crate::config::{AppConfig, SyncJob};
use crate::rclone_mgr::RcloneManager;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncJobRuntimeState {
    pub job_id: String,
    pub status: String, // "idle" | "running" | "success" | "error"
    pub dry_run: bool,
    pub live_line: String,
    pub last_run_at: Option<String>,
    pub last_summary: Option<String>,
    pub last_error: Option<String>,
    pub pid: Option<u32>,
}

impl SyncJobRuntimeState {
    fn idle(job_id: &str) -> Self {
        Self {
            job_id: job_id.to_string(),
            status: "idle".to_string(),
            dry_run: false,
            live_line: String::new(),
            last_run_at: None,
            last_summary: None,
            last_error: None,
            pid: None,
        }
    }
}

pub struct SyncManager {
    states: Arc<Mutex<HashMap<String, SyncJobRuntimeState>>>,
    running_pids: Arc<Mutex<HashMap<String, u32>>>,
    last_interval_run: Mutex<HashMap<String, Instant>>,
    last_daily_key: Mutex<HashMap<String, String>>,
}

impl SyncManager {
    pub fn new() -> Self {
        Self {
            states: Arc::new(Mutex::new(HashMap::new())),
            running_pids: Arc::new(Mutex::new(HashMap::new())),
            last_interval_run: Mutex::new(HashMap::new()),
            last_daily_key: Mutex::new(HashMap::new()),
        }
    }

    pub fn states_snapshot(&self, cfg: &AppConfig) -> Vec<SyncJobRuntimeState> {
        let map = self.states.lock();
        cfg.sync_jobs
            .iter()
            .map(|j| {
                map.get(&j.id)
                    .cloned()
                    .unwrap_or_else(|| SyncJobRuntimeState::idle(&j.id))
            })
            .collect()
    }

    pub fn run_job(
        &self,
        cfg: &AppConfig,
        job: SyncJob,
        dry_run: bool,
        force_resync: bool,
        rclone_mgr: Arc<RcloneManager>,
    ) -> Result<(), String> {
        let rclone_exe = cfg.effective_rclone_path();
        if !rclone_exe.exists() {
            return Err("未找到 rclone 内核，请先在「内核与环境」页安装".to_string());
        }

        match job.direction.as_str() {
            "upload" => {
                if !Path::new(&job.local_path).exists() {
                    return Err(format!("本地源目录不存在: {}", job.local_path));
                }
            }
            "download" | "bisync" => {
                let p = Path::new(&job.local_path);
                if !p.exists() {
                    fs::create_dir_all(p)
                        .map_err(|e| format!("创建本地目标目录失败 ({}): {e}", job.local_path))?;
                }
            }
            "cloud_to_cloud" => {
                if job.source_remote_name.trim().is_empty() {
                    return Err("请选择源云盘存储源".to_string());
                }
            }
            _ => {}
        }

        {
            let pids = self.running_pids.lock();
            if pids.contains_key(&job.id) {
                return Err("该同步任务正在运行中".to_string());
            }
        }

        let now_str = local_timestamp_display();
        let backup_stamp = local_timestamp_compact();
        {
            let mut st_map = self.states.lock();
            let entry = st_map
                .entry(job.id.clone())
                .or_insert_with(|| SyncJobRuntimeState::idle(&job.id));
            entry.status = "running".to_string();
            entry.dry_run = dry_run;
            entry.live_line = if dry_run {
                "正在预演比对差异（Dry-Run，不改动任何文件）…".to_string()
            } else if job.direction == "bisync" {
                "正在执行双向同步比对（rclone bisync）…".to_string()
            } else {
                "正在扫描差异并开始同步…".to_string()
            };
            entry.last_error = None;
        }

        self.last_interval_run
            .lock()
            .insert(job.id.clone(), Instant::now());

        let conf_path = cfg.effective_rclone_conf_path();
        let proxy = cfg.resolved_proxy_url();
        let bwlimit = cfg.bwlimit.trim().to_string();
        let states_ref = self.states.clone();
        let pids_ref = self.running_pids.clone();

        thread::Builder::new()
            .name(format!("moeclone-sync-{}", job.id))
            .spawn(move || {
                let remote_dest = job.remote_spec();
                let mut args = vec![
                    "--config".to_string(),
                    conf_path.to_string_lossy().to_string(),
                ];

                let mut is_first_bisync = false;
                let (log_src, log_dst, action_label): (String, String, &str) =
                    match job.direction.as_str() {
                        "download" => {
                            let sub = if job.mode == "copy" { "copy" } else { "sync" };
                            args.push(sub.to_string());
                            args.push(remote_dest.clone());
                            args.push(job.local_path.clone());
                            if job.mode == "sync" && job.backup_deleted && !dry_run {
                                let clean_local =
                                    job.local_path.trim_end_matches(['\\', '/']);
                                let local_bak =
                                    format!("{clean_local}_同步历史回收\\{backup_stamp}");
                                args.push("--backup-dir".to_string());
                                args.push(local_bak);
                            }
                            (remote_dest.clone(), job.local_path.clone(), "云端→本地")
                        }
                        "bisync" => {
                            let workdir = AppConfig::data_dir().join("bisync").join(&job.id);
                            let _ = fs::create_dir_all(&workdir);
                            let has_baseline = fs::read_dir(&workdir)
                                .ok()
                                .map(|mut it| {
                                    it.any(|e| {
                                        e.ok()
                                            .and_then(|de| de.file_name().into_string().ok())
                                            .map(|n| n.ends_with(".lst"))
                                            .unwrap_or(false)
                                    })
                                })
                                .unwrap_or(false);

                            args.push("bisync".to_string());
                            args.push(job.local_path.clone());
                            args.push(remote_dest.clone());
                            args.push("--workdir".to_string());
                            args.push(workdir.to_string_lossy().to_string());
                            args.push("--conflict-resolve".to_string());
                            args.push("newer".to_string());
                            args.push("--conflict-loser".to_string());
                            args.push("num".to_string());
                            args.push("--recover".to_string());
                            args.push("--create-empty-src-dirs".to_string());
                            if force_resync || !has_baseline {
                                is_first_bisync = true;
                                args.push("--resync".to_string());
                            }
                            (job.local_path.clone(), remote_dest.clone(), "双向同步")
                        }
                        "cloud_to_cloud" => {
                            let sub = if job.mode == "copy" { "copy" } else { "sync" };
                            let src_spec = job.source_remote_spec();
                            args.push(sub.to_string());
                            args.push(src_spec.clone());
                            args.push(remote_dest.clone());
                            if job.mode == "sync" && job.backup_deleted && !dry_run {
                                let backup_path = if job.remote_path.is_empty() {
                                    format!(
                                        "{}:_MoeClone_SyncHistory/{backup_stamp}",
                                        job.remote_name
                                    )
                                } else {
                                    format!(
                                        "{}:{}_同步历史回收/{backup_stamp}",
                                        job.remote_name, job.remote_path
                                    )
                                };
                                args.push("--backup-dir".to_string());
                                args.push(backup_path);
                            }
                            (src_spec, remote_dest.clone(), "跨云同步")
                        }
                        _ => {
                            // upload (Local -> Cloud)
                            let sub = if job.mode == "copy" { "copy" } else { "sync" };
                            args.push(sub.to_string());
                            args.push(job.local_path.clone());
                            args.push(remote_dest.clone());
                            if job.mode == "sync" && job.backup_deleted && !dry_run {
                                let backup_path = if job.remote_path.is_empty() {
                                    format!(
                                        "{}:_MoeClone_SyncHistory/{backup_stamp}",
                                        job.remote_name
                                    )
                                } else {
                                    format!(
                                        "{}:{}_同步历史回收/{backup_stamp}",
                                        job.remote_name, job.remote_path
                                    )
                                };
                                args.push("--backup-dir".to_string());
                                args.push(backup_path);
                            }
                            (job.local_path.clone(), remote_dest.clone(), "本地→云端")
                        }
                    };

                args.extend([
                    "--transfers".to_string(),
                    "4".to_string(),
                    "--checkers".to_string(),
                    "4".to_string(),
                    "--stats-one-line".to_string(),
                    "--stats".to_string(),
                    "2s".to_string(),
                    "-v".to_string(),
                ]);

                for ex in &job.excludes {
                    args.push("--exclude".to_string());
                    args.push(ex.clone());
                }

                if dry_run {
                    args.push("--dry-run".to_string());
                }

                if !bwlimit.is_empty() && !bwlimit.eq_ignore_ascii_case("off") {
                    args.push("--bwlimit".to_string());
                    args.push(bwlimit);
                }

                let mut cmd = Command::new(&rclone_exe);
                cmd.args(&args)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::piped())
                    .creation_flags(CREATE_NO_WINDOW);
                if let Some(p) = proxy {
                    cmd.env("HTTP_PROXY", &p);
                    cmd.env("HTTPS_PROXY", &p);
                }

                rclone_mgr.push_log(format!(
                    "[Sync] 开始{}{}「{}」: {} -> {}",
                    if dry_run { "试运行 " } else { "" },
                    action_label,
                    job.name,
                    log_src,
                    log_dst
                ));

                let mut child = match cmd.spawn() {
                    Ok(c) => c,
                    Err(e) => {
                        let mut st = states_ref.lock();
                        if let Some(s) = st.get_mut(&job.id) {
                            s.status = "error".to_string();
                            s.last_run_at = Some(now_str);
                            s.last_error = Some(format!("启动同步进程失败: {e}"));
                            s.pid = None;
                        }
                        return;
                    }
                };
                // 绑定 Job Object，防止主守护进程异常退出或关机时残留孤儿 rclone 同步进程
                let _job = crate::rclone_mgr::JobObjectGuard::new_kill_on_close();
                if let Some(ref j) = _job {
                    j.assign_child(&child);
                }

                let pid = child.id();
                pids_ref.lock().insert(job.id.clone(), pid);
                if let Some(s) = states_ref.lock().get_mut(&job.id) {
                    s.pid = Some(pid);
                }

                let mut copied_count: u64 = 0;
                let mut deleted_count: u64 = 0;
                let mut last_stats_line = String::new();
                let mut last_err_line = String::new();

                if let Some(stderr) = child.stderr.take() {
                    let reader = BufReader::new(stderr);
                    for line in reader.lines().map_while(Result::ok) {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if trimmed.contains("Copied (") || trimmed.contains("Skipped copy") {
                            copied_count += 1;
                        } else if trimmed.contains("Deleted")
                            || trimmed.contains("Moved (server-side)")
                        {
                            deleted_count += 1;
                        }
                        if trimmed.contains("ERROR") {
                            last_err_line = trimmed.to_string();
                        }
                        if trimmed.contains("Transferred:")
                            || trimmed.contains("ETA")
                            || trimmed.contains("INFO")
                        {
                            last_stats_line = trimmed.to_string();
                        }
                        if let Some(s) = states_ref.lock().get_mut(&job.id) {
                            s.live_line = trimmed.chars().take(140).collect();
                        }
                    }
                }

                let exit = child.wait();
                pids_ref.lock().remove(&job.id);

                let ok = exit.map(|s| s.success()).unwrap_or(false);
                let finished_at = local_timestamp_display();

                if ok {
                    let prefix = if is_first_bisync && !dry_run {
                        "首次双向基线建立并"
                    } else {
                        ""
                    };
                    let summary = if dry_run {
                        format!(
                            "试运行完成（{action_label}）：预计传输 {copied_count} 项，归档/移除 {deleted_count} 项"
                        )
                    } else if copied_count == 0 && deleted_count == 0 {
                        format!("{prefix}同步完成（{action_label}）：两端已完全一致")
                    } else {
                        format!(
                            "{prefix}同步完成（{action_label}）：传输 {copied_count} 项，归档/移除 {deleted_count} 项"
                        )
                    };
                    rclone_mgr.push_log(format!("[Sync] 「{}」{summary}", job.name));
                    if !dry_run
                        && job.direction == "download"
                        && job.mode == "sync"
                        && job.backup_deleted
                    {
                        let clean_local = job.local_path.trim_end_matches(['\\', '/']);
                        let bak_root = std::path::PathBuf::from(format!("{clean_local}_同步历史回收"));
                        prune_old_backup_dirs(&bak_root, 30);
                    }
                    if !dry_run
                        && (copied_count > 0 || deleted_count > 0)
                        && rclone_mgr.is_running()
                    {
                        let _ = rclone_mgr.refresh_vfs(None);
                    }
                    let mut st = states_ref.lock();
                    if let Some(s) = st.get_mut(&job.id) {
                        s.status = "success".to_string();
                        s.last_run_at = Some(finished_at);
                        s.last_summary = Some(summary);
                        s.last_error = None;
                        s.live_line = last_stats_line;
                        s.pid = None;
                    }
                } else {
                    let err_msg = if !last_err_line.is_empty() {
                        last_err_line
                    } else {
                        "同步中止或发生错误，请查看内核日志".to_string()
                    };
                    rclone_mgr.push_log(format!("[Sync] 「{}」失败: {err_msg}", job.name));
                    let mut st = states_ref.lock();
                    if let Some(s) = st.get_mut(&job.id) {
                        s.status = "error".to_string();
                        s.last_run_at = Some(finished_at);
                        s.last_error = Some(err_msg);
                        s.pid = None;
                    }
                }
            })
            .ok();

        Ok(())
    }

    pub fn stop_job(&self, job_id: &str) -> Result<(), String> {
        let pid_opt = self.running_pids.lock().get(job_id).copied();
        if let Some(pid) = pid_opt {
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
            Ok(())
        } else {
            Err("该同步任务当前未在运行".to_string())
        }
    }

    pub fn stop_all(&self) {
        let pids: Vec<u32> = self.running_pids.lock().values().copied().collect();
        for pid in pids {
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
    }

    pub fn remove_job_state(&self, job_id: &str) {
        self.states.lock().remove(job_id);
        self.running_pids.lock().remove(job_id);
        self.last_interval_run.lock().remove(job_id);
        self.last_daily_key.lock().remove(job_id);
        let workdir = AppConfig::data_dir().join("bisync").join(job_id);
        if workdir.exists() {
            let _ = fs::remove_dir_all(&workdir);
        }
    }

    pub fn tick_scheduler(&self, cfg: &AppConfig, rclone_mgr: &Arc<RcloneManager>) {
        if !cfg.effective_rclone_path().exists() {
            return;
        }
        let (date_str, hhmm) = local_date_and_hhmm();
        let today_slot = format!("{date_str} {hhmm}");

        for job in &cfg.sync_jobs {
            if !job.enabled || job.schedule_kind == "manual" {
                continue;
            }
            if self.running_pids.lock().contains_key(&job.id) {
                continue;
            }

            let due = match job.schedule_kind.as_str() {
                "interval" => {
                    let interval = Duration::from_secs(job.interval_mins.max(5) as u64 * 60);
                    let map = self.last_interval_run.lock();
                    match map.get(&job.id) {
                        Some(last) => last.elapsed() >= interval,
                        None => false,
                    }
                }
                "daily" => {
                    if job.daily_time.trim() == hhmm {
                        let map = self.last_daily_key.lock();
                        map.get(&job.id).map(|k| k != &today_slot).unwrap_or(true)
                    } else {
                        false
                    }
                }
                _ => false,
            };

            if job.schedule_kind == "interval" {
                let mut map = self.last_interval_run.lock();
                map.entry(job.id.clone()).or_insert_with(Instant::now);
            }

            if due {
                if job.schedule_kind == "daily" {
                    self.last_daily_key
                        .lock()
                        .insert(job.id.clone(), today_slot.clone());
                }
                let _ = self.run_job(cfg, job.clone(), false, false, rclone_mgr.clone());
            }
        }
    }
}

fn local_timestamp_display() -> String {
    let st = unsafe { GetLocalTime() };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
        st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond
    )
}

fn local_timestamp_compact() -> String {
    let st = unsafe { GetLocalTime() };
    format!(
        "{:04}{:02}{:02}_{:02}{:02}{:02}",
        st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond
    )
}

fn local_date_and_hhmm() -> (String, String) {
    let st = unsafe { GetLocalTime() };
    (
        format!("{:04}-{:02}-{:02}", st.wYear, st.wMonth, st.wDay),
        format!("{:02}:{:02}", st.wHour, st.wMinute),
    )
}

/// 清理本地 `--backup-dir` 中超过保留天数的 `YYYYMMDD_HHMMSS` 时间戳回收目录，避免本地磁盘无界增长。
fn prune_old_backup_dirs(root: &std::path::Path, max_age_days: u64) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let max_age = Duration::from_secs(max_age_days.saturating_mul(86_400));
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let bytes = name.as_bytes();
        let is_stamp = bytes.len() == 15
            && bytes[8] == b'_'
            && bytes[..8].iter().all(|b| b.is_ascii_digit())
            && bytes[9..].iter().all(|b| b.is_ascii_digit());
        if !is_stamp {
            continue;
        }
        let expired = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|mtime| now.duration_since(mtime).ok())
            .map(|age| age > max_age)
            .unwrap_or(false);
        if expired {
            let _ = fs::remove_dir_all(&path);
        }
    }
}
