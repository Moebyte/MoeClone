import React, { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  Cloud,
  Download,
  Edit3,
  ExternalLink,
  FileUp,
  FolderOpen,
  HardDrive,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Server,
  Shield,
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
import { useI18n } from "../i18n";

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
    id: "123pan",
    title: "123云盘 WebDAV",
    subtitle: "官方 WebDAV 挂载（需在网页端开启应用密码）",
    rcloneType: "webdav",
    fixedParams: { vendor: "other" },
    fields: [
      {
        key: "url",
        label: "WebDAV 地址",
        defaultValue: "https://webdav.123pan.cn/webdav",
        placeholder: "https://webdav.123pan.cn/webdav",
        required: true,
      },
      { key: "user", label: "账号（手机号/邮箱）", placeholder: "123云盘账号", required: true },
      { key: "pass", label: "WebDAV 应用密码", password: true, placeholder: "网页端生成的应用密码（非登录密码）", required: true },
    ],
  },
  {
    id: "jianguoyun",
    title: "坚果云 WebDAV",
    subtitle: "官方 WebDAV 同步与文档挂载",
    rcloneType: "webdav",
    fixedParams: { vendor: "other" },
    fields: [
      {
        key: "url",
        label: "WebDAV 地址",
        defaultValue: "https://dav.jianguoyun.com/dav/",
        placeholder: "https://dav.jianguoyun.com/dav/",
        required: true,
      },
      { key: "user", label: "坚果云邮箱", placeholder: "注册邮箱", required: true },
      { key: "pass", label: "第三方应用密码", password: true, placeholder: "安全选项中生成的应用密码", required: true },
    ],
  },
  {
    id: "alist",
    title: "AList / OpenList",
    subtitle: "聚合夸克/阿里/115/百度网盘的 WebDAV 接口",
    rcloneType: "webdav",
    fixedParams: { vendor: "other" },
    fields: [
      {
        key: "url",
        label: "WebDAV 地址",
        defaultValue: "http://127.0.0.1:5244/dav",
        placeholder: "http://127.0.0.1:5244/dav",
        required: true,
      },
      { key: "user", label: "用户名", defaultValue: "admin", placeholder: "admin" },
      { key: "pass", label: "密码", password: true, placeholder: "输入 AList 密码（自动加密）" },
    ],
  },
  {
    id: "nas_webdav",
    title: "群晖 DSM / 飞牛 fnOS / NAS",
    subtitle: "局域网或公网 NAS 的 WebDAV 套件",
    rcloneType: "webdav",
    fixedParams: { vendor: "other" },
    fields: [
      {
        key: "url",
        label: "NAS WebDAV 地址",
        placeholder: "http://nas.local:5005 或 https://nas.example.com:5006",
        required: true,
      },
      { key: "user", label: "NAS 账号", placeholder: "用户名", required: true },
      { key: "pass", label: "NAS 密码", password: true, required: true },
    ],
  },
  {
    id: "webdav",
    title: "通用 WebDAV / Nextcloud",
    subtitle: "坚果云、Nextcloud、ownCloud、123云盘等",
    rcloneType: "webdav",
    fields: [
      {
        key: "url",
        label: "WebDAV 地址",
        placeholder: "https://dav.jianguoyun.com/dav/",
        required: true,
      },
      {
        key: "vendor",
        label: "服务端类型",
        defaultValue: "other",
        placeholder: "other / nextcloud / owncloud / sharepoint",
      },
      { key: "user", label: "用户名", placeholder: "账号或邮箱" },
      { key: "pass", label: "密码 / 应用专用密码", password: true },
    ],
  },
  {
    id: "r2",
    title: "Cloudflare R2",
    subtitle: "免流出费用的 S3 兼容对象存储",
    rcloneType: "s3",
    fixedParams: { provider: "Cloudflare", region: "auto", acl: "private" },
    fields: [
      {
        key: "endpoint",
        label: "R2 Endpoint",
        placeholder: "https://<ACCOUNT_ID>.r2.cloudflarestorage.com",
        required: true,
      },
      { key: "access_key_id", label: "Access Key ID", required: true },
      { key: "secret_access_key", label: "Secret Access Key", password: true, required: true },
    ],
  },
  {
    id: "oss",
    title: "阿里云 OSS",
    subtitle: "阿里云对象存储（S3 兼容模式）",
    rcloneType: "s3",
    fixedParams: { provider: "Alibaba" },
    fields: [
      {
        key: "endpoint",
        label: "OSS Endpoint",
        defaultValue: "oss-cn-hangzhou.aliyuncs.com",
        placeholder: "oss-cn-hangzhou.aliyuncs.com",
        required: true,
      },
      { key: "access_key_id", label: "AccessKey ID", required: true },
      { key: "secret_access_key", label: "AccessKey Secret", password: true, required: true },
    ],
  },
  {
    id: "cos",
    title: "腾讯云 COS",
    subtitle: "腾讯云对象存储（S3 兼容模式）",
    rcloneType: "s3",
    fixedParams: { provider: "TencentCOS" },
    fields: [
      {
        key: "endpoint",
        label: "COS Endpoint",
        defaultValue: "cos.ap-guangzhou.myqcloud.com",
        placeholder: "cos.ap-guangzhou.myqcloud.com",
        required: true,
      },
      { key: "access_key_id", label: "SecretId", required: true },
      { key: "secret_access_key", label: "SecretKey", password: true, required: true },
    ],
  },
  {
    id: "s3",
    title: "通用 S3 / MinIO / AWS",
    subtitle: "自建 MinIO、RustFS、AWS S3、Backblaze S3",
    rcloneType: "s3",
    fields: [
      {
        key: "provider",
        label: "服务商 Provider",
        defaultValue: "Other",
        placeholder: "Minio / AWS / Other",
      },
      {
        key: "endpoint",
        label: "Endpoint 接入点",
        placeholder: "http://127.0.0.1:9000",
        required: true,
      },
      { key: "access_key_id", label: "Access Key ID", required: true },
      { key: "secret_access_key", label: "Secret Access Key", password: true, required: true },
      { key: "region", label: "区域 Region（可选）", placeholder: "us-east-1" },
    ],
  },
  {
    id: "sftp",
    title: "SFTP / SSH 服务器",
    subtitle: "Linux VPS、群晖 SSH、开发机文件挂载",
    rcloneType: "sftp",
    fields: [
      { key: "host", label: "主机地址", placeholder: "nas.local 或 server.example.com", required: true },
      { key: "port", label: "端口", defaultValue: "22", placeholder: "22" },
      { key: "user", label: "用户名", placeholder: "root", required: true },
      { key: "pass", label: "密码（若用密钥可留空）", password: true },
      { key: "key_file", label: "私钥路径（可选）", placeholder: "%USERPROFILE%\\.ssh\\id_ed25519" },
    ],
  },
  {
    id: "smb",
    title: "SMB / 局域网共享",
    subtitle: "Windows 共享、Samba、局域网 NAS",
    rcloneType: "smb",
    fields: [
      { key: "host", label: "主机地址", placeholder: "nas.local 或主机名", required: true },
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

const SECRET_KEYS = new Set([
  "pass",
  "password",
  "password2",
  "secret_access_key",
  "token",
  "bearer_token",
]);

function normalizeUrlScheme(raw: string): string {
  const s = raw.trim();
  if (!s || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) {
    return s;
  }
  const lower = s.toLowerCase();
  const useHttp =
    lower.startsWith("localhost") ||
    lower.startsWith("127.0.0.1") ||
    lower.includes(":5244") ||
    lower.includes(":5005") ||
    lower.includes(":8080");
  return `${useHttp ? "http" : "https"}://${s}`;
}

export const RemotesView: React.FC<Props> = ({
  overview,
  remotes,
  accentColor,
  onRefresh,
  onCreateMountForRemote,
  onJumpEngine,
  onNotify,
}) => {
  const { t } = useI18n();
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

  // Edit existing remote modal
  const [editingRemote, setEditingRemote] = useState<RemoteEntry | null>(null);
  const [editParams, setEditParams] = useState<Record<string, string>>({});
  const [newParamKey, setNewParamKey] = useState("");
  const [newParamVal, setNewParamVal] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Crypt zero-knowledge vault wizard
  const [cryptOpen, setCryptOpen] = useState(false);
  const [cryptBaseRemote, setCryptBaseRemote] = useState("");
  const [cryptBasePath, setCryptBasePath] = useState("EncryptedVault");
  const [cryptName, setCryptName] = useState("");
  const [cryptPassword, setCryptPassword] = useState("");
  const [cryptSalt, setCryptSalt] = useState("");
  const [cryptFilenameEnc, setCryptFilenameEnc] = useState<
    "standard" | "obfuscate" | "off"
  >("standard");
  const [cryptDirEnc, setCryptDirEnc] = useState(true);
  const [savingCrypt, setSavingCrypt] = useState(false);

  // Import rclone.conf modal
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importing, setImporting] = useState(false);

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

  const openCryptWizard = () => {
    const firstNonCrypt =
      remotes.find((r) => r.remoteType !== "crypt")?.name ||
      remotes[0]?.name ||
      "";
    setCryptBaseRemote(firstNonCrypt);
    setCryptBasePath("EncryptedVault");
    setCryptName(firstNonCrypt ? `${firstNonCrypt}_crypt` : "my_vault");
    setCryptPassword("");
    setCryptSalt("");
    setCryptFilenameEnc("standard");
    setCryptDirEnc(true);
    setCryptOpen(true);
  };

  const openEditRemote = (r: RemoteEntry) => {
    setEditingRemote(r);
    const init: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.params)) {
      // 密码字段留空，用户输入新值才覆盖
      init[k] = SECRET_KEYS.has(k) ? "" : v;
    }
    setEditParams(init);
    setNewParamKey("");
    setNewParamVal("");
  };

  const handleSaveEditRemote = async () => {
    if (!editingRemote) return;
    const patch: Record<string, string> = {};
    for (const [k, v] of Object.entries(editParams)) {
      if (SECRET_KEYS.has(k) && v.trim() === "") {
        continue; // 保留原加密凭据
      }
      let val = v.trim();
      if (
        k === "url" &&
        (editingRemote.remoteType === "webdav" ||
          editingRemote.remoteType === "http")
      ) {
        val = normalizeUrlScheme(val);
      }
      patch[k] = val;
    }
    if (newParamKey.trim() && newParamVal.trim()) {
      patch[newParamKey.trim()] = newParamVal.trim();
    }
    setSavingEdit(true);
    try {
      await invoke("update_remote", {
        name: editingRemote.name,
        params: patch,
      });
      setEditingRemote(null);
      onNotify(`存储源「${editingRemote.name}」参数已更新`);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleCreateCrypt = async (mountAfter: boolean) => {
    const cleanName = cryptName.trim();
    if (!cryptBaseRemote) {
      onNotify("请先选择一个底层云盘存储源", true);
      return;
    }
    if (!cleanName) {
      onNotify("请输入加密存储源名称", true);
      return;
    }
    if (cryptPassword.length < 4) {
      onNotify("加密主密码长度请至少为 4 位", true);
      return;
    }

    const cleanSub = cryptBasePath.trim().replace(/^\/+|\/+$/g, "");
    const targetRemote = cleanSub
      ? `${cryptBaseRemote}:${cleanSub}`
      : `${cryptBaseRemote}:`;

    const cryptParams: Record<string, string> = {
      remote: targetRemote,
      password: cryptPassword,
      filename_encryption: cryptFilenameEnc,
      directory_name_encryption: cryptDirEnc ? "true" : "false",
    };
    if (cryptSalt.trim()) {
      cryptParams.password2 = cryptSalt;
    }

    setSavingCrypt(true);
    try {
      await invoke("create_remote", {
        name: cleanName,
        remoteType: "crypt",
        params: cryptParams,
      });
      setCryptOpen(false);
      onNotify(`透明加密存储源「${cleanName}」创建成功！`);
      await onRefresh();
      if (mountAfter) {
        onCreateMountForRemote(cleanName);
      }
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setSavingCrypt(false);
    }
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
      onNotify("请输入存储源名称（如 alist，建议使用英文字母/数字）", true);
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
      let val = v.trim();
      if (val === "") continue;
      if (k === "url" && (rType === "webdav" || rType === "http")) {
        val = normalizeUrlScheme(val);
      }
      cleanedParams[k] = val;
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

  const handlePickImportFile = async () => {
    const path = await invoke<string | null>("pick_file", {
      title: "选择已有 rclone.conf 配置文件",
      filterName: "rclone 配置文件 (*.conf)",
      filterSpec: "*.conf",
    });
    if (!path) return;
    try {
      const text = await invoke<string>("read_text_file", { path });
      setImportText(text);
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

  const handleExportConf = async () => {
    try {
      const savedPath = await invoke<string | null>("save_rclone_conf_as");
      if (savedPath) {
        onNotify(`配置已导出至 ${savedPath}`);
      }
    } catch (e) {
      onNotify(String(e), true);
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
        <div className="mt-3 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {t.remotes.title}
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            {t.remotes.desc}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
          >
            <FileUp className="h-3.5 w-3.5 shrink-0" />
            {t.remotes.importBtn}
          </button>
          {remotes.length > 0 && (
            <button
              type="button"
              onClick={() => void handleExportConf()}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              {t.remotes.exportBtn}
            </button>
          )}
          {remotes.length > 0 && (
            <button
              type="button"
              onClick={openCryptWizard}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-600/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
            >
              <Shield className="h-3.5 w-3.5 shrink-0" />
              {t.remotes.cryptBtn}
            </button>
          )}
          <button
            type="button"
            onClick={openWizard}
            style={{ backgroundColor: accentColor }}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-white shadow-xs hover:opacity-90 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            {t.remotes.addBtn}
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
          <div className="mt-3 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {t.remotes.emptyTitle}
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            内置 AList / 群晖·飞牛 NAS / R2 / 阿里云 OSS / 腾讯云 COS / SFTP / OneDrive 等快捷模板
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
            const isCrypt = r.remoteType === "crypt";
            const endpointPreview = isCrypt
              ? `端到端加密层 → ${r.params.remote || "底层网盘"}`
              : r.params.url ||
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
                  <div
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                      isCrypt
                        ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                        : "bg-blue-500/12 text-blue-600 dark:text-blue-400"
                    }`}
                  >
                    {isCrypt ? (
                      <Lock className="h-5 w-5" />
                    ) : (
                      <Cloud className="h-5 w-5" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {r.name}
                      </span>
                      <span
                        className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-medium uppercase ${
                          isCrypt
                            ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                            : "bg-zinc-500/12 text-zinc-600 dark:text-zinc-300"
                        }`}
                      >
                        {isCrypt ? "CRYPT 加密盘" : r.remoteType}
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
                    title="编辑存储源参数"
                    onClick={() => openEditRemote(r)}
                    className="rounded-lg p-2 text-zinc-500 hover:bg-black/5 dark:hover:bg-white/5 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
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
                    高频精选模板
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
              <div className="w-60 shrink-0 border-r border-black/[0.06] dark:border-white/[0.08] overflow-y-auto p-2.5 space-y-1">
                {wizardMode === "quick" ? (
                  QUICK_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => applyPresetDefaults(p)}
                      className={`w-full rounded-xl px-3 py-2 text-left transition-colors cursor-pointer ${
                        selectedPreset.id === p.id
                          ? "bg-blue-500/12 text-blue-700 dark:text-blue-300"
                          : "hover:bg-black/5 dark:hover:bg-white/5 text-zinc-800 dark:text-zinc-200"
                      }`}
                    >
                      <div className="font-semibold">{p.title}</div>
                      <div className="mt-0.5 line-clamp-1 text-[11px] text-zinc-500 dark:text-zinc-400">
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
                        className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 py-1.5 pl-8 pr-2 text-xs outline-none focus:border-blue-500"
                      />
                    </div>
                    {loadingProviders ? (
                      <div className="py-8 text-center text-zinc-500">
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
                              : "hover:bg-black/5 dark:hover:bg-white/5 text-zinc-800 dark:text-zinc-200"
                          }`}
                        >
                          <div className="font-mono text-xs font-semibold">
                            {p.name}
                          </div>
                          <div className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                            {p.description}
                          </div>
                        </button>
                      ))
                    )}
                  </>
                )}
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                <div>
                  <label className="mb-1 block font-medium text-zinc-800 dark:text-zinc-200">
                    存储源名称 <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={remoteName}
                    onChange={(e) => setRemoteName(e.target.value)}
                    placeholder="英文/数字/下划线，例如 alist、my_nas、r2"
                    className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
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
                        <label className="mb-1 block font-medium text-zinc-800 dark:text-zinc-200">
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
                          className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
                        />
                      </div>
                    ))}
                  </>
                ) : selectedProvider ? (
                  <>
                    <div className="rounded-lg bg-black/[0.03] dark:bg-white/[0.04] px-3 py-2 text-[11px] text-zinc-600 dark:text-zinc-400">
                      <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100">
                        {selectedProvider.name}
                      </span>{" "}
                      — {selectedProvider.description}
                    </div>
                    {selectedProvider.options
                      .filter((o) => showAdvancedOpts || !o.advanced)
                      .map((opt) => (
                        <div key={opt.name}>
                          <label className="mb-1 flex items-center justify-between font-medium text-zinc-800 dark:text-zinc-200">
                            <span>
                              <span className="font-mono">{opt.name}</span>
                              {opt.required && (
                                <span className="ml-1 text-rose-500">*</span>
                              )}
                            </span>
                            {opt.defaultStr && (
                              <span className="font-mono text-[10px] text-zinc-500">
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
                                placeholder={
                                  opt.defaultStr || opt.help.split("\n")[0]
                                }
                                className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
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
                              placeholder={
                                opt.defaultStr || opt.help.split("\n")[0]
                              }
                              className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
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

      {/* Zero-Knowledge Crypt Vault Wizard Modal */}
      {cryptOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.08] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-emerald-500" />
                <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  新建零知识透明加密盘（rclone Crypt）
                </span>
              </div>
              <button
                type="button"
                onClick={() => setCryptOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3.5 p-5 text-xs">
              <div className="rounded-xl bg-emerald-500/8 border border-emerald-500/20 px-3.5 py-2.5 text-[11px] leading-relaxed text-emerald-800 dark:text-emerald-200">
                所有文件在离开本机前均经 NaCl SecretBox（XSalsa20 + Poly1305）端到端加密。云盘厂商只能看到随机密文，本地挂载后透明读写——**请务必牢记加密密码，丢失无法找回**。
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                    1. 选择底层云盘 <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={cryptBaseRemote}
                    onChange={(e) => {
                      setCryptBaseRemote(e.target.value);
                      if (!cryptName || cryptName.endsWith("_crypt")) {
                        setCryptName(`${e.target.value}_crypt`);
                      }
                    }}
                    className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 outline-none focus:border-emerald-500"
                  >
                    {remotes.map((r) => (
                      <option key={r.name} value={r.name}>
                        {r.name} ({r.remoteType})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                    加密数据存放目录
                  </label>
                  <input
                    type="text"
                    value={cryptBasePath}
                    onChange={(e) => setCryptBasePath(e.target.value)}
                    placeholder="EncryptedVault"
                    className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                  2. 新加密存储源名称 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={cryptName}
                  onChange={(e) => setCryptName(e.target.value)}
                  placeholder="例如：nas_vault"
                  className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 font-mono outline-none focus:border-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                    加密主密码 <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="password"
                    value={cryptPassword}
                    onChange={(e) => setCryptPassword(e.target.value)}
                    placeholder="强密码（至少 4 位）"
                    className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                    盐值密码 Salt（可选）
                  </label>
                  <input
                    type="password"
                    value={cryptSalt}
                    onChange={(e) => setCryptSalt(e.target.value)}
                    placeholder="增强抗彩虹表能力"
                    className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 items-center">
                <div>
                  <label className="mb-1 block font-medium text-zinc-700 dark:text-zinc-200">
                    文件名加密模式
                  </label>
                  <select
                    value={cryptFilenameEnc}
                    onChange={(e) =>
                      setCryptFilenameEnc(
                        e.target.value as "standard" | "obfuscate" | "off",
                      )
                    }
                    className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 outline-none focus:border-emerald-500"
                  >
                    <option value="standard">标准加密（推荐，最安全）</option>
                    <option value="obfuscate">轻量混淆（兼容路径长度限制）</option>
                    <option value="off">不加密文件名（仅加密内容）</option>
                  </select>
                </div>
                <label className="mt-4 inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cryptDirEnc}
                    onChange={(e) => setCryptDirEnc(e.target.checked)}
                    className="rounded accent-emerald-600"
                  />
                  <span className="text-zinc-700 dark:text-zinc-200">
                    同时加密文件夹名称
                  </span>
                </label>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-black/[0.06] dark:border-white/[0.08] px-5 py-3">
              <button
                type="button"
                onClick={() => setCryptOpen(false)}
                className="rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingCrypt}
                onClick={() => void handleCreateCrypt(false)}
                className="rounded-lg border border-emerald-600/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
              >
                仅创建
              </button>
              <button
                type="button"
                disabled={savingCrypt}
                onClick={() => void handleCreateCrypt(true)}
                className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                {savingCrypt ? "创建中…" : "创建并立即挂载"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Existing Remote Modal */}
      {editingRemote && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4">
          <div className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-2xl border border-black/10 dark:border-white/10 bg-white dark:bg-zinc-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.08] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  编辑存储源：{editingRemote.name}
                </span>
                <span className="rounded-md bg-zinc-500/12 px-2 py-0.5 font-mono text-[11px] uppercase text-zinc-600 dark:text-zinc-300">
                  {editingRemote.remoteType}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setEditingRemote(null)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-5 text-xs">
              {Object.entries(editParams).map(([k, v]) => {
                const isSecret = SECRET_KEYS.has(k);
                return (
                  <div key={k}>
                    <label className="mb-1 block font-mono font-medium text-zinc-700 dark:text-zinc-200">
                      {k}
                    </label>
                    <input
                      type={isSecret ? "password" : "text"}
                      value={v}
                      onChange={(e) =>
                        setEditParams({ ...editParams, [k]: e.target.value })
                      }
                      placeholder={isSecret ? "留空保持原密码/凭据不变" : ""}
                      className="w-full rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-3 py-1.5 text-zinc-900 dark:text-zinc-100 outline-none focus:border-blue-500"
                    />
                  </div>
                );
              })}

              <div className="border-t border-black/[0.06] dark:border-white/[0.08] pt-3">
                <div className="mb-1.5 text-[11px] font-medium text-zinc-500">
                  新增额外参数（可选）
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={newParamKey}
                    onChange={(e) => setNewParamKey(e.target.value)}
                    placeholder="参数名 (如 bearer_token)"
                    className="rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-2.5 py-1.5 font-mono outline-none focus:border-blue-500"
                  />
                  <input
                    type="text"
                    value={newParamVal}
                    onChange={(e) => setNewParamVal(e.target.value)}
                    placeholder="参数值"
                    className="rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 px-2.5 py-1.5 outline-none focus:border-blue-500"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-black/[0.06] dark:border-white/[0.08] px-5 py-3">
              <button
                type="button"
                onClick={() => setEditingRemote(null)}
                className="rounded-lg border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => void handleSaveEditRemote()}
                className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {savingEdit ? "保存中…" : "保存修改"}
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
            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-zinc-600 dark:text-zinc-400">
                  选择本地 `rclone.conf` 文件，或直接粘贴配置区块：
                </p>
                <button
                  type="button"
                  onClick={() => void handlePickImportFile()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-black/12 dark:border-white/12 px-2.5 py-1 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  选择文件…
                </button>
              </div>
              <textarea
                rows={8}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder={`[alist]\ntype = webdav\nurl = http://127.0.0.1:5244/dav\nvendor = other\nuser = admin\npass = ...`}
                className="w-full rounded-xl border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-950 p-3 font-mono text-xs text-zinc-800 dark:text-zinc-100 outline-none focus:border-blue-500"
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
