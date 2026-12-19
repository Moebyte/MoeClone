//! Minimal bilingual helper for native Win32 tray menus, Explorer shell menus,
//! balloon notifications, and confirmation dialogs.

use windows::Win32::Globalization::GetUserDefaultUILanguage;

/// Returns `true` for Simplified/Traditional Chinese (`zh`), `false` for English (`en`).
pub fn is_zh(pref: &str) -> bool {
    match pref.trim() {
        "zh_cn" | "zh" | "zh-CN" => true,
        "en_us" | "en" | "en-US" => false,
        _ => {
            let lang_id = unsafe { GetUserDefaultUILanguage() };
            let primary = lang_id & 0x03FF;
            primary == 0x04 // LANG_CHINESE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_is_zh_explicit() {
        assert!(is_zh("zh_cn"));
        assert!(!is_zh("en_us"));
    }
}
