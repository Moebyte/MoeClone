import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, Sparkles, Trash2 } from "lucide-react";
import {
  formatBytes,
  type AppConfig,
  type EngineOverview,
  type StorageBreakdown,
} from "../types";
import { useI18n } from "../i18n";

interface Props {
  config: AppConfig;
  overview: EngineOverview | null;
  accentColor: string;
  onUpdate: (patch: Partial<AppConfig>) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  onOpenWizard?: () => void;
}

const FluentToggle: React.FC<{
  checked: boolean;
  onChange: (v: boolean) => void;
  accentColor: string;
}> = ({ checked, onChange, accentColor }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    style={checked ? { backgroundColor: accentColor } : undefined}
    className={`relative inline-flex h-5 w-10 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
      checked ? "" : "bg-zinc-400/40 border border-zinc-400/50"
    }`}
  >
    <span
      className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
        checked ? "translate-x-[22px]" : "translate-x-[3px]"
      }`}
    />
  </button>
);

export const SettingsView: React.FC<Props> = ({
  config,
  overview,
  accentColor,
  onUpdate,
  onNotify,
  onOpenWizard,
}) => {
  const { t } = useI18n();
  const [memLimit, setMemLimit] = useState(config.goMemLimitMb);
  const [bufSize, setBufSize] = useState(config.globalBufferSize);
  const [proxyUrl, setProxyUrl] = useState(config.customProxyUrl);
  const [customRclone, setCustomRclone] = useState(config.customRclonePath);
  const [customConf, setCustomConf] = useState(config.customRcloneConfPath);
  const [cacheDir, setCacheDir] = useState(config.cacheDir);
  const [storage, setStorage] = useState<StorageBreakdown | null>(null);
  const [deleteConfigs, setDeleteConfigs] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  useEffect(() => {
    invoke<StorageBreakdown>("get_storage_breakdown")
      .then(setStorage)
      .catch(() => {});
  }, []);

  const cardCls =
    "rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-zinc-900 p-4 space-y-3.5 shadow-2xs";

  const handleCleanupAndQuit = async () => {
    setCleaning(true);
    try {
      await invoke("cleanup_and_quit", { deleteConfigs });
      onNotify(t.settings.cleanupDone);
    } catch (e) {
      onNotify(String(e), true);
      setCleaning(false);
    }
  };

  const handleUninstallWinFsp = async () => {
    try {
      const res = await invoke<{ message: string }>("uninstall_winfsp");
      onNotify(res.message);
    } catch (e) {
      onNotify(String(e), true);
    }
  };

  const handleSaveAdvanced = async () => {
    await onUpdate({
      goMemLimitMb: memLimit,
      globalBufferSize: bufSize,
      customProxyUrl: proxyUrl,
      customRclonePath: customRclone,
      customRcloneConfPath: customConf,
      cacheDir,
    });
    onNotify(t.settings.savedAdvanced);
  };

  return (
    <div className="space-y-4 text-[13px]">
      {/* Appearance, Language & Startup */}
      <div className={cardCls}>
        <div className="text-[15px] font-semibold text-zinc-900 dark:text-zinc-100">
          {t.settings.appearanceTitle}
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="font-medium text-zinc-800 dark:text-zinc-100">
              {t.settings.languageTitle}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {t.settings.languageDesc}
            </div>
          </div>
          <div className="inline-flex rounded-lg bg-black/5 dark:bg-white/5 p-0.5">
            {(
              [
                ["system", t.settings.langSystem],
                ["zh_cn", t.settings.langZh],
                ["en_us", t.settings.langEn],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => void onUpdate({ language: val })}
                className={`rounded-md px-2.5 py-1 cursor-pointer ${
                  config.language === val
                    ? "bg-white dark:bg-zinc-800 font-medium text-zinc-900 dark:text-zinc-100 shadow-xs"
                    : "text-zinc-500"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="font-medium text-zinc-800 dark:text-zinc-100">
              {t.settings.themeTitle}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {t.settings.themeDesc}
            </div>
          </div>
          <div className="inline-flex rounded-lg bg-black/5 dark:bg-white/5 p-0.5">
            {(
              [
                ["system", t.settings.themeSystem],
                ["light", t.settings.themeLight],
                ["dark", t.settings.themeDark],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => void onUpdate({ theme: val })}
                className={`rounded-md px-2.5 py-1 cursor-pointer ${
                  config.theme === val
                    ? "bg-white dark:bg-zinc-800 font-medium text-zinc-900 dark:text-zinc-100 shadow-xs"
                    : "text-zinc-500"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="font-medium text-zinc-800 dark:text-zinc-100">
              {t.settings.autoStartTitle}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {t.settings.autoStartDesc}
            </div>
          </div>
          <FluentToggle
            checked={config.autoStart}
            accentColor={accentColor}
            onChange={(v) => void onUpdate({ autoStart: v })}
          />
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="font-medium text-zinc-800 dark:text-zinc-100">
              {t.settings.autoEngineTitle}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {t.settings.autoEngineDesc}
            </div>
          </div>
          <FluentToggle
            checked={config.autoStartEngine}
            accentColor={accentColor}
            onChange={(v) => void onUpdate({ autoStartEngine: v })}
          />
        </div>
      </div>

      {/* Explorer Integration & Safety */}
      <div className={cardCls}>
        <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          {t.settings.shellTitle}
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="font-medium text-zinc-800 dark:text-zinc-100">
              {t.settings.explorerMenuTitle}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {t.settings.explorerMenuDesc}
            </div>
          </div>
          <FluentToggle
            checked={config.explorerMenu}
            accentColor={accentColor}
            onChange={(v) => {
              void onUpdate({ explorerMenu: v }).then(() =>
                onNotify(
                  v ? t.settings.explorerEnabled : t.settings.explorerDisabled,
                ),
              );
            }}
          />
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="font-medium text-zinc-800 dark:text-zinc-100">
              {t.settings.dirtyWarnTitle}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {t.settings.dirtyWarnDesc}
            </div>
          </div>
          <FluentToggle
            checked={config.dirtyUploadWarning}
            accentColor={accentColor}
            onChange={(v) => void onUpdate({ dirtyUploadWarning: v })}
          />
        </div>

        {onOpenWizard && (
          <div className="flex items-center justify-between gap-4 pt-1 border-t border-black/[0.06] dark:border-white/[0.06]">
            <div className="font-medium text-zinc-700 dark:text-zinc-200">
              {t.settings.replayWizard}
            </div>
            <button
              type="button"
              onClick={onOpenWizard}
              className="inline-flex items-center gap-1.5 rounded-lg border border-black/12 dark:border-white/12 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5 text-blue-500" />
              {t.settings.replayWizardBtn}
            </button>
          </div>
        )}
      </div>

      {/* Performance & Proxy */}
      <div className={cardCls}>
        <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          {t.settings.perfTitle}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
              {t.settings.memLimitLabel(memLimit)}
            </label>
            <input
              type="range"
              min={64}
              max={1024}
              step={32}
              value={memLimit}
              onChange={(e) => setMemLimit(Number(e.target.value))}
              className="w-full accent-blue-600"
            />
            <div className="text-[10px] text-zinc-400">
              {t.settings.memLimitHint}
            </div>
          </div>
          <div>
            <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
              {t.settings.bufSizeLabel}
            </label>
            <input
              type="text"
              value={bufSize}
              onChange={(e) => setBufSize(e.target.value)}
              placeholder="16M"
              className="w-full rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono outline-none focus:border-blue-500"
            />
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-medium text-zinc-700 dark:text-zinc-200">
              {t.settings.proxyLabel}
            </span>
            <div className="inline-flex rounded-lg bg-black/5 dark:bg-white/5 p-0.5">
              {(
                [
                  ["system", t.settings.proxySystem],
                  ["direct", t.settings.proxyDirect],
                  ["custom", t.settings.proxyCustom],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => void onUpdate({ proxyMode: val })}
                  className={`rounded-md px-2.5 py-1 cursor-pointer ${
                    config.proxyMode === val
                      ? "bg-white dark:bg-zinc-800 font-medium text-zinc-900 dark:text-zinc-100 shadow-xs"
                      : "text-zinc-500"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {config.proxyMode === "custom" && (
            <input
              type="text"
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder="http://127.0.0.1:7890"
              className="w-full rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono outline-none focus:border-blue-500"
            />
          )}
        </div>
      </div>

      {/* Custom Paths */}
      <div className={cardCls}>
        <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          {t.settings.pathsTitle}
        </div>

        <div className="space-y-2.5">
          <div>
            <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
              {t.settings.customRcloneLabel}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={customRclone}
                onChange={(e) => setCustomRclone(e.target.value)}
                placeholder={t.settings.customRclonePlaceholder}
                className="flex-1 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={async () => {
                  const p = await invoke<string | null>("pick_file", {
                    title: "Select rclone.exe",
                    filterName: "Executable (*.exe)",
                    filterSpec: "*.exe",
                  });
                  if (p) setCustomRclone(p);
                }}
                className="shrink-0 rounded-lg border border-black/12 dark:border-white/12 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                {t.common.browse}
              </button>
            </div>
          </div>
          <div>
            <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
              {t.settings.customConfLabel}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={customConf}
                onChange={(e) => setCustomConf(e.target.value)}
                placeholder={t.settings.customConfPlaceholder}
                className="flex-1 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={async () => {
                  const p = await invoke<string | null>("pick_file", {
                    title: "Select rclone.conf",
                    filterName: "rclone config (*.conf)",
                    filterSpec: "*.conf",
                  });
                  if (p) setCustomConf(p);
                }}
                className="shrink-0 rounded-lg border border-black/12 dark:border-white/12 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                {t.common.browse}
              </button>
            </div>
          </div>
          <div>
            <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
              {t.settings.customCacheLabel}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={cacheDir}
                onChange={(e) => setCacheDir(e.target.value)}
                placeholder={t.settings.customCachePlaceholder}
                className="flex-1 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={async () => {
                  const p = await invoke<string | null>("pick_folder", {
                    title: "Select VFS cache folder",
                  });
                  if (p) setCacheDir(p);
                }}
                className="shrink-0 rounded-lg border border-black/12 dark:border-white/12 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                {t.common.browse}
              </button>
            </div>
          </div>
        </div>

        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={() => void handleSaveAdvanced()}
            style={{ backgroundColor: accentColor }}
            className="rounded-lg px-4 py-1.5 text-xs font-medium text-white hover:opacity-90 cursor-pointer"
          >
            {t.settings.saveAdvanced}
          </button>
        </div>
      </div>

      {/* Clean Uninstall & Residue Cleanup */}
      <div className="rounded-xl border border-rose-500/25 bg-white dark:bg-zinc-900 p-4 space-y-3 shadow-2xs">
        <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          <Trash2 className="h-4 w-4 text-rose-500" />
          {t.settings.cleanupTitle}
        </div>
        <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
          {t.settings.cleanupDesc}
        </p>

        {storage && (
          <div className="grid grid-cols-3 gap-2 rounded-lg bg-black/[0.03] dark:bg-white/[0.04] p-2.5 text-[11px]">
            <div>
              <span className="text-zinc-500 dark:text-zinc-400">{t.settings.statBin}</span>
              <span className="font-mono font-semibold text-zinc-800 dark:text-zinc-100">
                {formatBytes(storage.binBytes)}
              </span>
            </div>
            <div>
              <span className="text-zinc-500 dark:text-zinc-400">{t.settings.statCache}</span>
              <span className="font-mono font-semibold text-zinc-800 dark:text-zinc-100">
                {formatBytes(storage.cacheBytes)}
              </span>
            </div>
            <div>
              <span className="text-zinc-500 dark:text-zinc-400">{t.settings.statConfig}</span>
              <span className="font-mono font-semibold text-zinc-800 dark:text-zinc-100">
                {formatBytes(storage.configBytes)}
              </span>
            </div>
          </div>
        )}

        <label className="inline-flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer">
          <input
            type="checkbox"
            checked={deleteConfigs}
            onChange={(e) => setDeleteConfigs(e.target.checked)}
            className="rounded accent-rose-600"
          />
          <span>{t.settings.deleteConfigsLabel}</span>
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {overview?.winfsp.installed && overview.winfsp.wingetAvailable ? (
            <button
              type="button"
              onClick={() => void handleUninstallWinFsp()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-black/15 dark:border-white/15 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              title={t.settings.uninstallWinFspTip}
            >
              {t.settings.uninstallWinFsp}
            </button>
          ) : (
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {t.settings.winfspSharedNote}
            </span>
          )}

          {!confirmCleanup ? (
            <button
              type="button"
              onClick={() => setConfirmCleanup(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 cursor-pointer"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              {t.settings.cleanupBtn}
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmCleanup(false)}
                className="rounded-lg border border-black/10 dark:border-white/10 px-2.5 py-1.5 text-xs cursor-pointer"
              >
                {t.common.cancel}
              </button>
              <button
                type="button"
                disabled={cleaning}
                onClick={() => void handleCleanupAndQuit()}
                className="rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                {cleaning ? t.settings.cleanupRunning : t.settings.cleanupConfirm}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
