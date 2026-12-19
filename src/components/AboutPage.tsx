import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  CloudDownload,
  Download,
  ExternalLink,
  FolderOpen,
  Github,
  Heart,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { AppConfig, RuntimeInfo } from "../types";
import { useI18n } from "../i18n";
import { MoebyteBadge, MoeCloneIcon, MoeCloneWordmark } from "./BrandLogos";

interface UpdateResult {
  status:
    | "idle"
    | "checking"
    | "up_to_date"
    | "available"
    | "installing"
    | "installed"
    | "error";
  latestVersion?: string;
  releaseUrl?: string;
  assetName?: string;
  assetUrl?: string;
  checksumsUrl?: string;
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
  const { t } = useI18n();
  const [repoDraft, setRepoDraft] = useState(
    config.updateRepo || "Moebyte/MoeClone",
  );
  const [mirrorDraft, setMirrorDraft] = useState(config.updateMirror || "");
  const [updateState, setUpdateState] = useState<UpdateResult>({
    status: "idle",
  });
  const autoCheckedRef = React.useRef(false);

  useEffect(() => {
    setRepoDraft(config.updateRepo || "Moebyte/MoeClone");
  }, [config.updateRepo]);

  useEffect(() => {
    setMirrorDraft(config.updateMirror || "");
  }, [config.updateMirror]);

  useEffect(() => {
    if (autoCheckOnMount && !autoCheckedRef.current) {
      autoCheckedRef.current = true;
      void handleCheckUpdate();
    }
  }, [autoCheckOnMount]);

  const currentVersion = runtime?.version || "0.4.0";
  const repoSlug = (config.updateRepo || "Moebyte/MoeClone").trim();

  const openUrl = (url: string) => {
    invoke("open_external_url", { url }).catch(console.error);
  };

  const handleSaveRepoSettings = () => {
    const cleaned = repoDraft
      .trim()
      .replace(/^https?:\/\/github\.com\//i, "")
      .replace(/\/+$/, "");
    void onUpdate({
      updateRepo: cleaned || "Moebyte/MoeClone",
      updateMirror: mirrorDraft.trim(),
    });
  };

  const handleCheckUpdate = async () => {
    const targetRepo = (repoDraft.trim() || repoSlug)
      .replace(/^https?:\/\/github\.com\//i, "")
      .replace(/\/+$/, "");
    if (!targetRepo.includes("/")) {
      setUpdateState({
        status: "error",
        message: t.about.invalidRepo,
      });
      return;
    }

    setUpdateState({ status: "checking" });
    let rt = runtime;
    if (!rt) {
      try {
        rt = await invoke<RuntimeInfo>("get_runtime_info");
      } catch {
        rt = null;
      }
    }
    const activeVer = rt?.version || currentVersion;
    const isPortable = Boolean(rt?.isPortable);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);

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
      const data = (await resp.json()) as {
        tag_name?: string;
        name?: string;
        html_url?: string;
        body?: string;
        assets?: { name?: string; browser_download_url?: string }[];
      };
      const tag = String(data.tag_name || data.name || "").trim();
      const url = String(
        data.html_url || `https://github.com/${targetRepo}/releases`,
      );
      if (compareSemver(tag, activeVer) > 0) {
        const assets = data.assets || [];
        const sumsAsset = assets.find((a) => a.name === "SHA256SUMS.txt");
        const pkgAsset = assets.find((a) => {
          const n = (a.name || "").toLowerCase();
          return isPortable ? n.endsWith("_portable.zip") : n.endsWith("-setup.exe");
        });
        setUpdateState({
          status: "available",
          latestVersion: tag,
          releaseUrl: url,
          assetName: pkgAsset?.name,
          assetUrl: pkgAsset?.browser_download_url,
          checksumsUrl: sumsAsset?.browser_download_url,
          notes: String(data.body || "").slice(0, 260),
        });
      } else {
        setUpdateState({
          status: "up_to_date",
          latestVersion: tag || `v${activeVer}`,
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

  const handleInstallUpdate = async () => {
    if (
      !updateState.assetName ||
      !updateState.assetUrl ||
      !updateState.checksumsUrl
    ) {
      return;
    }
    setUpdateState((prev) => ({
      ...prev,
      status: "installing",
      message: t.about.installingMsg,
    }));
    try {
      await invoke("install_release_update", {
        request: {
          assetName: updateState.assetName,
          assetUrl: updateState.assetUrl,
          checksumsUrl: updateState.checksumsUrl,
          mirrorPrefix: mirrorDraft.trim(),
          isPortable: Boolean(runtime?.isPortable),
        },
      });
      setUpdateState((prev) => ({
        ...prev,
        status: "installed",
        message: t.about.installedMsg,
      }));
    } catch (e) {
      setUpdateState((prev) => ({
        ...prev,
        status: "error",
        message: String(e),
      }));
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
              <span className="rounded-full bg-blue-500/12 px-2.5 py-0.5 text-xs font-semibold text-blue-600 dark:text-blue-400">
                v{currentVersion}
              </span>
              <span className="rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                {runtime?.isPortable ? t.about.portableMode : t.about.installedMode}
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              {t.about.subtitle}
            </p>
          </div>
        </div>
        <MoebyteBadge />
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div className={cardCls}>
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-800 dark:text-zinc-200">
            <Sparkles className="h-3.5 w-3.5 text-blue-500" />
            {t.about.f1Title}
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            {t.about.f1Desc}
          </p>
        </div>
        <div className={cardCls}>
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-800 dark:text-zinc-200">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
            {t.about.f2Title}
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            {t.about.f2Desc}
          </p>
        </div>
        <div className={cardCls}>
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-800 dark:text-zinc-200">
            <Heart className="h-3.5 w-3.5 text-rose-500" />
            {t.about.f3Title}
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            {t.about.f3Desc}
          </p>
        </div>
      </div>

      <div className={cardCls}>
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[15px] font-semibold text-zinc-900 dark:text-zinc-100">
              {t.about.updateTitle}
            </div>
            <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              {t.about.updateDesc(Boolean(runtime?.isPortable))}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleCheckUpdate()}
            disabled={
              updateState.status === "checking" ||
              updateState.status === "installing"
            }
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${updateState.status === "checking" ? "animate-spin" : ""}`}
            />
            {updateState.status === "checking" ? t.about.checkingBtn : t.about.checkBtn}
          </button>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={repoDraft}
              onChange={(e) => setRepoDraft(e.target.value)}
              onBlur={handleSaveRepoSettings}
              placeholder="Moebyte/MoeClone"
              className="flex-1 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
            />
            <button
              type="button"
              onClick={() => openUrl(`https://github.com/${repoSlug}`)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-black/12 dark:border-white/12 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
            >
              <Github className="h-3.5 w-3.5" />
              GitHub
              <ExternalLink className="h-3 w-3 opacity-60" />
            </button>
          </div>
          <input
            type="text"
            value={mirrorDraft}
            onChange={(e) => setMirrorDraft(e.target.value)}
            onBlur={handleSaveRepoSettings}
            placeholder={t.about.mirrorPlaceholder}
            className="rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
          />
        </div>

        {updateState.status === "up_to_date" && (
          <div className="mt-3 flex items-center gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {t.about.upToDate(updateState.latestVersion || "")}
          </div>
        )}
        {updateState.status === "available" && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-500/25 bg-blue-500/10 px-3.5 py-2.5 text-xs text-blue-800 dark:text-blue-200">
            <div className="flex items-center gap-2">
              <CloudDownload className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
              <div>
                <div className="font-semibold">
                  {t.about.available(updateState.latestVersion || "")}
                </div>
                {updateState.assetName && (
                  <div className="mt-0.5 font-mono text-[11px] opacity-80">
                    {t.about.matchedPkg(updateState.assetName)}
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {updateState.assetUrl && updateState.checksumsUrl && (
                <button
                  type="button"
                  onClick={() => void handleInstallUpdate()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  {t.about.installNow}
                </button>
              )}
              {updateState.releaseUrl && (
                <button
                  type="button"
                  onClick={() => openUrl(updateState.releaseUrl!)}
                  className="rounded-lg border border-blue-500/30 px-2.5 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-500/10 cursor-pointer"
                >
                  {t.about.releasePage}
                </button>
              )}
            </div>
          </div>
        )}
        {(updateState.status === "installing" ||
          updateState.status === "installed") && (
          <div className="mt-3 flex items-center gap-2 rounded-lg bg-blue-500/10 px-3 py-2 text-xs text-blue-700 dark:text-blue-300">
            <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
            <span>{updateState.message}</span>
          </div>
        )}
        {updateState.status === "error" && (
          <div className="mt-3 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
            {updateState.message}
          </div>
        )}
      </div>

      {runtime && (
        <div className={cardCls}>
          <div className="flex items-center justify-between">
            <div className="text-[13px] font-semibold text-zinc-800 dark:text-zinc-200">
              {t.about.dataDirTitle}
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
              {t.about.openDir}
            </button>
          </div>
          <div className="mt-1.5 break-all font-mono text-xs text-zinc-500 dark:text-zinc-400">
            {runtime.configPath}
          </div>
        </div>
      )}
    </div>
  );
};
