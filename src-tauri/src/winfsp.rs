use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use windows::core::{w, PCWSTR};
use windows::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, GetLogicalDrives, VerQueryValueW,
    VS_FIXEDFILEINFO,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ, REG_SZ,
    REG_VALUE_TYPE,
};

use crate::config::AppConfig;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WinFspStatus {
    pub installed: bool,
    pub version: Option<String>,
    pub install_dir: Option<String>,
    pub dll_path: Option<String>,
    pub winget_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WinFspReleaseInfo {
    pub latest_version: String,
    pub release_url: String,
    pub msi_url: Option<String>,
    pub update_available: bool,
}

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn read_hklm_string(subkey: &str, value_name: &str) -> Option<String> {
    let subkey_w = to_wide(subkey);
    let value_w = to_wide(value_name);
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(subkey_w.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return None;
        }
        let mut data_len: u32 = 0;
        let mut value_type = REG_VALUE_TYPE::default();
        let query = RegQueryValueExW(
            hkey,
            PCWSTR(value_w.as_ptr()),
            None,
            Some(&mut value_type),
            None,
            Some(&mut data_len),
        );
        if query.is_err() || value_type != REG_SZ || data_len < 2 {
            let _ = RegCloseKey(hkey);
            return None;
        }
        let mut buf = vec![0u16; (data_len as usize + 1) / 2];
        let res = RegQueryValueExW(
            hkey,
            PCWSTR(value_w.as_ptr()),
            None,
            Some(&mut value_type),
            Some(buf.as_mut_ptr() as *mut u8),
            Some(&mut data_len),
        );
        let _ = RegCloseKey(hkey);
        if res.is_ok() {
            let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            Some(String::from_utf16_lossy(&buf[..len]))
        } else {
            None
        }
    }
}

/// 从 winfsp-x64.dll 的 PE 资源读取真实版本号（如 v2.1.25156）
fn read_pe_file_version(path: &Path) -> Option<String> {
    let wide = to_wide(&path.to_string_lossy());
    unsafe {
        let mut handle: u32 = 0;
        let size = GetFileVersionInfoSizeW(PCWSTR(wide.as_ptr()), Some(&mut handle));
        if size == 0 {
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        if GetFileVersionInfoW(
            PCWSTR(wide.as_ptr()),
            0,
            size,
            buf.as_mut_ptr() as *mut _,
        )
        .is_err()
        {
            return None;
        }
        let mut ptr: *mut std::ffi::c_void = std::ptr::null_mut();
        let mut len: u32 = 0;
        if !VerQueryValueW(buf.as_ptr() as *const _, w!("\\"), &mut ptr, &mut len).as_bool()
            || ptr.is_null()
            || (len as usize) < std::mem::size_of::<VS_FIXEDFILEINFO>()
        {
            return None;
        }
        let info = &*(ptr as *const VS_FIXEDFILEINFO);
        let major = (info.dwFileVersionMS >> 16) & 0xFFFF;
        let minor = info.dwFileVersionMS & 0xFFFF;
        let build = (info.dwFileVersionLS >> 16) & 0xFFFF;
        if build > 0 {
            Some(format!("v{major}.{minor}.{build}"))
        } else {
            Some(format!("v{major}.{minor}"))
        }
    }
}

fn parse_ver_tuple(v: &str) -> (u32, u32, u32) {
    let clean = v.trim().trim_start_matches(['v', 'V']);
    let mut parts = clean
        .split('.')
        .map(|s| {
            let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse::<u32>().unwrap_or(0)
        });
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

fn is_newer_version(latest: &str, current: &str) -> bool {
    let (lmaj, lmin, lbuild) = parse_ver_tuple(latest);
    let (cmaj, cmin, cbuild) = parse_ver_tuple(current);
    if lmaj != cmaj {
        return lmaj > cmaj;
    }
    if lmin != cmin {
        return lmin > cmin;
    }
    // 若 GitHub tag 只有 v2.1（lbuild == 0），而本地是 v2.1.25156，视为同代不误报
    if lbuild == 0 {
        return false;
    }
    lbuild > cbuild
}

pub fn check_winfsp() -> WinFspStatus {
    let reg_dir = read_hklm_string("SOFTWARE\\WOW6432Node\\WinFsp", "InstallDir")
        .or_else(|| read_hklm_string("SOFTWARE\\WinFsp", "InstallDir"));

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(ref dir) = reg_dir {
        let p = PathBuf::from(dir);
        candidates.push(p.join("bin").join("winfsp-x64.dll"));
        candidates.push(p.join("bin").join("winfsp-a64.dll"));
    }
    candidates.push(PathBuf::from(
        r"C:\Program Files (x86)\WinFsp\bin\winfsp-x64.dll",
    ));
    candidates.push(PathBuf::from(
        r"C:\Program Files\WinFsp\bin\winfsp-x64.dll",
    ));
    candidates.push(PathBuf::from(
        r"C:\Program Files (x86)\WinFsp\bin\winfsp-a64.dll",
    ));

    let found_dll = candidates.into_iter().find(|p| p.exists());
    let installed = found_dll.is_some();
    let version = found_dll.as_deref().and_then(read_pe_file_version);
    let install_dir = reg_dir.or_else(|| {
        found_dll
            .as_ref()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .map(|p| p.display().to_string())
    });

    static WINGET_AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    let winget_available = *WINGET_AVAILABLE.get_or_init(|| {
        Command::new("where")
            .arg("winget")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    });

    WinFspStatus {
        installed,
        version,
        install_dir,
        dll_path: found_dll.map(|p| p.display().to_string()),
        winget_available,
    }
}

pub fn check_winfsp_update(cfg: &AppConfig) -> Result<WinFspReleaseInfo, String> {
    let mut builder = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(20))
        .user_agent("MoeClone/0.1.0");
    if let Some(proxy_url) = cfg.resolved_proxy_url() {
        if let Ok(proxy) = ureq::Proxy::new(&proxy_url) {
            builder = builder.proxy(proxy);
        }
    }
    let agent = builder.build();

    let v: Value = agent
        .get("https://api.github.com/repos/winfsp/winfsp/releases/latest")
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("查询 WinFsp 最新版本失败: {e}"))?
        .into_json()
        .map_err(|e| format!("解析 WinFsp 发布信息失败: {e}"))?;

    let latest_version = v
        .get("tag_name")
        .and_then(|s| s.as_str())
        .unwrap_or_default()
        .to_string();
    if latest_version.is_empty() {
        return Err("未能从 GitHub 获取 WinFsp 版本号".to_string());
    }
    let release_url = v
        .get("html_url")
        .and_then(|s| s.as_str())
        .unwrap_or("https://github.com/winfsp/winfsp/releases")
        .to_string();
    let msi_url = v
        .get("assets")
        .and_then(|a| a.as_array())
        .and_then(|arr| {
            arr.iter().find_map(|item| {
                let name = item.get("name")?.as_str()?;
                if name.to_ascii_lowercase().ends_with(".msi") {
                    item.get("browser_download_url")?
                        .as_str()
                        .map(|s| s.to_string())
                } else {
                    None
                }
            })
        });

    let local = check_winfsp();
    let update_available = match local.version {
        Some(ref cur) => is_newer_version(&latest_version, cur),
        None => true,
    };

    Ok(WinFspReleaseInfo {
        latest_version,
        release_url,
        msi_url,
        update_available,
    })
}

/// 返回系统当前空闲盘符（D: ~ Z:）
pub fn list_available_drive_letters() -> Vec<String> {
    let mask = unsafe { GetLogicalDrives() };
    let mut result = Vec::new();
    for idx in 3..26u32 {
        if (mask & (1 << idx)) == 0 {
            let ch = (b'A' + idx as u8) as char;
            result.push(format!("{ch}:"));
        }
    }
    result
}

/// 唤起 winget 安装 WinFsp
pub fn launch_winget_install_winfsp() -> Result<String, String> {
    Command::new("cmd")
        .args([
            "/C",
            "start",
            "安装 WinFsp 驱动",
            "cmd",
            "/K",
            "winget install --id WinFsp.WinFsp -e --source winget --accept-package-agreements --accept-source-agreements && echo. && echo 安装完成，可关闭此窗口返回 MoeClone",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("启动 winget 安装失败: {e}"))?;
    Ok("已打开安装终端，请在弹出的 UAC 窗口中确认安装 WinFsp".to_string())
}

/// 唤起 winget 升级 WinFsp（调用前应先卸载盘符并停止 rclone）
pub fn launch_winget_upgrade_winfsp() -> Result<String, String> {
    Command::new("cmd")
        .args([
            "/C",
            "start",
            "升级 WinFsp 驱动",
            "cmd",
            "/K",
            "winget upgrade --id WinFsp.WinFsp -e --source winget --accept-package-agreements --accept-source-agreements && echo. && echo 升级完成，可关闭此窗口返回 MoeClone 重新启动内核",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("启动 winget 升级失败: {e}"))?;
    Ok("已安全停止内核并打开升级终端，请在 UAC 窗口中确认升级 WinFsp".to_string())
}

/// 唤起 winget 卸载 WinFsp（仅用户主动确认时调用）
pub fn launch_winget_uninstall_winfsp() -> Result<String, String> {
    Command::new("cmd")
        .args([
            "/C",
            "start",
            "卸载 WinFsp 驱动",
            "cmd",
            "/K",
            "winget uninstall --id WinFsp.WinFsp -e && echo. && echo WinFsp 卸载完成，可关闭此窗口",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("启动 winget 卸载失败: {e}"))?;
    Ok("已安全停止内核并打开 WinFsp 卸载终端".to_string())
}
