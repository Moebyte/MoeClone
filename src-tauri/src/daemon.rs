//! Pure Win32 Daemon: ZERO Tauri, ZERO WebView2 (~8-12 MB RAM idle).
//! - Single-instance Win32 hidden message window & native system tray
//! - Supervises a single `rclone rcd` engine bound to a Windows Job Object
//! - Spawns on-demand `--ui` Tauri v2 Win11 Mica dashboard when requested

use std::collections::HashSet;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use parking_lot::{Mutex, RwLock};
use serde_json::json;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, HINSTANCE, HWND, LPARAM, LRESULT,
    WPARAM,
};
use windows::Win32::System::DataExchange::COPYDATASTRUCT;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{
    CreateMutexW, GetCurrentProcess, SetProcessWorkingSetSize,
};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, CreateWindowExW, DefWindowProcW, DispatchMessageW, FindWindowW,
    GetMessageW, GetWindowLongPtrW, MessageBoxW, PostMessageW, PostQuitMessage, RegisterClassW,
    RegisterWindowMessageW, SendMessageTimeoutW, SetForegroundWindow, SetWindowLongPtrW,
    ShowWindowAsync, TranslateMessage, ASFW_ANY, GWLP_USERDATA, IDYES, MB_ICONWARNING, MB_YESNO,
    MSG, SMTO_ABORTIFHUNG, SW_RESTORE, WINDOW_EX_STYLE, WINDOW_STYLE, WM_APP, WM_COPYDATA,
    WM_ENDSESSION, WM_LBUTTONDBLCLK, WM_LBUTTONUP, WM_POWERBROADCAST, WM_RBUTTONUP, WNDCLASSW,
};

use crate::app_updater;
use crate::config::AppConfig;
use crate::engine_updater::EngineUpdater;
use crate::i18n;
use crate::ipc::{generate_session_token, spawn_ipc_server, IpcCommand, RuntimeInfo};
use crate::rclone_mgr::RcloneManager;
use crate::shell_menu;
use crate::sync_mgr::SyncManager;
use crate::theme;
use crate::win_tray::{
    NativeTray, CMD_CHECK_UPDATE, CMD_MOUNT_BASE, CMD_MOUNT_MAX, CMD_OPEN_ABOUT, CMD_OPEN_ENGINE,
    CMD_OPEN_UI, CMD_QUIT, CMD_REFRESH_VFS_ALL, CMD_TOGGLE_AUTOSTART, CMD_UNMOUNT_ALL,
    WM_TRAY_CALLBACK,
};
use crate::winfsp;

const DAEMON_CLASS_NAME: PCWSTR = w!("MoeCloneDaemonWindowClass");
const WM_OPEN_UI_MSG: u32 = WM_APP + 20;
const WM_GRACEFUL_QUIT_MSG: u32 = WM_APP + 21;
const WM_NOTIFY_BALLOON_MSG: u32 = WM_APP + 22;
const COPYDATA_SHELL_ACTION_TAG: usize = 0x4D43_5341; // "MCSA"
const PBT_APMRESUMESUSPEND: usize = 0x0007;
const PBT_APMRESUMEAUTOMATIC: usize = 0x0012;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 供 Windows 资源管理器右键菜单调用：通过 WM_COPYDATA 将动作与路径安全转发给守护进程
pub fn dispatch_shell_action(action: &str, path: &str) {
    let payload = format!("{action}|{path}");
    let utf8 = payload.as_bytes();
    unsafe {
        let existing = match FindWindowW(DAEMON_CLASS_NAME, PCWSTR::null()) {
            Ok(h) if !h.0.is_null() => h,
            _ => {
                // 若守护进程未启动且动作需要打开界面，直接拉起 MoeClone
                if action == "transfers" || action == "sync" {
                    if let Ok(exe) = std::env::current_exe() {
                        let _ = Command::new(exe).spawn();
                    }
                }
                return;
            }
        };
        let cds = COPYDATASTRUCT {
            dwData: COPYDATA_SHELL_ACTION_TAG,
            cbData: utf8.len() as u32,
            lpData: utf8.as_ptr() as *mut _,
        };
        let mut _res = 0usize;
        let _ = SendMessageTimeoutW(
            existing,
            WM_COPYDATA,
            WPARAM(0),
            LPARAM(&cds as *const COPYDATASTRUCT as isize),
            SMTO_ABORTIFHUNG,
            3000,
            Some(&mut _res),
        );
    }
}

/// 供 NSIS 卸载钩子或脚本调用：优雅卸载云盘、停止 rclone、清理开机自启并关闭运行中的 MoeClone
pub fn shutdown_running_instance() {
    let _ = theme::set_auto_start(false);
    unsafe {
        if let Ok(existing) = FindWindowW(DAEMON_CLASS_NAME, PCWSTR::null()) {
            if !existing.0.is_null() {
                let _ = PostMessageW(existing, WM_GRACEFUL_QUIT_MSG, WPARAM(0), LPARAM(0));
                let deadline = Instant::now() + Duration::from_secs(6);
                while Instant::now() < deadline {
                    let still = FindWindowW(DAEMON_CLASS_NAME, PCWSTR::null())
                        .map(|h| !h.0.is_null())
                        .unwrap_or(false);
                    if !still {
                        break;
                    }
                    thread::sleep(Duration::from_millis(150));
                }
            }
        }
    }
}

struct SingleInstanceGuard(HANDLE);
impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

fn acquire_single_instance() -> Option<SingleInstanceGuard> {
    unsafe {
        let h = CreateMutexW(None, true, w!("Local\\MoeClone_SingleInstance_Mutex")).ok()?;
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let _ = CloseHandle(h);
            return None;
        }
        Some(SingleInstanceGuard(h))
    }
}

struct SharedCore {
    config: RwLock<AppConfig>,
    rclone: Arc<RcloneManager>,
    sync_mgr: SyncManager,
    updater: EngineUpdater,
    ui_child: Mutex<Option<Child>>,
    daemon_hwnd: AtomicU64,
    shutting_down: AtomicBool,
    cleanup_webview_on_exit: AtomicBool,
    last_resume_heal: Mutex<Option<Instant>>,
    pending_balloon: Mutex<Option<(String, String, bool)>>,
    dirty_since: Mutex<Option<Instant>>,
    last_dirty_alert: Mutex<Option<Instant>>,
    last_error_alert: Mutex<Option<Instant>>,
    ipc_port: u16,
    ipc_token: String,
    taskbar_created_msg: u32,
}

static GLOBAL_CORE: OnceLock<Arc<SharedCore>> = OnceLock::new();

impl SharedCore {
    fn queue_balloon(&self, title: impl Into<String>, body: impl Into<String>, is_warning: bool) {
        *self.pending_balloon.lock() = Some((title.into(), body.into(), is_warning));
        let hwnd_raw = self.daemon_hwnd.load(Ordering::Acquire);
        if hwnd_raw != 0 {
            unsafe {
                let _ = PostMessageW(
                    HWND(hwnd_raw as *mut _),
                    WM_NOTIFY_BALLOON_MSG,
                    WPARAM(0),
                    LPARAM(0),
                );
            }
        }
    }

    fn open_ui(&self, tab: Option<&str>, auto_check_update: bool) {
        self.open_ui_with_opts(tab, auto_check_update, false);
    }

    fn open_ui_with_opts(&self, tab: Option<&str>, auto_check_update: bool, open_transfers: bool) {
        let mut guard = self.ui_child.lock();
        if let Some(ref mut child) = *guard {
            if let Ok(None) = child.try_wait() {
                // 已有 UI 窗口：在后台线程异步置顶，绝不在守护进程主消息线程中同步调用 ShowWindow，
                // 避免跨进程 SendMessage 与 WebView2/UI 线程互锁导致守护进程消息循环假死。
                thread::spawn(|| unsafe {
                    if let Ok(hwnd) = FindWindowW(PCWSTR::null(), w!("MoeClone")) {
                        if !hwnd.0.is_null() {
                            let _ = ShowWindowAsync(hwnd, SW_RESTORE);
                            let _ = SetForegroundWindow(hwnd);
                        }
                    }
                });
                return;
            }
        }

        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }

        let mut cmd = Command::new(exe);
        cmd.args([
            "--ui",
            "--ipc-port",
            &self.ipc_port.to_string(),
            "--ipc-token",
            &self.ipc_token,
        ]);
        if let Some(t) = tab {
            cmd.args(["--tab", t]);
        }
        if auto_check_update {
            cmd.arg("--auto-check-update");
        }
        if open_transfers {
            cmd.arg("--open-transfers");
        }
        if let Ok(child) = cmd.spawn() {
            *guard = Some(child);
        }
    }

    fn handle_shell_action(self: &Arc<Self>, action: String, path: String) {
        let cfg = self.config.read().clone();
        let zh = i18n::is_zh(&cfg.language);
        match action.as_str() {
            "refresh" => {
                let matched = cfg
                    .mounts
                    .iter()
                    .find(|m| shell_menu::path_matches_mount(&path, &m.mount_point))
                    .cloned();
                let fs_spec = matched.as_ref().map(|m| m.fs_spec());
                let res = self.rclone.refresh_vfs(fs_spec.as_deref());
                match res {
                    Ok(()) => {
                        let target_label = matched
                            .map(|m| format!("{} ({})", m.name, m.mount_point))
                            .unwrap_or_else(|| {
                                if zh {
                                    "全部挂载盘".to_string()
                                } else {
                                    "all mounts".to_string()
                                }
                            });
                        self.queue_balloon(
                            "MoeClone",
                            if zh {
                                format!("已刷新 {target_label} 的目录缓存")
                            } else {
                                format!("Refreshed VFS cache for {target_label}")
                            },
                            false,
                        );
                    }
                    Err(e) => {
                        self.queue_balloon(
                            "MoeClone",
                            if zh {
                                format!("刷新目录缓存失败: {e}")
                            } else {
                                format!("Failed to refresh VFS cache: {e}")
                            },
                            true,
                        );
                    }
                }
            }
            "transfers" => {
                self.open_ui_with_opts(Some("mounts"), false, true);
            }
            "sync" => {
                self.open_ui_with_opts(Some("sync"), false, false);
            }
            _ => {
                self.open_ui(None, false);
            }
        }
    }

    fn perform_graceful_shutdown(&self) {
        if self.shutting_down.swap(true, Ordering::AcqRel) {
            return;
        }
        // 先终止 UI 子进程，确保其尽快释放 moeclone.exe 文件句柄
        if let Some(mut ui) = self.ui_child.lock().take() {
            let _ = ui.kill();
            let _ = ui.wait();
        }
        self.sync_mgr.stop_all();
        let _ = self.rclone.stop();
        if self.cleanup_webview_on_exit.load(Ordering::Relaxed) {
            if let Some(local_app) = dirs::data_local_dir() {
                let webview_dir = local_app.join("com.moebyte.moeclone");
                if webview_dir.exists() {
                    // 等待 msedgewebview2 子进程释放文件句柄，最多重试 ~2 秒
                    for _ in 0..10 {
                        if fs::remove_dir_all(&webview_dir).is_ok() || !webview_dir.exists() {
                            break;
                        }
                        thread::sleep(Duration::from_millis(200));
                    }
                }
            }
        }
    }

    fn schedule_graceful_exit(self: &Arc<Self>, delay_ms: u64) {
        let core = self.clone();
        thread::Builder::new()
            .name("moeclone-shutdown".to_string())
            .spawn(move || {
                thread::sleep(Duration::from_millis(delay_ms));
                let hwnd_raw = core.daemon_hwnd.load(Ordering::Acquire);
                if hwnd_raw != 0 {
                    unsafe {
                        let _ = PostMessageW(
                            HWND(hwnd_raw as *mut _),
                            WM_GRACEFUL_QUIT_MSG,
                            WPARAM(0),
                            LPARAM(0),
                        );
                    }
                }

                // 等待主消息循环响应并进入正常退出流程；若消息循环被托盘菜单等阻塞，1.5 秒后直接接管优雅退出
                let wait_deadline = Instant::now() + Duration::from_millis(1500);
                while Instant::now() < wait_deadline {
                    if core.shutting_down.load(Ordering::Acquire) {
                        break;
                    }
                    thread::sleep(Duration::from_millis(50));
                }

                if !core.shutting_down.load(Ordering::Acquire) {
                    core.perform_graceful_shutdown();
                    std::process::exit(0);
                } else {
                    // 兜底：若主线程清理异常卡住超过 8 秒，强制结束进程确保不会锁住安装包替换
                    thread::sleep(Duration::from_secs(8));
                    std::process::exit(0);
                }
            })
            .ok();
    }

    fn handle_ipc(self: &Arc<Self>, cmd: IpcCommand) -> Result<serde_json::Value, String> {
        match cmd {
            IpcCommand::GetConfig => {
                let mut cfg = self.config.read().clone();
                cfg.auto_start = theme::get_auto_start();
                cfg.explorer_menu = shell_menu::is_registered();
                serde_json::to_value(cfg).map_err(|e| e.to_string())
            }
            IpcCommand::SaveConfig(mut next) => {
                next.sanitize();
                let _ = theme::set_auto_start(next.auto_start);
                let _ = shell_menu::set_enabled(next.explorer_menu, &next.language);
                next.save()?;
                *self.config.write() = next.clone();
                serde_json::to_value(next).map_err(|e| e.to_string())
            }
            IpcCommand::GetRuntimeInfo => {
                let info = RuntimeInfo {
                    version: env!("CARGO_PKG_VERSION").to_string(),
                    config_path: AppConfig::config_path().display().to_string(),
                    data_dir: AppConfig::data_dir().display().to_string(),
                    is_portable: AppConfig::is_portable(),
                };
                serde_json::to_value(info).map_err(|e| e.to_string())
            }
            IpcCommand::GetEngineOverview => {
                let cfg = self.config.read().clone();
                let ov = self.rclone.overview(&cfg);
                serde_json::to_value(ov).map_err(|e| e.to_string())
            }
            IpcCommand::GetMountStates => {
                let cfg = self.config.read().clone();
                let states = self.rclone.mount_states_snapshot(&cfg);
                serde_json::to_value(states).map_err(|e| e.to_string())
            }
            IpcCommand::ListAvailableDrives => {
                serde_json::to_value(winfsp::list_available_drive_letters())
                    .map_err(|e| e.to_string())
            }
            IpcCommand::StartEngine => {
                let cfg = self.config.read().clone();
                let ver = self.rclone.start(&cfg)?;
                self.updater.clear_if_done();
                serde_json::to_value(ver).map_err(|e| e.to_string())
            }
            IpcCommand::StopEngine => {
                self.rclone.stop()?;
                Ok(json!({ "stopped": true }))
            }
            IpcCommand::RestartEngine => {
                let cfg = self.config.read().clone();
                let active_ids = self.rclone.active_profile_ids(&cfg);
                self.rclone.stop_for_restart()?;
                let ver = self.rclone.start(&cfg)?;
                for id in active_ids {
                    if let Some(p) = cfg.mounts.iter().find(|m| m.id == id) {
                        let _ = self.rclone.mount_profile(&cfg, p);
                    }
                }
                serde_json::to_value(ver).map_err(|e| e.to_string())
            }
            IpcCommand::MountProfile(id) => {
                let cfg = self.config.read().clone();
                let profile = cfg
                    .mounts
                    .iter()
                    .find(|m| m.id == id)
                    .cloned()
                    .ok_or_else(|| "找不到指定的挂载配置".to_string())?;
                self.rclone.mount_profile(&cfg, &profile)?;
                Ok(json!({ "mounted": true }))
            }
            IpcCommand::UnmountProfile(id) => {
                let cfg = self.config.read().clone();
                let profile = cfg
                    .mounts
                    .iter()
                    .find(|m| m.id == id)
                    .cloned()
                    .ok_or_else(|| "找不到指定的挂载配置".to_string())?;
                self.rclone.unmount_profile(&profile)?;
                Ok(json!({ "unmounted": true }))
            }
            IpcCommand::UnmountAll => {
                self.rclone.unmount_all()?;
                Ok(json!({ "unmounted": true }))
            }
            IpcCommand::RefreshVfs { profile_id } => {
                let fs_spec = if let Some(id) = profile_id {
                    let cfg = self.config.read();
                    cfg.mounts
                        .iter()
                        .find(|m| m.id == id)
                        .map(|m| m.fs_spec())
                } else {
                    None
                };
                self.rclone.refresh_vfs(fs_spec.as_deref())?;
                Ok(json!({ "refreshed": true }))
            }
            IpcCommand::SetBwlimit(rate) => {
                let clean = if rate.trim().is_empty() || rate.eq_ignore_ascii_case("off") {
                    "off".to_string()
                } else {
                    rate.trim().to_string()
                };
                let applied = if self.rclone.is_running() {
                    self.rclone.set_bwlimit(&clean)?
                } else {
                    clean.clone()
                };
                {
                    let mut cfg = self.config.write();
                    cfg.bwlimit = if clean == "off" {
                        String::new()
                    } else {
                        clean
                    };
                    let _ = cfg.save();
                }
                Ok(json!({ "rate": applied }))
            }
            IpcCommand::GetEngineLogs => {
                serde_json::to_value(self.rclone.get_logs()).map_err(|e| e.to_string())
            }
            IpcCommand::ClearEngineLogs => {
                self.rclone.clear_logs();
                Ok(json!({ "cleared": true }))
            }
            IpcCommand::UpsertMount(mut profile) => {
                profile.sanitize();
                if profile.name.is_empty() {
                    return Err("挂载名称不能为空".to_string());
                }
                if profile.remote_name.is_empty() {
                    return Err("请选择一个存储源".to_string());
                }
                if profile.mount_point.is_empty() {
                    return Err("挂载盘符或本地路径不能为空".to_string());
                }
                let mut cfg = self.config.write();
                if let Some(existing) = cfg.mounts.iter_mut().find(|m| m.id == profile.id) {
                    *existing = profile.clone();
                } else {
                    cfg.mounts.push(profile.clone());
                }
                cfg.save()?;
                serde_json::to_value(cfg.clone()).map_err(|e| e.to_string())
            }
            IpcCommand::DeleteMount(id) => {
                let target = self
                    .config
                    .read()
                    .mounts
                    .iter()
                    .find(|m| m.id == id)
                    .cloned();
                if let Some(ref p) = target {
                    let _ = self.rclone.unmount_profile(p);
                }
                let mut cfg = self.config.write();
                cfg.mounts.retain(|m| m.id != id);
                cfg.save()?;
                self.rclone.remove_profile_state(&id);
                serde_json::to_value(cfg.clone()).map_err(|e| e.to_string())
            }
            IpcCommand::ListRemotes => {
                let cfg = self.config.read().clone();
                if !self.rclone.is_running() && cfg.effective_rclone_path().exists() {
                    let _ = self.rclone.start(&cfg);
                }
                let rc = self.rclone.rc_client()?;
                let list = rc.config_dump()?;
                serde_json::to_value(list).map_err(|e| e.to_string())
            }
            IpcCommand::ListProviders => {
                let cfg = self.config.read().clone();
                if !self.rclone.is_running() && cfg.effective_rclone_path().exists() {
                    let _ = self.rclone.start(&cfg);
                }
                let rc = self.rclone.rc_client()?;
                let list = rc.config_providers()?;
                serde_json::to_value(list).map_err(|e| e.to_string())
            }
            IpcCommand::CreateRemote {
                name,
                remote_type,
                params,
            } => {
                let cfg = self.config.read().clone();
                if !self.rclone.is_running() {
                    self.rclone.start(&cfg)?;
                }
                let clean_name = name.trim();
                if clean_name.is_empty() {
                    return Err("存储源名称不能为空".to_string());
                }
                let rc = self.rclone.rc_client()?;
                rc.config_create(clean_name, remote_type.trim(), &params)?;
                Ok(json!({ "created": clean_name }))
            }
            IpcCommand::UpdateRemote { name, params } => {
                let rc = self.rclone.rc_client()?;
                rc.config_update(name.trim(), &params)?;
                Ok(json!({ "updated": name }))
            }
            IpcCommand::DeleteRemote(name) => {
                let rc = self.rclone.rc_client()?;
                rc.config_delete(name.trim())?;
                Ok(json!({ "deleted": name }))
            }
            IpcCommand::TestRemote { name, sub_path } => {
                let cfg = self.config.read().clone();
                if !self.rclone.is_running() {
                    self.rclone.start(&cfg)?;
                }
                let rc = self.rclone.rc_client()?;
                let count = rc.test_remote(&name, &sub_path)?;
                Ok(json!({ "entryCount": count }))
            }
            IpcCommand::ImportRcloneConf(content) => {
                let trimmed = content.trim();
                if trimmed.is_empty() || !trimmed.contains('[') {
                    return Err("无效的 rclone.conf 内容（未检测到 [remote] 区块）".to_string());
                }
                let cfg = self.config.read().clone();
                let conf_path = cfg.effective_rclone_conf_path();
                if let Some(parent) = conf_path.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                let existing = fs::read_to_string(&conf_path).unwrap_or_default();
                let merged = if existing.trim().is_empty() {
                    format!("{trimmed}\n")
                } else {
                    format!("{}\n\n{}\n", existing.trim_end(), trimmed)
                };
                fs::write(&conf_path, merged)
                    .map_err(|e| format!("写入 rclone.conf 失败: {e}"))?;
                Ok(json!({ "imported": true }))
            }
            IpcCommand::ExportRcloneConf => {
                let cfg = self.config.read().clone();
                let conf_path = cfg.effective_rclone_conf_path();
                let content = fs::read_to_string(&conf_path).unwrap_or_default();
                Ok(json!({
                    "path": conf_path.display().to_string(),
                    "content": content,
                }))
            }
            IpcCommand::StartOAuth(remote_type) => {
                let cfg = self.config.read().clone();
                self.rclone.start_oauth_authorize(&cfg, remote_type)?;
                Ok(json!({ "started": true }))
            }
            IpcCommand::GetOAuthStatus => {
                serde_json::to_value(self.rclone.get_oauth_status()).map_err(|e| e.to_string())
            }
            IpcCommand::ResetOAuthStatus => {
                self.rclone.reset_oauth_status();
                Ok(json!({ "reset": true }))
            }
            IpcCommand::CheckEngineUpdate => {
                let cfg = self.config.read().clone();
                let info = self.updater.check_latest(&cfg)?;
                serde_json::to_value(info).map_err(|e| e.to_string())
            }
            IpcCommand::StartEngineDownload => {
                let cfg = self.config.read().clone();
                self.updater.start_download(cfg)?;
                Ok(json!({ "started": true }))
            }
            IpcCommand::GetEngineTaskProgress => {
                serde_json::to_value(self.updater.progress()).map_err(|e| e.to_string())
            }
            IpcCommand::ApplyEngineUpdate { force } => {
                let cfg = self.config.read().clone();
                let msg = self.updater.apply_staged_update(&cfg, &self.rclone, force)?;
                Ok(json!({ "message": msg }))
            }
            IpcCommand::RollbackEngine => {
                let cfg = self.config.read().clone();
                let msg = self.updater.rollback(&cfg, &self.rclone)?;
                Ok(json!({ "message": msg }))
            }
            IpcCommand::ClearVfsCache => {
                let cfg = self.config.read().clone();
                let freed = self.rclone.clear_cache(&cfg)?;
                Ok(json!({ "freedBytes": freed }))
            }
            IpcCommand::InstallWinFsp => {
                let msg = winfsp::launch_winget_install_winfsp()?;
                Ok(json!({ "message": msg }))
            }
            IpcCommand::CheckWinFspUpdate => {
                let cfg = self.config.read().clone();
                let info = winfsp::check_winfsp_update(&cfg)?;
                serde_json::to_value(info).map_err(|e| e.to_string())
            }
            IpcCommand::UpgradeWinFsp => {
                let (in_prog, queued) = self.rclone.has_dirty_uploads();
                if in_prog > 0 || queued > 0 {
                    return Err(format!(
                        "当前有 {} 个文件正在上传或等待写回云端，请同步完成后再升级 WinFsp",
                        in_prog + queued
                    ));
                }
                let _ = self.rclone.stop();
                let msg = winfsp::launch_winget_upgrade_winfsp()?;
                Ok(json!({ "message": msg }))
            }
            IpcCommand::UninstallWinFsp => {
                let (in_prog, queued) = self.rclone.has_dirty_uploads();
                if in_prog > 0 || queued > 0 {
                    return Err(format!(
                        "当前有 {} 个文件正在上传，请等待完成后再卸载 WinFsp",
                        in_prog + queued
                    ));
                }
                let _ = self.rclone.stop();
                let msg = winfsp::launch_winget_uninstall_winfsp()?;
                Ok(json!({ "message": msg }))
            }
            IpcCommand::GetStorageBreakdown => {
                let cfg = self.config.read().clone();
                let bin_dir = AppConfig::managed_bin_dir();
                let cache_dir = cfg.effective_cache_dir();
                let conf_bytes = fs::metadata(AppConfig::config_path())
                    .map(|m| m.len())
                    .unwrap_or(0)
                    + fs::metadata(cfg.effective_rclone_conf_path())
                        .map(|m| m.len())
                        .unwrap_or(0);
                Ok(json!({
                    "dataDir": AppConfig::data_dir().display().to_string(),
                    "binBytes": dir_size_recursive(&bin_dir),
                    "cacheBytes": dir_size_recursive(&cache_dir),
                    "configBytes": conf_bytes,
                    "autoStartEnabled": theme::get_auto_start(),
                }))
            }
            IpcCommand::CleanupAndQuit { delete_configs } => {
                let (in_prog, queued) = self.rclone.has_dirty_uploads();
                if in_prog > 0 || queued > 0 {
                    return Err(format!(
                        "当前仍有 {} 个文件正在上传或等待写回，请等待同步完成后再执行清理",
                        in_prog + queued
                    ));
                }
                let cfg = self.config.read().clone();
                let _ = self.rclone.stop();
                let _ = theme::set_auto_start(false);
                shell_menu::remove_all();

                // 清理托管内核与 VFS 缓存
                let bin_dir = AppConfig::managed_bin_dir();
                if bin_dir.exists() {
                    let _ = fs::remove_dir_all(&bin_dir);
                }
                let cache_dir = cfg.effective_cache_dir();
                if cache_dir.exists() {
                    let _ = fs::remove_dir_all(&cache_dir);
                }

                if delete_configs {
                    let _ = fs::remove_file(AppConfig::config_path());
                    let _ = fs::remove_file(cfg.effective_rclone_conf_path());
                    let data_dir = AppConfig::data_dir();
                    if data_dir.exists() {
                        let _ = fs::remove_dir_all(&data_dir);
                    }
                }

                self.cleanup_webview_on_exit.store(true, Ordering::Relaxed);
                self.schedule_graceful_exit(250);
                Ok(json!({ "cleaned": true }))
            }
            IpcCommand::InstallAppUpdate(req) => {
                let (in_prog, queued) = self.rclone.has_dirty_uploads();
                if in_prog > 0 || queued > 0 {
                    return Err(format!(
                        "当前仍有 {} 个挂载盘文件正在上传，请等待同步完成后再更新客户端",
                        in_prog + queued
                    ));
                }
                let cfg = self.config.read().clone();
                let res = app_updater::download_verify_and_stage_update(&cfg, &req)?;
                self.schedule_graceful_exit(350);
                serde_json::to_value(res).map_err(|e| e.to_string())
            }
            IpcCommand::GetSyncStates => {
                let cfg = self.config.read().clone();
                serde_json::to_value(self.sync_mgr.states_snapshot(&cfg))
                    .map_err(|e| e.to_string())
            }
            IpcCommand::UpsertSyncJob(mut job) => {
                job.sanitize();
                if job.name.is_empty() {
                    return Err("同步任务名称不能为空".to_string());
                }
                if job.direction == "cloud_to_cloud" {
                    if job.source_remote_name.is_empty() {
                        return Err("请选择源云盘存储源".to_string());
                    }
                    if job.remote_name.is_empty() {
                        return Err("请选择目标云盘存储源".to_string());
                    }
                    if job.source_remote_spec() == job.remote_spec() {
                        return Err("源云盘路径和目标云盘路径不能完全相同".to_string());
                    }
                } else {
                    if job.local_path.is_empty() {
                        return Err("请选择本地文件夹路径".to_string());
                    }
                    if job.remote_name.is_empty() {
                        return Err("请选择目标云盘存储源".to_string());
                    }
                }
                let mut cfg = self.config.write();
                if let Some(existing) = cfg.sync_jobs.iter_mut().find(|j| j.id == job.id) {
                    *existing = job;
                } else {
                    cfg.sync_jobs.push(job);
                }
                cfg.save()?;
                serde_json::to_value(cfg.clone()).map_err(|e| e.to_string())
            }
            IpcCommand::DeleteSyncJob(id) => {
                let _ = self.sync_mgr.stop_job(&id);
                let mut cfg = self.config.write();
                cfg.sync_jobs.retain(|j| j.id != id);
                cfg.save()?;
                self.sync_mgr.remove_job_state(&id);
                serde_json::to_value(cfg.clone()).map_err(|e| e.to_string())
            }
            IpcCommand::RunSyncJob {
                id,
                dry_run,
                force_resync,
            } => {
                let cfg = self.config.read().clone();
                let job = cfg
                    .sync_jobs
                    .iter()
                    .find(|j| j.id == id)
                    .cloned()
                    .ok_or_else(|| "找不到指定的同步任务".to_string())?;
                self.sync_mgr
                    .run_job(&cfg, job, dry_run, force_resync, self.rclone.clone())?;
                Ok(json!({ "started": true }))
            }
            IpcCommand::StopSyncJob(id) => {
                self.sync_mgr.stop_job(&id)?;
                Ok(json!({ "stopped": true }))
            }
            IpcCommand::OpenInExplorer(path) => {
                let target = if path.len() == 2 && path.ends_with(':') {
                    format!("{path}\\")
                } else {
                    path
                };
                Command::new("explorer.exe")
                    .arg(&target)
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                    .map_err(|e| format!("打开资源管理器失败: {e}"))?;
                Ok(json!({ "opened": true }))
            }
        }
    }
}

struct WindowCtx {
    core: Arc<SharedCore>,
    tray: NativeTray,
}

pub fn run_daemon(minimized: bool) {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }

    let Some(_guard) = acquire_single_instance() else {
        // 已有运行中的守护进程：通知它唤起 UI 窗口
        unsafe {
            if let Ok(existing) = FindWindowW(DAEMON_CLASS_NAME, PCWSTR::null()) {
                if !existing.0.is_null() {
                    let _ = PostMessageW(existing, WM_OPEN_UI_MSG, WPARAM(0), LPARAM(0));
                }
            }
        }
        return;
    };

    let mut cfg = AppConfig::load();
    cfg.auto_start = theme::get_auto_start();
    cfg.explorer_menu = shell_menu::is_registered();

    let ipc_token = generate_session_token();
    let taskbar_created_msg = unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) };

    let core_slot: Arc<OnceLock<Arc<SharedCore>>> = Arc::new(OnceLock::new());
    let slot_for_ipc = core_slot.clone();
    let ipc_port = spawn_ipc_server(ipc_token.clone(), move |cmd| {
        let core = slot_for_ipc
            .get()
            .ok_or_else(|| "守护进程尚未初始化完成".to_string())?;
        core.handle_ipc(cmd)
    })
    .unwrap_or(0);

    let core = Arc::new(SharedCore {
        config: RwLock::new(cfg),
        rclone: Arc::new(RcloneManager::new()),
        sync_mgr: SyncManager::new(),
        updater: EngineUpdater::new(),
        ui_child: Mutex::new(None),
        daemon_hwnd: AtomicU64::new(0),
        shutting_down: AtomicBool::new(false),
        cleanup_webview_on_exit: AtomicBool::new(false),
        last_resume_heal: Mutex::new(None),
        pending_balloon: Mutex::new(None),
        dirty_since: Mutex::new(None),
        last_dirty_alert: Mutex::new(None),
        last_error_alert: Mutex::new(None),
        ipc_port,
        ipc_token,
        taskbar_created_msg,
    });
    let _ = core_slot.set(core.clone());
    let _ = GLOBAL_CORE.set(core.clone());

    // 后台线程：开机自动挂载 + 每 15 秒轻量自愈看门狗 & 定时同步调度器
    {
        let core_bg = core.clone();
        thread::Builder::new()
            .name("moeclone-watchdog".to_string())
            .spawn(move || {
                let cfg_snap = core_bg.config.read().clone();
                core_bg.rclone.auto_mount_all(&cfg_snap);
                loop {
                    thread::sleep(Duration::from_secs(15));
                    let cfg_cur = core_bg.config.read().clone();
                    core_bg.rclone.heal_mounts(&cfg_cur, false);
                    core_bg.sync_mgr.tick_scheduler(&cfg_cur, &core_bg.rclone);

                    // 脏缓存与上传异常主动提醒（仅在启用时触发，带防打扰节流）
                    if cfg_cur.dirty_upload_warning && core_bg.rclone.is_running() {
                        let (in_prog, queued, errored, speed) =
                            core_bg.rclone.dirty_upload_snapshot();
                        let pending = in_prog + queued;
                        let zh = i18n::is_zh(&cfg_cur.language);

                        if errored > 0 {
                            let should_alert = {
                                let mut last = core_bg.last_error_alert.lock();
                                let ok = last
                                    .map(|t| t.elapsed() >= Duration::from_secs(600))
                                    .unwrap_or(true);
                                if ok {
                                    *last = Some(Instant::now());
                                }
                                ok
                            };
                            if should_alert {
                                core_bg.queue_balloon(
                                    if zh {
                                        "MoeClone - 云盘上传出错"
                                    } else {
                                        "MoeClone - Upload Error"
                                    },
                                    if zh {
                                        format!("有 {errored} 个缓存文件写回云端失败，请打开 MoeClone 查看传输队列与内核日志。")
                                    } else {
                                        format!("{errored} cached file(s) failed to upload. Open MoeClone to check the transfer queue and logs.")
                                    },
                                    true,
                                );
                            }
                        }

                        if pending > 0 {
                            let elapsed = {
                                let mut ds = core_bg.dirty_since.lock();
                                let started = ds.get_or_insert_with(Instant::now);
                                started.elapsed()
                            };
                            let looks_stuck =
                                (speed < 1.0 && elapsed >= Duration::from_secs(120))
                                    || elapsed >= Duration::from_secs(300);
                            if looks_stuck {
                                let should_alert = {
                                    let mut last = core_bg.last_dirty_alert.lock();
                                    let ok = last
                                        .map(|t| t.elapsed() >= Duration::from_secs(900))
                                        .unwrap_or(true);
                                    if ok {
                                        *last = Some(Instant::now());
                                    }
                                    ok
                                };
                                if should_alert {
                                    core_bg.queue_balloon(
                                        if zh {
                                            "MoeClone - 仍有未上传缓存"
                                        } else {
                                            "MoeClone - Pending Uploads"
                                        },
                                        if zh {
                                            format!("当前仍有 {pending} 个修改文件尚未完成上传，请勿强制退出或直接关机。")
                                        } else {
                                            format!("{pending} modified file(s) are still waiting to upload. Avoid force-closing before sync completes.")
                                        },
                                        true,
                                    );
                                }
                            }
                        } else {
                            *core_bg.dirty_since.lock() = None;
                        }
                    }
                }
            })
            .ok();
    }

    // 创建隐藏 Win32 消息窗口承载托盘回调
    let hwnd = unsafe {
        let hinstance = HINSTANCE(GetModuleHandleW(None).unwrap_or_default().0);
        let wc = WNDCLASSW {
            lpfnWndProc: Some(daemon_wnd_proc),
            hInstance: hinstance,
            lpszClassName: DAEMON_CLASS_NAME,
            ..Default::default()
        };
        let _ = RegisterClassW(&wc);

        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            DAEMON_CLASS_NAME,
            w!("MoeClone Daemon"),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            HWND::default(),
            None,
            hinstance,
            None,
        )
        .unwrap_or_default()
    };

    if hwnd.0.is_null() {
        return;
    }

    core.daemon_hwnd
        .store(hwnd.0 as usize as u64, Ordering::Release);

    let tray = NativeTray::new(hwnd);
    let ctx = Box::new(WindowCtx {
        core: core.clone(),
        tray,
    });
    let ctx_ptr = Box::into_raw(ctx);
    unsafe {
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, ctx_ptr as isize);
    }

    // 手动启动时自动打开面板；开机自启 (--minimized) 静默驻留托盘
    if !minimized {
        core.open_ui(None, false);
    }

    // 释放多余工作集内存，保持纯守护进程极致轻量
    unsafe {
        let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
    }

    let mut msg = MSG::default();
    unsafe {
        while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        // 退出清理（先移除托盘图标并执行幂等优雅停机）
        let raw = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut WindowCtx;
        if !raw.is_null() {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            drop(Box::from_raw(raw));
        }
        core.perform_graceful_shutdown();
    }
}

unsafe extern "system" fn daemon_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let ctx_ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut WindowCtx;
    if ctx_ptr.is_null() {
        return DefWindowProcW(hwnd, msg, wparam, lparam);
    }
    let ctx = &mut *ctx_ptr;

    if msg == ctx.core.taskbar_created_msg && msg != 0 {
        ctx.tray.re_add();
        return LRESULT(0);
    }

    match msg {
        WM_OPEN_UI_MSG => {
            ctx.core.open_ui(None, false);
            return LRESULT(0);
        }
        WM_GRACEFUL_QUIT_MSG => {
            PostQuitMessage(0);
            return LRESULT(0);
        }
        WM_NOTIFY_BALLOON_MSG => {
            if let Some((title, body, is_warn)) = ctx.core.pending_balloon.lock().take() {
                ctx.tray.show_balloon(&title, &body, is_warn);
            }
            return LRESULT(0);
        }
        WM_COPYDATA => {
            let cds = &*(lparam.0 as *const COPYDATASTRUCT);
            if cds.dwData == COPYDATA_SHELL_ACTION_TAG && !cds.lpData.is_null() && cds.cbData > 0 {
                let bytes = std::slice::from_raw_parts(
                    cds.lpData as *const u8,
                    (cds.cbData as usize).min(4096),
                );
                if let Ok(text) = std::str::from_utf8(bytes) {
                    let (action, path) = text.split_once('|').unwrap_or((text, ""));
                    let action = action.trim().to_string();
                    let path = path.trim().to_string();
                    let core = ctx.core.clone();
                    thread::spawn(move || {
                        core.handle_shell_action(action, path);
                    });
                }
                return LRESULT(1);
            }
            return LRESULT(0);
        }
        WM_POWERBROADCAST => {
            if wparam.0 == PBT_APMRESUMEAUTOMATIC || wparam.0 == PBT_APMRESUMESUSPEND {
                let should_trigger = {
                    let mut last = ctx.core.last_resume_heal.lock();
                    let ok = last
                        .map(|t| t.elapsed() > Duration::from_secs(6))
                        .unwrap_or(true);
                    if ok {
                        *last = Some(Instant::now());
                    }
                    ok
                };
                if should_trigger {
                    let core = ctx.core.clone();
                    thread::spawn(move || {
                        // 等待笔记本唤醒后网卡与 Wi-Fi 恢复
                        thread::sleep(Duration::from_secs(3));
                        let cfg = core.config.read().clone();
                        core.rclone.heal_mounts(&cfg, true);
                    });
                }
            }
            return LRESULT(1);
        }
        WM_ENDSESSION => {
            if wparam.0 != 0 {
                ctx.core.sync_mgr.stop_all();
                let _ = ctx.core.rclone.stop();
            }
            return LRESULT(0);
        }
        WM_TRAY_CALLBACK => {
            let ev = (lparam.0 & 0xFFFF) as u32;
            match ev {
                WM_LBUTTONUP | WM_LBUTTONDBLCLK => {
                    ctx.core.open_ui(None, false);
                }
                WM_RBUTTONUP => {
                    let mut cfg = ctx.core.config.read().clone();
                    cfg.auto_start = theme::get_auto_start();
                    let active_ids: HashSet<String> =
                        ctx.core.rclone.active_profile_ids(&cfg).into_iter().collect();
                    let running = ctx.core.rclone.is_running();

                    // 动态更新悬停提示
                    let zh = i18n::is_zh(&cfg.language);
                    let (in_prog, queued) = ctx.core.rclone.has_dirty_uploads();
                    let dirty = in_prog + queued;
                    let tip = if running && dirty > 0 {
                        if zh {
                            format!(
                                "MoeClone · {} 个云盘 · {} 文件待上传",
                                active_ids.len(),
                                dirty
                            )
                        } else {
                            format!(
                                "MoeClone · {} mounted · {} pending upload(s)",
                                active_ids.len(),
                                dirty
                            )
                        }
                    } else if running {
                        if zh {
                            format!("MoeClone · 已挂载 {} 个云盘", active_ids.len())
                        } else {
                            format!("MoeClone · {} mount(s) active", active_ids.len())
                        }
                    } else if zh {
                        "MoeClone · 内核未运行".to_string()
                    } else {
                        "MoeClone · Engine stopped".to_string()
                    };
                    ctx.tray.update_tip(&tip);

                    if let Some(cmd) = ctx.tray.show_context_menu(&cfg, &active_ids, running) {
                        handle_tray_command(hwnd, ctx, cmd, &cfg, &active_ids);
                    }
                }
                _ => {}
            }
            return LRESULT(0);
        }
        _ => {}
    }

    DefWindowProcW(hwnd, msg, wparam, lparam)
}

unsafe fn handle_tray_command(
    hwnd: HWND,
    ctx: &mut WindowCtx,
    cmd: u32,
    cfg: &AppConfig,
    active_ids: &HashSet<String>,
) {
    match cmd {
        CMD_OPEN_UI => ctx.core.open_ui(Some("mounts"), false),
        CMD_OPEN_ENGINE => ctx.core.open_ui(Some("engine"), false),
        CMD_REFRESH_VFS_ALL => {
            let core = ctx.core.clone();
            thread::spawn(move || {
                let _ = core.rclone.refresh_vfs(None);
            });
        }
        CMD_UNMOUNT_ALL => {
            let core = ctx.core.clone();
            thread::spawn(move || {
                let _ = core.rclone.unmount_all();
            });
        }
        CMD_TOGGLE_AUTOSTART => {
            let next_val = !theme::get_auto_start();
            let _ = theme::set_auto_start(next_val);
            let mut guard = ctx.core.config.write();
            guard.auto_start = next_val;
            let _ = guard.save();
        }
        CMD_CHECK_UPDATE => ctx.core.open_ui(Some("about"), true),
        CMD_OPEN_ABOUT => ctx.core.open_ui(Some("about"), false),
        CMD_QUIT => {
            let (in_prog, queued) = ctx.core.rclone.has_dirty_uploads();
            if in_prog > 0 || queued > 0 {
                let zh = i18n::is_zh(&cfg.language);
                let msg_text = if zh {
                    format!(
                        "当前仍有 {} 个文件正在上传或等待写回云端。\n\n强制退出可能导致最近的本地修改未同步，确定要立即卸载盘符并退出 MoeClone 吗？",
                        in_prog + queued
                    )
                } else {
                    format!(
                        "{} file(s) are still uploading or queued to write back.\n\nQuitting now may lose recent local edits. Unmount and quit MoeClone anyway?",
                        in_prog + queued
                    )
                };
                let text_w: Vec<u16> = msg_text.encode_utf16().chain(std::iter::once(0)).collect();
                let title_w = if zh {
                    w!("MoeClone - 存在未同步的缓存文件")
                } else {
                    w!("MoeClone - Unsynced cached files")
                };
                let res = MessageBoxW(
                    hwnd,
                    PCWSTR(text_w.as_ptr()),
                    title_w,
                    MB_YESNO | MB_ICONWARNING,
                );
                if res != IDYES {
                    return;
                }
            }
            PostQuitMessage(0);
        }
        c if (CMD_MOUNT_BASE..=CMD_MOUNT_MAX).contains(&c) => {
            let idx = (c - CMD_MOUNT_BASE) as usize;
            if let Some(profile) = cfg.mounts.get(idx).cloned() {
                let is_mounted = active_ids.contains(&profile.id);
                let core = ctx.core.clone();
                let cfg_clone = cfg.clone();
                thread::spawn(move || {
                    if is_mounted {
                        let _ = core.rclone.unmount_profile(&profile);
                    } else {
                        let _ = core.rclone.mount_profile(&cfg_clone, &profile);
                    }
                });
            }
        }
        _ => {}
    }
}

fn dir_size_recursive(dir: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                total = total.saturating_add(meta.len());
            } else if meta.is_dir() {
                total = total.saturating_add(dir_size_recursive(&entry.path()));
            }
        }
    }
    total
}
