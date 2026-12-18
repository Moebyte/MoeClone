use std::collections::BTreeMap;
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::config::MountProfile;

#[derive(Clone)]
pub struct RcloneRcClient {
    base_url: String,
    auth_header: String,
    agent: ureq::Agent,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CoreVersionInfo {
    pub version: String,
    pub os: String,
    pub arch: String,
    pub go_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ActiveMount {
    pub fs: String,
    pub mount_point: String,
    pub mounted_on: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TransferItem {
    pub name: String,
    pub size: i64,
    pub bytes: i64,
    pub percentage: i64,
    pub speed: f64,
    pub eta: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CoreTransferStats {
    pub bytes: u64,
    pub speed: f64,
    pub transfers: u64,
    pub errors: u64,
    pub elapsed_time: f64,
    pub transferring_count: usize,
    pub transferring: Vec<TransferItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RemoteQuota {
    pub total: Option<u64>,
    pub used: Option<u64>,
    pub free: Option<u64>,
    pub trashed: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VfsCacheSummary {
    pub bytes_used: u64,
    pub files: u64,
    pub uploads_in_progress: u64,
    pub uploads_queued: u64,
    pub errored_uploads: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteEntry {
    pub name: String,
    pub remote_type: String,
    pub params: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderOptionSummary {
    pub name: String,
    pub help: String,
    pub default_str: String,
    pub required: bool,
    pub is_password: bool,
    pub advanced: bool,
    pub examples: Vec<ProviderOptionExample>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderOptionExample {
    pub value: String,
    pub help: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSummary {
    pub name: String,
    pub description: String,
    pub options: Vec<ProviderOptionSummary>,
}

impl RcloneRcClient {
    pub fn new(port: u16, user: &str, pass: &str) -> Self {
        let creds = base64::engine::general_purpose::STANDARD.encode(format!("{user}:{pass}"));
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(3))
            .timeout_read(Duration::from_secs(30))
            .timeout_write(Duration::from_secs(10))
            .build();
        Self {
            base_url: format!("http://127.0.0.1:{port}"),
            auth_header: format!("Basic {creds}"),
            agent,
        }
    }

    fn post(&self, endpoint: &str, body: Value) -> Result<Value, String> {
        let url = format!("{}/{}", self.base_url, endpoint.trim_start_matches('/'));
        let resp = self
            .agent
            .post(&url)
            .set("Authorization", &self.auth_header)
            .set("Content-Type", "application/json")
            .send_json(body);

        match resp {
            Ok(r) => r
                .into_json::<Value>()
                .map_err(|e| format!("解析 rclone 响应失败 ({endpoint}): {e}")),
            Err(ureq::Error::Status(code, r)) => {
                let text = r.into_string().unwrap_or_default();
                if let Ok(v) = serde_json::from_str::<Value>(&text) {
                    if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                        return Err(format!("{msg} (HTTP {code})"));
                    }
                }
                Err(format!("rclone 请求失败 ({endpoint}, HTTP {code}): {text}"))
            }
            Err(ureq::Error::Transport(e)) => {
                Err(format!("无法连接 rclone 内核 ({endpoint}): {e}"))
            }
        }
    }

    pub fn version(&self) -> Result<CoreVersionInfo, String> {
        let v = self.post("core/version", json!({}))?;
        Ok(CoreVersionInfo {
            version: v
                .get("version")
                .and_then(|s| s.as_str())
                .unwrap_or_default()
                .to_string(),
            os: v
                .get("os")
                .and_then(|s| s.as_str())
                .unwrap_or_default()
                .to_string(),
            arch: v
                .get("arch")
                .and_then(|s| s.as_str())
                .unwrap_or_default()
                .to_string(),
            go_version: v
                .get("goVersion")
                .and_then(|s| s.as_str())
                .unwrap_or_default()
                .to_string(),
        })
    }

    pub fn core_stats(&self) -> Result<CoreTransferStats, String> {
        let v = self.post("core/stats", json!({}))?;
        let transferring: Vec<TransferItem> = v
            .get("transferring")
            .and_then(|a| a.as_array())
            .map(|arr| {
                arr.iter()
                    .take(20)
                    .map(|item| TransferItem {
                        name: item
                            .get("name")
                            .and_then(|s| s.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        size: item.get("size").and_then(|x| x.as_i64()).unwrap_or(0),
                        bytes: item.get("bytes").and_then(|x| x.as_i64()).unwrap_or(0),
                        percentage: item
                            .get("percentage")
                            .and_then(|x| x.as_i64())
                            .unwrap_or(0),
                        speed: item
                            .get("speedAvg")
                            .or_else(|| item.get("speed"))
                            .and_then(|x| x.as_f64())
                            .unwrap_or(0.0),
                        eta: item.get("eta").and_then(|x| x.as_f64()),
                    })
                    .collect()
            })
            .unwrap_or_default();
        let transferring_count = transferring.len();
        Ok(CoreTransferStats {
            bytes: v.get("bytes").and_then(|x| x.as_u64()).unwrap_or(0),
            speed: v.get("speed").and_then(|x| x.as_f64()).unwrap_or(0.0),
            transfers: v.get("transfers").and_then(|x| x.as_u64()).unwrap_or(0),
            errors: v.get("errors").and_then(|x| x.as_u64()).unwrap_or(0),
            elapsed_time: v.get("elapsedTime").and_then(|x| x.as_f64()).unwrap_or(0.0),
            transferring_count,
            transferring,
        })
    }

    pub fn set_bwlimit(&self, rate: &str) -> Result<String, String> {
        let clean = if rate.trim().is_empty() || rate.eq_ignore_ascii_case("off") {
            "off"
        } else {
            rate.trim()
        };
        let v = self.post("core/bwlimit", json!({ "rate": clean }))?;
        Ok(v.get("rate")
            .and_then(|s| s.as_str())
            .unwrap_or(clean)
            .to_string())
    }

    pub fn get_bwlimit(&self) -> Result<String, String> {
        let v = self.post("core/bwlimit", json!({}))?;
        Ok(v.get("rate")
            .and_then(|s| s.as_str())
            .unwrap_or("off")
            .to_string())
    }

    pub fn vfs_forget(&self, fs: Option<&str>) -> Result<(), String> {
        let body = match fs {
            Some(f) if !f.is_empty() => json!({ "fs": f }),
            _ => json!({}),
        };
        let _ = self.post("vfs/forget", body)?;
        Ok(())
    }

    pub fn remote_about(&self, fs: &str) -> Result<RemoteQuota, String> {
        let v = self.post("operations/about", json!({ "fs": fs }))?;
        Ok(RemoteQuota {
            total: v.get("total").and_then(|x| x.as_u64()),
            used: v.get("used").and_then(|x| x.as_u64()),
            free: v.get("free").and_then(|x| x.as_u64()),
            trashed: v.get("trashed").and_then(|x| x.as_u64()),
        })
    }

    pub fn vfs_stats(&self, fs: Option<&str>) -> Result<VfsCacheSummary, String> {
        let body = match fs {
            Some(f) => json!({ "fs": f }),
            None => json!({}),
        };
        let v = self.post("vfs/stats", body)?;
        let dc = v.get("diskCache");
        Ok(VfsCacheSummary {
            bytes_used: dc
                .and_then(|d| d.get("bytesUsed"))
                .and_then(|x| x.as_u64())
                .unwrap_or(0),
            files: dc
                .and_then(|d| d.get("files"))
                .and_then(|x| x.as_u64())
                .unwrap_or(0),
            uploads_in_progress: dc
                .and_then(|d| d.get("uploadsInProgress"))
                .and_then(|x| x.as_u64())
                .unwrap_or(0),
            uploads_queued: dc
                .and_then(|d| d.get("uploadsQueued"))
                .and_then(|x| x.as_u64())
                .unwrap_or(0),
            errored_uploads: dc
                .and_then(|d| d.get("erroredUploads"))
                .and_then(|x| x.as_u64())
                .unwrap_or(0),
        })
    }

    pub fn list_mounts(&self) -> Result<Vec<ActiveMount>, String> {
        let v = self.post("mount/listmounts", json!({}))?;
        let arr = v
            .get("mountPoints")
            .and_then(|m| m.as_array())
            .cloned()
            .unwrap_or_default();
        let mut out = Vec::with_capacity(arr.len());
        for item in arr {
            out.push(ActiveMount {
                fs: item
                    .get("Fs")
                    .and_then(|s| s.as_str())
                    .unwrap_or_default()
                    .to_string(),
                mount_point: item
                    .get("MountPoint")
                    .and_then(|s| s.as_str())
                    .unwrap_or_default()
                    .to_string(),
                mounted_on: item
                    .get("MountedOn")
                    .and_then(|s| s.as_str())
                    .unwrap_or_default()
                    .to_string(),
            });
        }
        Ok(out)
    }

    pub fn mount(&self, profile: &MountProfile) -> Result<(), String> {
        let cache_mode_num: u32 = match profile.vfs_cache_mode.as_str() {
            "off" => 0,
            "minimal" => 1,
            "writes" => 2,
            _ => 3, // "full"
        };

        let mut vfs_opt = serde_json::Map::new();
        vfs_opt.insert("CacheMode".to_string(), json!(cache_mode_num));
        vfs_opt.insert("ReadOnly".to_string(), json!(profile.read_only));
        if let Some(bytes) = parse_size_to_bytes(&profile.vfs_cache_max_size) {
            vfs_opt.insert("CacheMaxSize".to_string(), json!(bytes));
        }
        if let Some(ns) = parse_duration_to_nanos(&profile.vfs_cache_max_age) {
            vfs_opt.insert("CacheMaxAge".to_string(), json!(ns));
        }
        if let Some(ns) = parse_duration_to_nanos(&profile.dir_cache_time) {
            vfs_opt.insert("DirCacheTime".to_string(), json!(ns));
        }
        if let Some(bytes) = parse_size_to_bytes(&profile.vfs_read_chunk_size) {
            vfs_opt.insert("ChunkSize".to_string(), json!(bytes));
        }

        let mut mount_opt = serde_json::Map::new();
        if !profile.volume_name.trim().is_empty() {
            mount_opt.insert("VolumeName".to_string(), json!(profile.volume_name.trim()));
        }
        if profile.network_mode {
            mount_opt.insert("NetworkMode".to_string(), json!(true));
        }

        let body = json!({
            "fs": profile.fs_spec(),
            "mountPoint": profile.mount_point,
            "vfsOpt": Value::Object(vfs_opt),
            "mountOpt": Value::Object(mount_opt),
        });

        let _ = self.post("mount/mount", body)?;
        Ok(())
    }

    pub fn unmount(&self, mount_point: &str) -> Result<(), String> {
        let _ = self.post("mount/unmount", json!({ "mountPoint": mount_point }))?;
        Ok(())
    }

    pub fn unmount_all(&self) -> Result<(), String> {
        let _ = self.post("mount/unmountall", json!({}))?;
        Ok(())
    }

    pub fn config_dump(&self) -> Result<Vec<RemoteEntry>, String> {
        let v = self.post("config/dump", json!({}))?;
        let Some(obj) = v.as_object() else {
            return Ok(Vec::new());
        };
        let mut list = Vec::new();
        for (name, val) in obj {
            let mut params = BTreeMap::new();
            let mut remote_type = String::new();
            if let Some(map) = val.as_object() {
                for (k, fv) in map {
                    let s = match fv {
                        Value::String(st) => st.clone(),
                        other => other.to_string(),
                    };
                    if k == "type" {
                        remote_type = s;
                    } else {
                        params.insert(k.clone(), s);
                    }
                }
            }
            list.push(RemoteEntry {
                name: name.clone(),
                remote_type,
                params,
            });
        }
        list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        Ok(list)
    }

    pub fn config_providers(&self) -> Result<Vec<ProviderSummary>, String> {
        let v = self.post("config/providers", json!({}))?;
        let arr = v
            .get("providers")
            .and_then(|p| p.as_array())
            .cloned()
            .unwrap_or_default();
        let mut out = Vec::with_capacity(arr.len());
        for p in arr {
            let name = p
                .get("Name")
                .and_then(|s| s.as_str())
                .unwrap_or_default()
                .to_string();
            let description = p
                .get("Description")
                .and_then(|s| s.as_str())
                .unwrap_or_default()
                .to_string();
            let mut options = Vec::new();
            if let Some(opts) = p.get("Options").and_then(|o| o.as_array()) {
                for o in opts {
                    let hide = o.get("Hide").and_then(|x| x.as_u64()).unwrap_or(0);
                    // Hide bitmask != 0 means hidden from normal config
                    if hide != 0 {
                        continue;
                    }
                    let examples = o
                        .get("Examples")
                        .and_then(|e| e.as_array())
                        .map(|ex_arr| {
                            ex_arr
                                .iter()
                                .filter_map(|ex| {
                                    let val = ex.get("Value")?.as_str()?.to_string();
                                    let help = ex
                                        .get("Help")
                                        .and_then(|h| h.as_str())
                                        .unwrap_or_default()
                                        .to_string();
                                    Some(ProviderOptionExample { value: val, help })
                                })
                                .collect()
                        })
                        .unwrap_or_default();

                    options.push(ProviderOptionSummary {
                        name: o
                            .get("Name")
                            .and_then(|s| s.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        help: o
                            .get("Help")
                            .and_then(|s| s.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        default_str: o
                            .get("DefaultStr")
                            .and_then(|s| s.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        required: o.get("Required").and_then(|b| b.as_bool()).unwrap_or(false),
                        is_password: o
                            .get("IsPassword")
                            .and_then(|b| b.as_bool())
                            .unwrap_or(false),
                        advanced: o.get("Advanced").and_then(|b| b.as_bool()).unwrap_or(false),
                        examples,
                    });
                }
            }
            out.push(ProviderSummary {
                name,
                description,
                options,
            });
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    pub fn config_create(
        &self,
        name: &str,
        remote_type: &str,
        parameters: &BTreeMap<String, String>,
    ) -> Result<(), String> {
        let mut params_obj = serde_json::Map::new();
        for (k, v) in parameters {
            if !v.is_empty() {
                params_obj.insert(k.clone(), json!(v));
            }
        }
        let body = json!({
            "name": name,
            "type": remote_type,
            "parameters": Value::Object(params_obj),
            "opt": {
                "obscure": true,
                "nonInteractive": true
            }
        });
        let _ = self.post("config/create", body)?;
        Ok(())
    }

    pub fn config_update(
        &self,
        name: &str,
        parameters: &BTreeMap<String, String>,
    ) -> Result<(), String> {
        let mut params_obj = serde_json::Map::new();
        for (k, v) in parameters {
            params_obj.insert(k.clone(), json!(v));
        }
        let body = json!({
            "name": name,
            "parameters": Value::Object(params_obj),
            "opt": {
                "obscure": true,
                "nonInteractive": true
            }
        });
        let _ = self.post("config/update", body)?;
        Ok(())
    }

    pub fn config_delete(&self, name: &str) -> Result<(), String> {
        let _ = self.post("config/delete", json!({ "name": name }))?;
        Ok(())
    }

    pub fn test_remote(&self, remote_name: &str, sub_path: &str) -> Result<usize, String> {
        let clean = remote_name.trim().trim_end_matches(':');
        let sub = sub_path.trim().trim_start_matches('/');
        let v = self.post(
            "operations/list",
            json!({
                "fs": format!("{clean}:"),
                "remote": sub,
                "opt": {
                    "noModTime": true,
                    "noMimeType": true,
                    "recurse": false
                }
            }),
        )?;
        let count = v
            .get("list")
            .and_then(|l| l.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        Ok(count)
    }

    pub fn quit(&self) -> Result<(), String> {
        let _ = self.post("core/quit", json!({}));
        Ok(())
    }
}

/// 将类似 "16M", "10G", "512K" 转为字节数（供 rclone RC JSON 数值字段使用）
pub fn parse_size_to_bytes(s: &str) -> Option<i64> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    let upper = trimmed.to_ascii_uppercase();
    let (num_str, mult): (&str, f64) = if let Some(n) = upper.strip_suffix("TB").or_else(|| upper.strip_suffix('T')) {
        (n, 1024.0 * 1024.0 * 1024.0 * 1024.0)
    } else if let Some(n) = upper.strip_suffix("GB").or_else(|| upper.strip_suffix('G')) {
        (n, 1024.0 * 1024.0 * 1024.0)
    } else if let Some(n) = upper.strip_suffix("MB").or_else(|| upper.strip_suffix('M')) {
        (n, 1024.0 * 1024.0)
    } else if let Some(n) = upper.strip_suffix("KB").or_else(|| upper.strip_suffix('K')) {
        (n, 1024.0)
    } else if let Some(n) = upper.strip_suffix('B') {
        (n, 1.0)
    } else {
        (upper.as_str(), 1.0)
    };
    let val = num_str.trim().parse::<f64>().ok()?;
    Some((val * mult) as i64)
}

/// 将类似 "5m", "24h", "30s" 转为纳秒（Go time.Duration JSON 数值）
pub fn parse_duration_to_nanos(s: &str) -> Option<i64> {
    let trimmed = s.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return None;
    }
    let (num_str, secs): (&str, f64) = if let Some(n) = trimmed.strip_suffix('d') {
        (n, 86400.0)
    } else if let Some(n) = trimmed.strip_suffix('h') {
        (n, 3600.0)
    } else if let Some(n) = trimmed.strip_suffix("ms") {
        (n, 0.001)
    } else if let Some(n) = trimmed.strip_suffix('m') {
        (n, 60.0)
    } else if let Some(n) = trimmed.strip_suffix('s') {
        (n, 1.0)
    } else {
        (trimmed.as_str(), 1.0)
    };
    let val = num_str.trim().parse::<f64>().ok()?;
    Some((val * secs * 1_000_000_000.0) as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_size_to_bytes() {
        assert_eq!(parse_size_to_bytes("16M"), Some(16 * 1024 * 1024));
        assert_eq!(parse_size_to_bytes("10G"), Some(10 * 1024 * 1024 * 1024));
        assert_eq!(parse_size_to_bytes("512KB"), Some(512 * 1024));
        assert_eq!(parse_size_to_bytes(""), None);
    }

    #[test]
    fn test_parse_duration_to_nanos() {
        assert_eq!(parse_duration_to_nanos("5m"), Some(300_000_000_000));
        assert_eq!(parse_duration_to_nanos("24h"), Some(86_400_000_000_000));
        assert_eq!(parse_duration_to_nanos("30s"), Some(30_000_000_000));
        assert_eq!(parse_duration_to_nanos(""), None);
    }
}
