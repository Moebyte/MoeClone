//! In-app self-updater for MoeClone (matching FlowBar / MoeFlyout):
//! Downloads GitHub Release asset + SHA256SUMS.txt via ureq (honoring system/custom proxy & optional mirror),
//! verifies SHA-256 strictly, then stages either NSIS installer or hidden PowerShell portable swap script.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::config::AppConfig;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInstallRequest {
    pub asset_name: String,
    pub asset_url: String,
    pub checksums_url: String,
    #[serde(default)]
    pub mirror_prefix: String,
    pub is_portable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInstallResult {
    pub verified_sha256: String,
    pub mode: String, // "nsis" | "portable"
}

pub fn apply_mirror_url(raw_url: &str, mirror_prefix: &str) -> Result<String, String> {
    let url = raw_url.trim();
    if !url.starts_with("https://") {
        return Err("仅允许使用安全的 https:// 下载地址".to_string());
    }
    let mirror = mirror_prefix.trim();
    if mirror.is_empty() {
        return Ok(url.to_string());
    }
    if !mirror.starts_with("https://") {
        return Err("下载镜像前缀必须以 https:// 开头".to_string());
    }
    let prefix = if mirror.ends_with('/') {
        mirror.to_string()
    } else {
        format!("{mirror}/")
    };
    Ok(format!("{prefix}{url}"))
}

pub fn parse_sha256sums(content: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(name) = parts.next() else {
            continue;
        };
        if hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            let clean_name = name.trim_start_matches('*').to_string();
            map.insert(clean_name, hash.to_ascii_lowercase());
        }
    }
    map
}

fn build_agent(cfg: &AppConfig) -> ureq::Agent {
    let mut builder = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(12))
        .timeout_read(Duration::from_secs(90))
        .user_agent(concat!("MoeClone-Updater/", env!("CARGO_PKG_VERSION")));
    if let Some(proxy_url) = cfg.resolved_proxy_url() {
        if let Ok(proxy) = ureq::Proxy::new(&proxy_url) {
            builder = builder.proxy(proxy);
        }
    }
    builder.build()
}

fn ps_escape(s: &str) -> String {
    s.replace('\'', "''")
}

pub fn build_portable_swap_script(
    asset_path: &Path,
    extract_dir: &Path,
    install_dir: &Path,
    target_exe: &Path,
    stage_dir: &Path,
) -> String {
    format!(
        "\u{FEFF}$ErrorActionPreference = 'Stop'\n\
         $zip = '{zip}'\n\
         $ext = '{ext}'\n\
         $dst = '{dst}'\n\
         $exe = [System.IO.Path]::GetFullPath('{exe}')\n\
         $exeName = [System.IO.Path]::GetFileName($exe).Replace(\"'\", \"''\")\n\
         $stage = '{stage}'\n\
         $logPath = Join-Path $stage 'update_error.log'\n\
         function Get-MatchingProcs {{\n\
           try {{\n\
             return @(Get-CimInstance Win32_Process -Filter \"Name='$exeName'\" -ErrorAction SilentlyContinue | Where-Object {{ $_.ExecutablePath -and ([System.IO.Path]::GetFullPath($_.ExecutablePath).Equals($exe, [System.StringComparison]::OrdinalIgnoreCase)) }})\n\
           }} catch {{\n\
             return @()\n\
           }}\n\
         }}\n\
         try {{\n\
           Expand-Archive -LiteralPath $zip -DestinationPath $ext -Force\n\
           $newExe = Join-Path $ext 'moeclone.exe'\n\
           if (-not (Test-Path -LiteralPath $newExe)) {{ throw '更新包中未找到 moeclone.exe' }}\n\
           for ($w = 0; $w -lt 20; $w++) {{\n\
             if ((Get-MatchingProcs).Count -eq 0) {{ break }}\n\
             Start-Sleep -Milliseconds 300\n\
           }}\n\
           $stuck = Get-MatchingProcs\n\
           if ($stuck.Count -gt 0) {{\n\
             foreach ($p in $stuck) {{\n\
               Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue\n\
             }}\n\
             for ($w = 0; $w -lt 15; $w++) {{\n\
               if ((Get-MatchingProcs).Count -eq 0) {{ break }}\n\
               Start-Sleep -Milliseconds 250\n\
             }}\n\
           }}\n\
           $copied = $false\n\
           $lastErr = ''\n\
           for ($i = 0; $i -lt 40; $i++) {{\n\
             try {{\n\
               Copy-Item -LiteralPath $newExe -Destination $exe -Force\n\
               if ((Get-Item -LiteralPath $exe).Length -eq (Get-Item -LiteralPath $newExe).Length) {{\n\
                 $copied = $true\n\
                 break\n\
               }}\n\
             }} catch {{\n\
               $lastErr = $_.Exception.Message\n\
               Start-Sleep -Milliseconds 300\n\
             }}\n\
           }}\n\
           if (-not $copied) {{ throw \"无法替换 moeclone.exe（可能仍被占用）: $lastErr\" }}\n\
           foreach ($f in @('README.md', 'LICENSE')) {{\n\
             $srcF = Join-Path $ext $f\n\
             if (Test-Path -LiteralPath $srcF) {{ Copy-Item -LiteralPath $srcF -Destination (Join-Path $dst $f) -Force -ErrorAction SilentlyContinue }}\n\
           }}\n\
           Start-Process -FilePath $exe -WorkingDirectory $dst\n\
           Start-Sleep -Seconds 2\n\
           Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue\n\
         }} catch {{\n\
           $msg = \"MoeClone 自动更新失败: $($_.Exception.Message)\"\n\
           try {{ Set-Content -LiteralPath $logPath -Value $msg -Encoding UTF8 }} catch {{}}\n\
           try {{\n\
             Add-Type -AssemblyName PresentationFramework -ErrorAction SilentlyContinue\n\
             [System.Windows.MessageBox]::Show(\"$msg`n`n更新包已保留在: $stage\", 'MoeClone 更新失败', 'OK', 'Warning') | Out-Null\n\
           }} catch {{}}\n\
           exit 1\n\
         }}\n",
        zip = ps_escape(&asset_path.display().to_string()),
        ext = ps_escape(&extract_dir.display().to_string()),
        dst = ps_escape(&install_dir.display().to_string()),
        exe = ps_escape(&target_exe.display().to_string()),
        stage = ps_escape(&stage_dir.display().to_string()),
    )
}

fn download_bytes(agent: &ureq::Agent, url: &str, max_bytes: usize) -> Result<Vec<u8>, String> {
    let resp = agent
        .get(url)
        .call()
        .map_err(|e| format!("下载更新文件失败: {e}"))?;
    let mut buf = Vec::new();
    let mut reader = resp.into_reader().take((max_bytes + 1) as u64);
    reader
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取下载流失败: {e}"))?;
    if buf.len() > max_bytes {
        return Err("更新包体积超出安全上限，已中止".to_string());
    }
    Ok(buf)
}

pub fn download_verify_and_stage_update(
    cfg: &AppConfig,
    req: &AppUpdateInstallRequest,
) -> Result<AppUpdateInstallResult, String> {
    let asset_name = req.asset_name.trim();
    if asset_name.is_empty()
        || asset_name.contains('/')
        || asset_name.contains('\\')
        || asset_name.contains("..")
    {
        return Err("非法更新包文件名".to_string());
    }

    let sums_url = apply_mirror_url(&req.checksums_url, &req.mirror_prefix)?;
    let asset_url = apply_mirror_url(&req.asset_url, &req.mirror_prefix)?;
    let agent = build_agent(cfg);

    let sums_bytes = download_bytes(&agent, &sums_url, 64 * 1024)?;
    let sums_text =
        String::from_utf8(sums_bytes).map_err(|_| "SHA256SUMS.txt 编码格式无效".to_string())?;
    let sums = parse_sha256sums(&sums_text);
    let expected_hash = sums
        .get(asset_name)
        .ok_or_else(|| format!("SHA256SUMS.txt 中未找到 {asset_name} 的校验值，已中止更新"))?;

    let asset_bytes = download_bytes(&agent, &asset_url, 64 * 1024 * 1024)?;
    let mut hasher = Sha256::new();
    hasher.update(&asset_bytes);
    let actual_hash = format!("{:x}", hasher.finalize());

    if actual_hash != *expected_hash {
        return Err(format!(
            "安装包 SHA-256 校验失败（期望 {}…，实际 {}…），已拒绝执行",
            &expected_hash[..12],
            &actual_hash[..12]
        ));
    }

    let stage_dir = std::env::temp_dir().join("MoeClone-Update");
    let _ = fs::remove_dir_all(&stage_dir);
    fs::create_dir_all(&stage_dir).map_err(|e| format!("创建临时更新目录失败: {e}"))?;
    let asset_path = stage_dir.join(asset_name);
    fs::write(&asset_path, &asset_bytes).map_err(|e| format!("写入更新文件失败: {e}"))?;

    if !req.is_portable {
        if !asset_name.to_ascii_lowercase().ends_with(".exe") {
            return Err("安装模式更新包必须为 .exe 安装程序".to_string());
        }
        Command::new(&asset_path)
            .arg("/UPDATE")
            .spawn()
            .map_err(|e| format!("启动安装程序失败: {e}"))?;
        Ok(AppUpdateInstallResult {
            verified_sha256: actual_hash,
            mode: "nsis".to_string(),
        })
    } else {
        if !asset_name.to_ascii_lowercase().ends_with(".zip") {
            return Err("便携模式更新包必须为 .zip 压缩包".to_string());
        }
        let current_exe =
            std::env::current_exe().map_err(|e| format!("获取当前程序路径失败: {e}"))?;
        let install_dir = current_exe
            .parent()
            .ok_or_else(|| "无法定位便携版目录".to_string())?;
        let extract_dir = stage_dir.join("extract");
        let script_path = stage_dir.join("apply_portable_update.ps1");

        let ps_script = build_portable_swap_script(
            &asset_path,
            &extract_dir,
            install_dir,
            &current_exe,
            &stage_dir,
        );
        fs::write(&script_path, ps_script)
            .map_err(|e| format!("写入便携版替换脚本失败: {e}"))?;

        Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
            ])
            .arg(&script_path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("启动便携版更新脚本失败: {e}"))?;

        Ok(AppUpdateInstallResult {
            verified_sha256: actual_hash,
            mode: "portable".to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_sha256sums_and_mirror() {
        let txt = "a04d69c9557c111589afb5bd7d68d775068e9efbbc60a0a2d6bd2d88c93a97b1  MoeClone_0.2.0_x64-setup.exe\n\
                   ee1f22bac03c835dddec2726e20a1c2ee43e4df1c96f6258e89e44aee543f6aa *MoeClone_0.2.0_x64_portable.zip\n";
        let m = parse_sha256sums(txt);
        assert_eq!(
            m.get("MoeClone_0.2.0_x64_portable.zip").map(String::as_str),
            Some("ee1f22bac03c835dddec2726e20a1c2ee43e4df1c96f6258e89e44aee543f6aa")
        );
        assert_eq!(
            apply_mirror_url(
                "https://github.com/Moebyte/MoeClone/releases/download/v0.2.0/a.zip",
                "https://gh-proxy.com"
            )
            .unwrap(),
            "https://gh-proxy.com/https://github.com/Moebyte/MoeClone/releases/download/v0.2.0/a.zip"
        );
    }

    #[test]
    fn test_portable_swap_script_generation() {
        let script = build_portable_swap_script(
            Path::new("D:\\Temp\\pkg.zip"),
            Path::new("D:\\Temp\\extract"),
            Path::new("D:\\App's\\MoeClone"),
            Path::new("D:\\App's\\MoeClone\\moeclone.exe"),
            Path::new("D:\\Temp"),
        );
        assert!(script.contains("D:\\App''s\\MoeClone"));
        assert!(script.contains("Stop-Process -Id $p.ProcessId -Force"));
        assert!(script.contains("if (-not $copied)"));
    }
}
