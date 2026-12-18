import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, Trash2 } from "lucide-react";
import {
  formatBytes,
  type AppConfig,
  type EngineOverview,
  type StorageBreakdown,
} from "../types";

interface Props {
  config: AppConfig;
  overview: EngineOverview | null;
  accentColor: string;
  onUpdate: (patch: Partial<AppConfig>) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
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
}) => {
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
      onNotify("已完成残留清理并正在安全退出 MoeClone…");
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
    onNotify("高级设置已保存（内核路径或内存上限将在下次重启内核时生效）");
  };

  return (
    <div className="space-y-4 text-[13px]">
      {/* Appearance & Startup */}
      <div className={cardCls}>
        <div className="text-[15px] font-semibold text-zinc-900 dark:text-zinc-100">
          外观与启动
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="font-medium text-zinc-800 dark:text-zinc-100">
              主题模式
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              自动适配 Windows 11 Mica 云母材质与沉浸式深浅色
            </div>
          </div>
          <div className="inline-flex rounded-lg bg-black/5 dark:bg-white/5 p-0.5">
            {(
              [
                ["system", "跟随系统"],
                ["light", "浅色"],
                ["dark", "深色"],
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
              开机自启（静默驻留托盘）
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              登录 Windows 后以 --minimized 启动，零 WebView2 内存占用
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
              启动时自动拉起 rclone 内核并执行自动挂载
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              自动挂载所有勾选了「开机自动挂载」的云盘
            </div>
          </div>
          <FluentToggle
            checked={config.autoStartEngine}
            accentColor={accentColor}
            onChange={(v) => void onUpdate({ autoStartEngine: v })}
          />
        </div>
      </div>

      {/* Performance & Proxy */}
      <div className={cardCls}>
        <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          内核内存控制与网络代理
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
              Go 内存软上限 GOMEMLIMIT ({memLimit} MiB)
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
              推荐 128 MiB，可有效防止大文件传输后 rclone 内存不释放
            </div>
          </div>
          <div>
            <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
              全局读缓冲 (--buffer-size)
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
              网络代理模式（内核更新、OAuth 与云盘访问共用）
            </span>
            <div className="inline-flex rounded-lg bg-black/5 dark:bg-white/5 p-0.5">
              {(
                [
                  ["system", "跟随系统代理"],
                  ["direct", "直连"],
                  ["custom", "自定义"],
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
          高级路径（留空即使用默认托管目录）
        </div>

        <div className="space-y-2.5">
          <div>
            <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
              自定义 rclone.exe 路径（极客模式，如 scoop / winget 安装路径）
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={customRclone}
                onChange={(e) => setCustomRclone(e.target.value)}
                placeholder="留空则由 MoeClone 自动托管与热更新"
                className="flex-1 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={async () => {
                  const p = await invoke<string | null>("pick_file", {
                    title: "选择自定义 rclone.exe",
                    filterName: "可执行文件 (*.exe)",
                    filterSpec: "*.exe",
                  });
                  if (p) setCustomRclone(p);
                }}
                className="shrink-0 rounded-lg border border-black/12 dark:border-white/12 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                浏览…
              </button>
            </div>
          </div>
          <div>
            <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
              自定义 rclone.conf 路径
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={customConf}
                onChange={(e) => setCustomConf(e.target.value)}
                placeholder="留空则使用 %LOCALAPPDATA%\MoeClone\rclone.conf"
                className="flex-1 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={async () => {
                  const p = await invoke<string | null>("pick_file", {
                    title: "选择自定义 rclone.conf",
                    filterName: "rclone 配置文件 (*.conf)",
                    filterSpec: "*.conf",
                  });
                  if (p) setCustomConf(p);
                }}
                className="shrink-0 rounded-lg border border-black/12 dark:border-white/12 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                浏览…
              </button>
            </div>
          </div>
          <div>
            <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
              自定义 VFS 缓存目录（建议放到空闲空间大的 SSD）
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={cacheDir}
                onChange={(e) => setCacheDir(e.target.value)}
                placeholder="留空则使用默认缓存目录"
                className="flex-1 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={async () => {
                  const p = await invoke<string | null>("pick_folder", {
                    title: "选择 VFS 缓存存放目录",
                  });
                  if (p) setCacheDir(p);
                }}
                className="shrink-0 rounded-lg border border-black/12 dark:border-white/12 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                浏览…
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
            保存高级设置
          </button>
        </div>
      </div>

      {/* Clean Uninstall & Residue Cleanup */}
      <div className="rounded-xl border border-rose-500/25 bg-white dark:bg-zinc-900 p-4 space-y-3 shadow-2xs">
        <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          <Trash2 className="h-4 w-4 text-rose-500" />
          卸载与零残留清理
        </div>
        <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
          安装版通过 Windows「应用和功能」卸载时会自动停止内核并清理缓存。如果你使用的是绿色单文件版，可先在此一键清理全部本地内核、VFS 缓存与自启项，退出后直接删除 `moeclone.exe` 即可做到零残留。
        </p>

        {storage && (
          <div className="grid grid-cols-3 gap-2 rounded-lg bg-black/[0.03] dark:bg-white/[0.04] p-2.5 text-[11px]">
            <div>
              <span className="text-zinc-500 dark:text-zinc-400">托管内核：</span>
              <span className="font-mono font-semibold text-zinc-800 dark:text-zinc-100">
                {formatBytes(storage.binBytes)}
              </span>
            </div>
            <div>
              <span className="text-zinc-500 dark:text-zinc-400">VFS 缓存：</span>
              <span className="font-mono font-semibold text-zinc-800 dark:text-zinc-100">
                {formatBytes(storage.cacheBytes)}
              </span>
            </div>
            <div>
              <span className="text-zinc-500 dark:text-zinc-400">配置文件：</span>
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
          <span>
            同时删除挂载配置与加密网盘凭据（config.toml 与 rclone.conf）
          </span>
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {overview?.winfsp.installed && overview.winfsp.wingetAvailable ? (
            <button
              type="button"
              onClick={() => void handleUninstallWinFsp()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-black/15 dark:border-white/15 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              title="WinFsp 为系统共享驱动，请确认无其他软件（如 SSHFS/Cryptomator）依赖后再卸载"
            >
              单独卸载 WinFsp 驱动（共享组件）
            </button>
          ) : (
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
              注：WinFsp 为系统共享驱动，默认不会随软件静默卸载
            </span>
          )}

          {!confirmCleanup ? (
            <button
              type="button"
              onClick={() => setConfirmCleanup(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 cursor-pointer"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              清理本地数据并退出
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmCleanup(false)}
                className="rounded-lg border border-black/10 dark:border-white/10 px-2.5 py-1.5 text-xs cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={cleaning}
                onClick={() => void handleCleanupAndQuit()}
                className="rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                {cleaning ? "正在清理…" : "确认清理并退出"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
