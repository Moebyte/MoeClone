import React, { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  Cloud,
  Cpu,
  FolderSync,
  HardDrive,
  Info,
  Sliders,
} from "lucide-react";
import {
  formatSpeed,
  type AppConfig,
  type EngineOverview,
  type LaunchContext,
  type MountRuntimeState,
  type RemoteEntry,
  type RuntimeInfo,
  type SyncJobRuntimeState,
  type SystemTheme,
} from "./types";
import { I18nProvider, useI18n } from "./i18n";
import { MoeCloneIcon, MoeCloneWordmark } from "./components/BrandLogos";
import { MountsView } from "./components/MountsView";
import { SyncView } from "./components/SyncView";
import { RemotesView } from "./components/RemotesView";
import { EngineView } from "./components/EngineView";
import { SettingsView } from "./components/SettingsView";
import { AboutPage } from "./components/AboutPage";
import { OnboardingWizard } from "./components/OnboardingWizard";

type NavTab = "mounts" | "sync" | "remotes" | "engine" | "settings" | "about";

interface Toast {
  id: number;
  message: string;
  isError: boolean;
}

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  return (
    <I18nProvider pref={config?.language}>
      <AppInner config={config} setConfig={setConfig} />
    </I18nProvider>
  );
}

function AppInner({
  config,
  setConfig,
}: {
  config: AppConfig | null;
  setConfig: React.Dispatch<React.SetStateAction<AppConfig | null>>;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<NavTab>("mounts");
  const [autoCheckUpdate, setAutoCheckUpdate] = useState(false);
  const [openTransfersSignal, setOpenTransfersSignal] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardChecked, setWizardChecked] = useState(false);
  const [sysTheme, setSysTheme] = useState<SystemTheme>({
    isDark: false,
    accentColor: "#2563eb",
  });
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [overview, setOverview] = useState<EngineOverview | null>(null);
  const [mountStates, setMountStates] = useState<MountRuntimeState[]>([]);
  const [syncStates, setSyncStates] = useState<SyncJobRuntimeState[]>([]);
  const [remotes, setRemotes] = useState<RemoteEntry[]>([]);
  const [availableDrives, setAvailableDrives] = useState<string[]>([]);
  const [prefillRemote, setPrefillRemote] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);

  const notify = useCallback((message: string, isError = false) => {
    const id = Date.now();
    setToast({ id, message, isError });
    setTimeout(() => {
      setToast((prev) => (prev?.id === id ? null : prev));
    }, 4000);
  }, []);

  const refreshLive = useCallback(async () => {
    try {
      const [ov, states, sStates, drives] = await Promise.all([
        invoke<EngineOverview>("get_engine_overview"),
        invoke<MountRuntimeState[]>("get_mount_states"),
        invoke<SyncJobRuntimeState[]>("get_sync_states"),
        invoke<string[]>("list_available_drives"),
      ]);
      setOverview(ov);
      setMountStates(states);
      setSyncStates(sStates);
      setAvailableDrives(drives);
      if (ov.running) {
        try {
          const list = await invoke<RemoteEntry[]>("list_remotes");
          setRemotes(list);
        } catch {
          // ignore if restarting
        }
      }
    } catch {
      // ignore during shutdown
    }
  }, []);

  useEffect(() => {
    const boot = async () => {
      try {
        const [ctx, sys, cfg, rt] = await Promise.all([
          invoke<LaunchContext>("get_launch_context"),
          invoke<SystemTheme>("get_system_theme"),
          invoke<AppConfig>("get_config"),
          invoke<RuntimeInfo>("get_runtime_info"),
        ]);
        setSysTheme(sys);
        setConfig(cfg);
        setRuntime(rt);
        if (
          ctx.initialTab === "mounts" ||
          ctx.initialTab === "sync" ||
          ctx.initialTab === "remotes" ||
          ctx.initialTab === "engine" ||
          ctx.initialTab === "settings" ||
          ctx.initialTab === "about"
        ) {
          setTab(ctx.initialTab);
        }
        setAutoCheckUpdate(ctx.autoCheckUpdate);
        if (ctx.openTransfers) {
          setTab("mounts");
          setOpenTransfersSignal(true);
        }
      } catch (e) {
        notify(`初始化失败: ${String(e)}`, true);
      }
      await refreshLive();
    };
    void boot();
  }, [notify, refreshLive]);

  // 首次启动且无任何挂载配置时自动打开引导向导
  useEffect(() => {
    if (!config || !overview || wizardChecked) return;
    setWizardChecked(true);
    if (
      !config.onboardingCompleted &&
      config.mounts.length === 0 &&
      remotes.length === 0
    ) {
      setWizardOpen(true);
    }
  }, [config, overview, remotes.length, wizardChecked]);

  // 实时轮询状态（每 2.5 秒刷新速率/挂载状态）
  useEffect(() => {
    const timer = setInterval(() => {
      void refreshLive();
    }, 2500);
    return () => clearInterval(timer);
  }, [refreshLive]);

  const isDark =
    config?.theme === "dark" ||
    ((!config || config.theme === "system") && sysTheme.isDark);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", isDark);
  }, [isDark]);

  const handleUpdateConfig = async (patch: Partial<AppConfig>) => {
    if (!config) return;
    const merged: AppConfig = { ...config, ...patch };
    try {
      const saved = await invoke<AppConfig>("save_config", {
        newConfig: merged,
      });
      setConfig(saved);
    } catch (e) {
      notify(`保存配置失败: ${String(e)}`, true);
    }
  };

  const navItems: {
    id: NavTab;
    label: string;
    icon: React.FC<{ className?: string }>;
    badge?: string | number;
    warn?: boolean;
  }[] = [
    {
      id: "mounts",
      label: t.nav.mounts,
      icon: HardDrive,
      badge: mountStates.filter((s) => s.status === "mounted").length || undefined,
    },
    {
      id: "sync",
      label: t.nav.sync,
      icon: FolderSync,
      badge:
        syncStates.filter((s) => s.status === "running").length > 0
          ? t.nav.syncingBadge
          : config?.syncJobs.length || undefined,
    },
    {
      id: "remotes",
      label: t.nav.remotes,
      icon: Cloud,
      badge: remotes.length || undefined,
    },
    {
      id: "engine",
      label: t.nav.engine,
      icon: Cpu,
      warn: Boolean(
        overview && (!overview.rcloneExists || !overview.winfsp.installed),
      ),
    },
    { id: "settings", label: t.nav.settings, icon: Sliders },
    { id: "about", label: t.nav.about, icon: Info },
  ];

  const dirtyUploading = overview?.vfs.uploadsInProgress ?? 0;
  const dirtyQueued = overview?.vfs.uploadsQueued ?? 0;
  const dirtyErrored = overview?.vfs.erroredUploads ?? 0;
  const showDirtyBanner =
    Boolean(config?.dirtyUploadWarning) &&
    (dirtyUploading > 0 || dirtyQueued > 0 || dirtyErrored > 0);

  const accent = sysTheme.accentColor || "#2563eb";

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-50/92 dark:bg-zinc-950/88 text-zinc-900 dark:text-zinc-100">
      {/* Left Navigation Rail */}
      <aside className="flex w-56 shrink-0 flex-col border-r border-black/[0.08] dark:border-white/[0.08] bg-white/75 dark:bg-zinc-900/65 px-3 py-4">
        <div className="flex items-center gap-2.5 px-2 pb-4">
          <MoeCloneIcon className="h-8 w-8 shrink-0" />
          <div>
            <MoeCloneWordmark className="text-base leading-tight block" />
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {t.brandSubtitle}
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`relative flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-[13.5px] font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-white dark:bg-white/10 text-zinc-950 dark:text-white shadow-2xs ring-1 ring-black/[0.06] dark:ring-white/10"
                    : "text-zinc-600 dark:text-zinc-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.05] hover:text-zinc-900 dark:hover:text-zinc-100"
                }`}
              >
                {active && (
                  <span
                    style={{ backgroundColor: accent }}
                    className="absolute left-1 top-1/2 -translate-y-1/2 h-4 w-[3px] rounded-full"
                  />
                )}
                <span className="ml-0.5 flex items-center gap-2.5">
                  <Icon className="h-4 w-4" />
                  {item.label}
                </span>
                {item.warn ? (
                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                ) : item.badge !== undefined ? (
                  <span className="rounded-md bg-black/[0.06] dark:bg-white/10 px-1.5 py-0.5 text-[11px] font-semibold">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* Bottom live engine status pill */}
        <button
          type="button"
          onClick={() => setTab("engine")}
          className="mt-3 rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-zinc-900 p-3 text-left transition-colors hover:border-blue-500/35 cursor-pointer shadow-2xs"
        >
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${
                overview?.running
                  ? "bg-emerald-500"
                  : overview?.rcloneExists
                    ? "bg-zinc-400"
                    : "bg-amber-500"
              }`}
            />
            <span className="truncate text-xs font-semibold text-zinc-800 dark:text-zinc-100">
              {overview?.running
                ? `rclone ${overview.version?.version || t.statusPill.runningFallback}`
                : overview?.rcloneExists
                  ? t.statusPill.stopped
                  : t.statusPill.missingEngine}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
            <span>
              {overview?.winfsp.installed
                ? t.statusPill.winfspReady
                : t.statusPill.winfspMissing}
            </span>
            <span className="font-mono">
              {formatSpeed(overview?.stats.speed ?? 0)}
            </span>
          </div>
        </button>
      </aside>

      {/* Right Main Content */}
      <main className="relative flex-1 overflow-y-auto px-7 py-6">
        {!config ? (
          <div className="flex h-full items-center justify-center text-sm text-zinc-400">
            {t.connecting}
          </div>
        ) : (
          <div className="mx-auto max-w-4xl">
            {showDirtyBanner && (
              <div
                className={`mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
                  dirtyErrored > 0
                    ? "border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200"
                    : "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200"
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <div className="font-semibold">
                      {dirtyErrored > 0
                        ? t.dirtyBanner.titleError(dirtyErrored)
                        : t.dirtyBanner.titleUploading(dirtyUploading, dirtyQueued)}
                    </div>
                    <div className="mt-0.5 opacity-85">{t.dirtyBanner.desc}</div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setTab("mounts");
                    setOpenTransfersSignal(true);
                  }}
                  className="shrink-0 rounded-lg border border-current/25 px-3 py-1 font-medium hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                >
                  {t.dirtyBanner.viewQueue}
                </button>
              </div>
            )}
            {tab === "mounts" && (
              <MountsView
                config={config}
                overview={overview}
                mountStates={mountStates}
                remotes={remotes}
                availableDrives={availableDrives}
                accentColor={accent}
                onRefresh={refreshLive}
                onConfigUpdated={setConfig}
                onJumpTab={setTab}
                onNotify={notify}
                prefillRemote={prefillRemote}
                onClearPrefill={() => setPrefillRemote(null)}
                autoOpenTransfers={openTransfersSignal}
                onAutoOpenTransfersHandled={() => setOpenTransfersSignal(false)}
              />
            )}
            {tab === "sync" && (
              <SyncView
                config={config}
                overview={overview}
                syncStates={syncStates}
                remotes={remotes}
                accentColor={accent}
                onRefresh={refreshLive}
                onConfigUpdated={setConfig}
                onJumpTab={setTab}
                onNotify={notify}
              />
            )}
            {tab === "remotes" && (
              <RemotesView
                overview={overview}
                remotes={remotes}
                accentColor={accent}
                onRefresh={refreshLive}
                onCreateMountForRemote={(r) => {
                  setPrefillRemote(r);
                  setTab("mounts");
                }}
                onJumpEngine={() => setTab("engine")}
                onNotify={notify}
              />
            )}
            {tab === "engine" && (
              <EngineView
                overview={overview}
                onRefresh={refreshLive}
                onNotify={notify}
              />
            )}
            {tab === "settings" && (
              <SettingsView
                config={config}
                overview={overview}
                accentColor={accent}
                onUpdate={handleUpdateConfig}
                onNotify={notify}
                onOpenWizard={() => setWizardOpen(true)}
              />
            )}
            {tab === "about" && (
              <AboutPage
                config={config}
                runtime={runtime}
                autoCheckOnMount={autoCheckUpdate}
                onUpdate={handleUpdateConfig}
              />
            )}
          </div>
        )}

        {/* First-Run Onboarding Wizard */}
        {wizardOpen && config && (
          <OnboardingWizard
            config={config}
            overview={overview}
            remotesCount={remotes.length}
            accentColor={accent}
            onUpdateConfig={handleUpdateConfig}
            onJumpTab={setTab}
            onRefresh={refreshLive}
            onNotify={notify}
            onClose={() => setWizardOpen(false)}
          />
        )}

        {/* Floating Toast */}
        {toast && (
          <div
            className={`fixed right-5 bottom-5 z-50 max-w-sm rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-lg backdrop-blur-md ${
              toast.isError
                ? "border-rose-500/30 bg-rose-600/95 text-white"
                : "border-black/10 dark:border-white/10 bg-zinc-900/92 dark:bg-zinc-100/95 text-white dark:text-zinc-900"
            }`}
          >
            {toast.message}
          </div>
        )}
      </main>
    </div>
  );
}
