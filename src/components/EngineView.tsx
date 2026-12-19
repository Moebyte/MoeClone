import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  FolderOpen,
  History,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import {
  formatBytes,
  type EngineOverview,
  type EngineReleaseInfo,
  type EngineTaskProgress,
  type WinFspReleaseInfo,
} from "../types";
import { useI18n } from "../i18n";

interface Props {
  overview: EngineOverview | null;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export const EngineView: React.FC<Props> = ({
  overview,
  onRefresh,
  onNotify,
}) => {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [winfspBusy, setWinfspBusy] = useState(false);
  const [winfspLatest, setWinfspLatest] = useState<WinFspReleaseInfo | null>(null);
  const [latestInfo, setLatestInfo] = useState<EngineReleaseInfo | null>(null);
  const [task, setTask] = useState<EngineTaskProgress | null>(null);
  const [taskDismissed, setTaskDismissed] = useState(false);
  const [dirtyConfirmMsg, setDirtyConfirmMsg] = useState<string | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);

  const loadLogs = async () => {
    try {
      const list = await invoke<string[]>("get_engine_logs");
      setLogs(list);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!logsOpen) return;
    void loadLogs();
    const timer = setInterval(() => void loadLogs(), 2000);
    return () => clearInterval(timer);
  }, [logsOpen]);

  const pollProgress = async () => {
    try {
      const p = await invoke<EngineTaskProgress>("get_engine_task_progress");
      setTask(p);
      return p;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    void pollProgress();
  }, []);

  const isDownloading =
    task &&
    ["checking", "downloading", "verifying", "extracting", "applying"].includes(
      task.stage,
    );

  useEffect(() => {
    if (!isDownloading) return;
    const timer = setInterval(async () => {
      const p = await pollProgress();
      if (
        p &&
        ["done", "ready_to_apply", "error"].includes(p.stage)
      ) {
        await onRefresh();
        if (p.stage === "done") {
          onNotify(p.message);
        } else if (p.stage === "error") {
          onNotify(p.message, true);
        }
      }
    }, 350);
    return () => clearInterval(timer);
  }, [isDownloading, onRefresh, onNotify]);

  const handleEngineAction = async (
    cmd: "start_engine" | "stop_engine" | "restart_engine",
    okMsg: string,
  ) => {
    setBusy(true);
    try {
      await invoke(cmd);
      onNotify(okMsg);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleCheckLatest = async () => {
    setBusy(true);
    try {
      const info = await invoke<EngineReleaseInfo>("check_engine_update");
      setLatestInfo(info);
      const cur = overview?.version?.version;
      if (cur && cur === info.latestVersion) {
        onNotify(`当前 rclone 内核已是最新版（${cur}）`);
      } else {
        onNotify(`检测到 rclone 官方最新版 ${info.latestVersion}`);
      }
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleStartDownload = async () => {
    try {
      setTaskDismissed(false);
      await invoke("start_engine_download");
      await pollProgress();
    } catch (e) {
      onNotify(String(e), true);
    }
  };

  const handleApplyUpdate = async (force: boolean) => {
    setBusy(true);
    setDirtyConfirmMsg(null);
    try {
      const res = await invoke<{ message: string }>("apply_engine_update", {
        force,
      });
      onNotify(res.message);
      await pollProgress();
      await onRefresh();
    } catch (e) {
      const errStr = String(e);
      if (errStr.includes("DIRTY_UPLOADS:")) {
        setDirtyConfirmMsg(errStr.split("DIRTY_UPLOADS:")[1]);
      } else {
        onNotify(errStr, true);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRollback = async () => {
    setBusy(true);
    try {
      const res = await invoke<{ message: string }>("rollback_engine");
      onNotify(res.message);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleClearCache = async () => {
    setBusy(true);
    try {
      const res = await invoke<{ freedBytes: number }>("clear_vfs_cache");
      onNotify(`已清理 VFS 缓存，释放 ${formatBytes(res.freedBytes)}`);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleInstallWinFsp = async () => {
    try {
      const res = await invoke<{ message: string }>("install_winfsp");
      onNotify(res.message);
    } catch (e) {
      onNotify(String(e), true);
    }
  };

  const handleCheckWinFspUpdate = async () => {
    setWinfspBusy(true);
    try {
      const info = await invoke<WinFspReleaseInfo>("check_winfsp_update");
      setWinfspLatest(info);
      if (info.updateAvailable) {
        onNotify(`检测到 WinFsp 新版本 ${info.latestVersion}`);
      } else {
        onNotify(
          `当前 WinFsp 已是最新版（${overview?.winfsp.version || info.latestVersion}）`,
        );
      }
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setWinfspBusy(false);
    }
  };

  const handleUpgradeWinFsp = async () => {
    setWinfspBusy(true);
    try {
      const res = await invoke<{ message: string }>("upgrade_winfsp");
      onNotify(res.message);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setWinfspBusy(false);
    }
  };

  const pct =
    task && task.totalBytes > 0
      ? Math.min(100, Math.round((task.downloadedBytes / task.totalBytes) * 100))
      : 0;

  const showTaskBanner = Boolean(
    task &&
      task.stage !== "idle" &&
      !taskDismissed &&
      !(task.stage === "done" && overview?.running && task.message.includes("可立即启动")),
  );

  const cardCls =
    "rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-zinc-900 p-4 shadow-2xs";

  return (
    <div className="space-y-4">
      {/* WinFsp Driver Card */}
      <div className={cardCls}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                overview?.winfsp.installed
                  ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                  : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
              }`}
            >
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {t.engine.winfspTitle}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                    overview?.winfsp.installed
                      ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                      : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {overview?.winfsp.installed
                    ? `已安装${overview.winfsp.version ? ` · ${overview.winfsp.version}` : ""}`
                    : "未安装（必需）"}
                </span>
              </div>
              <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                {overview?.winfsp.installed
                  ? `驱动就绪: ${overview.winfsp.dllPath}`
                  : "Windows 下将云盘映射为本地盘符必须依赖开源驱动 WinFsp（仅安装一次，无需重启系统）。"}
              </p>
              {winfspLatest && (
                <div className="mt-1.5 text-xs">
                  {winfspLatest.updateAvailable ? (
                    <span className="font-medium text-blue-600 dark:text-blue-400">
                      发现 WinFsp 新版本 {winfspLatest.latestVersion}（升级前会自动卸盘并停止内核，需确认 UAC）
                    </span>
                  ) : (
                    <span className="text-emerald-700 dark:text-emerald-300">
                      已是官方最新稳定版（{winfspLatest.latestVersion}）
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void onRefresh()}
              className="rounded-lg border border-black/10 dark:border-white/10 p-2 text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              title="重新检测状态"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            {overview?.winfsp.installed ? (
              <>
                <button
                  type="button"
                  disabled={winfspBusy}
                  onClick={() => void handleCheckWinFspUpdate()}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${winfspBusy ? "animate-spin" : ""}`}
                  />
                  检查更新
                </button>
                {winfspLatest?.updateAvailable &&
                  (overview.winfsp.wingetAvailable ? (
                    <button
                      type="button"
                      disabled={winfspBusy}
                      onClick={() => void handleUpgradeWinFsp()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50"
                    >
                      <CloudDownload className="h-3.5 w-3.5" />
                      一键升级 WinFsp
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        invoke("open_external_url", {
                          url: winfspLatest.msiUrl || winfspLatest.releaseUrl,
                        }).catch(console.error)
                      }
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 cursor-pointer"
                    >
                      下载新版 MSI
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  ))}
              </>
            ) : (
              <>
                {overview?.winfsp.wingetAvailable && (
                  <button
                    type="button"
                    onClick={() => void handleInstallWinFsp()}
                    className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 cursor-pointer"
                  >
                    一键 winget 安装
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    invoke("open_external_url", {
                      url: "https://winfsp.dev/rel/",
                    }).catch(console.error)
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                >
                  官网下载 MSI
                  <ExternalLink className="h-3 w-3 opacity-60" />
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* rclone Engine Card */}
      <div className={cardCls}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                overview?.running
                  ? "bg-blue-500/12 text-blue-600 dark:text-blue-400"
                  : "bg-zinc-500/12 text-zinc-500"
              }`}
            >
              <Cpu className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {t.engine.rcloneTitle}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                    overview?.running
                      ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                      : overview?.rcloneExists
                        ? "bg-zinc-500/15 text-zinc-600 dark:text-zinc-300"
                        : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {overview?.running
                    ? `运行中 · ${overview.version?.version || ""}`
                    : overview?.rcloneExists
                      ? "已就绪（未运行）"
                      : "未安装"}
                </span>
                {overview && !overview.isManagedRclone && (
                  <span className="rounded-full bg-purple-500/12 px-2 py-0.5 text-[11px] text-purple-600 dark:text-purple-300">
                    自定义路径
                  </span>
                )}
              </div>
              <div className="mt-1 break-all font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                {overview?.rclonePath}
              </div>
              {overview?.running && (
                <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                  PID {overview.pid} · RC 端口 127.0.0.1:{overview.rcPort} · 已运行{" "}
                  {overview.uptimeSecs}s · 已受 Windows Job Object 进程回收保护
                </div>
              )}
              {overview?.lastError && (
                <div className="mt-1.5 flex items-center gap-1.5 text-xs text-rose-600 dark:text-rose-400">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  {overview.lastError}
                </div>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {overview?.rcloneExists && !overview.running && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void handleEngineAction("start_engine", "rclone 内核已启动")
                }
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50"
              >
                <Play className="h-3 w-3" />
                启动内核
              </button>
            )}
            {overview?.running && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void handleEngineAction(
                      "restart_engine",
                      "内核已重启并自动恢复挂载",
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-black/10 dark:border-white/10 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  重启
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void handleEngineAction(
                      "stop_engine",
                      "已安全卸载盘符并停止内核",
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 cursor-pointer"
                >
                  <Square className="h-3 w-3" />
                  停止
                </button>
              </>
            )}
          </div>
        </div>

        {/* Download / Hot Update / Rollback section */}
        {overview?.isManagedRclone !== false && (
          <div className="mt-4 border-t border-black/[0.06] dark:border-white/[0.08] pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-zinc-600 dark:text-zinc-300">
                {latestInfo ? (
                  <span>
                    官方最新版：
                    <span className="font-mono font-semibold text-blue-600 dark:text-blue-400">
                      {latestInfo.latestVersion}
                    </span>
                  </span>
                ) : (
                  <span>
                    内核免 UAC 独立托管，支持 SHA256 校验、热替换与一键回滚
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy || Boolean(isDownloading)}
                  onClick={() => void handleCheckLatest()}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  检查官方版本
                </button>

                <button
                  type="button"
                  disabled={busy || Boolean(isDownloading)}
                  onClick={() => void handleStartDownload()}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50"
                >
                  <CloudDownload className="h-3.5 w-3.5" />
                  {overview?.rcloneExists ? "下载最新内核" : "一键下载安装 rclone"}
                </button>

                {(overview?.hasStagedUpdate ||
                  task?.stage === "ready_to_apply") && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleApplyUpdate(false)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    应用更新并热重启
                  </button>
                )}

                {overview?.hasBackupRclone && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRollback()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                  >
                    <History className="h-3.5 w-3.5" />
                    回滚上一版
                  </button>
                )}
              </div>
            </div>

            {showTaskBanner && task && (
              <div className="mt-3 rounded-lg bg-black/[0.03] dark:bg-white/[0.04] p-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-zinc-700 dark:text-zinc-200">
                    {task.message}
                  </span>
                  <div className="flex items-center gap-2">
                    {task.stage === "downloading" && task.totalBytes > 0 && (
                      <span className="font-mono text-[11px] text-zinc-500">
                        {formatBytes(task.downloadedBytes)} /{" "}
                        {formatBytes(task.totalBytes)} ({pct}%)
                      </span>
                    )}
                    {!isDownloading && (
                      <button
                        type="button"
                        onClick={() => setTaskDismissed(true)}
                        className="text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
                      >
                        关闭
                      </button>
                    )}
                  </div>
                </div>
                {isDownloading && (
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                    <div
                      className="h-full rounded-full bg-blue-600 transition-all duration-200"
                      style={{
                        width:
                          task.stage === "downloading" && task.totalBytes > 0
                            ? `${pct}%`
                            : "100%",
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {dirtyConfirmMsg && (
              <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
                <span>{dirtyConfirmMsg}</span>
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    onClick={() => setDirtyConfirmMsg(null)}
                    className="rounded-md border border-amber-500/30 px-2.5 py-1 cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApplyUpdate(true)}
                    className="rounded-md bg-amber-600 px-2.5 py-1 font-medium text-white hover:bg-amber-700 cursor-pointer"
                  >
                    强制应用
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* VFS Cache Card */}
      <div className={cardCls}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-cyan-500/12 text-cyan-600 dark:text-cyan-400">
              <Database className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                VFS 磁盘缓存
              </div>
              <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                当前占用{" "}
                <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                  {formatBytes(overview?.cacheDiskBytes ?? 0)}
                </span>{" "}
                · 正在上传 {overview?.vfs.uploadsInProgress ?? 0} · 排队写回{" "}
                {overview?.vfs.uploadsQueued ?? 0}
              </div>
              <div className="mt-1 break-all font-mono text-[11px] text-zinc-400">
                {overview?.cacheDir}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {overview?.cacheDir && (
              <button
                type="button"
                onClick={() =>
                  invoke("open_in_explorer", { path: overview.cacheDir }).catch(
                    console.error,
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-black/10 dark:border-white/10 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                打开目录
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleClearCache()}
              className="inline-flex items-center gap-1 rounded-lg border border-black/10 dark:border-white/10 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-rose-500/10 hover:text-rose-600 cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              清理缓存
            </button>
          </div>
        </div>
      </div>

      {/* Live Engine Logs Drawer (Zero-disk ring buffer) */}
      <div className="rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-zinc-900 shadow-2xs overflow-hidden">
        <button
          type="button"
          onClick={() => setLogsOpen((v) => !v)}
          className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.03] cursor-pointer"
        >
          <div className="flex items-center gap-2.5">
            <Terminal className="h-4 w-4 text-zinc-500" />
            <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {t.engine.logsTitle}
            </span>
          </div>
          {logsOpen ? (
            <ChevronUp className="h-4 w-4 text-zinc-400" />
          ) : (
            <ChevronDown className="h-4 w-4 text-zinc-400" />
          )}
        </button>

        {logsOpen && (
          <div className="border-t border-black/[0.06] dark:border-white/[0.08] p-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs text-zinc-500">
              <span>仅保留最近 300 条核心运行与排错日志</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadLogs()}
                  className="inline-flex items-center gap-1 rounded-md border border-black/10 dark:border-white/10 px-2 py-1 text-[11px] text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                  刷新
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(logs.join("\n"));
                    onNotify("已复制内核日志到剪贴板");
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-black/10 dark:border-white/10 px-2 py-1 text-[11px] text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                >
                  <Copy className="h-3 w-3" />
                  复制全部
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await invoke("clear_engine_logs").catch(() => {});
                    setLogs([]);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-black/10 dark:border-white/10 px-2 py-1 text-[11px] text-zinc-700 dark:text-zinc-200 hover:bg-rose-500/10 hover:text-rose-600 cursor-pointer"
                >
                  清空
                </button>
              </div>
            </div>
            <div className="max-h-56 overflow-y-auto rounded-lg bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-200 select-text">
              {logs.length === 0 ? (
                <div className="text-zinc-500">暂无日志输出…</div>
              ) : (
                logs.map((line, i) => (
                  <div key={i} className="break-all">
                    {line}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
