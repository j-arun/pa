export type ConversationScope = 'private' | 'public';
export type PromptDomain =
  | 'astrology'
  | 'health'
  | 'family'
  | 'finance'
  | 'general'
  | 'litigation';
export type PromptStyle = 'formal' | 'classic';

export type ThreadRating = 'green' | 'yellow' | 'red';

export type PromptTemplates = Record<PromptDomain, Record<PromptStyle, string>>;

export interface PromptBuilderSettings {
  activeDomain: PromptDomain;
  activeStyle: PromptStyle;
  templates: PromptTemplates;
}

export type PrivateAdapterId = 'ollama';
export type PublicAdapterId = 'gemini' | 'claude' | 'fable';
export type ImportedCarrierId = 'chatgpt';
export type AnyAdapterId = PrivateAdapterId | PublicAdapterId | ImportedCarrierId;

export type GeminiThinkingPreset = 'LOW' | 'MEDIUM' | 'HIGH';

export type EventCardIconType =
  | 'layers'
  | 'calendar'
  | 'compass'
  | 'sparkles'
  | 'briefcase'
  | 'heart'
  | 'shield'
  | 'coins'
  | 'scales';

export type ItemFeedbackOutcome = 'yes' | 'partial' | 'no';

export interface ItemOutcomeFeedback {
  outcome: ItemFeedbackOutcome;
  note: string;
  updatedAt: string;
}

export interface ReportFeedbackStore {
  events: Record<string, ItemOutcomeFeedback>;
  watchOuts: Record<string, ItemOutcomeFeedback>;
}

export interface EventCardDecisionChange {
  previousTitle?: string;
  previousWhen?: string;
  previousProbability?: string;
  previousHow?: string;
  reason?: string;
  updatedAt: string;
}

export interface EventCardItem {
  id: string;
  title: string;
  summary: string;
  category: string;
  dateRange?: string;
  likelihood?: string;
  timeframe?: string;
  when?: string;
  probability?: string;
  how?: string;
  icon: EventCardIconType;
  feedback?: ItemOutcomeFeedback;
  changedDecision?: EventCardDecisionChange;
  originalCardId?: string;
  changed?: boolean;
  changeReason?: string;
}

export interface CarefulDateItem {
  id: string;
  domain: string;
  date: string;
  note: string;
  severity?: 'high' | 'caution' | 'watch';
  feedback?: ItemOutcomeFeedback;
}

export interface ConversationTurn {
  id: string;
  exchangeId?: string;
  responseScopes?: ConversationScope[];
  promptDomain?: PromptDomain;
  promptStyle?: PromptStyle;
  threadName?: string;
  threadMonth?: string;
  threadYear?: number;
  threadRating?: ThreadRating;
  threadComment?: string;
  isFinalized?: boolean;
  isRecalibrated?: boolean;
  previousAnswer?: string;
  recalibrationNote?: string;
  itemFeedback?: ReportFeedbackStore;
  systemInstruction?: string;
  cachedContext?: string;
  privateSystemInstruction?: string;
  publicSystemInstruction?: string;
  privateCachedContext?: string;
  publicCachedContext?: string;
  role: 'user' | 'assistant' | 'error';
  content: string;
  eventCards?: EventCardItem[];
  carefulDates?: CarefulDateItem[];
  htmlReport?: string;
  timestamp: string;
  inputMode?: 'text' | 'voice';
  scope: ConversationScope;
  adapterId: AnyAdapterId;
  model: string;
  durationMs?: number;
  tokenCount?: number;
  inputTokenCount?: number;
  outputTokenCount?: number;
  tokensPerSecond?: number;
  adapterProtocol?: string;
  refContextDomain?: string;
  refContextTokens?: number;
  refContextChars?: number;
}

export interface RatedThreadRecord {
  id: string;
  turns: ConversationTurn[];
  ratedAt: string;
  fileName?: string;
  filePath?: string;
  relativePath?: string;
  isExternalFile?: boolean;
  isFinalized?: boolean;
  comment?: string;
  itemFeedback?: ReportFeedbackStore;
}

export interface OllamaModelInfo {
  name: string;
  model: string;
  sizeBytes: number;
  sizeFormatted: string;
  modifiedAt: string;
  family?: string;
  parameterSize?: string;
  quantizationLevel?: string;
}

export interface AdapterWireSummary {
  id: AnyAdapterId;
  scope: ConversationScope;
  displayName: string;
  protocol: string;
  endpointLabel: string;
  defaultModel: string;
  availableModels: string[];
  description: string;
  requestEnvelopePreview: string;
  responseEnvelopePreview: string;
  configuredOnServer: boolean;
}

export interface AdapterHealthResult {
  adapterId: AnyAdapterId;
  scope: ConversationScope;
  reachable: boolean;
  configured: boolean;
  statusLabel: string;
  detail: string;
  latencyMs: number;
  checkedAt: string;
}

export interface PrivateLlmConfig {
  activeAdapter: PrivateAdapterId;
  ollamaBaseUrl: string;
  selectedModel: string;
  systemInstruction: string;
  contextWindow: number;
  keepAlive: string;
  maxHistoryTurns: number;
}

export interface ContextCacheConfig {
  privateText: string;
  publicText: string;
  activeMonth?: number;
  activeYear?: number;
  lastSyncedAt?: string;
}

export type ReferenceContextVariant = 'compact' | 'baseline';

export interface PersonProfile {
  id: string;
  alias: string;
  label?: string;
  username?: string;
}

export interface ReferenceContextApiConfig {
  hostname: string;
  port: number;
  path: string;
  queryTemplate: string;
  variant?: ReferenceContextVariant;
}

export interface PublicAdapterConfig {
  model: string;
  systemInstruction: string;
  thinkingLevel?: GeminiThinkingPreset;
  endpointUrl?: string;
  maxTokens?: number;
}

export interface PublicLlmConfig {
  activeAdapter: PublicAdapterId;
  adapters: Record<PublicAdapterId, PublicAdapterConfig>;
}

export interface VoiceConfig {
  autoSpeakPublic: boolean;
  autoSpeakPrivate: boolean;
  selectedVoiceURI: string;
  rate: number;
  pitch: number;
  prodSummarySpeakerEnabled?: boolean;
  prodBackgroundMusicEnabled?: boolean;
}

export type ThemeMode =
  | 'system'
  | 'arctic-sky'
  | 'midnight-slate'
  | 'emerald-mist'
  | 'royal-amethyst'
  | 'light'
  | 'dark';

export type FontOption = 'segoe' | 'calibri' | 'georgia' | 'cascadia';

export interface UserProfileConfig {
  displayName: string;
  avatarDataUrl: string;
}

export interface NotificationConfig {
  soundOnReply: boolean;
  desktopNotificationOnReply: boolean;
}

export type AppleSyncMode = 'auto' | 'macos' | 'caldav';

export interface AppleSyncConfig {
  mode: AppleSyncMode;
  appleId: string;
  appPassword?: string;
  appPasswordConfigured?: boolean;
  clearAppPassword?: boolean;
  calendarName: string;
  remindersListName: string;
}

export interface AppleSyncResult {
  ok: boolean;
  transport: 'macos' | 'caldav' | 'hybrid';
  providerLabel: string;
  reportTitle: string;
  watchOutSyncedCount: number;
  eventCardsSyncedCount: number;
  calendarName?: string;
  remindersListName?: string;
  consensusWatchOutSyncedCount?: number;
  consensusEventCardsSyncedCount?: number;
  consensusCalendarName?: string;
  consensusRemindersListName?: string;
  syncedProviders?: string[];
  syncedReportIds?: string[];
  warnings?: string[];
  error?: string;
}

export interface AppleUnsyncResult {
  ok: boolean;
  transport: 'macos' | 'caldav' | 'hybrid';
  providerLabel: string;
  reportTitle: string;
  watchOutRemovedCount: number;
  eventCardsRemovedCount: number;
  consensusWatchOutRemovedCount?: number;
  consensusEventCardsRemovedCount?: number;
  warnings?: string[];
  error?: string;
}

export interface WorkbenchSettings {
  theme: ThemeMode;
  prodTheme?: 'light' | 'dark';
  fontFamily: FontOption;
  reportsDir?: string;
  prodReportsDir?: string;
  profile: UserProfileConfig;
  privateLlm: PrivateLlmConfig;
  contextCache: ContextCacheConfig;
  referenceContextApi: ReferenceContextApiConfig;
  publicLlm: PublicLlmConfig;
  voice: VoiceConfig;
  notifications: NotificationConfig;
  appleSync?: AppleSyncConfig;
  promptBuilder: PromptBuilderSettings;
  requestTimeoutSeconds: number;
}

export interface LlmContextLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'error';
  message: string;
}

export interface LlmContextTelemetry {
  phase: 'Idle' | 'Thinking' | 'Ready' | 'Error';
  isThinking: boolean;
  startedAtMs?: number;
  promptChars: number;
  historyTurnsUsed: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  tokensPerSecond?: number;
  durationMs?: number;
  lastError: string;
  refContextDomain?: string;
  refContextTokens?: number;
  refContextChars?: number;
}
