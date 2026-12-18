use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::app_updater::AppUpdateInstallRequest;
use crate::config::{AppConfig, MountProfile, SyncJob};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub version: String,
    pub config_path: String,
    pub data_dir: String,
    pub is_portable: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "cmd", content = "payload", rename_all = "snake_case")]
pub enum IpcCommand {
    GetConfig,
    SaveConfig(AppConfig),
    GetRuntimeInfo,
    GetEngineOverview,
    GetMountStates,
    ListAvailableDrives,
    StartEngine,
    StopEngine,
    RestartEngine,
    MountProfile(String),
    UnmountProfile(String),
    UnmountAll,
    RefreshVfs {
        profile_id: Option<String>,
    },
    SetBwlimit(String),
    GetEngineLogs,
    ClearEngineLogs,
    UpsertMount(MountProfile),
    DeleteMount(String),
    ListRemotes,
    ListProviders,
    CreateRemote {
        name: String,
        remote_type: String,
        params: BTreeMap<String, String>,
    },
    UpdateRemote {
        name: String,
        params: BTreeMap<String, String>,
    },
    DeleteRemote(String),
    TestRemote {
        name: String,
        sub_path: String,
    },
    ImportRcloneConf(String),
    ExportRcloneConf,
    StartOAuth(String),
    GetOAuthStatus,
    ResetOAuthStatus,
    CheckEngineUpdate,
    StartEngineDownload,
    GetEngineTaskProgress,
    ApplyEngineUpdate {
        force: bool,
    },
    RollbackEngine,
    ClearVfsCache,
    InstallWinFsp,
    CheckWinFspUpdate,
    UpgradeWinFsp,
    UninstallWinFsp,
    GetStorageBreakdown,
    CleanupAndQuit {
        delete_configs: bool,
    },
    InstallAppUpdate(AppUpdateInstallRequest),
    GetSyncStates,
    UpsertSyncJob(SyncJob),
    DeleteSyncJob(String),
    RunSyncJob {
        id: String,
        dry_run: bool,
        #[serde(default)]
        force_resync: bool,
    },
    StopSyncJob(String),
    OpenInExplorer(String),
}

#[derive(Debug, Serialize, Deserialize)]
struct IpcRequest {
    token: String,
    command: IpcCommand,
}

#[derive(Debug, Serialize, Deserialize)]
struct IpcResponse {
    ok: bool,
    data: serde_json::Value,
    error: Option<String>,
}

pub fn generate_session_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    format!("{:032x}", nanos ^ (pid.wrapping_mul(0x9E37_79B9_7F4A_7C15)))
}

pub fn spawn_ipc_server<F>(token: String, handler: F) -> Result<u16, String>
where
    F: Fn(IpcCommand) -> Result<serde_json::Value, String> + Send + Sync + 'static,
{
    let listener =
        TcpListener::bind("127.0.0.1:0").map_err(|e| format!("IPC 端口绑定失败: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("获取 IPC 端口失败: {e}"))?
        .port();

    let handler = Arc::new(handler);
    std::thread::Builder::new()
        .name("moeclone-ipc".to_string())
        .spawn(move || {
            for stream in listener.incoming().flatten() {
                let tok = token.clone();
                let h = handler.clone();
                let _ = std::thread::spawn(move || handle_client(stream, &tok, &*h));
            }
        })
        .map_err(|e| format!("启动 IPC 线程失败: {e}"))?;

    Ok(port)
}

fn handle_client<F>(mut stream: TcpStream, expected_token: &str, handler: &F)
where
    F: Fn(IpcCommand) -> Result<serde_json::Value, String>,
{
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));

    let mut line = String::new();
    {
        let mut reader = BufReader::new(&stream);
        if reader.read_line(&mut line).is_err() || line.trim().is_empty() {
            return;
        }
    }

    let resp = match serde_json::from_str::<IpcRequest>(&line) {
        Ok(req) if req.token == expected_token => match handler(req.command) {
            Ok(data) => IpcResponse {
                ok: true,
                data,
                error: None,
            },
            Err(err) => IpcResponse {
                ok: false,
                data: serde_json::Value::Null,
                error: Some(err),
            },
        },
        Ok(_) => IpcResponse {
            ok: false,
            data: serde_json::Value::Null,
            error: Some("无效的 IPC 会话令牌".to_string()),
        },
        Err(e) => IpcResponse {
            ok: false,
            data: serde_json::Value::Null,
            error: Some(format!("无效的 IPC 请求: {e}")),
        },
    };

    if let Ok(mut encoded) = serde_json::to_string(&resp) {
        encoded.push('\n');
        let _ = stream.write_all(encoded.as_bytes());
        let _ = stream.flush();
    }
}

#[derive(Clone)]
pub struct IpcClient {
    port: u16,
    token: String,
}

impl IpcClient {
    pub fn new(port: u16, token: String) -> Self {
        Self { port, token }
    }

    pub fn call(&self, command: IpcCommand) -> Result<serde_json::Value, String> {
        self.call_with_timeout(command, Duration::from_secs(60))
    }

    pub fn call_with_timeout(
        &self,
        command: IpcCommand,
        read_timeout: Duration,
    ) -> Result<serde_json::Value, String> {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port))
            .map_err(|e| format!("无法连接 MoeClone 后台守护进程: {e}"))?;
        let _ = stream.set_read_timeout(Some(read_timeout));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));

        let req = IpcRequest {
            token: self.token.clone(),
            command,
        };
        let mut encoded = serde_json::to_string(&req).map_err(|e| e.to_string())?;
        encoded.push('\n');
        stream
            .write_all(encoded.as_bytes())
            .map_err(|e| format!("IPC 发送失败: {e}"))?;
        stream.flush().ok();

        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        reader
            .read_line(&mut line)
            .map_err(|e| format!("IPC 读取响应失败: {e}"))?;
        let resp: IpcResponse =
            serde_json::from_str(&line).map_err(|e| format!("IPC 响应解析失败: {e}"))?;
        if resp.ok {
            Ok(resp.data)
        } else {
            Err(resp
                .error
                .unwrap_or_else(|| "后台任务执行失败".to_string()))
        }
    }
}
