import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  Cloud,
  Cpu,
  Download,
  HardDrive,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import type { AppConfig, EngineOverview } from "../types";
import { useI18n } from "../i18n";

interface Props {
  config: AppConfig;
  overview: EngineOverview | null;
  remotesCount: number;
  accentColor: string;
  onUpdateConfig: (patch: Partial<AppConfig>) => Promise<void>;
  onJumpTab: (tab: "mounts" | "sync" | "remotes" | "engine" | "settings" | "about") => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  onClose: () => void;
}

export const OnboardingWizard: React.FC<Props> = ({
  config,
  overview,
  remotesCount,
  accentColor,
  onUpdateConfig,
  onJumpTab,
  onRefresh,
  onNotify,
  onClose,
}) => {
  const { t } = useI18n();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [installingWf, setInstallingWf] = useState(false);
  const [downloadingEngine, setDownloadingEngine] = useState(false);

  const winfspOk = Boolean(overview?.winfsp.installed);
  const rcloneOk = Boolean(overview?.rcloneExists);

  const handleInstallWinFsp = async () => {
    setInstallingWf(true);
    try {
      const res = await invoke<{ message: string }>("install_winfsp");
      onNotify(res.message);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setInstallingWf(false);
    }
  };

  const handleDownloadEngine = async () => {
    setDownloadingEngine(true);
    try {
      await invoke("start_engine_download");
      onNotify(t.onboarding.rcloneOpenEngine);
      await onUpdateConfig({ onboardingCompleted: true });
      onClose();
      onJumpTab("engine");
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setDownloadingEngine(false);
    }
  };

  const handleFinish = async (targetTab?: "remotes" | "mounts") => {
    await onUpdateConfig({ onboardingCompleted: true });
    onClose();
    if (targetTab) onJumpTab(targetTab);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs">
      <div className="w-full max-w-xl rounded-2xl border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-900 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.06] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <span
              style={{ backgroundColor: `${accentColor}1a`, color: accentColor }}
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
            >
              <Sparkles className="h-3 w-3" />
              {t.onboarding.badge}
            </span>
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              {t.onboarding.stepLabel(step, 3)}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleFinish()}
            className="rounded-lg p-1 text-zinc-400 hover:bg-black/5 dark:hover:bg-white/10 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Step Indicator */}
        <div className="flex gap-1.5 px-6 pt-4">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              style={n <= step ? { backgroundColor: accentColor } : undefined}
              className={`h-1.5 flex-1 rounded-full transition-colors ${
                n <= step ? "" : "bg-black/[0.08] dark:bg-white/[0.08]"
              }`}
            />
          ))}
        </div>

        {/* Body */}
        <div className="px-6 py-5 space-y-4">
          {step === 1 && (
            <>
              <div>
                <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                  {t.onboarding.s1Title}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {t.onboarding.s1Desc}
                </p>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-black/[0.08] dark:border-white/[0.08] p-3.5">
                  <div className="flex items-center gap-3">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        winfspOk
                          ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                          : "bg-amber-500/12 text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      {winfspOk ? (
                        <CheckCircle2 className="h-5 w-5" />
                      ) : (
                        <HardDrive className="h-5 w-5" />
                      )}
                    </div>
                    <div>
                      <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {t.onboarding.winfspTitle}
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            winfspOk
                              ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                              : "bg-amber-500/12 text-amber-700 dark:text-amber-300"
                          }`}
                        >
                          {winfspOk ? t.common.installed : t.common.missing}
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                        {winfspOk ? t.onboarding.winfspOk : t.onboarding.winfspNeed}
                      </div>
                    </div>
                  </div>
                  {!winfspOk && (
                    <button
                      type="button"
                      disabled={installingWf}
                      onClick={() => void handleInstallWinFsp()}
                      style={{ backgroundColor: accentColor }}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {t.onboarding.winfspBtn}
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-black/[0.08] dark:border-white/[0.08] p-3.5">
                  <div className="flex items-center gap-3">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        rcloneOk
                          ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                          : "bg-amber-500/12 text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      {rcloneOk ? (
                        <CheckCircle2 className="h-5 w-5" />
                      ) : (
                        <Cpu className="h-5 w-5" />
                      )}
                    </div>
                    <div>
                      <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {t.onboarding.rcloneTitle}
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            rcloneOk
                              ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                              : "bg-amber-500/12 text-amber-700 dark:text-amber-300"
                          }`}
                        >
                          {rcloneOk ? t.common.ready : t.common.missing}
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                        {rcloneOk ? t.onboarding.rcloneOk : t.onboarding.rcloneNeed}
                      </div>
                    </div>
                  </div>
                  {!rcloneOk && (
                    <button
                      type="button"
                      disabled={downloadingEngine}
                      onClick={() => void handleDownloadEngine()}
                      style={{ backgroundColor: accentColor }}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {t.onboarding.rcloneBtn}
                    </button>
                  )}
                </div>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div>
                <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                  {t.onboarding.s2Title}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {t.onboarding.s2Desc}
                </p>
              </div>

              <div className="rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03] p-4 space-y-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/12 text-blue-600 dark:text-blue-400">
                    <Cloud className="h-5 w-5" />
                  </div>
                  <div className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
                    {remotesCount > 0
                      ? t.onboarding.s2Ready(remotesCount)
                      : t.onboarding.s2Hint}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleFinish("remotes")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3.5 py-2 text-xs font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-500/15 cursor-pointer"
                >
                  <Cloud className="h-3.5 w-3.5" />
                  {t.onboarding.s2Action}
                </button>
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <div>
                <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                  {t.onboarding.s3Title}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {t.onboarding.s3Desc}
                </p>
              </div>

              <label className="flex items-start gap-3 rounded-xl border border-black/[0.08] dark:border-white/[0.08] p-3.5 cursor-pointer hover:bg-black/[0.02] dark:hover:bg-white/[0.03]">
                <input
                  type="checkbox"
                  checked={config.explorerMenu}
                  onChange={(e) =>
                    void onUpdateConfig({ explorerMenu: e.target.checked })
                  }
                  className="mt-0.5 rounded accent-blue-600"
                />
                <div>
                  <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {t.onboarding.explorerOptTitle}
                  </div>
                  <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    {t.onboarding.explorerOptDesc}
                  </div>
                </div>
              </label>

              <div className="flex items-start gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/8 p-3.5">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div>
                  <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                    {t.onboarding.safetyTitle}
                  </div>
                  <div className="mt-0.5 text-xs text-emerald-700/85 dark:text-emerald-300/85">
                    {t.onboarding.safetyDesc}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-black/[0.06] dark:border-white/[0.06] px-6 py-3.5 bg-black/[0.015] dark:bg-white/[0.02]">
          <button
            type="button"
            onClick={() => void handleFinish()}
            className="text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
          >
            {t.common.skip}
          </button>

          <div className="flex items-center gap-2">
            {step > 1 && (
              <button
                type="button"
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                className="rounded-lg border border-black/12 dark:border-white/12 px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                {t.common.prev}
              </button>
            )}
            {step < 3 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
                style={{ backgroundColor: accentColor }}
                className="rounded-lg px-4 py-1.5 text-xs font-medium text-white hover:opacity-90 cursor-pointer"
              >
                {t.common.next}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleFinish("mounts")}
                style={{ backgroundColor: accentColor }}
                className="rounded-lg px-4 py-1.5 text-xs font-medium text-white hover:opacity-90 cursor-pointer"
              >
                {t.common.finish}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
