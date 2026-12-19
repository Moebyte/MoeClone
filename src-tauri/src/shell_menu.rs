//! Zero-DLL, per-user (HKCU, no admin required) Windows Explorer context menu.
//! Registers a lightweight cascading `MoeClone` submenu on Drive, Directory,
//! and Directory Background so users can refresh VFS cache, open the transfer
//! queue, or jump to scheduled sync directly from Explorer.

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;

use windows::core::PCWSTR;
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegOpenKeyExW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ,
};

use crate::i18n;

const MENU_TARGETS: [(&str, &str); 3] = [
    ("Software\\Classes\\Drive\\shell\\MoeClone", "%1"),
    ("Software\\Classes\\Directory\\shell\\MoeClone", "%1"),
    (
        "Software\\Classes\\Directory\\Background\\shell\\MoeClone",
        "%V",
    ),
];

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

unsafe fn set_reg_sz(subkey: &str, value_name: Option<&str>, data: &str) -> Result<(), String> {
    let subkey_w = to_wide(subkey);
    let mut hkey = HKEY::default();
    RegCreateKeyExW(
        HKEY_CURRENT_USER,
        PCWSTR(subkey_w.as_ptr()),
        0,
        PCWSTR::null(),
        REG_OPTION_NON_VOLATILE,
        KEY_WRITE,
        None,
        &mut hkey,
        None,
    )
    .ok()
    .map_err(|e| format!("无法创建右键菜单注册表键 ({subkey}): {e}"))?;

    let val_w = value_name.map(to_wide);
    let name_ptr = match val_w.as_ref() {
        Some(v) => PCWSTR(v.as_ptr()),
        None => PCWSTR::null(),
    };
    let data_w = to_wide(data);
    let bytes = std::slice::from_raw_parts(
        data_w.as_ptr() as *const u8,
        data_w.len() * std::mem::size_of::<u16>(),
    );
    let res = RegSetValueExW(hkey, name_ptr, 0, REG_SZ, Some(bytes))
        .ok()
        .map_err(|e| format!("写入右键菜单值失败 ({subkey}): {e}"));
    let _ = RegCloseKey(hkey);
    res
}

pub fn is_registered() -> bool {
    let key_w = to_wide(MENU_TARGETS[0].0);
    unsafe {
        let mut hkey = HKEY::default();
        let ok = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(key_w.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_ok();
        if ok {
            let _ = RegCloseKey(hkey);
        }
        ok
    }
}

pub fn set_enabled(enabled: bool, language_pref: &str) -> Result<(), String> {
    if !enabled {
        remove_all();
        return Ok(());
    }

    let exe = std::env::current_exe().map_err(|e| format!("无法获取当前程序路径: {e}"))?;
    let exe_str = exe.display().to_string();
    let zh = i18n::is_zh(language_pref);

    let (lbl_refresh, lbl_transfers, lbl_sync) = if zh {
        (
            "刷新目录缓存 (VFS)",
            "查看传输队列",
            "打开定时同步",
        )
    } else {
        (
            "Refresh VFS cache",
            "Open transfer queue",
            "Open scheduled sync",
        )
    };

    // Recreate cleanly so labels stay in sync after language switches
    remove_all();

    unsafe {
        for (base_key, path_token) in MENU_TARGETS {
            set_reg_sz(base_key, Some("MUIVerb"), "MoeClone")?;
            set_reg_sz(base_key, Some("Icon"), &exe_str)?;
            set_reg_sz(base_key, Some("SubCommands"), "")?;

            let items = [
                ("01_refresh", lbl_refresh, "refresh"),
                ("02_transfers", lbl_transfers, "transfers"),
                ("03_sync", lbl_sync, "sync"),
            ];
            for (sub, label, action) in items {
                let item_key = format!("{base_key}\\shell\\{sub}");
                let cmd_key = format!("{item_key}\\command");
                let cmd = format!(
                    "\"{exe_str}\" --shell-action {action} --path \"{path_token}\""
                );
                set_reg_sz(&item_key, Some("MUIVerb"), label)?;
                set_reg_sz(&item_key, Some("Icon"), &exe_str)?;
                set_reg_sz(&cmd_key, None, &cmd)?;
            }
        }
    }
    Ok(())
}

pub fn remove_all() {
    unsafe {
        for (base_key, _) in MENU_TARGETS {
            let key_w = to_wide(base_key);
            let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(key_w.as_ptr()));
        }
    }
}

/// Checks whether a Windows Explorer path belongs to a mount point (e.g. `Z:` or `C:\Mounts\Cloud`).
pub fn path_matches_mount(path: &str, mount_point: &str) -> bool {
    let p = path.trim().trim_end_matches('\\').to_ascii_lowercase();
    let mp = mount_point.trim().trim_end_matches('\\').to_ascii_lowercase();
    if p.is_empty() || mp.is_empty() {
        return false;
    }
    if mp.len() == 2 && mp.ends_with(':') {
        return p == mp || p.starts_with(&format!("{mp}\\"));
    }
    let mp_path = Path::new(&mp);
    let p_path = Path::new(&p);
    p_path == mp_path || p_path.starts_with(mp_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_path_matches_mount() {
        assert!(path_matches_mount("Z:\\", "Z:"));
        assert!(path_matches_mount("z:\\Docs\\Report.docx", "Z:"));
        assert!(!path_matches_mount("D:\\Docs", "Z:"));
        assert!(path_matches_mount("D:\\Cloud\\Photos\\a.jpg", "D:\\Cloud"));
        assert!(!path_matches_mount("D:\\Cloud2\\a.jpg", "D:\\Cloud"));
    }
}
