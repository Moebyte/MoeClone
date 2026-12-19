//! On-demand Tauri v2 UI runner for `--ui` (Win11 Mica Fluent 2 dashboard).
//! Closing the window exits this child process completely, freeing 100% of WebView2 RAM!

use std::collections::BTreeMap;
use std::fs;
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::time::Duration;

use serde::Serialize;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use crate::app_updater::AppUpdateInstallRequest;
use crate::config::{AppConfig, MountProfile, SyncJob};
use crate::file_dialog;
use crate::ipc::{IpcClient, IpcCommand};
use crate::theme::{self, SystemTheme};
use crate::window;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchContext {
    pub initial_tab: Option<String>,
    pub auto_check_update: bool,
    pub open_transfers: bool,
}

struct UiState {
    ipc: Option<IpcClient>,
    context: LaunchContext,
}

fn resolve_is_dark(cfg: &AppConfig, sys: &SystemTheme) -> bool {
    cfg.theme == "dark" || (cfg.theme == "system" && sys.is_dark)
}

fn ipc_or_err<'a>(state: &'a tauri::State<'_, UiState>) -> Result<&'a IpcClient, String> {
    state
        .ipc
        .as_ref()
        .ok_or_else(|| "未连接到 MoeClone 后台守护进程".to_string())
}

#[tauri::command]
fn get_launch_context(state: tauri::State<'_, UiState>) -> LaunchContext {
    state.context.clone()
}

#[tauri::command]
fn get_system_theme() -> SystemTheme {
    theme::get_system_theme()
}

#[tauri::command]
fn get_config(state: tauri::State<'_, UiState>) -> Result<AppConfig, String> {
    if let Some(ref ipc) = state.ipc {
        let val = ipc.call(IpcCommand::GetConfig)?;
        serde_json::from_value(val).map_err(|e| e.to_string())
    } else {
        let mut cfg = AppConfig::load();
        cfg.auto_start = theme::get_auto_start();
        Ok(cfg)
    }
}

#[tauri::command]
fn save_config(
    app: tauri::AppHandle,
    state: tauri::State<'_, UiState>,
    mut new_config: AppConfig,
) -> Result<AppConfig, String> {
    new_config.sanitize();
    let saved: AppConfig = if let Some(ref ipc) = state.ipc {
        let val = ipc.call(IpcCommand::SaveConfig(new_config))?;
        serde_json::from_value(val).map_err(|e| e.to_string())?
    } else {
        let _ = theme::set_auto_start(new_config.auto_start);
        new_config.save()?;
        new_config
    };

    if let Some(win) = app.get_webview_window("main") {
        let sys = theme::get_system_theme();
        window::apply_win11_window_style(&win, resolve_is_dark(&saved, &sys));
    }

    Ok(saved)
}

#[tauri::command]
fn get_runtime_info(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::GetRuntimeInfo)
}

#[tauri::command]
fn get_engine_overview(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::GetEngineOverview)
}

#[tauri::command]
fn get_mount_states(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::GetMountStates)
}

#[tauri::command]
fn list_available_drives(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::ListAvailableDrives)
}

#[tauri::command]
fn start_engine(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::StartEngine)
}

#[tauri::command]
fn stop_engine(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::StopEngine)
}

#[tauri::command]
fn restart_engine(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::RestartEngine)
}

#[tauri::command]
fn mount_profile(
    state: tauri::State<'_, UiState>,
    id: String,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::MountProfile(id))
}

#[tauri::command]
fn unmount_profile(
    state: tauri::State<'_, UiState>,
    id: String,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::UnmountProfile(id))
}

#[tauri::command]
fn unmount_all(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::UnmountAll)
}

#[tauri::command]
fn refresh_vfs(
    state: tauri::State<'_, UiState>,
    profile_id: Option<String>,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::RefreshVfs { profile_id })
}

#[tauri::command]
fn set_bwlimit(
    state: tauri::State<'_, UiState>,
    rate: String,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::SetBwlimit(rate))
}

#[tauri::command]
fn get_engine_logs(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::GetEngineLogs)
}

#[tauri::command]
fn clear_engine_logs(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::ClearEngineLogs)
}

#[tauri::command]
fn upsert_mount(
    state: tauri::State<'_, UiState>,
    profile: MountProfile,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::UpsertMount(profile))
}

#[tauri::command]
fn delete_mount(
    state: tauri::State<'_, UiState>,
    id: String,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::DeleteMount(id))
}

#[tauri::command]
fn list_remotes(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::ListRemotes)
}

#[tauri::command]
fn list_providers(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::ListProviders)
}

#[tauri::command]
fn create_remote(
    state: tauri::State<'_, UiState>,
    name: String,
    remote_type: String,
    params: BTreeMap<String, String>,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::CreateRemote {
        name,
        remote_type,
        params,
    })
}

#[tauri::command]
fn update_remote(
    state: tauri::State<'_, UiState>,
    name: String,
    params: BTreeMap<String, String>,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::UpdateRemote { name, params })
}

#[tauri::command]
fn delete_remote(
    state: tauri::State<'_, UiState>,
    name: String,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::DeleteRemote(name))
}

#[tauri::command]
fn test_remote(
    state: tauri::State<'_, UiState>,
    name: String,
    sub_path: String,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::TestRemote { name, sub_path })
}

#[tauri::command]
fn import_rclone_conf(
    state: tauri::State<'_, UiState>,
    content: String,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::ImportRcloneConf(content))
}

#[tauri::command]
fn export_rclone_conf(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::ExportRcloneConf)
}

#[tauri::command]
fn pick_folder(title: String) -> Option<String> {
    file_dialog::pick_folder(&title)
}

#[tauri::command]
fn pick_file(title: String, filter_name: String, filter_spec: String) -> Option<String> {
    file_dialog::pick_file(&title, &filter_name, &filter_spec)
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("读取文件失败: {e}"))
}

#[tauri::command]
fn save_rclone_conf_as(state: tauri::State<'_, UiState>) -> Result<Option<String>, String> {
    let val = ipc_or_err(&state)?.call(IpcCommand::ExportRcloneConf)?;
    let content = val
        .get("content")
        .and_then(|s| s.as_str())
        .unwrap_or_default();
    if content.trim().is_empty() {
        return Err("当前 rclone.conf 为空，暂无可导出的存储源".to_string());
    }
    let Some(target) = file_dialog::pick_save_file(
        "导出 rclone.conf 配置文件",
        "rclone.conf",
        "rclone 配置文件 (*.conf)",
        "*.conf",
    ) else {
        return Ok(None);
    };
    fs::write(&target, content).map_err(|e| format!("保存导出文件失败: {e}"))?;
    Ok(Some(target))
}

#[tauri::command]
fn start_oauth(
    state: tauri::State<'_, UiState>,
    remote_type: String,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::StartOAuth(remote_type))
}

#[tauri::command]
fn get_oauth_status(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::GetOAuthStatus)
}

#[tauri::command]
fn reset_oauth_status(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::ResetOAuthStatus)
}

#[tauri::command]
fn check_engine_update(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::CheckEngineUpdate)
}

#[tauri::command]
fn start_engine_download(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::StartEngineDownload)
}

#[tauri::command]
fn get_engine_task_progress(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::GetEngineTaskProgress)
}

#[tauri::command]
fn apply_engine_update(
    state: tauri::State<'_, UiState>,
    force: bool,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::ApplyEngineUpdate { force })
}

#[tauri::command]
fn rollback_engine(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::RollbackEngine)
}

#[tauri::command]
fn clear_vfs_cache(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::ClearVfsCache)
}

#[tauri::command]
fn install_winfsp(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::InstallWinFsp)
}

#[tauri::command]
fn check_winfsp_update(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::CheckWinFspUpdate)
}

#[tauri::command]
fn upgrade_winfsp(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::UpgradeWinFsp)
}

#[tauri::command]
fn uninstall_winfsp(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::UninstallWinFsp)
}

#[tauri::command]
fn get_storage_breakdown(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::GetStorageBreakdown)
}

#[tauri::command]
async fn cleanup_and_quit(
    app: tauri::AppHandle,
    state: tauri::State<'_, UiState>,
    delete_configs: bool,
) -> Result<serde_json::Value, String> {
    let client = ipc_or_err(&state)?.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        client.call_with_timeout(
            IpcCommand::CleanupAndQuit { delete_configs },
            Duration::from_secs(90),
        )
    })
    .await
    .map_err(|e| format!("清理任务异常中止: {e}"))??;
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(250));
        handle.exit(0);
    });
    Ok(res)
}

#[tauri::command]
async fn install_release_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, UiState>,
    request: AppUpdateInstallRequest,
) -> Result<serde_json::Value, String> {
    let client = ipc_or_err(&state)?.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        client.call_with_timeout(
            IpcCommand::InstallAppUpdate(request),
            Duration::from_secs(180),
        )
    })
    .await
    .map_err(|e| format!("更新任务异常中止: {e}"))??;
    // 主动优雅退出 UI 进程，释放 moeclone.exe 句柄，配合守护进程完成无缝替换
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        handle.exit(0);
    });
    Ok(res)
}

#[tauri::command]
fn get_sync_states(state: tauri::State<'_, UiState>) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::GetSyncStates)
}

#[tauri::command]
fn upsert_sync_job(
    state: tauri::State<'_, UiState>,
    job: SyncJob,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::UpsertSyncJob(job))
}

#[tauri::command]
fn delete_sync_job(
    state: tauri::State<'_, UiState>,
    id: String,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::DeleteSyncJob(id))
}

#[tauri::command]
fn run_sync_job(
    state: tauri::State<'_, UiState>,
    id: String,
    dry_run: bool,
    force_resync: Option<bool>,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::RunSyncJob {
        id,
        dry_run,
        force_resync: force_resync.unwrap_or(false),
    })
}

#[tauri::command]
fn stop_sync_job(
    state: tauri::State<'_, UiState>,
    id: String,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::StopSyncJob(id))
}

#[tauri::command]
fn open_in_explorer(
    state: tauri::State<'_, UiState>,
    path: String,
) -> Result<serde_json::Value, String> {
    ipc_or_err(&state)?.call(IpcCommand::OpenInExplorer(path))
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("仅支持打开 http/https 链接".to_string());
    }
    Command::new("cmd")
        .args(["/C", "start", "", &url])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("打开链接失败: {e}"))?;
    Ok(())
}

pub fn run_ui(
    ipc_port: u16,
    ipc_token: String,
    initial_tab: Option<String>,
    auto_check_update: bool,
    open_transfers: bool,
) {
    let ipc = if ipc_port > 0 && !ipc_token.is_empty() {
        Some(IpcClient::new(ipc_port, ipc_token))
    } else {
        None
    };

    let ui_state = UiState {
        ipc,
        context: LaunchContext {
            initial_tab,
            auto_check_update,
            open_transfers,
        },
    };

    let cfg = AppConfig::load();
    let sys = theme::get_system_theme();
    let is_dark = resolve_is_dark(&cfg, &sys);

    tauri::Builder::default()
        .manage(ui_state)
        .invoke_handler(tauri::generate_handler![
            get_launch_context,
            get_system_theme,
            get_config,
            save_config,
            get_runtime_info,
            get_engine_overview,
            get_mount_states,
            list_available_drives,
            start_engine,
            stop_engine,
            restart_engine,
            mount_profile,
            unmount_profile,
            unmount_all,
            refresh_vfs,
            set_bwlimit,
            get_engine_logs,
            clear_engine_logs,
            upsert_mount,
            delete_mount,
            list_remotes,
            list_providers,
            create_remote,
            update_remote,
            delete_remote,
            test_remote,
            import_rclone_conf,
            export_rclone_conf,
            pick_folder,
            pick_file,
            read_text_file,
            save_rclone_conf_as,
            start_oauth,
            get_oauth_status,
            reset_oauth_status,
            check_engine_update,
            start_engine_download,
            get_engine_task_progress,
            apply_engine_update,
            rollback_engine,
            clear_vfs_cache,
            install_winfsp,
            check_winfsp_update,
            upgrade_winfsp,
            uninstall_winfsp,
            get_storage_breakdown,
            cleanup_and_quit,
            install_release_update,
            get_sync_states,
            upsert_sync_job,
            delete_sync_job,
            run_sync_job,
            stop_sync_job,
            open_in_explorer,
            open_external_url,
        ])
        .setup(move |app| {
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("MoeClone")
                .inner_size(1020.0, 700.0)
                .min_inner_size(820.0, 580.0)
                .center()
                .transparent(true)
                .visible(false)
                .build()?;

            window::apply_win11_window_style(&win, is_dark);
            let _ = win.show();
            let _ = win.set_focus();

            let handle = app.handle().clone();
            win.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { .. } = event {
                    handle.exit(0);
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running MoeClone UI");
}
