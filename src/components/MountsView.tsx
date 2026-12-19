import React, { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Activity,
  AlertTriangle,
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  Database,
  Edit3,
  FolderOpen,
  Gauge,
  HardDrive,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  formatBytes,
  formatEta,
  formatSpeed,
  type AppConfig,
  type EngineOverview,
  type MountProfile,
  type MountRuntimeState,
  type RemoteEntry,
} from "../types";
import { useI18n } from "../i18n";

interface Props {
  config: AppConfig;
  overview: EngineOverview | null;
  mountStates: MountRuntimeState[];
  remotes: RemoteEntry[];
  availableDrives: string[];
  accentColor: string;
  onRefresh: () => Promise<void>;
  onConfigUpdated: (cfg: AppConfig) => void;
  onJumpTab: (tab: "mounts" | "remotes" | "engine" | "settings" | "about") => void;
  onNotify: (msg: string, isError?: boolean) => void;
  prefillRemote?: string | null;
  onClearPrefill?: () => void;
  autoOpenTransfers?: boolean;
  onAutoOpenTransfersHandled?: () => void;
}

const PRESET_META: Record<
  MountProfile["preset"],
  { label: string; desc: string; badge: string }
> = {
  office: {
    label: "日常办公",
    desc: "full 缓存 · 10G 上限 · 适合文档与代码读写",
    badge: "bg-blue-500/12 text-blue-600 dark:text-blue-400",
  },
  media: {
    label: "流媒体观影",
    desc: "full 缓存 · 64M 分块预读 · 顺滑拖动不卡顿",
    badge: "bg-purple-500/12 text-purple-600 dark:text-purple-400",
  },
  minimal: {
    label: "极简省内存",
    desc: "writes 缓存 · 2G 上限 · 更低磁盘与内存占用",
    badge: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
  },
  custom: {
    label: "高级自定义",
    desc: "手动微调全部 VFS 缓存与分块参数",
    badge: "bg-zinc-500/15 text-zinc-600 dark:text-zinc-300",
  },
};

const BWLIMIT_OPTIONS = [
  { value: "off", label: "不限速" },
  { value: "2M", label: "2 MB/s" },
  { value: "5M", label: "5 MB/s" },
  { value: "10M", label: "10 MB/s" },
  { value: "20M", label: "20 MB/s" },
  { value: "50M", label: "50 MB/s" },
];

function createDefaultMount(
  remoteName: string,
  availableDrives: string[],
): MountProfile {
  const defaultDrive =
    availableDrives.find((d) => d === "Z:") ||
    availableDrives[availableDrives.length - 1] ||
    "Z:";
  return {
    id: `mnt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: remoteName ? `${remoteName} 云盘` : "",
    remoteName,
    remotePath: "",
    mountPoint: defaultDrive,
    volumeName: remoteName ? `${remoteName}` : "",
    autoMount: true,
    readOnly: false,
    preset: "office",
    vfsCacheMode: "full",
    vfsCacheMaxSize: "10G",
    vfsCacheMaxAge: "24h",
    dirCacheTime: "5m",
    vfsReadChunkSize: "32M",
    networkMode: false,
  };
}

export const MountsView: React.FC<Props> = ({
  config,
  overview,
  mountStates,
  remotes,
  availableDrives,
  accentColor,
  onRefresh,
  onConfigUpdated,
  onJumpTab,
  onNotify,
  prefillRemote,
  onClearPrefill,
  autoOpenTransfers,
  onAutoOpenTransfersHandled,
}) => {
  const { t, lang } = useI18n();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [transfersOpen, setTransfersOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<MountProfile | null>(null);
  const [mountKind, setMountKind] = useState<"drive" | "folder">("drive");
  const [saving, setSaving] = useState(false);

  React.useEffect(() => {
    if (autoOpenTransfers) {
      setTransfersOpen(true);
      onAutoOpenTransfersHandled?.();
    }
  }, [autoOpenTransfers, onAutoOpenTransfersHandled]);

  React.useEffect(() => {
    if (prefillRemote) {
      const m = createDefaultMount(prefillRemote, availableDrives);
      setDraft(m);
      setMountKind("drive");
      setModalOpen(true);
      onClearPrefill?.();
    }
  }, [prefillRemote, availableDrives, onClearPrefill]);

  const stateMap = useMemo(() => {
    const m = new Map<string, MountRuntimeState>();
    for (const st of mountStates) m.set(st.profileId, st);
    return m;
  }, [mountStates]);

  const mountedCount = mountStates.filter((s) => s.status === "mounted").length;
  const transferring = overview?.stats.transferring ?? [];
  const envMissing =
    overview && (!overview.rcloneExists || !overview.winfsp.installed);

  const normalizedBwlimit = useMemo(() => {
    const raw = (overview?.bwlimit || config.bwlimit || "off").trim();
    if (!raw || raw.toLowerCase() === "off") return "off";
    // rclone 可能返回如 "5Mi" 或 "5M"
    const match = BWLIMIT_OPTIONS.find(
      (o) =>
        o.value.toLowerCase() === raw.toLowerCase() ||
        `${o.value.toLowerCase()}i` === raw.toLowerCase(),
    );
    return match ? match.value : raw;
  }, [overview?.bwlimit, config.bwlimit]);

  const openCreateModal = () => {
    const firstRemote = remotes[0]?.name || "";
    const m = createDefaultMount(firstRemote, availableDrives);
    setDraft(m);
    setMountKind("drive");
    setModalOpen(true);
  };

  const openEditModal = (profile: MountProfile) => {
    setDraft({ ...profile });
    const isDrive =
      profile.mountPoint.length === 2 && profile.mountPoint.endsWith(":");
    setMountKind(isDrive ? "drive" : "folder");
    setModalOpen(true);
  };

  const handleToggleMount = async (profile: MountProfile) => {
    const st = stateMap.get(profile.id);
    const isMounted = st?.status === "mounted";
    setBusyId(profile.id);
    try {
      if (isMounted) {
        await invoke("unmount_profile", { id: profile.id });
        onNotify(`已卸载 ${profile.name} (${profile.mountPoint})`);
      } else {
        await invoke("mount_profile", { id: profile.id });
        onNotify(`已挂载 ${profile.name} 到 ${profile.mountPoint}`);
      }
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
      await onRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleRefreshVfs = async (profileId: string | null, label: string) => {
    setRefreshingId(profileId || "__all__");
    try {
      await invoke("refresh_vfs", { profileId });
      onNotify(`已刷新「${label}」的目录缓存与容量信息`);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setRefreshingId(null);
    }
  };

  const handleBwlimitChange = async (rate: string) => {
    try {
      await invoke("set_bwlimit", { rate });
      onNotify(rate === "off" ? "已取消传输限速" : `全局限速已设为 ${rate}/s`);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    }
  };

  const handleUnmountAll = async () => {
    setBusyId("__all__");
    try {
      await invoke("unmount_all");
      onNotify("已卸载全部云盘");
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteMount = async (profile: MountProfile) => {
    setBusyId(profile.id);
    try {
      const next = await invoke<AppConfig>("delete_mount", { id: profile.id });
      onConfigUpdated(next);
      onNotify(`已删除挂载配置「${profile.name}」`);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setBusyId(null);
    }
  };

  const handlePickMountFolder = async () => {
    if (!draft) return;
    const folder = await invoke<string | null>("pick_folder", {
      title: "选择挂载目标父目录或空目录",
    });
    if (folder) {
      setDraft({ ...draft, mountPoint: folder });
    }
  };

  const handleSaveModal = async (mountImmediately: boolean) => {
    if (!draft) return;
    if (!draft.name.trim()) {
      onNotify("请输入挂载名称", true);
      return;
    }
    if (!draft.remoteName.trim()) {
      onNotify("请先选择或创建一个存储源", true);
      return;
    }
    if (!draft.mountPoint.trim()) {
      onNotify("请选择盘符或填写挂载目录", true);
      return;
    }

    setSaving(true);
    try {
      const next = await invoke<AppConfig>("upsert_mount", { profile: draft });
      onConfigUpdated(next);
      setModalOpen(false);
      if (mountImmediately) {
        try {
          await invoke("mount_profile", { id: draft.id });
          onNotify(`已保存并挂载 ${draft.name} 到 ${draft.mountPoint}`);
        } catch (e) {
          onNotify(`配置已保存，但挂载失败: ${String(e)}`, true);
        }
      } else {
        onNotify(`已保存挂载配置「${draft.name}」`);
      }
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setSaving(false);
    }
  };

  const cardCls =
    "rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-zinc-900 shadow-2xs";

  return (
    <div className="space-y-4">
      {envMissing && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
            <div>
              <span className="font-semibold">{t.mounts.envBanner}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onJumpTab("engine")}
            className="shrink-0 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-600 cursor-pointer"
          >
            {t.mounts.goEngine}
          </button>
        </div>
      )}

      {/* Top stats strip */}
      <div className="grid grid-cols-3 gap-3">
        <div className={`${cardCls} px-4 py-3`}>
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span>{t.mounts.kpiMounted}</span>
            <HardDrive className="h-3.5 w-3.5 text-blue-500" />
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-xl font-bold text-zinc-900 dark:text-zinc-100">
              {mountedCount}
            </span>
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              {t.mounts.kpiProfiles(config.mounts.length)}
            </span>
          </div>
        </div>

        <div className={`${cardCls} px-4 py-3`}>
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span>{t.mounts.kpiSpeed}</span>
            <ArrowUpDown className="h-3.5 w-3.5 text-emerald-500" />
          </div>
          <div className="mt-1 flex items-center justify-between gap-2">
            <span className="text-xl font-bold text-zinc-900 dark:text-zinc-100">
              {formatSpeed(overview?.stats.speed ?? 0)}
            </span>
            <div className="inline-flex items-center gap-1 rounded-md border border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.04] px-1.5 py-0.5 text-[11px]">
              <Gauge className="h-3 w-3 text-zinc-500" />
              <select
                title={t.mounts.bwOff}
                value={normalizedBwlimit}
                onChange={(e) => void handleBwlimitChange(e.target.value)}
                className="bg-transparent text-[11px] font-medium text-zinc-700 dark:text-zinc-200 outline-none cursor-pointer"
              >
                {!BWLIMIT_OPTIONS.some((o) => o.value === normalizedBwlimit) && (
                  <option value={normalizedBwlimit}>{normalizedBwlimit}</option>
                )}
                {BWLIMIT_OPTIONS.map((opt) => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    className="bg-white dark:bg-zinc-900"
                  >
                    {opt.value === "off" ? t.mounts.bwOff : opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className={`${cardCls} px-4 py-3`}>
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span>{t.mounts.kpiCache}</span>
            <Database className="h-3.5 w-3.5 text-cyan-500" />
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-xl font-bold text-zinc-900 dark:text-zinc-100">
              {formatBytes(overview?.cacheDiskBytes ?? 0)}
            </span>
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              {(overview?.vfs.uploadsInProgress ?? 0) +
                (overview?.vfs.uploadsQueued ?? 0) >
              0
                ? lang === "zh"
                  ? `${
                      (overview?.vfs.uploadsInProgress ?? 0) +
                      (overview?.vfs.uploadsQueued ?? 0)
                    } 待写回`
                  : `${
                      (overview?.vfs.uploadsInProgress ?? 0) +
                      (overview?.vfs.uploadsQueued ?? 0)
                    } pending`
                : overview?.vfs.files
                  ? t.mounts.kpiFiles(overview.vfs.files)
                  : t.mounts.cacheOnDemand}
            </span>
          </div>
        </div>
      </div>

      {/* Collapsible Live Transfers Drawer */}
      {(transferring.length > 0 || transfersOpen) && (
        <div className={`${cardCls} overflow-hidden`}>
          <button
            type="button"
            onClick={() => setTransfersOpen((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-black/[0.02] dark:hover:bg-white/[0.03] cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Activity className="h-3.5 w-3.5 text-blue-500" />
              {t.mounts.drawerTitle}
              <span className="rounded-full bg-blue-500/12 px-2 py-0.5 text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                {lang === "zh"
                  ? `${transferring.length} 进行中`
                  : `${transferring.length} active`}
              </span>
            </span>
            {transfersOpen ? (
              <ChevronUp className="h-4 w-4 text-zinc-400" />
            ) : (
              <ChevronDown className="h-4 w-4 text-zinc-400" />
            )}
          </button>

          {(transfersOpen || transferring.length > 0) && (
            <div className="border-t border-black/[0.06] dark:border-white/[0.08] px-4 py-2.5 space-y-2.5">
              {((overview?.vfs.uploadsInProgress ?? 0) > 0 ||
                (overview?.vfs.uploadsQueued ?? 0) > 0 ||
                (overview?.vfs.erroredUploads ?? 0) > 0) && (
                <div className="rounded-lg bg-amber-500/10 px-3 py-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-200">
                  {t.mounts.drawerPending(
                    overview?.vfs.uploadsInProgress ?? 0,
                    overview?.vfs.uploadsQueued ?? 0,
                    overview?.vfs.erroredUploads ?? 0,
                  )}
                </div>
              )}
              {transferring.length === 0 ? (
                <div className="py-2 text-center text-xs text-zinc-500 dark:text-zinc-400">
                  {t.mounts.drawerEmpty}
                </div>
              ) : (
                transferring.map((t, idx) => (
                  <div key={`${t.name}-${idx}`} className="space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="truncate font-medium text-zinc-800 dark:text-zinc-100"
                        title={t.name}
                      >
                        {t.name}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                        {formatBytes(t.bytes)} / {formatBytes(t.size)} ·{" "}
                        {formatSpeed(t.speed)} · ETA {formatEta(t.eta)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/10">
                      <div
                        className="h-full rounded-full bg-blue-600 transition-all duration-300"
                        style={{
                          width: `${Math.max(0, Math.min(100, t.percentage))}%`,
                        }}
                      />
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Action bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {t.mounts.sectionTitle}
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            {t.mounts.sectionDesc}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {transferring.length === 0 && (
            <button
              type="button"
              onClick={() => setTransfersOpen((v) => !v)}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
            >
              <Activity className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
              {t.mounts.btnTransfers}
            </button>
          )}
          {mountedCount > 0 && (
            <>
              <button
                type="button"
                disabled={refreshingId === "__all__"}
                onClick={() => void handleRefreshVfs(null, "All")}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 shrink-0 text-zinc-500 ${refreshingId === "__all__" ? "animate-spin" : ""}`}
                />
                {t.mounts.btnRefreshAll}
              </button>
              <button
                type="button"
                onClick={() => void handleUnmountAll()}
                disabled={busyId === "__all__"}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-rose-500/10 hover:text-rose-600 cursor-pointer"
              >
                <Square className="h-3 w-3 shrink-0" />
                {t.mounts.btnUnmountAll}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={openCreateModal}
            style={{ backgroundColor: accentColor }}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-white shadow-xs hover:opacity-90 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            {t.mounts.btnAdd}
          </button>
        </div>
      </div>

      {/* Mount cards */}
      {config.mounts.length === 0 ? (
        <div
          className={`${cardCls} flex flex-col items-center justify-center py-14 text-center`}
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-500/12 text-blue-600 dark:text-blue-400">
            <HardDrive className="h-6 w-6" />
          </div>
          <div className="mt-3 text-[15px] font-semibold text-zinc-900 dark:text-zinc-100">
            {t.mounts.emptyTitle}
          </div>
          <p className="mt-1.5 max-w-md text-[13px] text-zinc-500 dark:text-zinc-400">
            {t.mounts.emptyDesc}
          </p>
          <div className="mt-5 flex items-center gap-2.5">
            {remotes.length === 0 && (
              <button
                type="button"
                onClick={() => onJumpTab("remotes")}
                className="rounded-lg border border-black/10 dark:border-white/10 px-4 py-2 text-[13px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                {t.mounts.goAddRemote}
              </button>
            )}
            <button
              type="button"
              onClick={openCreateModal}
              style={{ backgroundColor: accentColor }}
              className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium text-white hover:opacity-90 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              {t.mounts.btnAdd}
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {config.mounts.map((m) => {
            const st = stateMap.get(m.id);
            const isMounted = st?.status === "mounted";
            const isBusy = busyId === m.id || st?.status === "mounting";
            const presetInfo = PRESET_META[m.preset] || PRESET_META.custom;
            const quota = st?.quota;
            const hasQuota = Boolean(
              isMounted && quota && quota.total && quota.total > 0,
            );
            const usedBytes =
              quota?.used ??
              (quota?.total && quota?.free
                ? Math.max(0, quota.total - quota.free)
                : 0);
            const freeBytes =
              quota?.free ??
              (quota?.total ? Math.max(0, quota.total - usedBytes) : 0);
            const usedPct =
              hasQuota && quota?.total
                ? Math.min(100, Math.round((usedBytes / quota.total) * 100))
                : 0;

            return (
              <div
                key={m.id}
                className={`${cardCls} px-4 py-3.5 transition-colors hover:border-blue-500/35`}
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="flex min-w-0 items-center gap-3.5">
                    <div
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-sm font-bold ${
                        isMounted
                          ? "bg-blue-600 text-white shadow-xs"
                          : "bg-zinc-500/12 text-zinc-600 dark:text-zinc-300"
                      }`}
                    >
                      {m.mountPoint.length <= 3 ? (
                        m.mountPoint
                      ) : (
                        <FolderOpen className="h-5 w-5" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          {m.name}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            isMounted
                              ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                              : st?.status === "error"
                                ? "bg-rose-500/12 text-rose-600 dark:text-rose-400"
                                : "bg-zinc-500/12 text-zinc-600 dark:text-zinc-400"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              isMounted
                                ? "bg-emerald-500"
                                : st?.status === "error"
                                  ? "bg-rose-500"
                                  : "bg-zinc-400"
                            }`}
                          />
                          {isBusy
                            ? t.mounts.statusMounting
                            : isMounted
                              ? t.mounts.statusMounted
                              : st?.status === "error"
                                ? t.mounts.statusError
                                : t.mounts.statusUnmounted}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${presetInfo.badge}`}
                        >
                          {presetInfo.label}
                        </span>
                        {m.readOnly && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-zinc-500/12 px-2 py-0.5 text-[11px] text-zinc-600 dark:text-zinc-400">
                            <Lock className="h-2.5 w-2.5" />
                            只读
                          </span>
                        )}
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                        {m.remoteName}:{m.remotePath} → {m.mountPoint}
                        {m.autoMount ? " · 开机自动挂载" : ""}
                      </div>
                      {st?.error && (
                        <div className="mt-1 truncate text-[11px] text-rose-600 dark:text-rose-400">
                          {st.error}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {isMounted && (
                      <>
                        <button
                          type="button"
                          title="刷新目录缓存（立即同步云端新文件）"
                          disabled={refreshingId === m.id}
                          onClick={() => void handleRefreshVfs(m.id, m.name)}
                          className="rounded-lg border border-black/10 dark:border-white/10 p-2 text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${refreshingId === m.id ? "animate-spin" : ""}`}
                          />
                        </button>
                        <button
                          type="button"
                          title="在资源管理器中打开"
                          onClick={() =>
                            invoke("open_in_explorer", {
                              path: m.mountPoint,
                            }).catch((e) => onNotify(String(e), true))
                          }
                          className="rounded-lg border border-black/10 dark:border-white/10 p-2 text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleToggleMount(m)}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 ${
                        isMounted
                          ? "border border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20"
                          : "bg-blue-600 text-white hover:bg-blue-700"
                      }`}
                    >
                      {isBusy ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      ) : isMounted ? (
                        <Square className="h-3 w-3" />
                      ) : (
                        <Play className="h-3 w-3" />
                      )}
                      {isMounted ? "卸载" : "挂载"}
                    </button>
                    <button
                      type="button"
                      title="编辑挂载配置"
                      onClick={() => openEditModal(m)}
                      className="rounded-lg p-2 text-zinc-500 hover:bg-black/5 dark:hover:bg-white/5 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      title="删除"
                      disabled={isBusy}
                      onClick={() => void handleDeleteMount(m)}
                      className="rounded-lg p-2 text-zinc-400 hover:bg-rose-500/10 hover:text-rose-600 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Windows-Explorer style storage capacity bar */}
                {hasQuota && quota?.total && (
                  <div className="mt-3 border-t border-black/[0.05] dark:border-white/[0.06] pt-2.5">
                    <div className="flex items-center justify-between text-[11px] text-zinc-600 dark:text-zinc-400">
                      <span>
                        已用 {formatBytes(usedBytes)} / {formatBytes(quota.total)}
                      </span>
                      <span>
                        可用 {formatBytes(freeBytes)} ({usedPct}%)
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/10">
                      <div
                        className={`h-full rounded-full transition-all ${
                          usedPct >= 95
                            ? "bg-rose-500"
                            : usedPct >= 85
                              ? "bg-amber-500"
                              : "bg-blue-600"
                        }`}
                        style={{ width: `${usedPct}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Add/Edit Mount Modal */}
      {modalOpen && draft && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4">
          <div className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-2xl border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.08] px-5 py-3.5">
              <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {config.mounts.some((x) => x.id === draft.id)
                  ? "编辑挂载配置"
                  : "新建本地挂载盘"}
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-300">
                    显示名称
                  </label>
                  <input
                    type="text"
                    value={draft.name}
                    onChange={(e) =>
                      setDraft({ ...draft, name: e.target.value })
                    }
                    placeholder="例如：家里 NAS / 阿里云 OSS"
                    className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-300">
                    选择存储源
                  </label>
                  {remotes.length > 0 ? (
                    <select
                      value={draft.remoteName}
                      onChange={(e) => {
                        const r = e.target.value;
                        setDraft({
                          ...draft,
                          remoteName: r,
                          name: draft.name || `${r} 云盘`,
                          volumeName: draft.volumeName || r,
                        });
                      }}
                      className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
                    >
                      <option value="">请选择…</option>
                      {remotes.map((r) => (
                        <option key={r.name} value={r.name}>
                          {r.name} ({r.remoteType})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setModalOpen(false);
                        onJumpTab("remotes");
                      }}
                      className="w-full rounded-lg border border-dashed border-blue-500/50 bg-blue-500/5 px-3 py-1.5 text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 cursor-pointer"
                    >
                      暂无存储源，点击先去添加 →
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-300">
                    远端子路径（可选）
                  </label>
                  <input
                    type="text"
                    value={draft.remotePath}
                    onChange={(e) =>
                      setDraft({ ...draft, remotePath: e.target.value })
                    }
                    placeholder="留空挂载根目录，或填 Videos"
                    className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-300">
                    资源管理器卷标
                  </label>
                  <input
                    type="text"
                    value={draft.volumeName}
                    onChange={(e) =>
                      setDraft({ ...draft, volumeName: e.target.value })
                    }
                    placeholder="如 MoeClone NAS"
                    className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              {/* Mount target */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="font-medium text-zinc-700 dark:text-zinc-300">
                    挂载位置
                  </label>
                  <div className="inline-flex rounded-lg bg-black/5 dark:bg-white/5 p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setMountKind("drive");
                        if (draft.mountPoint.length > 2) {
                          setDraft({
                            ...draft,
                            mountPoint:
                              availableDrives[availableDrives.length - 1] ||
                              "Z:",
                          });
                        }
                      }}
                      className={`rounded-md px-2 py-0.5 cursor-pointer ${
                        mountKind === "drive"
                          ? "bg-white dark:bg-zinc-800 font-medium shadow-xs"
                          : "text-zinc-500"
                      }`}
                    >
                      盘符
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMountKind("folder");
                        if (draft.mountPoint.length <= 2) {
                          setDraft({
                            ...draft,
                            mountPoint: `C:\\Cloud\\${draft.remoteName || "Drive"}`,
                          });
                        }
                      }}
                      className={`rounded-md px-2 py-0.5 cursor-pointer ${
                        mountKind === "folder"
                          ? "bg-white dark:bg-zinc-800 font-medium shadow-xs"
                          : "text-zinc-500"
                      }`}
                    >
                      本地目录
                    </button>
                  </div>
                </div>
                {mountKind === "drive" ? (
                  <select
                    value={draft.mountPoint}
                    onChange={(e) =>
                      setDraft({ ...draft, mountPoint: e.target.value })
                    }
                    className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
                  >
                    {!availableDrives.includes(draft.mountPoint) &&
                      draft.mountPoint && (
                        <option value={draft.mountPoint}>
                          {draft.mountPoint}（当前配置）
                        </option>
                      )}
                    {availableDrives.map((d) => (
                      <option key={d} value={d}>
                        {d}（空闲盘符）
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={draft.mountPoint}
                      onChange={(e) =>
                        setDraft({ ...draft, mountPoint: e.target.value })
                      }
                      placeholder="C:\Cloud\MyDrive（需为空目录或尚未创建的路径）"
                      className="flex-1 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
                    />
                    <button
                      type="button"
                      onClick={() => void handlePickMountFolder()}
                      className="shrink-0 rounded-lg border border-black/12 dark:border-white/12 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                    >
                      浏览…
                    </button>
                  </div>
                )}
              </div>

              {/* VFS Presets */}
              <div>
                <label className="mb-1.5 block font-medium text-zinc-700 dark:text-zinc-300">
                  VFS 缓存策略预设
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    ["office", "media", "minimal", "custom"] as MountProfile["preset"][]
                  ).map((key) => {
                    const info = PRESET_META[key];
                    const active = draft.preset === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setDraft({ ...draft, preset: key })}
                        className={`rounded-xl border p-2.5 text-left transition-colors cursor-pointer ${
                          active
                            ? "border-blue-500 bg-blue-500/8"
                            : "border-black/10 dark:border-white/10 hover:bg-black/5 dark:hover:bg-white/5"
                        }`}
                      >
                        <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                          {info.label}
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                          {info.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {draft.preset === "custom" && (
                <div className="grid grid-cols-2 gap-2.5 rounded-xl bg-black/[0.03] dark:bg-white/[0.04] p-3">
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-600 dark:text-zinc-400">
                      vfs-cache-mode
                    </label>
                    <select
                      value={draft.vfsCacheMode}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          vfsCacheMode: e.target.value as MountProfile["vfsCacheMode"],
                        })
                      }
                      className="w-full rounded-md border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-2 py-1"
                    >
                      <option value="full">full（完整读写缓存）</option>
                      <option value="writes">writes（仅缓存写入）</option>
                      <option value="minimal">minimal</option>
                      <option value="off">off（关闭缓存）</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-600 dark:text-zinc-400">
                      缓存上限 (如 10G)
                    </label>
                    <input
                      type="text"
                      value={draft.vfsCacheMaxSize}
                      onChange={(e) =>
                        setDraft({ ...draft, vfsCacheMaxSize: e.target.value })
                      }
                      className="w-full rounded-md border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-2 py-1"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-600 dark:text-zinc-400">
                      目录缓存时间 (如 5m)
                    </label>
                    <input
                      type="text"
                      value={draft.dirCacheTime}
                      onChange={(e) =>
                        setDraft({ ...draft, dirCacheTime: e.target.value })
                      }
                      className="w-full rounded-md border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-2 py-1"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-600 dark:text-zinc-400">
                      分块预读 (如 32M)
                    </label>
                    <input
                      type="text"
                      value={draft.vfsReadChunkSize}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          vfsReadChunkSize: e.target.value,
                        })
                      }
                      className="w-full rounded-md border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-2 py-1"
                    />
                  </div>
                </div>
              )}

              {/* Flags */}
              <div className="flex flex-wrap items-center gap-4 pt-1">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.autoMount}
                    onChange={(e) =>
                      setDraft({ ...draft, autoMount: e.target.checked })
                    }
                    className="rounded accent-blue-600"
                  />
                  <span className="text-zinc-700 dark:text-zinc-200">
                    启动时自动挂载
                  </span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.readOnly}
                    onChange={(e) =>
                      setDraft({ ...draft, readOnly: e.target.checked })
                    }
                    className="rounded accent-blue-600"
                  />
                  <span className="text-zinc-700 dark:text-zinc-200">
                    只读模式
                  </span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.networkMode}
                    onChange={(e) =>
                      setDraft({ ...draft, networkMode: e.target.checked })
                    }
                    className="rounded accent-blue-600"
                  />
                  <span className="text-zinc-700 dark:text-zinc-200">
                    网络驱动器模式
                  </span>
                </label>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-black/[0.06] dark:border-white/[0.08] px-5 py-3">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveModal(false)}
                className="rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-500/20 cursor-pointer"
              >
                仅保存
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveModal(true)}
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {saving ? "保存中…" : "保存并立即挂载"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
