import React, { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  Clock,
  Edit3,
  Eye,
  FolderSync,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from "lucide-react";
import type {
  AppConfig,
  EngineOverview,
  RemoteEntry,
  SyncJob,
  SyncJobRuntimeState,
} from "../types";

interface Props {
  config: AppConfig;
  overview: EngineOverview | null;
  syncStates: SyncJobRuntimeState[];
  remotes: RemoteEntry[];
  accentColor: string;
  onRefresh: () => Promise<void>;
  onConfigUpdated: (cfg: AppConfig) => void;
  onJumpTab: (tab: "mounts" | "sync" | "remotes" | "engine" | "settings" | "about") => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

const DEFAULT_EXCLUDES = ["~$*", "*.tmp", "Thumbs.db", ".DS_Store"];

function createDefaultSyncJob(remoteName: string): SyncJob {
  return {
    id: `sync_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: "",
    localPath: "",
    remoteName,
    remotePath: "",
    mode: "sync",
    backupDeleted: true,
    excludes: [...DEFAULT_EXCLUDES],
    scheduleKind: "interval",
    intervalMins: 30,
    dailyTime: "23:00",
    enabled: true,
  };
}

function scheduleLabel(job: SyncJob): string {
  if (!job.enabled) return "已暂停调度";
  if (job.scheduleKind === "interval") {
    return job.intervalMins >= 60 && job.intervalMins % 60 === 0
      ? `每 ${job.intervalMins / 60} 小时`
      : `每 ${job.intervalMins} 分钟`;
  }
  if (job.scheduleKind === "daily") {
    return `每天 ${job.dailyTime}`;
  }
  return "仅手动执行";
}

export const SyncView: React.FC<Props> = ({
  config,
  overview,
  syncStates,
  remotes,
  accentColor,
  onRefresh,
  onConfigUpdated,
  onJumpTab,
  onNotify,
}) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<SyncJob | null>(null);
  const [excludesText, setExcludesText] = useState("");
  const [saving, setSaving] = useState(false);

  const stateMap = useMemo(() => {
    const m = new Map<string, SyncJobRuntimeState>();
    for (const st of syncStates) m.set(st.jobId, st);
    return m;
  }, [syncStates]);

  const openCreateModal = () => {
    const j = createDefaultSyncJob(remotes[0]?.name || "");
    setDraft(j);
    setExcludesText(j.excludes.join("\n"));
    setModalOpen(true);
  };

  const openEditModal = (job: SyncJob) => {
    setDraft({ ...job });
    setExcludesText(job.excludes.join("\n"));
    setModalOpen(true);
  };

  const handlePickLocalFolder = async () => {
    if (!draft) return;
    const folder = await invoke<string | null>("pick_folder", {
      title: "选择要同步上传的本地文件夹",
    });
    if (folder) {
      const folderName = folder.split(/[\\/]/).filter(Boolean).pop() || "";
      setDraft({
        ...draft,
        localPath: folder,
        name: draft.name || (folderName ? `${folderName} 自动同步` : ""),
      });
    }
  };

  const handleSaveJob = async (runAfter: boolean) => {
    if (!draft) return;
    if (!draft.name.trim()) {
      onNotify("请输入同步任务名称", true);
      return;
    }
    if (!draft.localPath.trim()) {
      onNotify("请选择本地文件夹路径", true);
      return;
    }
    if (!draft.remoteName.trim()) {
      onNotify("请先选择目标云盘存储源", true);
      return;
    }

    const payload: SyncJob = {
      ...draft,
      excludes: excludesText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    };

    setSaving(true);
    try {
      const next = await invoke<AppConfig>("upsert_sync_job", { job: payload });
      onConfigUpdated(next);
      setModalOpen(false);
      if (runAfter) {
        await invoke("run_sync_job", { id: payload.id, dryRun: false });
        onNotify(`已保存并开始同步「${payload.name}」`);
      } else {
        onNotify(`已保存同步任务「${payload.name}」`);
      }
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setSaving(false);
    }
  };

  const handleRun = async (job: SyncJob, dryRun: boolean) => {
    try {
      await invoke("run_sync_job", { id: job.id, dryRun });
      onNotify(
        dryRun
          ? `正在试运行「${job.name}」（不改动云端文件）…`
          : `已开始同步「${job.name}」`,
      );
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    }
  };

  const handleStop = async (job: SyncJob) => {
    try {
      await invoke("stop_sync_job", { id: job.id });
      onNotify(`已中止同步任务「${job.name}」`);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    }
  };

  const handleToggleEnabled = async (job: SyncJob) => {
    try {
      const next = await invoke<AppConfig>("upsert_sync_job", {
        job: { ...job, enabled: !job.enabled },
      });
      onConfigUpdated(next);
    } catch (e) {
      onNotify(String(e), true);
    }
  };

  const handleDelete = async (job: SyncJob) => {
    try {
      const next = await invoke<AppConfig>("delete_sync_job", { id: job.id });
      onConfigUpdated(next);
      onNotify(`已删除同步任务「${job.name}」`);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    }
  };

  const cardCls =
    "rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-zinc-900 shadow-2xs";

  if (overview && !overview.rcloneExists) {
    return (
      <div
        className={`${cardCls} flex flex-col items-center justify-center py-16 text-center`}
      >
        <FolderSync className="h-10 w-10 text-blue-500/70" />
        <div className="mt-3 text-base font-semibold text-zinc-900 dark:text-zinc-100">
          请先安装 rclone 内核
        </div>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          安装内核后即可创建本地文件夹到云端的定时镜像同步任务。
        </p>
        <button
          type="button"
          onClick={() => onJumpTab("engine")}
          className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-[13px] font-medium text-white hover:bg-blue-700 cursor-pointer"
        >
          前往安装内核
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            文件夹定时同步（Sync / Cron）
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            后台定时直传云端，默认开启「历史回收保护」防止误删覆盖
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          style={{ backgroundColor: accentColor }}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-white shadow-xs hover:opacity-90 cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5 shrink-0" />
          新建同步任务
        </button>
      </div>

      {config.syncJobs.length === 0 ? (
        <div
          className={`${cardCls} flex flex-col items-center justify-center py-14 text-center`}
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-500/12 text-blue-600 dark:text-blue-400">
            <FolderSync className="h-6 w-6" />
          </div>
          <div className="mt-3 text-[15px] font-semibold text-zinc-900 dark:text-zinc-100">
            还没有配置定时同步任务
          </div>
          <p className="mt-1.5 max-w-md text-[13px] text-zinc-500 dark:text-zinc-400">
            支持将本地重要目录（如论文、代码、素材）按固定间隔或每天定时自动同步上传至 123云盘 / NAS / S3 / OneDrive，自带云端回收站防误删。
          </p>
          <button
            type="button"
            onClick={openCreateModal}
            style={{ backgroundColor: accentColor }}
            className="mt-5 inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium text-white hover:opacity-90 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            新建第一个同步任务
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {config.syncJobs.map((job) => {
            const st = stateMap.get(job.id);
            const isRunning = st?.status === "running";
            return (
              <div key={job.id} className={`${cardCls} px-4 py-4 space-y-2.5`}>
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[15px] font-semibold text-zinc-900 dark:text-zinc-100">
                        {job.name}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          job.mode === "sync"
                            ? "bg-blue-500/12 text-blue-600 dark:text-blue-400"
                            : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                        }`}
                      >
                        {job.mode === "sync" ? "镜像同步 (sync)" : "增量上传 (copy)"}
                      </span>
                      {job.mode === "sync" && job.backupDeleted && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                          <ShieldCheck className="h-3 w-3" />
                          历史回收保护
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleToggleEnabled(job)}
                        title="点击切换定时调度开关"
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                          job.enabled && job.scheduleKind !== "manual"
                            ? "bg-purple-500/12 text-purple-700 dark:text-purple-300"
                            : "bg-zinc-500/12 text-zinc-600 dark:text-zinc-400"
                        }`}
                      >
                        <Clock className="h-3 w-3" />
                        {scheduleLabel(job)}
                      </button>
                    </div>

                    <div className="mt-1.5 truncate font-mono text-xs text-zinc-600 dark:text-zinc-400">
                      {job.localPath} → {job.remoteName}:
                      {job.remotePath || "/"}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {isRunning ? (
                      <button
                        type="button"
                        onClick={() => void handleStop(job)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 cursor-pointer"
                      >
                        <Square className="h-3 w-3" />
                        停止
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          title="试运行（Dry-Run，仅预览差异不改动文件）"
                          onClick={() => void handleRun(job, true)}
                          className="inline-flex items-center gap-1 rounded-lg border border-black/10 dark:border-white/10 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          试运行
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRun(job, false)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 cursor-pointer"
                        >
                          <Play className="h-3 w-3" />
                          立即同步
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      title="编辑同步任务"
                      disabled={isRunning}
                      onClick={() => openEditModal(job)}
                      className="rounded-lg p-2 text-zinc-500 hover:bg-black/5 dark:hover:bg-white/5 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer disabled:opacity-40"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      title="删除任务"
                      onClick={() => void handleDelete(job)}
                      className="rounded-lg p-2 text-zinc-400 hover:bg-rose-500/10 hover:text-rose-600 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Live / Last Run status bar */}
                {isRunning && (
                  <div className="flex items-center gap-2 rounded-lg bg-blue-500/10 px-3 py-2 text-xs text-blue-700 dark:text-blue-300">
                    <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    <span className="truncate font-mono">
                      {st?.liveLine || "正在同步…"}
                    </span>
                  </div>
                )}
                {!isRunning && st?.status === "success" && st.lastSummary && (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-700 dark:text-emerald-300">
                    <span className="flex items-center gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      {st.lastSummary}
                    </span>
                    {st.lastRunAt && (
                      <span className="shrink-0 font-mono text-[11px] opacity-80">
                        {st.lastRunAt}
                      </span>
                    )}
                  </div>
                )}
                {!isRunning && st?.status === "error" && st.lastError && (
                  <div className="rounded-lg bg-rose-500/10 px-3 py-1.5 text-xs text-rose-600 dark:text-rose-400">
                    {st.lastRunAt ? `[${st.lastRunAt}] ` : ""}
                    {st.lastError}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Create/Edit Sync Job Modal */}
      {modalOpen && draft && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4">
          <div className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-2xl border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.08] px-5 py-3.5">
              <span className="text-[15px] font-semibold text-zinc-900 dark:text-zinc-100">
                {config.syncJobs.some((j) => j.id === draft.id)
                  ? "编辑同步任务"
                  : "新建定时同步任务"}
              </span>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4 text-[13px]">
              <div>
                <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                  任务名称 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="例如：重要文档自动备份"
                  className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                  本地源文件夹 <span className="text-rose-500">*</span>
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={draft.localPath}
                    onChange={(e) =>
                      setDraft({ ...draft, localPath: e.target.value })
                    }
                    placeholder="例如：D:\Documents\Work"
                    className="flex-1 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono text-xs outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => void handlePickLocalFolder()}
                    className="shrink-0 rounded-lg border border-black/12 dark:border-white/12 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                  >
                    浏览…
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                    目标云盘存储源 <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={draft.remoteName}
                    onChange={(e) =>
                      setDraft({ ...draft, remoteName: e.target.value })
                    }
                    className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs outline-none focus:border-blue-500"
                  >
                    <option value="">请选择…</option>
                    {remotes.map((r) => (
                      <option key={r.name} value={r.name}>
                        {r.name} ({r.remoteType})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                    云端目标子路径
                  </label>
                  <input
                    type="text"
                    value={draft.remotePath}
                    onChange={(e) =>
                      setDraft({ ...draft, remotePath: e.target.value })
                    }
                    placeholder="如 Backups/Work"
                    className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono text-xs outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              {/* Sync mode */}
              <div>
                <label className="mb-1.5 block font-medium text-zinc-700 dark:text-zinc-200">
                  同步模式
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, mode: "sync" })}
                    className={`rounded-xl border p-2.5 text-left cursor-pointer ${
                      draft.mode === "sync"
                        ? "border-blue-500 bg-blue-500/8"
                        : "border-black/10 dark:border-white/10"
                    }`}
                  >
                    <div className="font-semibold text-xs">
                      镜像同步（sync，推荐）
                    </div>
                    <div className="mt-0.5 text-[11px] text-zinc-500">
                      云端与本地严格一致，配合下方回收保护不丢旧版
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, mode: "copy" })}
                    className={`rounded-xl border p-2.5 text-left cursor-pointer ${
                      draft.mode === "copy"
                        ? "border-blue-500 bg-blue-500/8"
                        : "border-black/10 dark:border-white/10"
                    }`}
                  >
                    <div className="font-semibold text-xs">
                      单向增量（copy）
                    </div>
                    <div className="mt-0.5 text-[11px] text-zinc-500">
                      只上传新增和修改文件，绝不移除云端已有文件
                    </div>
                  </button>
                </div>

                {draft.mode === "sync" && (
                  <label className="mt-2 inline-flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.backupDeleted}
                      onChange={(e) =>
                        setDraft({ ...draft, backupDeleted: e.target.checked })
                      }
                      className="rounded accent-emerald-600"
                    />
                    <span>
                      开启云端历史回收保护（被删除或覆盖的云端旧文件自动移至{" "}
                      <span className="font-mono">_同步历史回收/时间戳</span>）
                    </span>
                  </label>
                )}
              </div>

              {/* Cron schedule */}
              <div>
                <label className="mb-1.5 block font-medium text-zinc-700 dark:text-zinc-200">
                  定时调度（Cron）
                </label>
                <div className="inline-flex rounded-lg bg-black/5 dark:bg-white/5 p-0.5 text-xs">
                  {(
                    [
                      ["manual", "仅手动"],
                      ["interval", "按固定间隔"],
                      ["daily", "每天固定时间"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setDraft({ ...draft, scheduleKind: val })}
                      className={`rounded-md px-3 py-1 cursor-pointer ${
                        draft.scheduleKind === val
                          ? "bg-white dark:bg-zinc-800 font-medium shadow-xs"
                          : "text-zinc-500"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {draft.scheduleKind === "interval" && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                    {[15, 30, 60, 180, 360].map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        onClick={() =>
                          setDraft({ ...draft, intervalMins: mins })
                        }
                        className={`rounded-md border px-2.5 py-1 cursor-pointer ${
                          draft.intervalMins === mins
                            ? "border-blue-500 bg-blue-500/12 text-blue-600 dark:text-blue-400 font-medium"
                            : "border-black/10 dark:border-white/10 text-zinc-600 dark:text-zinc-300"
                        }`}
                      >
                        {mins >= 60 ? `${mins / 60} 小时` : `${mins} 分钟`}
                      </button>
                    ))}
                    <div className="inline-flex items-center gap-1">
                      <input
                        type="number"
                        min={5}
                        max={1440}
                        value={draft.intervalMins}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            intervalMins: Number(e.target.value) || 30,
                          })
                        }
                        className="w-16 rounded-md border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-2 py-1 text-center font-mono"
                      />
                      <span className="text-zinc-500">分钟</span>
                    </div>
                  </div>
                )}

                {draft.scheduleKind === "daily" && (
                  <div className="mt-2 flex items-center gap-2 text-xs">
                    <span className="text-zinc-600 dark:text-zinc-400">
                      每天触发时刻：
                    </span>
                    <input
                      type="time"
                      value={draft.dailyTime}
                      onChange={(e) =>
                        setDraft({ ...draft, dailyTime: e.target.value })
                      }
                      className="rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-2.5 py-1 font-mono"
                    />
                  </div>
                )}
              </div>

              {/* Exclude rules */}
              <div>
                <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                  排除过滤规则（每行一条，自动跳过 Office 锁文件与临时文件）
                </label>
                <textarea
                  rows={3}
                  value={excludesText}
                  onChange={(e) => setExcludesText(e.target.value)}
                  className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 p-2.5 font-mono text-xs outline-none focus:border-blue-500"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-black/[0.06] dark:border-white/[0.08] px-5 py-3">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveJob(false)}
                className="rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-500/20 cursor-pointer"
              >
                仅保存
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveJob(true)}
                className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {saving ? "保存中…" : "保存并立即同步"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
