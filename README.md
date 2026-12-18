# MoeClone

轻量、开源、零广告的 Windows 10/11 云盘与远程存储本地挂载工具（Rust + Win32 + Tauri v2 + rclone 内核），可作为 Mountain Duck / RaiDrive 的免费原生替代品。

## 核心特性

- **极致轻量，空闲零 WebView2 内存**：与 FlowBar、MoeFlyout、RustSearch 同源架构——单文件仅 ~4.8 MB，后台为纯 Win32 原生守护进程与系统托盘（闲置仅数 MB 内存），仅在打开面板时按需拉起 Tauri v2（Win11 Mica）界面，关闭窗口即 100% 释放 WebView2 内存。
- **单内核多盘挂载 + 内存封顶 + 休眠自愈**：后台仅托管唯一一个无头 `rclone rcd` 实例，默认注入 `GOMEMLIMIT` 压住 Go 内存上限，绑定 Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）绝不留僵尸进程；内置休眠唤醒（`WM_POWERBROADCAST`）与心跳看门狗，掉盘或内核异常时自动恢复挂载。
- **70+ 协议全覆盖 & 零知识透明加密盘**：
  - 高频精选开箱模板：AList / OpenList、群晖 DSM / 飞牛 fnOS / NAS、Cloudflare R2、阿里云 OSS、腾讯云 COS、通用 S3 / MinIO、SFTP、SMB、FTP；
  - OAuth 网盘一键浏览器授权：OneDrive、Google Drive、Dropbox；
  - 内置 **rclone Crypt 零知识透明加密盘向导**（端到端 NaCl 加密文件名与内容，免费平替 Mountain Duck + Cryptomator）；
  - 基于 `rclone config/providers` 动态渲染全部 70+ 协议参数，支持可视化编辑存储源与一键导入/导出 `rclone.conf`。
- **实时传输与磁盘管理体验**：支持文件级实时传输进度/ETA 抽屉、一键全局限速（`core/bwlimit`）、云盘空间容量进度条（`operations/about`）、一键刷新目录缓存（`vfs/forget`）、三档 VFS 缓存预设、原生 Win32 文件/目录选择框与零磁盘写入的实时内核日志抽屉。
- **四向定时同步（Sync / Bisync / Cron）**：支持 **本地 → 云端（上传）**、**云端 → 本地（下载）**、**双向同步（`rclone bisync`，首次自动建基线、冲突自动保留 `.conflict1` 双本）** 与 **云端 → 云端（跨盘迁移/异地备份）**；支持按固定间隔或每天定时执行、Dry-Run 试运行与自动 `--backup-dir` 历史回收保护。
- **三组件全自动更新（软件 + 内核 + 驱动）**：
  - **MoeClone 本体**：支持应用内一键下载 GitHub Release（自动匹配便携 ZIP 或 NSIS 安装包，支持自定义加速镜像）、严格校验 `SHA256SUMS.txt` 并自动无缝替换重启；
  - **rclone 内核**：免 UAC 托管于用户目录，支持一键下载、SHA256 校验、脏缓存检测、安全热替换并自动恢复挂载、一键回滚上一版；
  - **WinFsp 驱动**：自动读取已安装 DLL 版本号，支持检查 GitHub 最新版并一键安装 / 升级。
- **零残留卸载设计**：
  - NSIS 安装版卸载前自动优雅卸盘、停止内核并清除自启项，卸载后自动清理 `bin/` 与可能占用数 GB 的 `cache/`，并询问是否保留配置凭据；
  - 绿色便携版内置「卸载与零残留清理」面板，一键清理后删除 `moeclone.exe` 即可做到完全无痕；
  - WinFsp 为系统共享驱动，默认不静默卸载，仅在用户主动确认时提供单独卸载入口。

## 快速构建

```powershell
npm install
.\scripts\build-release.ps1
```

## 开源协议

MIT License © Moebyte
