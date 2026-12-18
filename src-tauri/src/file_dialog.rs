//! Native Win32 COM File & Folder Picker (IFileOpenDialog / IFileSaveDialog)
//! Zero external crates; runs on a dedicated STA thread so it never blocks Tauri UI.

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::thread;

use windows::core::PCWSTR;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
use windows::Win32::UI::Shell::{
    FileOpenDialog, FileSaveDialog, IFileOpenDialog, IFileSaveDialog, FOS_FORCEFILESYSTEM,
    FOS_OVERWRITEPROMPT, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
};

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

pub fn pick_folder(title: &str) -> Option<String> {
    let title_owned = title.to_string();
    thread::spawn(move || unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let result = (|| -> Option<String> {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_ALL).ok()?;
            let opts = dialog.GetOptions().ok()?;
            dialog
                .SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)
                .ok()?;
            let title_w = to_wide(&title_owned);
            let _ = dialog.SetTitle(PCWSTR(title_w.as_ptr()));
            if dialog.Show(HWND::default()).is_err() {
                return None;
            }
            let item = dialog.GetResult().ok()?;
            let pwstr = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            let path = pwstr.to_string().ok();
            CoTaskMemFree(Some(pwstr.0 as *const _));
            path
        })();
        CoUninitialize();
        result
    })
    .join()
    .ok()
    .flatten()
}

pub fn pick_file(title: &str, filter_name: &str, filter_spec: &str) -> Option<String> {
    let title_owned = title.to_string();
    let fn_owned = filter_name.to_string();
    let fs_owned = filter_spec.to_string();
    thread::spawn(move || unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let result = (|| -> Option<String> {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_ALL).ok()?;
            let opts = dialog.GetOptions().ok()?;
            dialog
                .SetOptions(opts | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST)
                .ok()?;
            let title_w = to_wide(&title_owned);
            let _ = dialog.SetTitle(PCWSTR(title_w.as_ptr()));
            let name_w = to_wide(&fn_owned);
            let spec_w = to_wide(&fs_owned);
            let all_name_w = to_wide("所有文件 (*.*)");
            let all_spec_w = to_wide("*.*");
            let filters = [
                COMDLG_FILTERSPEC {
                    pszName: PCWSTR(name_w.as_ptr()),
                    pszSpec: PCWSTR(spec_w.as_ptr()),
                },
                COMDLG_FILTERSPEC {
                    pszName: PCWSTR(all_name_w.as_ptr()),
                    pszSpec: PCWSTR(all_spec_w.as_ptr()),
                },
            ];
            let _ = dialog.SetFileTypes(&filters);
            if dialog.Show(HWND::default()).is_err() {
                return None;
            }
            let item = dialog.GetResult().ok()?;
            let pwstr = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            let path = pwstr.to_string().ok();
            CoTaskMemFree(Some(pwstr.0 as *const _));
            path
        })();
        CoUninitialize();
        result
    })
    .join()
    .ok()
    .flatten()
}

pub fn pick_save_file(
    title: &str,
    default_name: &str,
    filter_name: &str,
    filter_spec: &str,
) -> Option<String> {
    let title_owned = title.to_string();
    let def_owned = default_name.to_string();
    let fn_owned = filter_name.to_string();
    let fs_owned = filter_spec.to_string();
    thread::spawn(move || unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let result = (|| -> Option<String> {
            let dialog: IFileSaveDialog =
                CoCreateInstance(&FileSaveDialog, None, CLSCTX_ALL).ok()?;
            let opts = dialog.GetOptions().ok()?;
            dialog
                .SetOptions(opts | FOS_FORCEFILESYSTEM | FOS_OVERWRITEPROMPT)
                .ok()?;
            let title_w = to_wide(&title_owned);
            let _ = dialog.SetTitle(PCWSTR(title_w.as_ptr()));
            let def_w = to_wide(&def_owned);
            let _ = dialog.SetFileName(PCWSTR(def_w.as_ptr()));
            let name_w = to_wide(&fn_owned);
            let spec_w = to_wide(&fs_owned);
            let filters = [COMDLG_FILTERSPEC {
                pszName: PCWSTR(name_w.as_ptr()),
                pszSpec: PCWSTR(spec_w.as_ptr()),
            }];
            let _ = dialog.SetFileTypes(&filters);
            if dialog.Show(HWND::default()).is_err() {
                return None;
            }
            let item = dialog.GetResult().ok()?;
            let pwstr = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            let path = pwstr.to_string().ok();
            CoTaskMemFree(Some(pwstr.0 as *const _));
            path
        })();
        CoUninitialize();
        result
    })
    .join()
    .ok()
    .flatten()
}
