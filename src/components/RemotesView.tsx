import React, { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  Cloud,
  ExternalLink,
  FileUp,
  HardDrive,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  Server,
  Trash2,
  Wifi,
  X,
} from "lucide-react";
import type {
  EngineOverview,
  OAuthTaskState,
  ProviderSummary,
  RemoteEntry,
} from "../types";

interface Props {
  overview: EngineOverview | null;
  remotes: RemoteEntry[];
  accentColor: string;
  onRefresh: () => Promise<void>;
  onCreateMountForRemote: (remoteName: string) => void;
  onJumpEngine: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

interface QuickField {
  key: string;
  label: string;
  placeholder?: string;
  password?: boolean;
  defaultValue?: string;
  required?: boolean;
}

interface QuickPreset {
  id: string;
  title: string;
  subtitle: string;
  rcloneType: string;
  oauth?: boolean;
  fixedParams?: Record<string, string>;
  fields: QuickField[];
}

const QUICK_PRESETS: QuickPreset[] = [
  {
    id: "webdav",
    title: "WebDAV / AList / NAS",
    subtitle: "AList、OpenList、群晖、飞牛、Nextcloud 等",
    rcloneType: "webdav",
    fields: [
      {
        key: "url",
        label: "WebDAV 地址",
        placeholder: "http://127.0.0.1:5244/dav 或 https://nas.example.com/dav",
        required: true,
      },
      {
        key: "vendor",
        label: "服务端类型",
        placeholder: "other / nextcloud / owncloud / sharepoint",
        defaultValue: "other",
      },
      { key: "user", label: "用户名", placeholder: "admin" },
      { key: "pass", label: "密码", password: true, placeholder: "输入密码（自动加密存储）" },
    ],
  },
  {
    id: "sftp",
    title: "SFTP / SSH 服务器",
    subtitle: "Linux VPS、群晖 SSH、开发机文件挂载",
    rcloneType: "sftp",
    fields: [
      { key: "host", label: "主机地址", placeholder: "192.168.1.100 或 example.com", required: true },
      { key: "port", label: "端口", defaultValue: "22", placeholder: "22" },
      { key: "user", label: "用户名", placeholder: "root", required: true },
      { key: "pass", label: "密码（若用密钥可留空）", password: true },
      { key: "key_file", label: "私钥路径（可选）", placeholder: "C:\\Users\\xxx\\.ssh\\id_ed25519" },
    ],
  },
  {
    id: "s3",
    title: "S3 / R2 / 阿里云 OSS / 腾讯云 COS",
    subtitle: "任意 S3 兼容对象存储",
    rcloneType: "s3",
    fields: [
      {
        key: "provider",
        label: "服务商 Provider",
        defaultValue: "Other",
        placeholder: "Cloudflare / Alibaba / TencentCOS / Minio / AWS / Other",
      },
      {
        key: "endpoint",
        label: "Endpoint 接入点",
        placeholder: "https://xxx.r2.cloudflarestorage.com 或 oss-cn-hangzhou.aliyuncs.com",
        required: true,
      },
      { key: "access_key_id", label: "Access Key ID", required: true },
      { key: "secret_access_key", label: "Secret Access Key", password: true, required: true },
      { key: "region", label: "区域 Region（可选）", placeholder: "auto / us-east-1 / cn-hangzhou" },
    ],
  },
  {
    id: "smb",
    title: "SMB / 局域网共享",
    subtitle: "Windows 共享、Samba、局域网 NAS",
    rcloneType: "smb",
    fields: [
      { key: "host", label: "主机地址", placeholder: "192.168.1.10", required: true },
      { key: "user", label: "用户名", placeholder: "guest 或用户名" },
      { key: "pass", label: "密码", password: true },
    ],
  },
  {
    id: "ftp",
    title: "FTP / FTPS",
    subtitle: "传统 FTP 文件服务器",
    rcloneType: "ftp",
    fields: [
      { key: "host", label: "主机地址", placeholder: "ftp.example.com", required: true },
      { key: "port", label: "端口", defaultValue: "21" },
      { key: "user", label: "用户名", defaultValue: "anonymous" },
      { key: "pass", label: "密码", password: true },
    ],
  },
  {
    id: "onedrive",
    title: "Microsoft OneDrive",
    subtitle: "浏览器一键 OAuth 登录授权",
    rcloneType: "onedrive",
    oauth: true,
    fields: [
      {
        key: "token",
        label: "OAuth Token（点击下方按钮自动获取）",
        placeholder: "{\"access_token\":...}",
        required: true,
      },
      {
        key: "drive_type",
        label: "网盘类型",
        defaultValue: "personal",
        placeholder: "personal / business / sharepoint",
      },
    ],
  },
  {
    id: "drive",
    title: "Google Drive",
    subtitle: "浏览器一键 OAuth 登录授权",
    rcloneType: "drive",
    oauth: true,
    fields: [
      {
        key: "token",
        label: "OAuth Token（点击下方按钮自动获取）",
        placeholder: "{\"access_token\":...}",
        required: true,
      },
      {
        key: "scope",
        label: "权限范围",
        defaultValue: "drive",
        placeholder: "drive / drive.readonly",
      },
    ],
  },
  {
    id: "dropbox",
    title: "Dropbox",
    subtitle: "浏览器一键 OAuth 登录授权",
    rcloneType: "dropbox",
    oauth: true,
    fields: [
      {
        key: "token",
        label: "OAuth Token（点击下方按钮自动获取）",
        placeholder: "{\"access_token\":...}",
        required: true,
      },
    ],
  },
];

export const RemotesView: React.FC<Props> = ({
  overview,
  remotes,
  accentColor,
  onRefresh,
  onCreateMountForRemote,
  onJumpEngine,
  onNotify,
}) => {
  const [testingName, setTestingName] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardMode, setWizardMode] = useState<"quick" | "all">("quick");
  const [selectedPreset, setSelectedPreset] = useState<QuickPreset>(
    QUICK_PRESETS[0],
  );
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [providerQuery, setProviderQuery] = useState("");
  const [selectedProvider, setSelectedProvider] =
    useState<ProviderSummary | null>(null);
  const [showAdvancedOpts, setShowAdvancedOpts] = useState(false);

  const [remoteName, setRemoteName] = useState("");
  const [params, setParams] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [oauthState, setOauthState] = useState<OAuthTaskState | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importing, setImporting] = useState(false);

  // 轮询 OAuth 状态
  useEffect(() => {
    if (!wizardOpen || oauthState?.status !== "running") return;
    const timer = setInterval(async () => {
      try {
        const st = await invoke<OAuthTaskState>("get_oauth_status");
        setOauthState(st);
        if (st.status === "done" && st.tokenJson) {
          setParams((prev) => ({ ...prev, token: st.tokenJson! }));
          onNotify("OAuth 授权成功，Token 已自动填入！");
        }
      } catch {
        // ignore
      }
    }, 800);
    return () => clearInterval(timer);
  }, [wizardOpen, oauthState?.status, onNotify]);

  const loadAllProviders = async () => {
    if (providers.length > 0) return;
    setLoadingProviders(true);
    try {
      const list = await invoke<ProviderSummary[]>("list_providers");
      setProviders(list);
      if (list.length > 0 && !selectedProvider) {
        setSelectedProvider(list[0]);
      }
    } catch (e) {
      onNotify(`获取全部协议列表失败: ${String(e)}`, true);
    } finally {
      setLoadingProviders(false);
    }
  };

  const applyPresetDefaults = (preset: QuickPreset) => {
    setSelectedPreset(preset);
    const next: Record<string, string> = { ...(preset.fixedParams || {}) };
    for (const f of preset.fields) {
      if (f.defaultValue) next[f.key] = f.defaultValue;
    }
    setParams(next);
    setOauthState(null);
  };

  const openWizard = () => {
    setWizardMode("quick");
    setRemoteName("");
    applyPresetDefaults(QUICK_PRESETS[0]);
    setWizardOpen(true);
  };

  const handleStartOAuth = async (rcloneType: string) => {
    try {
      await invoke("reset_oauth_status");
      await invoke("start_oauth", { remoteType: rcloneType });
      setOauthState({
        status: "running",
        remoteType: rcloneType,
        tokenJson: null,
        authUrl: null,
        message: "正在拉起系统浏览器进行授权，请在浏览器中点击允许…",
      });
    } catch (e) {
      onNotify(String(e), true);
    }
  };

  const handleCreateRemote = async () => {
    const cleanName = remoteName.trim();
    if (!cleanName) {
      onNotify("请输入存储源名称（如 my_nas，建议使用英文字母/数字）", true);
      return;
    }
    const rType =
      wizardMode === "quick"
        ? selectedPreset.rcloneType
        : selectedProvider?.name || "";
    if (!rType) {
      onNotify("请选择协议类型", true);
      return;
    }

    const cleanedParams: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) {
      if (v.trim() !== "") cleanedParams[k] = v.trim();
    }

    setSaving(true);
    try {
      await invoke("create_remote", {
        name: cleanName,
        remoteType: rType,
        params: cleanedParams,
      });
      setWizardOpen(false);
      onNotify(`存储源「${cleanName}」创建成功！`);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setSaving(false);
    }
  };

  const handleTestRemote = async (name: string) => {
    setTestingName(name);
    try {
      const res = await invoke<{ entryCount: number }>("test_remote", {
        name,
        subPath: "",
      });
      onNotify(`连接「${name}」成功！根目录共检测到 ${res.entryCount} 个项目`);
    } catch (e) {
      onNotify(`连接「${name}」失败: ${String(e)}`, true);
    } finally {
      setTestingName(null);
    }
  };

  const handleDeleteRemote = async (name: string) => {
    try {
      await invoke("delete_remote", { name });
      onNotify(`已删除存储源「${name}」`);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    }
  };

  const handleImportConf = async () => {
    if (!importText.trim()) return;
    setImporting(true);
    try {
      await invoke("import_rclone_conf", { content: importText });
      setImportOpen(false);
      setImportText("");
      onNotify("已导入 rclone.conf 配置！");
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setImporting(false);
    }
  };

  const filteredProviders = useMemo(() => {
    const q = providerQuery.trim().toLowerCase();
    if (!q) return providers;
    return providers.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q),
    );
  }, [providers, providerQuery]);

  const cardCls =
    "rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-zinc-900 shadow-2xs";

  if (overview && !overview.rcloneExists) {
    return (
      <div
        className={`${cardCls} flex flex-col items-center justify-center py-16 text-center`}
      >
        <Cloud className="h-10 w-10 text-blue-500/70" />
        <div className="mt-3 text-sm font-semibold text-zinc-800 dark:text-zinc-100">
          请先安装 rclone 内核
        </div>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          安装并启动内核后，即可添加 WebDAV、SFTP、S3、OneDrive 等 70+ 种存储源。
        </p>
        <button
          type="button"
          onClick={onJumpEngine}
          className="mt-4 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700 cursor-pointer"
        >
          前往安装内核
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">
            云端与服务器存储源
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            密码由 rclone 自动加密写入本地配置，支持一键导入已有 rclone.conf
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
          >
            <FileUp className="h-3.5 w-3.5" />
            导入 rclone.conf
          </button>
          <button
            type="button"
            onClick={openWizard}
            style={{ backgroundColor: accentColor }}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white shadow-xs hover:opacity-90 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            添加存储源
          </button>
        </div>
      </div>

      {remotes.length === 0 ? (
        <div
          className={`${cardCls} flex flex-col items-center justify-center py-14 text-center`}
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-500/12 text-blue-600 dark:text-blue-400">
            <Server className="h-6 w-6" />
          </div>
          <div className="mt-3 text-sm font-semibold text-zinc-800 dark:text-zinc-100">
            暂无已添加的存储源
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            支持 WebDAV / AList / SFTP / S3 / OSS / R2 / OneDrive / Google Drive 等 70+ 协议
          </p>
          <button
            type="button"
            onClick={openWizard}
            style={{ backgroundColor: accentColor }}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            添加第一个存储源
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {remotes.map((r) => {
            const endpointPreview =
              r.params.url ||
              r.params.endpoint ||
              r.params.host ||
              r.params.provider ||
              r.params.drive_type ||
              "已配置凭据";
            return (
              <div
                key={r.name}
                className={`${cardCls} flex items-center justify-between gap-4 px-4 py-3.5`}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-500/12 text-blue-600 dark:text-blue-400">
                    <Cloud className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {r.name}
                      </span>
                      <span className="rounded-md bg-zinc-500/12 px-2 py-0.5 font-mono text-[11px] font-medium uppercase text-zinc-600 dark:text-zinc-300">
                        {r.remoteType}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                      {endpointPreview}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={testingName === r.name}
                    onClick={() => void handleTestRemote(r.name)}
                    className="inline-flex items-center gap-1 rounded-lg border border-black/10 dark:border-white/10 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer disabled:opacity-50"
                  >
                    {testingName === r.name ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Wifi className="h-3.5 w-3.5 text-emerald-500" />
                    )}
                    测试连接
                  </button>
                  <button
                    type="button"
                    onClick={() => onCreateMountForRemote(r.name)}
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-600/12 px-2.5 py-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-600/20 cursor-pointer"
                  >
                    <HardDrive className="h-3.5 w-3.5" />
                    创建挂载
                  </button>
                  <button
                    type="button"
                    title="删除存储源"
                    onClick={() => void handleDeleteRemote(r.name)}
                    className="rounded-lg p-2 text-zinc-400 hover:bg-rose-500/10 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add Remote Wizard Modal */}
      {wizardOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.08] px-5 py-3.5">
              <div className="flex items-center gap-3">
                <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  添加存储源
                </span>
                <div className="inline-flex rounded-lg bg-black/5 dark:bg-white/5 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setWizardMode("quick")}
                    className={`rounded-md px-2.5 py-1 cursor-pointer ${
                      wizardMode === "quick"
                        ? "bg-white dark:bg-zinc-800 font-medium shadow-xs"
                        : "text-zinc-500"
                    }`}
                  >
                    高频精选向导
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setWizardMode("all");
                      setParams({});
                      void loadAllProviders();
                    }}
                    className={`rounded-md px-2.5 py-1 cursor-pointer ${
                      wizardMode === "all"
                        ? "bg-white dark:bg-zinc-800 font-medium shadow-xs"
                        : "text-zinc-500"
                    }`}
                  >
                    全部 70+ 协议
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setWizardOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-1 min-h-0 overflow-hidden text-xs">
              {/* Left protocol picker */}
              <div className="w-56 shrink-0 border-r border-black/[0.06] dark:border-white/[0.08] overflow-y-auto p-2.5 space-y-1">
                {wizardMode === "quick" ? (
                  QUICK_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => applyPresetDefaults(p)}
                      className={`w-full rounded-xl px-3 py-2 text-left transition-colors cursor-pointer ${
                        selectedPreset.id === p.id
                          ? "bg-blue-500/12 text-blue-700 dark:text-blue-300"
                          : "hover:bg-black/5 dark:hover:bg-white/5 text-zinc-700 dark:text-zinc-300"
                      }`}
                    >
                      <div className="font-semibold">{p.title}</div>
                      <div className="mt-0.5 line-clamp-1 text-[10px] opacity-70">
                        {p.subtitle}
                      </div>
                    </button>
                  ))
                ) : (
                  <>
                    <div className="relative mb-2">
                      <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-400" />
                      <input
                        type="text"
                        value={providerQuery}
                        onChange={(e) => setProviderQuery(e.target.value)}
                        placeholder="搜索协议 (如 crypt, b2…)"
                        className="w-full rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-950 py-1.5 pl-8 pr-2 text-xs outline-none focus:border-blue-500"
                      />
                    </div>
                    {loadingProviders ? (
                      <div className="py-8 text-center text-zinc-400">
                        正在从 rclone 读取全部协议…
                      </div>
                    ) : (
                      filteredProviders.map((p) => (
                        <button
                          key={p.name}
                          type="button"
                          onClick={() => {
                            setSelectedProvider(p);
                            setParams({});
                            setShowAdvancedOpts(false);
                          }}
                          className={`w-full rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                            selectedProvider?.name === p.name
                              ? "bg-blue-500/12 text-blue-700 dark:text-blue-300"
                              : "hover:bg-black/5 dark:hover:bg-white/5 text-zinc-700 dark:text-zinc-300"
                          }`}
                        >
                          <div className="font-mono text-xs font-semibold">{p.name}</div>
                          <div className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                            {p.description}
                          </div>
                        </button>
                      ))
                    )}
                  </>
                )}
              </div>

              {/* Right fields form */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                <div>
                  <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                    存储源名称 <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={remoteName}
                    onChange={(e) => setRemoteName(e.target.value)}
                    placeholder="英文/数字/下划线，例如 alist、my_nas、r2"
                    className="w-full rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
                  />
                </div>

                {wizardMode === "quick" ? (
                  <>
                    {selectedPreset.oauth && (
                      <div className="rounded-xl border border-blue-500/25 bg-blue-500/8 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-blue-700 dark:text-blue-300">
                            <KeyRound className="h-4 w-4 shrink-0" />
                            <span className="font-medium">
                              浏览器 OAuth 快捷授权
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={oauthState?.status === "running"}
                            onClick={() =>
                              void handleStartOAuth(selectedPreset.rcloneType)
                            }
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                          >
                            {oauthState?.status === "running" ? (
                              <RefreshCw className="h-3 w-3 animate-spin" />
                            ) : (
                              <ExternalLink className="h-3 w-3" />
                            )}
                            {oauthState?.status === "running"
                              ? "等待浏览器授权…"
                              : "一键浏览器授权"}
                          </button>
                        </div>
                        {oauthState && oauthState.status !== "idle" && (
                          <div className="mt-2 flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                            {oauthState.status === "done" && (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                            )}
                            <span>{oauthState.message}</span>
                          </div>
                        )}
                      </div>
                    )}

                    {selectedPreset.fields.map((f) => (
                      <div key={f.key}>
                        <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                          {f.label}{" "}
                          {f.required && (
                            <span className="text-rose-500">*</span>
                          )}
                        </label>
                        <input
                          type={f.password ? "password" : "text"}
                          value={params[f.key] ?? ""}
                          onChange={(e) =>
                            setParams({ ...params, [f.key]: e.target.value })
                          }
                          placeholder={f.placeholder}
                          className="w-full rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-950 px-3 py-1.5 text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
                        />
                      </div>
                    ))}
                  </>
                ) : selectedProvider ? (
                  <>
                    <div className="rounded-lg bg-black/[0.03] dark:bg-white/[0.04] px-3 py-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                      <span className="font-mono font-semibold text-zinc-800 dark:text-zinc-100">
                        {selectedProvider.name}
                      </span>{" "}
                      — {selectedProvider.description}
                    </div>
                    {selectedProvider.options
                      .filter((o) => showAdvancedOpts || !o.advanced)
                      .map((opt) => (
                        <div key={opt.name}>
                          <label className="mb-1 flex items-center justify-between font-medium text-zinc-700 dark:text-zinc-200">
                            <span>
                              <span className="font-mono">{opt.name}</span>
                              {opt.required && (
                                <span className="ml-1 text-rose-500">*</span>
                              )}
                            </span>
                            {opt.defaultStr && (
                              <span className="font-mono text-[10px] text-zinc-400">
                                默认: {opt.defaultStr}
                              </span>
                            )}
                          </label>
                          {opt.examples.length > 0 && !opt.isPassword ? (
                            <div className="space-y-1">
                              <input
                                type="text"
                                list={`ex-${selectedProvider.name}-${opt.name}`}
                                value={params[opt.name] ?? ""}
                                onChange={(e) =>
                                  setParams({
                                    ...params,
                                    [opt.name]: e.target.value,
                                  })
                                }
                                placeholder={opt.defaultStr || opt.help.split("\n")[0]}
                                className="w-full rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-950 px-3 py-1.5 text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
                              />
                              <datalist
                                id={`ex-${selectedProvider.name}-${opt.name}`}
                              >
                                {opt.examples.map((ex) => (
                                  <option key={ex.value} value={ex.value}>
                                    {ex.help}
                                  </option>
                                ))}
                              </datalist>
                            </div>
                          ) : (
                            <input
                              type={opt.isPassword ? "password" : "text"}
                              value={params[opt.name] ?? ""}
                              onChange={(e) =>
                                setParams({
                                  ...params,
                                  [opt.name]: e.target.value,
                                })
                              }
                              placeholder={opt.defaultStr || opt.help.split("\n")[0]}
                              className="w-full rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-950 px-3 py-1.5 text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
                            />
                          )}
                          <p className="mt-0.5 line-clamp-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                            {opt.help.split("\n")[0]}
                          </p>
                        </div>
                      ))}

                    <button
                      type="button"
                      onClick={() => setShowAdvancedOpts((v) => !v)}
                      className="text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {showAdvancedOpts
                        ? "收起高级参数"
                        : "显示全部高级参数…"}
                    </button>
                  </>
                ) : null}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-black/[0.06] dark:border-white/[0.08] px-5 py-3">
              <button
                type="button"
                onClick={() => setWizardOpen(false)}
                className="rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleCreateRemote()}
                className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {saving ? "保存中…" : "创建存储源"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import rclone.conf Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.08] px-5 py-3.5">
              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                导入 rclone.conf 配置
              </span>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5">
              <p className="mb-2 text-xs text-zinc-500 dark:text-zinc-400">
                将已有 `rclone.conf` 中的区块（如 `[alist]`）直接粘贴到下方，会安全追加到 MoeClone 配置中：
              </p>
              <textarea
                rows={8}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder={`[alist]\ntype = webdav\nurl = http://127.0.0.1:5244/dav\nvendor = other\nuser = admin\npass = ...`}
                className="w-full rounded-xl border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-950 p-3 font-mono text-xs text-zinc-800 dark:text-zinc-100 outline-none focus:border-blue-500"
              />
            </div>
            <div className="flex justify-end gap-2 border-t border-black/[0.06] dark:border-white/[0.08] px-5 py-3">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={importing || !importText.trim()}
                onClick={() => void handleImportConf()}
                className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {importing ? "导入中…" : "确认导入"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
