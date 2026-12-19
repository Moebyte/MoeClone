export interface MountProfile {
  id: string;
  name: string;
  remoteName: string;
  remotePath: string;
  mountPoint: string;
  volumeName: string;
  autoMount: boolean;
  readOnly: boolean;
  preset: "office" | "media" | "minimal" | "custom";
  vfsCacheMode: "off" | "minimal" | "writes" | "full";
  vfsCacheMaxSize: string;
  vfsCacheMaxAge: string;
  dirCacheTime: string;
  vfsReadChunkSize: string;
  networkMode: boolean;
}

export type SyncDirection = "upload" | "download" | "bisync" | "cloud_to_cloud";

export interface SyncJob {
  id: string;
  name: string;
  direction: SyncDirection;
  localPath: string;
  sourceRemoteName: string;
  sourceRemotePath: string;
  remoteName: string;
  remotePath: string;
  mode: "sync" | "copy";
  backupDeleted: boolean;
  excludes: string[];
  scheduleKind: "manual" | "interval" | "daily";
  intervalMins: number;
  dailyTime: string;
  enabled: boolean;
}

export interface SyncJobRuntimeState {
  jobId: string;
  status: "idle" | "running" | "success" | "error";
  dryRun: boolean;
  liveLine: string;
  lastRunAt: string | null;
  lastSummary: string | null;
  lastError: string | null;
  pid: number | null;
}

export type AppLanguage = "system" | "zh_cn" | "en_us";

export interface AppConfig {
  theme: "system" | "light" | "dark";
  language: AppLanguage;
  autoStart: boolean;
  autoStartEngine: boolean;
  explorerMenu: boolean;
  dirtyUploadWarning: boolean;
  onboardingCompleted: boolean;
  customRclonePath: string;
  customRcloneConfPath: string;
  cacheDir: string;
  goMemLimitMb: number;
  globalBufferSize: string;
  bwlimit: string;
  proxyMode: "system" | "direct" | "custom";
  customProxyUrl: string;
  updateRepo: string;
  updateMirror: string;
  mounts: MountProfile[];
  syncJobs: SyncJob[];
}

export interface SystemTheme {
  isDark: boolean;
  accentColor: string;
}

export interface LaunchContext {
  initialTab: string | null;
  autoCheckUpdate: boolean;
  openTransfers: boolean;
}

export interface RuntimeInfo {
  version: string;
  configPath: string;
  dataDir: string;
  isPortable: boolean;
}

export interface WinFspStatus {
  installed: boolean;
  version: string | null;
  installDir: string | null;
  dllPath: string | null;
  wingetAvailable: boolean;
}

export interface WinFspReleaseInfo {
  latestVersion: string;
  releaseUrl: string;
  msiUrl: string | null;
  updateAvailable: boolean;
}

export interface StorageBreakdown {
  dataDir: string;
  binBytes: number;
  cacheBytes: number;
  configBytes: number;
  autoStartEnabled: boolean;
}

export interface CoreVersionInfo {
  version: string;
  os: string;
  arch: string;
  goVersion: string;
}

export interface TransferItem {
  name: string;
  size: number;
  bytes: number;
  percentage: number;
  speed: number;
  eta: number | null;
}

export interface CoreTransferStats {
  bytes: number;
  speed: number;
  transfers: number;
  errors: number;
  elapsedTime: number;
  transferringCount: number;
  transferring: TransferItem[];
}

export interface RemoteQuota {
  total: number | null;
  used: number | null;
  free: number | null;
  trashed: number | null;
}

export interface VfsCacheSummary {
  bytesUsed: number;
  files: number;
  uploadsInProgress: number;
  uploadsQueued: number;
  erroredUploads: number;
}

export interface ActiveMount {
  fs: string;
  mountPoint: string;
  mountedOn: string;
}

export interface EngineOverview {
  rcloneExists: boolean;
  rclonePath: string;
  isManagedRclone: boolean;
  hasBackupRclone: boolean;
  hasStagedUpdate: boolean;
  rcloneConfPath: string;
  cacheDir: string;
  cacheDiskBytes: number;
  running: boolean;
  pid: number | null;
  rcPort: number | null;
  uptimeSecs: number;
  version: CoreVersionInfo | null;
  winfsp: WinFspStatus;
  stats: CoreTransferStats;
  vfs: VfsCacheSummary;
  bwlimit: string;
  activeMounts: ActiveMount[];
  lastError: string | null;
}

export interface MountRuntimeState {
  profileId: string;
  status: "mounted" | "mounting" | "unmounted" | "error";
  error: string | null;
  mountedOn: string | null;
  quota: RemoteQuota | null;
}

export interface RemoteEntry {
  name: string;
  remoteType: string;
  params: Record<string, string>;
}

export interface ProviderOptionExample {
  value: string;
  help: string;
}

export interface ProviderOptionSummary {
  name: string;
  help: string;
  defaultStr: string;
  required: boolean;
  isPassword: boolean;
  advanced: boolean;
  examples: ProviderOptionExample[];
}

export interface ProviderSummary {
  name: string;
  description: string;
  options: ProviderOptionSummary[];
}

export interface EngineReleaseInfo {
  latestVersion: string;
  downloadUrl: string;
  checksumsUrl: string;
  releaseUrl: string;
}

export interface EngineTaskProgress {
  stage:
    | "idle"
    | "checking"
    | "downloading"
    | "verifying"
    | "extracting"
    | "ready_to_apply"
    | "applying"
    | "done"
    | "error";
  targetVersion: string | null;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
}

export interface OAuthTaskState {
  status: "idle" | "running" | "done" | "error";
  remoteType: string;
  tokenJson: string | null;
  authUrl: string | null;
  message: string;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 1) return "0 B/s";
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return "--";
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  if (m < 60) return `${m}m${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h${m % 60}m`;
}
