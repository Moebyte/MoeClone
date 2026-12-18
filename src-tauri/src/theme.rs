use serde::Serialize;
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use windows::core::PCWSTR;
use windows::Win32::System::Registry::{
    RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE, REG_DWORD, REG_SZ, REG_VALUE_TYPE,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemTheme {
    pub is_dark: bool,
    pub accent_color: String,
}

const RUN_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const APP_VALUE_NAME: &str = "MoeClone";

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn read_hkcu_dword(subkey: &str, value_name: &str) -> Option<u32> {
    let subkey_w = to_wide(subkey);
    let value_w = to_wide(value_name);
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey_w.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return None;
        }
        let mut data: u32 = 0;
        let mut data_len = std::mem::size_of::<u32>() as u32;
        let mut value_type = REG_VALUE_TYPE::default();
        let res = RegQueryValueExW(
            hkey,
            PCWSTR(value_w.as_ptr()),
            None,
            Some(&mut value_type),
            Some(&mut data as *mut u32 as *mut u8),
            Some(&mut data_len),
        );
        let _ = RegCloseKey(hkey);
        if res.is_ok() && value_type == REG_DWORD {
            Some(data)
        } else {
            None
        }
    }
}

fn read_hkcu_string(subkey: &str, value_name: &str) -> Option<String> {
    let subkey_w = to_wide(subkey);
    let value_w = to_wide(value_name);
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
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
            let trimmed_len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            Some(String::from_utf16_lossy(&buf[..trimmed_len]))
        } else {
            None
        }
    }
}

pub fn get_system_theme() -> SystemTheme {
    let light_theme = read_hkcu_dword(
        "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        "AppsUseLightTheme",
    )
    .unwrap_or(1);
    let is_dark = light_theme == 0;

    let accent_color = read_hkcu_dword("Software\\Microsoft\\Windows\\DWM", "AccentColor")
        .map(|abgr| {
            let r = (abgr & 0xFF) as u8;
            let g = ((abgr >> 8) & 0xFF) as u8;
            let b = ((abgr >> 16) & 0xFF) as u8;
            format!("#{r:02x}{g:02x}{b:02x}")
        })
        .unwrap_or_else(|| "#2563eb".to_string());

    SystemTheme {
        is_dark,
        accent_color,
    }
}

pub fn get_auto_start() -> bool {
    let subkey_w = to_wide(RUN_SUBKEY);
    let value_w = to_wide(APP_VALUE_NAME);
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey_w.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return false;
        }
        let mut data_len: u32 = 0;
        let res = RegQueryValueExW(
            hkey,
            PCWSTR(value_w.as_ptr()),
            None,
            None,
            None,
            Some(&mut data_len),
        );
        let _ = RegCloseKey(hkey);
        res.is_ok() && data_len > 0
    }
}

pub fn set_auto_start(enabled: bool) -> Result<(), String> {
    let subkey_w = to_wide(RUN_SUBKEY);
    let value_w = to_wide(APP_VALUE_NAME);
    unsafe {
        let mut hkey = HKEY::default();
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey_w.as_ptr()),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        )
        .ok()
        .map_err(|e| format!("无法打开启动项注册表: {e}"))?;

        let result = if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| format!("无法获取当前程序路径: {e}"))?;
            let cmd = format!("\"{}\" --minimized", exe.display());
            let cmd_w = to_wide(&cmd);
            let bytes = std::slice::from_raw_parts(
                cmd_w.as_ptr() as *const u8,
                cmd_w.len() * std::mem::size_of::<u16>(),
            );
            RegSetValueExW(hkey, PCWSTR(value_w.as_ptr()), 0, REG_SZ, Some(bytes))
                .ok()
                .map_err(|e| format!("写入开机自启失败: {e}"))
        } else {
            let _ = RegDeleteValueW(hkey, PCWSTR(value_w.as_ptr()));
            Ok(())
        };

        let _ = RegCloseKey(hkey);
        result
    }
}

/// 读取 Windows 系统代理（若已启用），返回类似 `http://127.0.0.1:7890`
pub fn read_system_proxy() -> Option<String> {
    let enabled = read_hkcu_dword(
        "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
        "ProxyEnable",
    )?;
    if enabled == 0 {
        return None;
    }
    let raw = read_hkcu_string(
        "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
        "ProxyServer",
    )?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // 处理多协议格式: "http=127.0.0.1:7890;https=127.0.0.1:7890"
    let server = if trimmed.contains('=') {
        trimmed
            .split(';')
            .find_map(|part| {
                let p = part.trim();
                p.strip_prefix("https=")
                    .or_else(|| p.strip_prefix("http="))
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| trimmed.to_string())
    } else {
        trimmed.to_string()
    };

    if server.starts_with("http://")
        || server.starts_with("https://")
        || server.starts_with("socks")
    {
        Some(server)
    } else {
        Some(format!("http://{server}"))
    }
}
