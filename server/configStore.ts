import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import type { PromptDomain, WorkbenchSettings } from '../src/types/workbench.ts';
import {
  DEFAULT_PROMPT_BUILDER_SETTINGS,
  normalizePromptBuilderSettings,
} from '../src/utils/promptTemplates.ts';
import {
  readDomainPromptsFromFiles,
  writeDomainPromptsToFiles,
} from './promptStore.ts';

function detectOsUserName(): string {
  try {
    const name = os.userInfo().username;
    return name || process.env.USERNAME || process.env.USER || 'Local User';
  } catch {
    return process.env.USERNAME || process.env.USER || 'Local User';
  }
}

export function detectWindowsAccountProfile(): {
  displayName: string;
  avatarDataUrl: string;
  source: string;
} {
  const displayName = detectOsUserName();
  let avatarDataUrl = '';
  let source = 'os-username';

  if (process.platform === 'win32') {
    const candidateDirs = [
      process.env.APPDATA
        ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'AccountPictures')
        : '',
      process.env.PROGRAMDATA
        ? path.join(process.env.PROGRAMDATA, 'Microsoft', 'User Account Pictures')
        : '',
      'C:\\Users\\Public\\AccountPictures',
    ].filter(Boolean);

    for (const dir of candidateDirs) {
      try {
        if (!fs.existsSync(dir)) continue;
        const found: string[] = [];
        const walk = (current: string) => {
          for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) {
              walk(full);
            } else if (
              /\.(png|jpe?g)$/i.test(entry.name) &&
              entry.name.toLowerCase() !== 'guest.png'
            ) {
              found.push(full);
            }
          }
        };
        walk(dir);

        if (found.length > 0) {
          found.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
          const best = found[0];
          const bytes = fs.readFileSync(best);
          if (bytes.length > 0 && bytes.length <= 512 * 1024) {
            const mime = /\.png$/i.test(best) ? 'image/png' : 'image/jpeg';
            avatarDataUrl = `data:${mime};base64,${bytes.toString('base64')}`;
            source = best;
            break;
          }
        }
      } catch {
        // Ignore directory permission errors
      }
    }
  }

  return { displayName, avatarDataUrl, source };
}

function normalizeServerTheme(raw?: string): WorkbenchSettings['theme'] {
  if (raw === 'light') return 'arctic-sky';
  if (raw === 'dark') return 'midnight-slate';
  if (
    raw === 'arctic-sky' ||
    raw === 'midnight-slate' ||
    raw === 'emerald-mist' ||
    raw === 'royal-amethyst' ||
    raw === 'system'
  ) {
    return raw;
  }
  return 'system';
}

function normalizeServerFont(raw?: string): WorkbenchSettings['fontFamily'] {
  if (raw === 'calibri' || raw === 'georgia' || raw === 'cascadia') {
    return raw;
  }
  return 'segoe';
}

const initialProfile = detectWindowsAccountProfile();

const CONFIG_MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKBENCH_PROJECT_ROOT = path.resolve(CONFIG_MODULE_DIR, '..');
let migratedMacLegacyProdReports = false;

export function isWindowsDriveOrUncPath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  return /^[a-zA-Z]:(?:[/\\]|$)/.test(trimmed) || /^\\\\[^\\]/.test(trimmed);
}

function hasAnyReportContent(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) return false;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue;
      if (entry.name === '.workbench-records' && entry.isDirectory()) {
        const metaEntries = fs.readdirSync(path.join(dirPath, entry.name));
        if (metaEntries.some((name) => name.toLowerCase().endsWith('.json'))) {
          return true;
        }
        continue;
      }
      if (entry.isDirectory()) {
        if (hasAnyReportContent(path.join(dirPath, entry.name))) {
          return true;
        }
      } else if (/\.html?$/i.test(entry.name)) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

function copyMissingTreeNonDestructive(srcDir: string, destDir: string) {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(srcDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === '.DS_Store') continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      if (!fs.existsSync(destPath)) {
        fs.mkdirSync(destPath, { recursive: true });
      }
      copyMissingTreeNonDestructive(srcPath, destPath);
    } else if (entry.isFile() && !fs.existsSync(destPath)) {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function maybeMigrateMacLegacyProdReports(targetDir: string) {
  if (migratedMacLegacyProdReports || process.platform !== 'darwin') return;
  migratedMacLegacyProdReports = true;
  const legacyCandidates = Array.from(
    new Set([
      path.join(resolveConfigDir(), 'whatsup', 'reports'),
      path.join(WORKBENCH_PROJECT_ROOT, '.workbench-local', 'whatsup', 'reports'),
      path.join(process.cwd(), '.workbench-local', 'whatsup', 'reports'),
    ]),
  ).filter((candidate) => path.resolve(candidate) !== path.resolve(targetDir));

  for (const legacyDir of legacyCandidates) {
    if (hasAnyReportContent(legacyDir)) {
      try {
        fs.mkdirSync(targetDir, { recursive: true });
        copyMissingTreeNonDestructive(legacyDir, targetDir);
      } catch {
        // Keep reading targetDir safely if copy fails
      }
    }
  }
}

export function resolveConfigDir(): string {
  if (process.env.WORKBENCH_DATA_DIR?.trim()) {
    return path.resolve(process.env.WORKBENCH_DATA_DIR.trim());
  }
  if (process.platform === 'win32') {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'FluentAssistantWorkbench');
  }
  const projectLocalDir = path.join(WORKBENCH_PROJECT_ROOT, '.workbench-local');
  const cwdLocalDir = path.join(process.cwd(), '.workbench-local');
  if (
    path.resolve(cwdLocalDir) !== path.resolve(projectLocalDir) &&
    !fs.existsSync(projectLocalDir) &&
    fs.existsSync(path.join(cwdLocalDir, 'workbench.config.json'))
  ) {
    return cwdLocalDir;
  }
  return projectLocalDir;
}

export function resolveDefaultReportsDir(): string {
  return path.join(resolveConfigDir(), 'reports');
}

export function resolveProductionReportsDir(customDir?: string): string {
  const trimmed = (customDir || '').trim();
  if (trimmed) {
    if (process.platform !== 'win32' && isWindowsDriveOrUncPath(trimmed)) {
      // Ignore Windows drive/UNC paths (e.g., D:/whatsup/reports) synced from another machine
    } else {
      if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
        return path.resolve(path.join(os.homedir(), trimmed.slice(2)));
      }
      if (process.platform === 'win32') {
        return path.win32.resolve(trimmed);
      }
      return path.resolve(trimmed);
    }
  }
  const envProdDir = process.env.WORKBENCH_PROD_REPORTS_DIR?.trim();
  if (envProdDir && (process.platform === 'win32' || !isWindowsDriveOrUncPath(envProdDir))) {
    return process.platform === 'win32'
      ? path.win32.resolve(envProdDir)
      : path.resolve(envProdDir);
  }
  if (process.platform === 'win32') {
    return path.win32.resolve('D:/whatsup/reports');
  }
  if (process.platform === 'darwin') {
    const macVisibleDir = path.join(os.homedir(), 'whatsup', 'reports');
    maybeMigrateMacLegacyProdReports(macVisibleDir);
    return macVisibleDir;
  }
  return path.join(resolveConfigDir(), 'whatsup', 'reports');
}

export function sanitizePersonFolderSegment(personId?: string): string {
  const trimmed = (personId || '').trim();
  if (!trimmed) return '';
  const cleaned = trimmed
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return '';
  }
  return cleaned;
}

export function resolveProductionUserReportsDir(
  customDir?: string,
  personId?: string,
): string {
  const baseDir = resolveProductionReportsDir(customDir);
  const safePerson = sanitizePersonFolderSegment(personId);
  if (!safePerson) {
    return baseDir;
  }
  const pathImpl = process.platform === 'win32' ? path.win32 : path;
  const resolved = pathImpl.resolve(baseDir, safePerson);
  const rel = pathImpl.relative(baseDir, resolved);
  if (!rel || rel.startsWith('..') || pathImpl.isAbsolute(rel)) {
    return baseDir;
  }
  return resolved;
}

export function formatProductionReportsDirDisplay(resolvedDir: string): string {
  if (process.platform === 'win32') {
    return resolvedDir.replace(/\\/g, '/');
  }
  return resolvedDir;
}

export function resolveReportsDir(customDir?: string): string {
  const trimmed = (customDir || '').trim();
  if (!trimmed) {
    return resolveDefaultReportsDir();
  }
  if (process.platform !== 'win32' && isWindowsDriveOrUncPath(trimmed)) {
    return resolveDefaultReportsDir();
  }
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(path.join(os.homedir(), trimmed.slice(2)));
  }
  return path.resolve(trimmed);
}

export const DEFAULT_WORKBENCH_CONFIG: WorkbenchSettings = {
  theme: 'arctic-sky',
  prodTheme: 'dark',
  fontFamily: 'segoe',
  reportsDir: resolveDefaultReportsDir(),
  prodReportsDir: '',
  profile: {
    displayName: initialProfile.displayName,
    avatarDataUrl: initialProfile.avatarDataUrl,
  },
  privateLlm: {
    activeAdapter: 'ollama',
    ollamaBaseUrl: process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
    selectedModel: '',
    systemInstruction:
      'You are a private, local Windows personal assistant running on Ollama. Be concise, accurate, and practical.',
    contextWindow: 8192,
    keepAlive: '10m',
    maxHistoryTurns: 16,
  },
  contextCache: {
    privateText: '',
    publicText: '',
    activeMonth: new Date().getMonth() + 1,
    activeYear: Math.min(2090, Math.max(1990, new Date().getFullYear())),
    lastSyncedAt: '',
  },
  referenceContextApi: {
    hostname: 'localhost',
    port: 3000,
    path: '/api/content',
    queryTemplate: 'date={month}/{year}&variant=compact',
    variant: 'compact',
  },
  publicLlm: {
    activeAdapter: 'gemini',
    adapters: {
      gemini: {
        model: 'gemini-4-hydrogen',
        thinkingLevel: 'HIGH',
        systemInstruction:
          'You are a helpful, articulate personal assistant responding through the Public Gemini Adapter. Keep answers clear and well-structured.',
      },
      claude: {
        model: 'claude-sonnet-5-5',
        maxTokens: 8192,
        endpointUrl:
          process.env.ANTHROPIC_API_URL || 'https://api.anthropic.com/v1/messages',
        systemInstruction:
          'You are a helpful personal assistant responding through the Public Claude Adapter.',
      },
      fable: {
        model: 'claude-fable-5-1',
        maxTokens: 16000,
        thinkingLevel: 'HIGH',
        endpointUrl:
          process.env.FABLE_API_URL?.trim() &&
          process.env.FABLE_API_URL.trim().replace(/\/+$/, '').toLowerCase() !==
            'https://api.fable.ai/v1/chat/completions'
            ? process.env.FABLE_API_URL.trim()
            : 'https://api.anthropic.com/v1/messages',
        systemInstruction:
          'You are a helpful personal assistant responding through the Public Fable Adapter.',
      },
    },
  },
  voice: {
    autoSpeakPublic: false,
    autoSpeakPrivate: false,
    selectedVoiceURI: '',
    rate: 1.0,
    pitch: 1.0,
  },
  notifications: {
    soundOnReply: true,
    desktopNotificationOnReply: true,
  },
  appleSync: {
    mode: 'auto',
    appleId: process.env.ICLOUD_APPLE_ID?.trim() || '',
    appPassword: '',
    appPasswordConfigured: Boolean(process.env.ICLOUD_APP_PASSWORD?.trim()),
    calendarName: '',
    remindersListName: '',
  },
  promptBuilder: DEFAULT_PROMPT_BUILDER_SETTINGS,
  requestTimeoutSeconds: 0,
};

export function resolveConfigFilePath(): string {
  return path.join(resolveConfigDir(), 'workbench.config.json');
}

export function mergeConfigWithDefaults(
  raw: Partial<WorkbenchSettings> | null | undefined,
): WorkbenchSettings {
  const parsed = raw || {};
  const legacyContextCache = (
    parsed as Partial<WorkbenchSettings> & {
      ContextCache?: { PrivateText?: unknown; PublicText?: unknown };
    }
  ).ContextCache;
  const publicContextCache =
    parsed.contextCache?.publicText ?? legacyContextCache?.PublicText;
  const privateContextCache =
    parsed.contextCache?.privateText ?? legacyContextCache?.PrivateText;
  const theme = normalizeServerTheme(parsed.theme);
  const fontFamily = normalizeServerFont(parsed.fontFamily);

  return {
    theme,
    prodTheme: parsed.prodTheme === 'light' ? 'light' : 'dark',
    fontFamily,
    reportsDir:
      typeof parsed.reportsDir === 'string' &&
      parsed.reportsDir.trim() &&
      (process.platform === 'win32' || !isWindowsDriveOrUncPath(parsed.reportsDir))
        ? parsed.reportsDir.trim()
        : resolveDefaultReportsDir(),
    prodReportsDir:
      typeof parsed.prodReportsDir === 'string' &&
      parsed.prodReportsDir.trim() &&
      (process.platform === 'win32' || !isWindowsDriveOrUncPath(parsed.prodReportsDir))
        ? parsed.prodReportsDir.trim()
        : '',
    profile: {
      ...DEFAULT_WORKBENCH_CONFIG.profile,
      ...(parsed.profile || {}),
      displayName: parsed.profile?.displayName?.trim() || DEFAULT_WORKBENCH_CONFIG.profile.displayName,
      avatarDataUrl: parsed.profile?.avatarDataUrl || DEFAULT_WORKBENCH_CONFIG.profile.avatarDataUrl,
    },
    privateLlm: {
      ...DEFAULT_WORKBENCH_CONFIG.privateLlm,
      ...(parsed.privateLlm || {}),
    },
    contextCache: {
      privateText:
        typeof privateContextCache === 'string'
          ? privateContextCache
          : DEFAULT_WORKBENCH_CONFIG.contextCache.privateText,
      publicText:
        typeof publicContextCache === 'string'
          ? publicContextCache
          : DEFAULT_WORKBENCH_CONFIG.contextCache.publicText,
      activeMonth:
        typeof parsed.contextCache?.activeMonth === 'number' &&
        parsed.contextCache.activeMonth >= 1 &&
        parsed.contextCache.activeMonth <= 12
          ? Math.round(parsed.contextCache.activeMonth)
          : DEFAULT_WORKBENCH_CONFIG.contextCache.activeMonth,
      activeYear:
        typeof parsed.contextCache?.activeYear === 'number' &&
        parsed.contextCache.activeYear >= 1990 &&
        parsed.contextCache.activeYear <= 2090
          ? Math.round(parsed.contextCache.activeYear)
          : DEFAULT_WORKBENCH_CONFIG.contextCache.activeYear,
      lastSyncedAt:
        typeof parsed.contextCache?.lastSyncedAt === 'string'
          ? parsed.contextCache.lastSyncedAt
          : '',
    },
    referenceContextApi: {
      hostname:
        typeof parsed.referenceContextApi?.hostname === 'string' &&
        parsed.referenceContextApi.hostname.trim()
          ? parsed.referenceContextApi.hostname.trim()
          : DEFAULT_WORKBENCH_CONFIG.referenceContextApi.hostname,
      port:
        typeof parsed.referenceContextApi?.port === 'number' &&
        parsed.referenceContextApi.port > 0 &&
        parsed.referenceContextApi.port <= 65535
          ? Math.round(parsed.referenceContextApi.port)
          : DEFAULT_WORKBENCH_CONFIG.referenceContextApi.port,
      path:
        typeof parsed.referenceContextApi?.path === 'string' &&
        parsed.referenceContextApi.path.trim()
          ? parsed.referenceContextApi.path.trim()
          : DEFAULT_WORKBENCH_CONFIG.referenceContextApi.path,
      queryTemplate:
        typeof parsed.referenceContextApi?.queryTemplate === 'string' &&
        parsed.referenceContextApi.queryTemplate.trim()
          ? parsed.referenceContextApi.queryTemplate.trim()
          : DEFAULT_WORKBENCH_CONFIG.referenceContextApi.queryTemplate,
      variant:
        parsed.referenceContextApi?.variant === 'baseline' ? 'baseline' : 'compact',
    },
    publicLlm: {
      activeAdapter:
        parsed.publicLlm?.activeAdapter === 'claude' ||
        parsed.publicLlm?.activeAdapter === 'fable'
          ? parsed.publicLlm.activeAdapter
          : 'gemini',
      adapters: {
        gemini: {
          ...DEFAULT_WORKBENCH_CONFIG.publicLlm.adapters.gemini,
          ...(parsed.publicLlm?.adapters?.gemini || {}),
        },
        claude: (() => {
          const mergedClaude = {
            ...DEFAULT_WORKBENCH_CONFIG.publicLlm.adapters.claude,
            ...(parsed.publicLlm?.adapters?.claude || {}),
          };
          const normalizedEndpoint = (mergedClaude.endpointUrl || '')
            .trim()
            .replace(/\/+$/, '')
            .toLowerCase();
          return {
            ...mergedClaude,
            endpointUrl:
              !normalizedEndpoint ||
              normalizedEndpoint === 'https://api.anthropic.com' ||
              normalizedEndpoint === 'https://api.anthropic.com/v1' ||
              normalizedEndpoint === 'https://api.anthropic.com/v1/message'
                ? 'https://api.anthropic.com/v1/messages'
                : mergedClaude.endpointUrl,
          };
        })(),
        fable: (() => {
          const mergedFable = {
            ...DEFAULT_WORKBENCH_CONFIG.publicLlm.adapters.fable,
            ...(parsed.publicLlm?.adapters?.fable || {}),
          };
          const normalizedEndpoint = (mergedFable.endpointUrl || '')
            .trim()
            .replace(/\/+$/, '')
            .toLowerCase();
          return {
            ...mergedFable,
            model:
              !mergedFable.model || mergedFable.model === 'fable-1-pro'
                ? 'claude-fable-5-1'
                : mergedFable.model,
            maxTokens: Math.max(Number(mergedFable.maxTokens) || 16000, 16000),
            thinkingLevel: mergedFable.thinkingLevel || 'HIGH',
            endpointUrl:
              !normalizedEndpoint ||
              normalizedEndpoint === 'https://api.fable.ai/v1/chat/completions' ||
              normalizedEndpoint === 'https://api.anthropic.com' ||
              normalizedEndpoint === 'https://api.anthropic.com/v1' ||
              normalizedEndpoint === 'https://api.anthropic.com/v1/message'
                ? 'https://api.anthropic.com/v1/messages'
                : mergedFable.endpointUrl,
          };
        })(),
      },
    },
    voice: {
      ...DEFAULT_WORKBENCH_CONFIG.voice,
      ...(parsed.voice || {}),
    },
    notifications: {
      ...DEFAULT_WORKBENCH_CONFIG.notifications,
      ...(parsed.notifications || {}),
    },
    appleSync: {
      mode:
        parsed.appleSync?.mode === 'macos' || parsed.appleSync?.mode === 'caldav'
          ? parsed.appleSync.mode
          : 'auto',
      appleId:
        typeof parsed.appleSync?.appleId === 'string' && parsed.appleSync.appleId.trim()
          ? parsed.appleSync.appleId.trim()
          : process.env.ICLOUD_APPLE_ID?.trim() || '',
      appPassword:
        typeof parsed.appleSync?.appPassword === 'string'
          ? parsed.appleSync.appPassword.trim()
          : '',
      appPasswordConfigured: Boolean(
        (typeof parsed.appleSync?.appPassword === 'string' &&
          parsed.appleSync.appPassword.trim()) ||
          process.env.ICLOUD_APP_PASSWORD?.trim(),
      ),
      calendarName:
        typeof parsed.appleSync?.calendarName === 'string'
          ? parsed.appleSync.calendarName.trim()
          : '',
      remindersListName:
        typeof parsed.appleSync?.remindersListName === 'string'
          ? parsed.appleSync.remindersListName.trim()
          : '',
    },
    promptBuilder: normalizePromptBuilderSettings(
      parsed.promptBuilder,
      DEFAULT_WORKBENCH_CONFIG.promptBuilder,
    ),
    requestTimeoutSeconds:
      typeof parsed.requestTimeoutSeconds === 'number' && parsed.requestTimeoutSeconds >= 0
        ? Math.round(parsed.requestTimeoutSeconds)
        : 0,
  };
}

export function sanitizeConfigForClient(config: WorkbenchSettings): WorkbenchSettings {
  const hasServerEnvPwd = Boolean(process.env.ICLOUD_APP_PASSWORD?.trim());
  const hasStoredPwd = Boolean(config.appleSync?.appPassword?.trim());
  return {
    ...config,
    appleSync: {
      mode: config.appleSync?.mode || 'auto',
      appleId: config.appleSync?.appleId || process.env.ICLOUD_APPLE_ID?.trim() || '',
      appPassword: '',
      appPasswordConfigured: hasStoredPwd || hasServerEnvPwd,
      calendarName: config.appleSync?.calendarName || '',
      remindersListName: config.appleSync?.remindersListName || '',
    },
  };
}

export function readLocalConfigFile(): {
  config: WorkbenchSettings;
  filePath: string;
  platform: string;
  hasPromptBuilderSettings: boolean;
  hasCustomPromptTemplates: boolean;
  defaultReportsDir: string;
  resolvedReportsDir: string;
  promptFiles: Record<PromptDomain, string>;
} {
  const filePath = resolveConfigFilePath();
  const dir = path.dirname(filePath);
  const defaultReportsDir = resolveDefaultReportsDir();

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (!fs.existsSync(filePath)) {
    const domainPromptData = readDomainPromptsFromFiles(
      DEFAULT_WORKBENCH_CONFIG.promptBuilder.templates,
    );
    const initialConfig: WorkbenchSettings = {
      ...DEFAULT_WORKBENCH_CONFIG,
      promptBuilder: {
        ...DEFAULT_WORKBENCH_CONFIG.promptBuilder,
        templates: domainPromptData.templates,
      },
    };
    fs.writeFileSync(
      filePath,
      JSON.stringify(initialConfig, null, 2),
      'utf-8',
    );
    return {
      config: initialConfig,
      filePath,
      platform: process.platform,
      hasPromptBuilderSettings: true,
      hasCustomPromptTemplates: domainPromptData.hasCustomTemplates,
      defaultReportsDir,
      resolvedReportsDir: resolveReportsDir(initialConfig.reportsDir),
      promptFiles: domainPromptData.filePaths,
    };
  }

  try {
    const text = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(text) as Partial<WorkbenchSettings>;
    const merged = mergeConfigWithDefaults(parsed);
    const domainPromptData = readDomainPromptsFromFiles(merged.promptBuilder.templates);
    const syncedConfig: WorkbenchSettings = {
      ...merged,
      promptBuilder: {
        ...merged.promptBuilder,
        templates: domainPromptData.templates,
      },
    };
    return {
      config: syncedConfig,
      filePath,
      platform: process.platform,
      hasPromptBuilderSettings:
        (Boolean(parsed.promptBuilder) && typeof parsed.promptBuilder === 'object') ||
        domainPromptData.hasAnyFile,
      hasCustomPromptTemplates: domainPromptData.hasCustomTemplates,
      defaultReportsDir,
      resolvedReportsDir: resolveReportsDir(syncedConfig.reportsDir),
      promptFiles: domainPromptData.filePaths,
    };
  } catch {
    const domainPromptData = readDomainPromptsFromFiles(
      DEFAULT_WORKBENCH_CONFIG.promptBuilder.templates,
    );
    const fallbackConfig: WorkbenchSettings = {
      ...DEFAULT_WORKBENCH_CONFIG,
      promptBuilder: {
        ...DEFAULT_WORKBENCH_CONFIG.promptBuilder,
        templates: domainPromptData.templates,
      },
    };
    return {
      config: fallbackConfig,
      filePath,
      platform: process.platform,
      hasPromptBuilderSettings: domainPromptData.hasAnyFile,
      hasCustomPromptTemplates: domainPromptData.hasCustomTemplates,
      defaultReportsDir,
      resolvedReportsDir: resolveReportsDir(fallbackConfig.reportsDir),
      promptFiles: domainPromptData.filePaths,
    };
  }
}

export function writeLocalConfigFile(next: Partial<WorkbenchSettings>): {
  config: WorkbenchSettings;
  filePath: string;
  savedAt: string;
  defaultReportsDir: string;
  resolvedReportsDir: string;
  promptFiles: Record<PromptDomain, string>;
} {
  const filePath = resolveConfigFilePath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  let existingAppPassword = '';
  if (fs.existsSync(filePath)) {
    try {
      const existingRaw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<WorkbenchSettings>;
      if (typeof existingRaw.appleSync?.appPassword === 'string') {
        existingAppPassword = existingRaw.appleSync.appPassword.trim();
      }
    } catch {
      existingAppPassword = '';
    }
  }

  const incomingApple = next.appleSync;
  const shouldClearPassword = Boolean(incomingApple?.clearAppPassword);
  const incomingPassword =
    typeof incomingApple?.appPassword === 'string' ? incomingApple.appPassword.trim() : '';
  const resolvedAppPassword = shouldClearPassword
    ? ''
    : incomingPassword || existingAppPassword;

  const nextWithResolvedSecret: Partial<WorkbenchSettings> = {
    ...next,
    appleSync: {
      mode:
        incomingApple?.mode === 'macos' || incomingApple?.mode === 'caldav'
          ? incomingApple.mode
          : 'auto',
      appleId: typeof incomingApple?.appleId === 'string' ? incomingApple.appleId.trim() : '',
      appPassword: resolvedAppPassword,
      appPasswordConfigured: Boolean(
        resolvedAppPassword || process.env.ICLOUD_APP_PASSWORD?.trim(),
      ),
      calendarName:
        typeof incomingApple?.calendarName === 'string'
          ? incomingApple.calendarName.trim()
          : '',
      remindersListName:
        typeof incomingApple?.remindersListName === 'string'
          ? incomingApple.remindersListName.trim()
          : '',
    },
  };

  const merged = mergeConfigWithDefaults(nextWithResolvedSecret);
  const promptFiles = writeDomainPromptsToFiles(merged.promptBuilder.templates);
  fs.writeFileSync(filePath, JSON.stringify(merged, null, 2), 'utf-8');
  return {
    config: merged,
    filePath,
    savedAt: new Date().toISOString(),
    defaultReportsDir: resolveDefaultReportsDir(),
    resolvedReportsDir: resolveReportsDir(merged.reportsDir),
    promptFiles,
  };
}
