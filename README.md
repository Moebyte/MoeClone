# MoeClone

轻量、开源、零广告的 Windows 10/11 云盘与远程存储本地挂载工具（Rust + Win32 + Tauri v2 + rclone 内核），可作为 Mountain Duck / RaiDrive 的免费原生替代品。

## 核心特性

- **极致轻量，空闲零 WebView2 内存**：与 FlowBar、MoeFlyout、RustSearch 同源架构——单文件仅 ~4.8 MB，后台为纯 Win32 原生守护进程与系统托盘（闲置仅数 MB 内存），仅在打开面板时按需拉起 Tauri v2（Win11 Mica）界面，关闭窗口即 100% 释放 WebView2 内存。
- **单内核多盘挂载 + 内存封顶**：后台仅托管唯一一个无头 `rclone rcd` 实例，默认注入 `GOMEMLIMIT` 压住 Go 内存上限，并绑定 Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），主进程异常退出时内核自动回收，绝不留僵尸进程。
- **70+ 协议全覆盖**：
  - 高频协议开箱向导：WebDAV（AList / OpenList / 群晖 / 飞牛 NAS）、SFTP、S3 兼容（Cloudflare R2 / 阿里云 OSS / 腾讯云 COS / MinIO / AWS）、SMB、FTP；
  - OAuth 网盘一键浏览器授权：OneDrive、Google Drive、Dropbox；
  - 基于 `rclone config/providers` 动态渲染全部 70+ 协议参数，并支持一键粘贴导入已有 `rclone.conf`。
- **三档 VFS 智能缓存预设**：内置「日常办公」「流媒体观影」「极简省内存」与高级自定义，兼顾文档直接读写与观影顺滑体验。
- **双组件可视化更新（免折腾）**：
  - **rclone 内核**：免 UAC 托管于用户目录，支持一键下载、SHA256 校验、脏缓存检测、安全热替换并自动恢复挂载、一键回滚上一版；也支持极客模式指定本机自定义 `rclone.exe`；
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
