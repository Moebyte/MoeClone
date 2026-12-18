import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  CloudDownload,
  ExternalLink,
  FolderOpen,
  Github,
  Heart,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { AppConfig, RuntimeInfo } from "../types";
import { MoebyteBadge, MoeCloneIcon, MoeCloneWordmark } from "./BrandLogos";

interface UpdateResult {
  status: "idle" | "checking" | "up_to_date" | "available" | "error";
  latestVersion?: string;
  releaseUrl?: string;
  notes?: string;
  message?: string;
}

interface Props {
  config: AppConfig;
  runtime: RuntimeInfo | null;
  autoCheckOnMount?: boolean;
  onUpdate: (patch: Partial<AppConfig>) => Promise<void>;
}

function compareSemver(a: string, b: string): number {
  const pa = a
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  const pb = b
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

export const AboutPage: React.FC<Props> = ({
  config,
  runtime,
  autoCheckOnMount = false,
  onUpdate,
}) => {
  const [repoDraft, setRepoDraft] = useState(
    config.updateRepo || "Moebyte/MoeClone",
  );
  const [updateState, setUpdateState] = useState<UpdateResult>({
    status: "idle",
  });
  const autoCheckedRef = React.useRef(false);

  useEffect(() => {
    setRepoDraft(config.updateRepo || "Moebyte/MoeClone");
  }, [config.updateRepo]);

  useEffect(() => {
    if (autoCheckOnMount && !autoCheckedRef.current) {
      autoCheckedRef.current = true;
      void handleCheckUpdate();
    }
  }, [autoCheckOnMount]);

  const currentVersion = runtime?.version || "0.1.0";
  const repoSlug = (config.updateRepo || "Moebyte/MoeClone").trim();

  const openUrl = (url: string) => {
    invoke("open_external_url", { url }).catch(console.error);
  };

  const handleSaveRepo = () => {
    const cleaned = repoDraft
      .trim()
      .replace(/^https?:\/\/github\.com\//i, "")
      .replace(/\/+$/, "");
    void onUpdate({ updateRepo: cleaned || "Moebyte/MoeClone" });
  };

  const handleCheckUpdate = async () => {
    const targetRepo = (repoDraft.trim() || repoSlug)
      .replace(/^https?:\/\/github\.com\//i, "")
      .replace(/\/+$/, "");
    if (!targetRepo.includes("/")) {
      setUpdateState({
        status: "error",
        message: "仓库格式应为 用户名/仓库名（例如 Moebyte/MoeClone）",
      });
      return;
    }

    setUpdateState({ status: "checking" });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    try {
      const resp = await fetch(
        `https://api.github.com/repos/${targetRepo}/releases/latest`,
        {
          headers: { Accept: "application/vnd.github+json" },
          signal: controller.signal,
        },
      );
      clearTimeout(timer);

      if (resp.status === 404) {
        setUpdateState({
          status: "error",
          message: `尚未在 GitHub (${targetRepo}) 检测到已发布的 Release 版本`,
        });
        return;
      }
      if (!resp.ok) {
        setUpdateState({
          status: "error",
          message: `GitHub API 返回 HTTP ${resp.status}`,
        });
        return;
      }
      const data = await resp.json();
      const tag = String(data.tag_name || data.name || "");
      const url = String(
        data.html_url || `https://github.com/${targetRepo}/releases`,
      );
      if (compareSemver(tag, currentVersion) > 0) {
        setUpdateState({
          status: "available",
          latestVersion: tag,
          releaseUrl: url,
          notes: String(data.body || "").slice(0, 240),
        });
      } else {
        setUpdateState({
          status: "up_to_date",
          latestVersion: tag || `v${currentVersion}`,
          releaseUrl: url,
        });
      }
    } catch (e) {
      clearTimeout(timer);
      setUpdateState({
        status: "error",
        message: `检查更新失败: ${String(e)}`,
      });
    }
  };

  const cardCls =
    "rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-zinc-900 p-4 shadow-2xs";

  return (
    <div className="space-y-4">
      <div className={`${cardCls} flex items-center justify-between gap-4`}>
        <div className="flex items-center gap-3.5">
          <MoeCloneIcon className="h-12 w-12 shrink-0" />
          <div>
            <div className="flex items-center gap-2">
              <MoeCloneWordmark className="text-xl" />
              <span className="rounded-full bg-blue-500/12 px-2 py-0.5 text-xs font-semibold text-blue-600 dark:text-blue-400">
                v{currentVersion}
              </span>
              {runtime?.isPortable && (
                <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  便携模式
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              基于 Rust + Tauri v2 + rclone 的 Windows 10/11 轻量原生云盘挂载工具
            </p>
          </div>
        </div>
        <MoebyteBadge />
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div className={cardCls}>
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-700 dark:text-zinc-200">
            <Sparkles className="h-3.5 w-3.5 text-blue-500" />
            零常驻 WebView2
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            关闭界面即彻底释放前端子进程，托盘纯 Rust 守护，闲时极低内存。
          </p>
        </div>
        <div className={cardCls}>
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-700 dark:text-zinc-200">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
            内核解耦热更新
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            单 rclone rcd 托管多盘，支持 SHA256 校验、热替换、回滚与 Job Object 进程回收。
          </p>
        </div>
        <div className={cardCls}>
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-700 dark:text-zinc-200">
            <Heart className="h-3.5 w-3.5 text-rose-500" />
            开源免费零广告
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            支持 WebDAV / SFTP / S3 / OSS / R2 / OneDrive 等 70+ 协议，告别付费订阅。
          </p>
        </div>
      </div>

      <div className={cardCls}>
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">
              检查 MoeClone 软件更新
            </div>
            <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              查询 GitHub Releases 最新客户端版本（rclone 内核更新请在「内核与环境」页操作）
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleCheckUpdate()}
            disabled={updateState.status === "checking"}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${updateState.status === "checking" ? "animate-spin" : ""}`}
            />
            {updateState.status === "checking" ? "检查中…" : "检查更新"}
          </button>
        </div>

        <div className="mt-3 flex items-center gap-2">
          <input
            type="text"
            value={repoDraft}
            onChange={(e) => setRepoDraft(e.target.value)}
            onBlur={handleSaveRepo}
            placeholder="Moebyte/MoeClone"
            className="flex-1 rounded-lg border border-black/10 dark:border-white/10 bg-white/80 dark:bg-zinc-950/60 px-3 py-1.5 text-xs text-zinc-800 dark:text-zinc-100 outline-none focus:border-blue-500"
          />
          <button
            type="button"
            onClick={() => openUrl(`https://github.com/${repoSlug}`)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
          >
            <Github className="h-3.5 w-3.5" />
            GitHub
            <ExternalLink className="h-3 w-3 opacity-60" />
          </button>
        </div>

        {updateState.status === "up_to_date" && (
          <div className="mt-3 flex items-center gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            当前已是最新版本（{updateState.latestVersion}）
          </div>
        )}
        {updateState.status === "available" && (
          <div className="mt-3 flex items-center justify-between gap-3 rounded-lg bg-blue-500/10 px-3 py-2 text-xs text-blue-700 dark:text-blue-300">
            <div className="flex items-center gap-2">
              <CloudDownload className="h-4 w-4 shrink-0" />
              <span>发现新版本 {updateState.latestVersion}</span>
            </div>
            {updateState.releaseUrl && (
              <button
                type="button"
                onClick={() => openUrl(updateState.releaseUrl!)}
                className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700 cursor-pointer"
              >
                前往下载
              </button>
            )}
          </div>
        )}
        {updateState.status === "error" && (
          <div className="mt-3 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            {updateState.message}
          </div>
        )}
      </div>

      {runtime && (
        <div className={cardCls}>
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
              数据与配置目录
            </div>
            <button
              type="button"
              onClick={() =>
                invoke("open_in_explorer", { path: runtime.dataDir }).catch(
                  console.error,
                )
              }
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              打开目录
            </button>
          </div>
          <div className="mt-1.5 break-all font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
            {runtime.configPath}
          </div>
        </div>
      )}
    </div>
  );
};
