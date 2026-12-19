use std::collections::HashSet;

use windows::core::PCWSTR;
use windows::Win32::Foundation::{HWND, LPARAM, POINT, WPARAM};
use windows::Win32::UI::Shell::{
    Shell_NotifyIconW, NIIF_INFO, NIIF_WARNING, NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_TIP, NIM_ADD,
    NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreateIconFromResourceEx, CreatePopupMenu, DestroyIcon, DestroyMenu, GetCursorPos,
    PostMessageW, SetForegroundWindow, TrackPopupMenuEx, HICON, LR_DEFAULTCOLOR, MF_CHECKED,
    MF_DISABLED, MF_GRAYED, MF_SEPARATOR, MF_STRING, MF_UNCHECKED, TPM_BOTTOMALIGN, TPM_LEFTALIGN,
    TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_APP, WM_NULL,
};

use crate::config::AppConfig;
use crate::i18n;

pub const WM_TRAY_CALLBACK: u32 = WM_APP + 10;
const TRAY_UID: u32 = 0x4D43_4C4E; // "MCLN"

pub const CMD_OPEN_UI: u32 = 1001;
pub const CMD_OPEN_ENGINE: u32 = 1002;
pub const CMD_REFRESH_VFS_ALL: u32 = 1008;
pub const CMD_UNMOUNT_ALL: u32 = 1003;
pub const CMD_TOGGLE_AUTOSTART: u32 = 1004;
pub const CMD_CHECK_UPDATE: u32 = 1005;
pub const CMD_OPEN_ABOUT: u32 = 1006;
pub const CMD_QUIT: u32 = 1007;

// 动态挂载项命令区间：[2000, 2999] -> 对应 cfg.mounts[idx]
pub const CMD_MOUNT_BASE: u32 = 2000;
pub const CMD_MOUNT_MAX: u32 = 2999;

pub struct NativeTray {
    hwnd: HWND,
    hicon: HICON,
    added: bool,
}

impl NativeTray {
    pub fn new(hwnd: HWND) -> Self {
        let hicon = create_png_icon(include_bytes!("../icons/32x32.png"));
        let mut tray = Self {
            hwnd,
            hicon,
            added: false,
        };
        tray.add("MoeClone · 轻量原生云盘挂载");
        tray
    }

    pub fn add(&mut self, tip: &str) {
        unsafe {
            let mut nid = NOTIFYICONDATAW {
                cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
                hWnd: self.hwnd,
                uID: TRAY_UID,
                uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
                uCallbackMessage: WM_TRAY_CALLBACK,
                hIcon: self.hicon,
                ..Default::default()
            };
            for (i, ch) in tip.encode_utf16().take(127).enumerate() {
                nid.szTip[i] = ch;
            }
            self.added = Shell_NotifyIconW(NIM_ADD, &nid).as_bool();
        }
    }

    pub fn update_tip(&self, tip: &str) {
        if !self.added {
            return;
        }
        unsafe {
            let mut nid = NOTIFYICONDATAW {
                cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
                hWnd: self.hwnd,
                uID: TRAY_UID,
                uFlags: NIF_TIP,
                ..Default::default()
            };
            for (i, ch) in tip.encode_utf16().take(127).enumerate() {
                nid.szTip[i] = ch;
            }
            let _ = Shell_NotifyIconW(NIM_MODIFY, &nid);
        }
    }

    pub fn show_balloon(&self, title: &str, body: &str, is_warning: bool) {
        if !self.added {
            return;
        }
        unsafe {
            let mut nid = NOTIFYICONDATAW {
                cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
                hWnd: self.hwnd,
                uID: TRAY_UID,
                uFlags: NIF_INFO,
                dwInfoFlags: if is_warning { NIIF_WARNING } else { NIIF_INFO },
                ..Default::default()
            };
            for (i, ch) in title.encode_utf16().take(63).enumerate() {
                nid.szInfoTitle[i] = ch;
            }
            for (i, ch) in body.encode_utf16().take(255).enumerate() {
                nid.szInfo[i] = ch;
            }
            let _ = Shell_NotifyIconW(NIM_MODIFY, &nid);
        }
    }

    pub fn re_add(&mut self) {
        self.add("MoeClone · 轻量原生云盘挂载");
    }

    pub fn remove(&mut self) {
        if self.added {
            unsafe {
                let nid = NOTIFYICONDATAW {
                    cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
                    hWnd: self.hwnd,
                    uID: TRAY_UID,
                    ..Default::default()
                };
                let _ = Shell_NotifyIconW(NIM_DELETE, &nid);
            }
            self.added = false;
        }
    }

    pub fn show_context_menu(
        &self,
        cfg: &AppConfig,
        mounted_ids: &HashSet<String>,
        engine_running: bool,
    ) -> Option<u32> {
        let zh = i18n::is_zh(&cfg.language);
        unsafe {
            let hmenu = CreatePopupMenu().ok()?;

            append_str(
                hmenu,
                MF_STRING,
                CMD_OPEN_UI as usize,
                if zh {
                    "打开 MoeClone 面板"
                } else {
                    "Open MoeClone"
                },
            );
            append_str(
                hmenu,
                MF_STRING,
                CMD_OPEN_ENGINE as usize,
                match (zh, engine_running) {
                    (true, true) => "内核与环境（运行中）",
                    (true, false) => "内核与环境（未运行）",
                    (false, true) => "Engine & Env (Running)",
                    (false, false) => "Engine & Env (Stopped)",
                },
            );
            let _ = AppendMenuW(hmenu, MF_SEPARATOR, 0, PCWSTR::null());

            if cfg.mounts.is_empty() {
                append_str(
                    hmenu,
                    MF_STRING | MF_DISABLED | MF_GRAYED,
                    0,
                    if zh {
                        "暂无已配置的挂载盘"
                    } else {
                        "No mounts configured"
                    },
                );
            } else {
                for (idx, m) in cfg.mounts.iter().take(20).enumerate() {
                    let is_mounted = mounted_ids.contains(&m.id);
                    let flag = if is_mounted {
                        MF_STRING | MF_CHECKED
                    } else {
                        MF_STRING | MF_UNCHECKED
                    };
                    let label = format!("{}  ({})", m.name, m.mount_point);
                    append_str(hmenu, flag, (CMD_MOUNT_BASE as usize) + idx, &label);
                }
                if !mounted_ids.is_empty() {
                    let _ = AppendMenuW(hmenu, MF_SEPARATOR, 0, PCWSTR::null());
                    append_str(
                        hmenu,
                        MF_STRING,
                        CMD_REFRESH_VFS_ALL as usize,
                        if zh {
                            "刷新全部目录缓存"
                        } else {
                            "Refresh all VFS caches"
                        },
                    );
                    append_str(
                        hmenu,
                        MF_STRING,
                        CMD_UNMOUNT_ALL as usize,
                        if zh { "全部卸载" } else { "Unmount all" },
                    );
                }
            }

            let _ = AppendMenuW(hmenu, MF_SEPARATOR, 0, PCWSTR::null());

            let autostart_flag = if cfg.auto_start {
                MF_STRING | MF_CHECKED
            } else {
                MF_STRING | MF_UNCHECKED
            };
            append_str(
                hmenu,
                autostart_flag,
                CMD_TOGGLE_AUTOSTART as usize,
                if zh { "开机自启" } else { "Start with Windows" },
            );
            append_str(
                hmenu,
                MF_STRING,
                CMD_CHECK_UPDATE as usize,
                if zh { "检查更新" } else { "Check for updates" },
            );
            append_str(
                hmenu,
                MF_STRING,
                CMD_OPEN_ABOUT as usize,
                if zh { "关于 MoeClone" } else { "About MoeClone" },
            );
            let _ = AppendMenuW(hmenu, MF_SEPARATOR, 0, PCWSTR::null());
            append_str(
                hmenu,
                MF_STRING,
                CMD_QUIT as usize,
                if zh { "退出 MoeClone" } else { "Quit MoeClone" },
            );

            let mut pt = POINT::default();
            let _ = GetCursorPos(&mut pt);
            let _ = SetForegroundWindow(self.hwnd);

            let chosen = TrackPopupMenuEx(
                hmenu,
                (TPM_LEFTALIGN | TPM_BOTTOMALIGN | TPM_RIGHTBUTTON | TPM_RETURNCMD).0,
                pt.x,
                pt.y,
                self.hwnd,
                None,
            );
            let _ = PostMessageW(self.hwnd, WM_NULL, WPARAM(0), LPARAM(0));
            let _ = DestroyMenu(hmenu);

            if chosen.0 > 0 {
                Some(chosen.0 as u32)
            } else {
                None
            }
        }
    }
}

impl Drop for NativeTray {
    fn drop(&mut self) {
        self.remove();
        if !self.hicon.is_invalid() {
            unsafe {
                let _ = DestroyIcon(self.hicon);
            }
        }
    }
}

unsafe fn append_str(
    hmenu: windows::Win32::UI::WindowsAndMessaging::HMENU,
    flags: windows::Win32::UI::WindowsAndMessaging::MENU_ITEM_FLAGS,
    id: usize,
    text: &str,
) {
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let _ = AppendMenuW(hmenu, flags, id, PCWSTR(wide.as_ptr()));
}

fn create_png_icon(png_bytes: &[u8]) -> HICON {
    unsafe {
        CreateIconFromResourceEx(png_bytes, true, 0x0003_0000, 32, 32, LR_DEFAULTCOLOR)
            .unwrap_or_default()
    }
}
