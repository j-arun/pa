import { execFile } from 'child_process';
import crypto from 'crypto';
import type {
  AnyAdapterId,
  AppleSyncConfig,
  AppleSyncMode,
  AppleSyncResult,
  AppleUnsyncResult,
  CarefulDateItem,
  EventCardItem,
  PromptDomain,
  RatedThreadRecord,
} from '../src/types/workbench.ts';
import {
  normalizeEventCardItem,
  parseResponseEventsAndReport,
} from '../src/utils/eventParser.ts';

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
] as const;

const DOMAIN_DISPLAY_LABELS: Record<PromptDomain, string> = {
  astrology: 'Career',
  family: 'Family',
  finance: 'Finance',
  general: 'Love',
  health: 'Health',
  litigation: 'Litigation',
};

const ADAPTER_DISPLAY_LABELS: Record<AnyAdapterId, string> = {
  gemini: 'Gemini',
  fable: 'Fable',
  claude: 'Sonnet',
  chatgpt: 'ChatGPT',
  ollama: 'Local',
};

export interface AppleSyncCapabilities {
  platform: string;
  isMacOs: boolean;
  osascriptAvailable: boolean;
  caldavEndpoint: string;
  hasEnvCredentials: boolean;
}

export interface WatchOutSyncPayloadItem {
  uid: string;
  summary: string;
  legacySummary?: string;
  description: string;
  rawNote?: string;
  startIso: string;
  endIso: string;
  allDay: boolean;
  severity: 'high' | 'caution' | 'watch';
  highPriority?: boolean;
  domain: string;
  providerLabel: string;
  rawDateLabel: string;
}

export interface ReminderCardSyncPayloadItem {
  uid: string;
  title: string;
  body: string;
  dueIso: string | null;
  remindIso: string | null;
  priority: number;
  category: string;
  providerLabel: string;
  whenLabel: string;
  probabilityLabel: string;
  rawTitle?: string;
  rawHowText?: string;
}

export interface AppleSyncFallbackPayload {
  title?: string;
  providerLabel?: string;
  threadMonth?: string;
  threadYear?: number;
  promptDomain?: PromptDomain;
  carefulDates?: CarefulDateItem[];
  eventCards?: EventCardItem[];
}

export function getAppleSyncCapabilities(): AppleSyncCapabilities {
  const isMacOs = process.platform === 'darwin';
  return {
    platform: process.platform,
    isMacOs,
    osascriptAvailable: isMacOs,
    caldavEndpoint: 'https://caldav.icloud.com/',
    hasEnvCredentials: Boolean(
      process.env.ICLOUD_APPLE_ID?.trim() && process.env.ICLOUD_APP_PASSWORD?.trim(),
    ),
  };
}

function getProviderDisplayName(adapterId?: string, scope?: string): string {
  if (adapterId && adapterId in ADAPTER_DISPLAY_LABELS) {
    return ADAPTER_DISPLAY_LABELS[adapterId as AnyAdapterId];
  }
  return scope === 'private' ? 'Local' : 'Gemini';
}

export interface ProviderCalendarStyle {
  targetName: string;
  hexColor8: string;
  hexColor6: string;
  rgbFloat: [number, number, number];
}

export const CONSENSUS_CALENDAR_NAME = 'Consensus';

export const CONSENSUS_CALENDAR_STYLE: ProviderCalendarStyle = {
  targetName: CONSENSUS_CALENDAR_NAME,
  hexColor8: '#FF3B30FF',
  hexColor6: '#FF3B30',
  rgbFloat: [1.0, 0.231, 0.188],
};

export function resolveProviderCalendarStyle(
  providerLabel: string,
): ProviderCalendarStyle | null {
  const lower = providerLabel.trim().toLowerCase();
  if (lower === 'gemini') {
    return {
      targetName: 'Gemini',
      hexColor8: '#34C759FF',
      hexColor6: '#34C759',
      rgbFloat: [0.204, 0.78, 0.349],
    };
  }
  if (lower === 'fable') {
    return {
      targetName: 'Fable',
      hexColor8: '#007AFFFF',
      hexColor6: '#007AFF',
      rgbFloat: [0.0, 0.478, 1.0],
    };
  }
  if (lower === 'consensus') {
    return CONSENSUS_CALENDAR_STYLE;
  }
  return null;
}

function getSeverityLabel(sev?: CarefulDateItem['severity']): string {
  if (sev === 'high') return 'High Care';
  if (sev === 'watch') return 'Watch';
  return 'Caution';
}

function resolveMonthIndex(rawMonth?: string): number | null {
  if (!rawMonth) return null;
  const lower = rawMonth.trim().toLowerCase();
  const idx = MONTHS.findIndex(
    (m) => m === lower || m.slice(0, 3) === lower.slice(0, 3),
  );
  if (idx >= 0) return idx;
  const num = Number(lower);
  if (Number.isInteger(num) && num >= 1 && num <= 12) return num - 1;
  return null;
}

function parseClockTime(raw: string): { hours: number; minutes: number } | null {
  const match = raw.match(/\b(\d{1,2}):(\d{2})(?:\s*(am|pm))?\b/i);
  if (match) {
    let hours = Number(match[1]);
    const minutes = Number(match[2]);
    const ampm = match[3]?.toLowerCase();
    if (ampm === 'pm' && hours < 12) hours += 12;
    if (ampm === 'am' && hours === 12) hours = 0;
    if (hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59) {
      return { hours, minutes };
    }
  }
  const simpleAmPm = raw.match(/\b(\d{1,2})\s*(am|pm)\b/i);
  if (simpleAmPm) {
    let hours = Number(simpleAmPm[1]);
    const ampm = simpleAmPm[2].toLowerCase();
    if (ampm === 'pm' && hours < 12) hours += 12;
    if (ampm === 'am' && hours === 12) hours = 0;
    if (hours >= 0 && hours <= 23) {
      return { hours, minutes: 0 };
    }
  }
  return null;
}

function extractClockTimeRange(
  raw: string,
): { start: { hours: number; minutes: number }; end: { hours: number; minutes: number } } | null {
  const rangeMatch = raw.match(
    /\b(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:-|–|—|to)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/i,
  );
  if (rangeMatch) {
    let startStr = rangeMatch[1].trim();
    const endStr = rangeMatch[2].trim();
    const endAmPm = endStr.match(/(am|pm)/i)?.[1];
    if (endAmPm && !/(am|pm)/i.test(startStr)) {
      startStr = `${startStr} ${endAmPm}`;
    }
    const start = parseClockTime(startStr);
    const end = parseClockTime(endStr);
    if (start && end) {
      return { start, end };
    }
  }
  const single = parseClockTime(raw);
  if (single) {
    const endHour = (single.hours + 1) % 24;
    return {
      start: single,
      end: { hours: endHour, minutes: single.minutes },
    };
  }
  return null;
}

function parseSingleDateFromSegment(
  segment: string,
  fallbackYear: number,
  fallbackMonthIdx: number,
): Date | null {
  const isoMatch = segment.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]) - 1;
    const d = Number(isoMatch[3]);
    const dt = new Date(y, m, d, 0, 0, 0, 0);
    if (!Number.isNaN(dt.getTime())) return dt;
  }

  const slashMatch = segment.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/);
  if (slashMatch) {
    const m = Number(slashMatch[1]) - 1;
    const d = Number(slashMatch[2]);
    let y = Number(slashMatch[3]);
    if (y < 100) y += 2000;
    const dt = new Date(y, m, d, 0, 0, 0, 0);
    if (!Number.isNaN(dt.getTime())) return dt;
  }

  const monthNamesRegex =
    '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

  const mdyMatch = segment.match(
    new RegExp(`\\b${monthNamesRegex}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?\\b`, 'i'),
  );
  if (mdyMatch) {
    const mIdx = resolveMonthIndex(mdyMatch[1]);
    const day = Number(mdyMatch[2]);
    const y = mdyMatch[3] ? Number(mdyMatch[3]) : fallbackYear;
    if (mIdx !== null && day >= 1 && day <= 31) {
      return new Date(y, mIdx, day, 0, 0, 0, 0);
    }
  }

  const dmyMatch = segment.match(
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${monthNamesRegex}(?:,?\\s*(\\d{4}))?\\b`, 'i'),
  );
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const mIdx = resolveMonthIndex(dmyMatch[2]);
    const y = dmyMatch[3] ? Number(dmyMatch[3]) : fallbackYear;
    if (mIdx !== null && day >= 1 && day <= 31) {
      return new Date(y, mIdx, day, 0, 0, 0, 0);
    }
  }

  // Day-only inside a range like "Mar 14-16, 2027"
  const bareDay = segment.trim().match(/^(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?$/i);
  if (bareDay) {
    const day = Number(bareDay[1]);
    const y = bareDay[2] ? Number(bareDay[2]) : fallbackYear;
    if (day >= 1 && day <= 31) {
      return new Date(y, fallbackMonthIdx, day, 0, 0, 0, 0);
    }
  }

  return null;
}

export function parseEventWindow(
  rawLabel: string,
  fallbackMonth?: string,
  fallbackYear?: number,
): { startDate: Date; endDate: Date; allDay: boolean } {
  const now = new Date();
  const baseYear =
    typeof fallbackYear === 'number' && fallbackYear >= 1990 && fallbackYear <= 2090
      ? Math.round(fallbackYear)
      : now.getFullYear();
  const baseMonthIdx = resolveMonthIndex(fallbackMonth) ?? now.getMonth();

  const text = (rawLabel || '').trim();
  const timeRange = extractClockTimeRange(text);

  // Check range separator between two dates (avoid splitting ISO YYYY-MM-DD hyphens)
  const datePartOnly = text
    .replace(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)?\s*(?:-|–|—|to)\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/gi, ' ')
    .replace(/\b\d{1,2}:\d{2}\s*(?:-|–|—|to)\s*\d{1,2}:\d{2}\b/gi, ' ');

  let startDate: Date | null = null;
  let endDate: Date | null = null;

  const sameMonthRange = datePartOnly.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})(?:,?\s*(\d{4}))?/i,
  );
  if (sameMonthRange) {
    const mIdx = resolveMonthIndex(sameMonthRange[1]) ?? baseMonthIdx;
    const d1 = Number(sameMonthRange[2]);
    const d2 = Number(sameMonthRange[3]);
    const yr = sameMonthRange[4] ? Number(sameMonthRange[4]) : baseYear;
    startDate = new Date(yr, mIdx, d1, 0, 0, 0, 0);
    endDate = new Date(yr, mIdx, Math.max(d1, d2), 0, 0, 0, 0);
  } else {
    const rangeSegments = datePartOnly.split(/\s+(?:to|through|until|–|—)\s+|\s+-\s+/i);
    if (rangeSegments.length >= 2) {
      startDate = parseSingleDateFromSegment(rangeSegments[0], baseYear, baseMonthIdx);
      const refMonth = startDate ? startDate.getMonth() : baseMonthIdx;
      const refYear = startDate ? startDate.getFullYear() : baseYear;
      endDate = parseSingleDateFromSegment(rangeSegments[1], refYear, refMonth);
    }
    if (!startDate) {
      startDate = parseSingleDateFromSegment(datePartOnly, baseYear, baseMonthIdx);
    }
  }

  if (!startDate) {
    const lower = text.toLowerCase();
    let heuristicDay = 1;
    if (/\b(early|first\s+week|1st\s+week)\b/.test(lower)) heuristicDay = 5;
    else if (/\b(second\s+week|2nd\s+week)\b/.test(lower)) heuristicDay = 11;
    else if (/\b(mid|middle|third\s+week|3rd\s+week)\b/.test(lower)) heuristicDay = 15;
    else if (/\b(fourth\s+week|4th\s+week|late|end)\b/.test(lower)) heuristicDay = 24;
    const mentionedMonth = resolveMonthIndex(
      text.match(
        /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i,
      )?.[1],
    );
    const mentionedYear = text.match(/\b(20\d{2})\b/)?.[1];
    startDate = new Date(
      mentionedYear ? Number(mentionedYear) : baseYear,
      mentionedMonth ?? baseMonthIdx,
      heuristicDay,
      0,
      0,
      0,
      0,
    );
  }

  if (!endDate || endDate.getTime() < startDate.getTime()) {
    endDate = new Date(startDate.getTime());
  }

  if (timeRange) {
    const timedStart = new Date(
      startDate.getFullYear(),
      startDate.getMonth(),
      startDate.getDate(),
      timeRange.start.hours,
      timeRange.start.minutes,
      0,
      0,
    );
    const timedEnd = new Date(
      endDate.getFullYear(),
      endDate.getMonth(),
      endDate.getDate(),
      timeRange.end.hours,
      timeRange.end.minutes,
      0,
      0,
    );
    if (timedEnd.getTime() <= timedStart.getTime()) {
      timedEnd.setTime(timedStart.getTime() + 60 * 60 * 1000);
    }
    return { startDate: timedStart, endDate: timedEnd, allDay: false };
  }

  const allDayStart = new Date(
    startDate.getFullYear(),
    startDate.getMonth(),
    startDate.getDate(),
    0,
    0,
    0,
    0,
  );
  const allDayEnd = new Date(
    endDate.getFullYear(),
    endDate.getMonth(),
    endDate.getDate(),
    23,
    59,
    0,
    0,
  );
  return { startDate: allDayStart, endDate: allDayEnd, allDay: true };
}

function buildDeterministicUid(prefix: string, seed: string): string {
  const hash = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 20);
  return `${prefix}-${hash}`;
}

function parsePriorityFromProbability(probText: string): number {
  const lower = probText.toLowerCase();
  const pct = Number(probText.match(/(\d{1,3})\s*%/)?.[1] ?? 'NaN');
  if (/\b(high|very\s*high|certain|strong)\b/.test(lower) || (Number.isFinite(pct) && pct >= 75)) {
    return 1; // High
  }
  if (/\b(medium|moderate|mostly|probable|likely)\b/.test(lower) || (Number.isFinite(pct) && pct >= 50)) {
    return 5; // Medium
  }
  return 9; // Low
}

function trimClauseAtWordBoundary(text: string, maxChars: number): string {
  const cleaned = text.replace(/[\s,;:\-–—]+$/g, '').trim();
  if (cleaned.length <= maxChars) return cleaned;
  const sliced = cleaned.slice(0, maxChars);
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxChars * 0.55) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[\s,;:\-–—]+$/g, '').trim()}…`;
}

function compactHeadlineClause(rawClause: string, maxChars: number): string {
  let text = rawClause
    .replace(/\s+/g, ' ')
    .replace(/^(?:any|all|certain|some|making\s+(?:any|speculative|impulsive|hasty|major|risky)|sending\s+any|taking\s+any|pushing\s+through)\s+/i, (m) => {
      const keepAdj = m.match(/\b(speculative|impulsive|hasty|major|risky)\b/i);
      return keepAdj ? `${keepAdj[1].toLowerCase()} ` : '';
    })
    .replace(/\b(?:during\s+this\s+(?:window|period|time)|right\s+now|at\s+all\s+costs)\b/gi, '')
    .replace(/\b(impulsive|hasty|sudden)\s+decision(?:s)?\s+to\s+/gi, '$1 ')
    .replace(/\bdecision(?:s)?\s+to\s+/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s,;:.!?]+$/g, '')
    .trim();

  if (text.length <= maxChars) return text;

  const prepCut = text
    .replace(/\s+(?:to|with|for|on|in|about|around|during|from)\s+(?:the\s+|your\s+|a\s+|an\s+)?[^,;]{4,}$/i, '')
    .trim();
  if (prepCut.length >= 12) {
    text = prepCut;
  }

  if (text.length <= maxChars) return text;

  text = text
    .replace(/\s+or\s+[a-z-]+(?=\s+[a-z-]+)/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  return trimClauseAtWordBoundary(text, maxChars);
}

const NEGATIVE_PREFIX_REGEX =
  /^(?:what\s+to\s+avoid|things?\s+to\s+avoid|please\s+avoid|strictly\s+avoid|best\s+to\s+avoid|avoid|do\s+not|don't|refrain\s+from|never|watch\s+out\s+for|be\s+careful\s+(?:not\s+to|with|of|around)|exercise\s+(?:extra\s+)?care\s+(?:with|around|during)|resist)\s*[:\-–—]?\s*/i;

const POSITIVE_LEADIN_REGEX =
  /^(?:you\s+should|please|remember\s+to|make\s+sure\s+to|be\s+sure\s+to|it\s+is\s+(?:best|wise|important|helpful)\s+to|best\s+to|try\s+to|need\s+to|aim\s+to)\s+/i;

const POSITIVE_IMPERATIVE_REGEX =
  /^(?:follow|keep|stay|focus|prioritize|verify|confirm|review|double-check|check|document|back\s+up|protect|maintain|stick\s+to|wait(?:\s+for)?|pause(?:\s+before)?|take\s+(?:time|breaks?|care|notes)|be\s+(?:patient|calm|clear|cautious|mindful|prepared)|communicate|clarify|listen|prepare|consult|monitor|plan|read|save|seek|track|use|ensure|give\s+(?:time|space)|set\s+boundaries|practice|rest|pace\s+yourself)\b/i;

const NEGATIVE_RISK_SIGNAL_REGEX =
  /\b(?:avoid|never|don't|do\s+not|impulsive|emotional|apologetic|rejection|overspending|speculative|risky|high-risk|fatigue|exhaustion|burnout|skipping|ignoring|neglecting|treating\b.*\brejection|arguing|conflict|confrontation|escalation|hasty|rash|unplanned|unverified|gossip|panic|overreacting|overthinking|procrastinat\w*|debt|gambling|ego|blame|stubborn|resentment|friction|misunderstanding|strain|excessive|signing\b.*\bwithout|lending\b.*\bmoney|stopping\b.*\bsearch)\b/i;

const POSITIVE_NOUN_SIGNAL_REGEX =
  /\b(?:patience|calm|clarity|written\s+confirmation|documentation|backup|rest|sleep|hydration|balance|diplomacy|tact|transparency|verification|review|preparation|planning|boundaries|routine|discipline|moderation|listening|careful\s+\w+|steady\s+\w+|protocol|steps|schedule|checklist|guidelines)\b/i;

const FOLLOW_NOUN_REGEX = /\b(?:protocol|steps|routine|schedule|checklist|plan|budget|advice|guidelines|process)\b/i;

function capitalizeHeadlineStart(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return /^[a-z]/.test(trimmed) ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1) : trimmed;
}

export function buildWatchOutHeadline(rawNote: string): string {
  const cleaned = (rawNote || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Exercise extra care';

  const firstSentence = (cleaned.split(/(?<=[.!?])\s+/)[0] || cleaned)
    .replace(/[.!?]+$/g, '')
    .trim();

  if (/^exercise\s+(?:extra\s+)?care\s+(?:around|during)\b/i.test(firstSentence)) {
    return 'Exercise extra care';
  }

  let polarity: 'avoid' | 'imperative' | 'follow' | 'focus' = 'avoid';
  let core = firstSentence;

  if (NEGATIVE_PREFIX_REGEX.test(firstSentence)) {
    polarity = 'avoid';
    core = firstSentence.replace(NEGATIVE_PREFIX_REGEX, '').trim();
  } else {
    const strippedLeadIn = firstSentence.replace(POSITIVE_LEADIN_REGEX, '').trim();
    if (POSITIVE_IMPERATIVE_REGEX.test(strippedLeadIn)) {
      polarity = 'imperative';
      core = strippedLeadIn;
    } else if (
      POSITIVE_NOUN_SIGNAL_REGEX.test(firstSentence) &&
      !NEGATIVE_RISK_SIGNAL_REGEX.test(firstSentence)
    ) {
      polarity = FOLLOW_NOUN_REGEX.test(firstSentence) ? 'follow' : 'focus';
      core = firstSentence;
    } else {
      polarity = 'avoid';
      core = firstSentence;
    }
  }

  if (!core) return 'Exercise extra care';

  const normalizedCore = /^[A-Z][a-z]/.test(core)
    ? core.charAt(0).toLowerCase() + core.slice(1)
    : core;

  const MAX_BODY_CHARS = polarity === 'imperative' ? 62 : 56;
  const formatOutput = (body: string): string => {
    const cleanBody = body.trim();
    if (!cleanBody) return 'Exercise extra care';
    if (polarity === 'imperative') return capitalizeHeadlineStart(cleanBody);
    if (polarity === 'follow') return `Follow ${cleanBody}`;
    if (polarity === 'focus') return `Focus on ${cleanBody}`;
    return `Avoid ${cleanBody}`;
  };

  if (normalizedCore.length <= MAX_BODY_CHARS) {
    return formatOutput(normalizedCore);
  }

  const parts = normalizedCore
    .split(/\s+(?:and|;)\s+|\s+or\s+(?=(?:[a-z]+ing|make|making|take|taking|send|sending|sign|signing|push|pushing|skip|skipping|ignore|ignoring|start|starting|stop|stopping|buy|buying|sell|selling|rush|rushing|react|reacting|bring|bringing|say|saying|do|doing|keep|follow|stay|verify|confirm|review|double-check|check|document|protect|maintain|wait|prepare|consult|monitor|communicate|clarify|any)\b)/i)
    .filter((p) => p.trim().length >= 8);
  if (parts.length >= 2) {
    const halfBudget = polarity === 'imperative' ? 29 : 26;
    const firstPart = compactHeadlineClause(parts[0], halfBudget);
    const secondPart = compactHeadlineClause(parts[1], halfBudget);
    const combined = `${firstPart} & ${secondPart}`.replace(/\s+/g, ' ').trim();
    if (combined.length <= MAX_BODY_CHARS) {
      return formatOutput(combined);
    }
    return formatOutput(trimClauseAtWordBoundary(combined, MAX_BODY_CHARS));
  }

  return formatOutput(compactHeadlineClause(normalizedCore, MAX_BODY_CHARS));
}

export const buildWatchOutAvoidHeadline = buildWatchOutHeadline;

export function buildSyncItemsFromReport(
  record: RatedThreadRecord | null,
  fallback?: AppleSyncFallbackPayload,
): {
  reportId: string;
  reportTitle: string;
  providerLabel: string;
  watchOutEvents: WatchOutSyncPayloadItem[];
  reminderCards: ReminderCardSyncPayloadItem[];
} {
  const turns = record?.turns ?? [];
  const qTurn = turns.find((t) => t.role === 'user');
  const assistantReplies = turns.filter((t) => t.role === 'assistant');
  const latestReply = assistantReplies[assistantReplies.length - 1];

  const reportId = record?.id || `report-${Date.now()}`;
  const reportTitle =
    fallback?.title?.trim() || qTurn?.threadName?.trim() || 'Assistant Report';
  const threadMonth = fallback?.threadMonth || qTurn?.threadMonth;
  const threadYear = fallback?.threadYear ?? qTurn?.threadYear;
  const domainCode = normalizeReportDomainForSync(
    fallback?.promptDomain ?? qTurn?.promptDomain,
    record?.relativePath,
  );
  const defaultDomainLabel = DOMAIN_DISPLAY_LABELS[domainCode] || 'Career';
  const providerLabel =
    fallback?.providerLabel?.trim() ||
    getProviderDisplayName(
      latestReply?.adapterId ?? qTurn?.adapterId,
      latestReply?.scope ?? qTurn?.scope,
    );
  const modelName =
    latestReply?.model && !/local html/i.test(latestReply.model)
      ? latestReply.model
      : '';
  const providerAttribution = modelName
    ? `${providerLabel} (${modelName})`
    : providerLabel;

  const carefulDates: CarefulDateItem[] = [];
  const eventCards: EventCardItem[] = [];
  const seenCarefulKeys = new Set<string>();
  const seenEventKeys = new Set<string>();

  for (const reply of assistantReplies) {
    const parsed =
      typeof reply.content === 'string' && reply.content.trim().length > 40
        ? parseResponseEventsAndReport(reply.content, domainCode)
        : { events: [], carefulDates: [] };

    const replyCareful =
      parsed.carefulDates.length > 0
        ? parsed.carefulDates
        : Array.isArray(reply.carefulDates)
          ? reply.carefulDates
          : [];
    for (const item of replyCareful) {
      const key = `${item.domain}|${item.date}|${item.note}`.toLowerCase();
      if (seenCarefulKeys.has(key)) continue;
      seenCarefulKeys.add(key);
      carefulDates.push(item);
    }

    const replyEvents =
      parsed.events.length > 0
        ? parsed.events
        : Array.isArray(reply.eventCards)
          ? reply.eventCards.map((evt, idx) => normalizeEventCardItem(evt, idx))
          : [];
    for (const evt of replyEvents) {
      const key = `${evt.title}|${evt.when || evt.dateRange || ''}`.toLowerCase();
      if (seenEventKeys.has(key)) continue;
      seenEventKeys.add(key);
      eventCards.push(evt);
    }
  }

  if (Array.isArray(fallback?.carefulDates)) {
    for (const item of fallback.carefulDates) {
      const key = `${item.domain}|${item.date}|${item.note}`.toLowerCase();
      if (seenCarefulKeys.has(key)) continue;
      seenCarefulKeys.add(key);
      carefulDates.push(item);
    }
  }
  if (Array.isArray(fallback?.eventCards)) {
    for (const evt of fallback.eventCards) {
      const key = `${evt.title}|${evt.when || evt.dateRange || ''}`.toLowerCase();
      if (seenEventKeys.has(key)) continue;
      seenEventKeys.add(key);
      eventCards.push(evt);
    }
  }

  const watchOutEvents: WatchOutSyncPayloadItem[] = carefulDates.map((item, idx) => {
    const severity = item.severity || 'caution';
    const sevLabel = getSeverityLabel(severity);
    const itemDomain = defaultDomainLabel;
    const rawDateLabel = (item.date || 'Upcoming window').trim();
    const { startDate, endDate, allDay } = parseEventWindow(
      rawDateLabel,
      threadMonth,
      threadYear,
    );
    const uid = buildDeterministicUid(
      'pa-watchout',
      `${reportId}|${idx}|${itemDomain}|${rawDateLabel}|${item.note}`,
    );
    const rawNote = (item.note || 'Exercise extra care during this window.').trim();
    const actionHeadline = buildWatchOutHeadline(rawNote);
    const summary = `[${sevLabel}] ${itemDomain} — ${actionHeadline}`;
    const legacySummary = `[${sevLabel}] ${itemDomain} (${providerLabel}) — WatchOut`;
    const description = [
      `Headline: ${actionHeadline}`,
      `Domain: ${itemDomain}`,
      `WatchOut Window: ${rawDateLabel}`,
      `Provider: ${providerAttribution}`,
      '',
      rawNote,
      '',
      `[PA-UID:${uid}]`,
    ].join('\n');

    return {
      uid,
      summary,
      legacySummary,
      description,
      rawNote,
      startIso: startDate.toISOString(),
      endIso: endDate.toISOString(),
      allDay,
      severity,
      domain: itemDomain,
      providerLabel,
      rawDateLabel,
    };
  });

  const fallbackWindowText =
    threadMonth && threadYear ? `${threadMonth} ${threadYear}` : '';

  const reminderCards: ReminderCardSyncPayloadItem[] = eventCards.map((card, idx) => {
    const whenLabel = (card.when || card.dateRange || card.timeframe || '').trim();
    const probabilityLabel = (card.probability || card.likelihood || '').trim();
    const category = defaultDomainLabel;
    const howText = (card.how || card.summary || '').trim();
    const uid = buildDeterministicUid(
      'pa-card',
      `${reportId}|${idx}|${card.title}|${whenLabel}|${category}`,
    );
    const effectiveWhen = whenLabel || fallbackWindowText;
    const parsedWindow = effectiveWhen
      ? parseEventWindow(effectiveWhen, threadMonth, threadYear)
      : null;

    let dueIso: string | null = null;
    let remindIso: string | null = null;
    if (parsedWindow) {
      const targetDt = new Date(parsedWindow.startDate.getTime());
      if (parsedWindow.allDay) {
        targetDt.setHours(9, 0, 0, 0);
      }
      dueIso = targetDt.toISOString();
      remindIso = targetDt.toISOString();
    }

    const title = `${card.title.trim()} (${providerLabel})`;
    const body = [
      whenLabel ? `When: ${whenLabel}` : '',
      probabilityLabel ? `Probability: ${probabilityLabel}` : '',
      `Domain: ${category}`,
      `Provider: ${providerAttribution}`,
      '',
      howText ? 'How it will happen:' : '',
      howText,
      '',
      `[PA-UID:${uid}]`,
    ]
      .filter((line, i, arr) => !(line === '' && (arr[i - 1] === '' || i === 0)))
      .join('\n')
      .trim();

    return {
      uid,
      title,
      body,
      dueIso,
      remindIso,
      priority: parsePriorityFromProbability(probabilityLabel),
      category,
      providerLabel,
      whenLabel,
      probabilityLabel,
      rawTitle: card.title.trim(),
      rawHowText: howText,
    };
  });

  return {
    reportId,
    reportTitle,
    providerLabel,
    watchOutEvents,
    reminderCards,
  };
}

// ---------------------------------------------------------------------------
// Cross-Provider Consensus Engine (Gemini + Fable -> Red "Consensus" Calendar & List)
// ---------------------------------------------------------------------------

const CONSENSUS_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'your',
  'you',
  'may',
  'can',
  'will',
  'into',
  'over',
  'near',
  'during',
  'around',
  'between',
  'through',
  'about',
  'avoid',
  'care',
  'careful',
  'exercise',
  'extra',
  'watch',
  'caution',
  'high',
  'risk',
  'window',
  'period',
  'time',
  'days',
  'day',
  'month',
  'week',
  'make',
  'making',
  'take',
  'taking',
  'keep',
  'stay',
  'have',
  'has',
  'being',
  'been',
  'more',
  'most',
  'very',
  'some',
  'any',
  'all',
  'not',
  'but',
  'when',
  'while',
  'how',
  'what',
  'likely',
  'possible',
  'potential',
  'probable',
  'probability',
  'could',
  'might',
  'should',
  'career',
  'family',
  'finance',
  'love',
  'health',
  'litigation',
  'general',
  'gemini',
  'fable',
]);

const CONCEPT_SYNONYM_MAP: Record<string, string> = {
  promotion: 'advancement',
  promotions: 'advancement',
  promote: 'advancement',
  promoted: 'advancement',
  raise: 'compensation',
  raises: 'compensation',
  salary: 'compensation',
  pay: 'compensation',
  bonus: 'compensation',
  bonuses: 'compensation',
  appraisal: 'compensation',
  appraisals: 'compensation',
  increment: 'compensation',
  income: 'compensation',
  earnings: 'compensation',
  recognition: 'recognition',
  praise: 'recognition',
  appreciation: 'recognition',
  award: 'recognition',
  credit: 'recognition',
  breakthrough: 'recognition',
  milestone: 'recognition',
  visibility: 'recognition',
  job: 'role_change',
  role: 'role_change',
  offer: 'role_change',
  offers: 'role_change',
  interview: 'role_change',
  interviews: 'role_change',
  hiring: 'role_change',
  recruitment: 'role_change',
  opportunity: 'opportunity',
  opportunities: 'opportunity',
  lead: 'opportunity',
  leads: 'opportunity',
  contract: 'agreement',
  contracts: 'agreement',
  agreement: 'agreement',
  agreements: 'agreement',
  sign: 'agreement',
  signing: 'agreement',
  document: 'agreement',
  documents: 'agreement',
  paperwork: 'agreement',
  legal: 'legal',
  lawsuit: 'legal',
  court: 'legal',
  attorney: 'legal',
  lawyer: 'legal',
  hearing: 'legal',
  filing: 'legal',
  dispute: 'conflict',
  argument: 'conflict',
  arguments: 'conflict',
  conflict: 'conflict',
  conflicts: 'conflict',
  tension: 'conflict',
  tensions: 'conflict',
  friction: 'conflict',
  clash: 'conflict',
  disagreement: 'conflict',
  confrontation: 'conflict',
  impulsive: 'haste',
  hasty: 'haste',
  rash: 'haste',
  rush: 'haste',
  rushing: 'haste',
  sudden: 'haste',
  overreact: 'haste',
  overreacting: 'haste',
  spend: 'expense',
  spending: 'expense',
  overspend: 'expense',
  overspending: 'expense',
  expense: 'expense',
  expenses: 'expense',
  cost: 'expense',
  costs: 'expense',
  purchase: 'expense',
  buying: 'expense',
  budget: 'expense',
  investment: 'finance_move',
  investments: 'finance_move',
  invest: 'finance_move',
  speculative: 'finance_move',
  trading: 'finance_move',
  stock: 'finance_move',
  stocks: 'finance_move',
  loan: 'finance_move',
  debt: 'finance_move',
  boss: 'stakeholder',
  manager: 'stakeholder',
  leadership: 'stakeholder',
  supervisor: 'stakeholder',
  client: 'stakeholder',
  clients: 'stakeholder',
  colleague: 'stakeholder',
  colleagues: 'stakeholder',
  coworker: 'stakeholder',
  team: 'stakeholder',
  partner: 'partner',
  spouse: 'partner',
  relationship: 'partner',
  marriage: 'partner',
  romance: 'partner',
  romantic: 'partner',
  dating: 'partner',
  communication: 'communication',
  communicate: 'communication',
  email: 'communication',
  emails: 'communication',
  message: 'communication',
  messages: 'communication',
  misunderstanding: 'communication',
  misunderstandings: 'communication',
  conversation: 'communication',
  meeting: 'meeting',
  meetings: 'meeting',
  presentation: 'meeting',
  review: 'meeting',
  reviews: 'meeting',
  discussion: 'meeting',
  negotiation: 'meeting',
  negotiations: 'meeting',
  delay: 'delay',
  delays: 'delay',
  delayed: 'delay',
  postpone: 'delay',
  postponed: 'delay',
  reschedule: 'delay',
  stalled: 'delay',
  obstacle: 'delay',
  obstacles: 'delay',
  travel: 'travel',
  trip: 'travel',
  trips: 'travel',
  journey: 'travel',
  flight: 'travel',
  commute: 'travel',
  relocation: 'travel',
  fatigue: 'wellness',
  exhaustion: 'wellness',
  burnout: 'wellness',
  stress: 'wellness',
  sleep: 'wellness',
  rest: 'wellness',
  headache: 'wellness',
  strain: 'wellness',
  illness: 'wellness',
  injury: 'wellness',
  immunity: 'wellness',
  diet: 'wellness',
  energy: 'wellness',
};

const NEGATIVE_POLARITY_REGEX =
  /\b(avoid|caution|warning|delay|delays|delayed|conflict|tension|friction|dispute|strain|fatigue|burnout|stress|expense|overspend|setback|loss|obstacle|rejection|misunderstanding|risk|risky|impulsive|hasty)\b/i;

const POSITIVE_POLARITY_REGEX =
  /\b(gain|gains|promotion|bonus|raise|offer|recognition|breakthrough|success|approval|harmony|support|opportunity|growth|profit|reward|progress|clarity|settlement|resolution)\b/i;

function extractConceptTokens(raw: string): Set<string> {
  const tokens = new Set<string>();
  const words = (raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !CONSENSUS_STOPWORDS.has(w));
  for (const w of words) {
    const mapped = CONCEPT_SYNONYM_MAP[w] ?? w.replace(/(?:ing|ed|es|s)$/, '');
    if (mapped.length >= 3 && !CONSENSUS_STOPWORDS.has(mapped)) {
      tokens.add(mapped);
    }
  }
  return tokens;
}

function countSharedConcepts(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const tok of a) {
    if (b.has(tok)) shared++;
  }
  return shared;
}

function getPolarity(raw: string): 'positive' | 'negative' | 'neutral' {
  const hasNeg = NEGATIVE_POLARITY_REGEX.test(raw);
  const hasPos = POSITIVE_POLARITY_REGEX.test(raw);
  if (hasNeg && !hasPos) return 'negative';
  if (hasPos && !hasNeg) return 'positive';
  return 'neutral';
}

function toDayIndex(dt: Date): number {
  return Math.floor(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()) / 86400000);
}

function dayIndexToLocalDate(dayIdx: number, hours = 0, minutes = 0): Date {
  const utcDt = new Date(dayIdx * 86400000);
  return new Date(
    utcDt.getUTCFullYear(),
    utcDt.getUTCMonth(),
    utcDt.getUTCDate(),
    hours,
    minutes,
    0,
    0,
  );
}

function formatWindowSpanLabel(startDayIdx: number, endDayIdx: number): string {
  const startDt = dayIndexToLocalDate(startDayIdx);
  const endDt = dayIndexToLocalDate(endDayIdx);
  const sMonth = (MONTHS[startDt.getMonth()] || '').slice(0, 3);
  const sMonthCap = sMonth ? sMonth.charAt(0).toUpperCase() + sMonth.slice(1) : '';
  const eMonth = (MONTHS[endDt.getMonth()] || '').slice(0, 3);
  const eMonthCap = eMonth ? eMonth.charAt(0).toUpperCase() + eMonth.slice(1) : '';
  if (startDayIdx === endDayIdx) {
    return `${sMonthCap} ${startDt.getDate()}, ${startDt.getFullYear()}`;
  }
  if (startDt.getFullYear() === endDt.getFullYear() && startDt.getMonth() === endDt.getMonth()) {
    return `${sMonthCap} ${startDt.getDate()}–${endDt.getDate()}, ${startDt.getFullYear()}`;
  }
  if (startDt.getFullYear() === endDt.getFullYear()) {
    return `${sMonthCap} ${startDt.getDate()} – ${eMonthCap} ${endDt.getDate()}, ${startDt.getFullYear()}`;
  }
  return `${sMonthCap} ${startDt.getDate()}, ${startDt.getFullYear()} – ${eMonthCap} ${endDt.getDate()}, ${endDt.getFullYear()}`;
}

function computeDayWindowRelation(
  aStartDay: number,
  aEndDay: number,
  bStartDay: number,
  bEndDay: number,
): {
  overlapDays: number;
  gapDays: number;
  agreedStartDay: number;
  agreedEndDay: number;
} {
  const interStart = Math.max(aStartDay, bStartDay);
  const interEnd = Math.min(aEndDay, bEndDay);
  if (interStart <= interEnd) {
    return {
      overlapDays: interEnd - interStart + 1,
      gapDays: 0,
      agreedStartDay: interStart,
      agreedEndDay: interEnd,
    };
  }
  const gapDays = interStart - interEnd;
  return {
    overlapDays: 0,
    gapDays,
    agreedStartDay: Math.min(aStartDay, bStartDay),
    agreedEndDay: Math.max(aEndDay, bEndDay),
  };
}

function hasExplicitDayInLabel(rawLabel: string): boolean {
  return /\b\d{1,2}\b/.test(rawLabel || '');
}

export function normalizeReportDomainForSync(
  rawDomain?: PromptDomain | string,
  relPath?: string,
): PromptDomain {
  if (rawDomain === 'finance' && relPath && /(?:^|\/)family(?:\/|$)/i.test(relPath)) {
    return 'family';
  }
  if (
    rawDomain === 'astrology' ||
    rawDomain === 'family' ||
    rawDomain === 'finance' ||
    rawDomain === 'general' ||
    rawDomain === 'health' ||
    rawDomain === 'litigation'
  ) {
    return rawDomain;
  }
  return 'astrology';
}

export interface ReportSyncIdentity {
  record: RatedThreadRecord;
  provider: 'gemini' | 'fable' | 'other';
  providerLabel: string;
  domainCode: PromptDomain;
  domainLabel: string;
  monthIndex: number;
  monthName: string;
  year: number;
  yearMonthKey: string;
}

export function extractReportSyncIdentity(
  record: RatedThreadRecord,
  fallback?: AppleSyncFallbackPayload,
): ReportSyncIdentity {
  const turns = record.turns ?? [];
  const qTurn = turns.find((t) => t.role === 'user');
  const aTurn = [...turns].reverse().find((t) => t.role === 'assistant');

  const rawAdapter = aTurn?.adapterId ?? qTurn?.adapterId;
  const rawScope = aTurn?.scope ?? qTurn?.scope;
  const providerLabel =
    fallback?.providerLabel?.trim() || getProviderDisplayName(rawAdapter, rawScope);
  const lowerProv = providerLabel.trim().toLowerCase();
  const provider: 'gemini' | 'fable' | 'other' =
    lowerProv === 'gemini' || rawAdapter === 'gemini'
      ? 'gemini'
      : lowerProv === 'fable' || rawAdapter === 'fable'
        ? 'fable'
        : 'other';

  const domainCode = normalizeReportDomainForSync(
    fallback?.promptDomain ?? qTurn?.promptDomain,
    record.relativePath,
  );
  const domainLabel = DOMAIN_DISPLAY_LABELS[domainCode] || 'Career';

  const fallbackIso = aTurn?.timestamp || qTurn?.timestamp || record.ratedAt;
  const parsedDt = fallbackIso ? new Date(fallbackIso) : new Date();
  const safeDt = Number.isNaN(parsedDt.getTime()) ? new Date() : parsedDt;

  const monthIndex =
    resolveMonthIndex(fallback?.threadMonth || qTurn?.threadMonth) ?? safeDt.getMonth();
  const rawMonthName = MONTHS[monthIndex] ?? MONTHS[safeDt.getMonth()];
  const monthName = rawMonthName.charAt(0).toUpperCase() + rawMonthName.slice(1);

  const rawYear = fallback?.threadYear ?? qTurn?.threadYear;
  const year =
    typeof rawYear === 'number' && Number.isFinite(rawYear) && rawYear >= 1990 && rawYear <= 2090
      ? Math.round(rawYear)
      : safeDt.getFullYear();

  const yearMonthKey = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;

  return {
    record,
    provider,
    providerLabel,
    domainCode,
    domainLabel,
    monthIndex,
    monthName,
    year,
    yearMonthKey,
  };
}

export function findCounterpartProviderReport(
  primary: ReportSyncIdentity,
  candidateRecords: RatedThreadRecord[],
): RatedThreadRecord | null {
  if (primary.provider !== 'gemini' && primary.provider !== 'fable') {
    return null;
  }
  const desiredCounterpart: 'gemini' | 'fable' =
    primary.provider === 'gemini' ? 'fable' : 'gemini';

  for (const cand of candidateRecords) {
    if (!cand || cand.id === primary.record.id) continue;
    const candId = extractReportSyncIdentity(cand);
    if (
      candId.provider === desiredCounterpart &&
      candId.domainCode === primary.domainCode &&
      candId.monthIndex === primary.monthIndex &&
      candId.year === primary.year
    ) {
      return cand;
    }
  }
  return null;
}

export function buildConsensusSyncItems(params: {
  geminiRecord: RatedThreadRecord;
  fableRecord: RatedThreadRecord;
  geminiFallback?: AppleSyncFallbackPayload;
  fableFallback?: AppleSyncFallbackPayload;
}): {
  domainLabel: string;
  monthName: string;
  year: number;
  watchOutEvents: WatchOutSyncPayloadItem[];
  reminderCards: ReminderCardSyncPayloadItem[];
} {
  const geminiId = extractReportSyncIdentity(params.geminiRecord, params.geminiFallback);
  const geminiExtracted = buildSyncItemsFromReport(params.geminiRecord, params.geminiFallback);
  const fableExtracted = buildSyncItemsFromReport(params.fableRecord, params.fableFallback);

  const domainCode = geminiId.domainCode;
  const domainLabel = geminiId.domainLabel;
  const monthName = geminiId.monthName;
  const year = geminiId.year;
  const yearMonthKey = geminiId.yearMonthKey;

  // 1. Compare Watch-Out timelines -> High Priority Red "Consensus" Calendar events
  type ScoredWatchOutPair = {
    gIdx: number;
    fIdx: number;
    score: number;
    agreedStartDay: number;
    agreedEndDay: number;
    agreedWindowLabel: string;
  };
  const watchOutCandidates: ScoredWatchOutPair[] = [];

  for (let gi = 0; gi < geminiExtracted.watchOutEvents.length; gi++) {
    const g = geminiExtracted.watchOutEvents[gi];
    const gStart = new Date(g.startIso);
    const gEnd = new Date(g.endIso);
    const gStartDay = toDayIndex(gStart);
    const gEndDay = toDayIndex(gEnd);
    const gTokens = extractConceptTokens(`${g.summary} ${g.description}`);
    const gExplicit = hasExplicitDayInLabel(g.rawDateLabel);

    for (let fi = 0; fi < fableExtracted.watchOutEvents.length; fi++) {
      const f = fableExtracted.watchOutEvents[fi];
      const fStart = new Date(f.startIso);
      const fEnd = new Date(f.endIso);
      const fStartDay = toDayIndex(fStart);
      const fEndDay = toDayIndex(fEnd);
      const fTokens = extractConceptTokens(`${f.summary} ${f.description}`);
      const fExplicit = hasExplicitDayInLabel(f.rawDateLabel);

      const rel = computeDayWindowRelation(gStartDay, gEndDay, fStartDay, fEndDay);
      const sharedConcepts = countSharedConcepts(gTokens, fTokens);

      // If dates don't both contain explicit day numbers, demand topic match to agree
      if ((!gExplicit || !fExplicit) && sharedConcepts < 1) {
        continue;
      }

      const qualifies =
        rel.overlapDays >= 1 || (rel.gapDays <= 1 && sharedConcepts >= 1);
      if (!qualifies) continue;

      const score =
        (rel.overlapDays >= 1 ? 100 + rel.overlapDays * 12 : 45) +
        sharedConcepts * 28 +
        (g.severity === 'high' || f.severity === 'high' ? 10 : 0);

      watchOutCandidates.push({
        gIdx: gi,
        fIdx: fi,
        score,
        agreedStartDay: rel.agreedStartDay,
        agreedEndDay: rel.agreedEndDay,
        agreedWindowLabel: formatWindowSpanLabel(rel.agreedStartDay, rel.agreedEndDay),
      });
    }
  }

  watchOutCandidates.sort((a, b) => b.score - a.score);
  const usedGeminiWatch = new Set<number>();
  const usedFableWatch = new Set<number>();
  const consensusWatchOutEvents: WatchOutSyncPayloadItem[] = [];

  for (const pair of watchOutCandidates) {
    if (usedGeminiWatch.has(pair.gIdx) || usedFableWatch.has(pair.fIdx)) continue;
    usedGeminiWatch.add(pair.gIdx);
    usedFableWatch.add(pair.fIdx);

    const g = geminiExtracted.watchOutEvents[pair.gIdx];
    const f = fableExtracted.watchOutEvents[pair.fIdx];

    const startDt = dayIndexToLocalDate(pair.agreedStartDay, 0, 0);
    const endDt = dayIndexToLocalDate(pair.agreedEndDay, 23, 59);

    const gHeadline = buildWatchOutHeadline(g.description);
    const fHeadline = buildWatchOutHeadline(f.description);
    const preferredHeadline =
      f.severity === 'high' && g.severity !== 'high'
        ? fHeadline
        : g.severity === 'high' && f.severity !== 'high'
          ? gHeadline
          : gHeadline.length <= fHeadline.length
            ? gHeadline
            : fHeadline;

    const uid = buildDeterministicUid(
      'pa-consensus-wo',
      `${domainCode}|${yearMonthKey}|${pair.agreedWindowLabel}|${g.uid}|${f.uid}`,
    );

    const summary = `[HIGH PRIORITY] ${domainLabel} — ${preferredHeadline}`;
    const gNote = (g.rawNote || g.description || '').trim();
    const fNote = (f.rawNote || f.description || '').trim();
    const description = [
      'Priority: High (Gemini + Fable Agreement)',
      `Domain: ${domainLabel}`,
      `WatchOut Window: ${pair.agreedWindowLabel}`,
      'Provider: Gemini + Fable',
      '',
      `Gemini (${g.rawDateLabel}): ${gNote}`,
      '',
      `Fable (${f.rawDateLabel}): ${fNote}`,
      '',
      `[PA-UID:${uid}]`,
    ].join('\n');

    consensusWatchOutEvents.push({
      uid,
      summary,
      description,
      startIso: startDt.toISOString(),
      endIso: endDt.toISOString(),
      allDay: true,
      severity: 'high',
      highPriority: true,
      domain: domainLabel,
      providerLabel: CONSENSUS_CALENDAR_NAME,
      rawDateLabel: pair.agreedWindowLabel,
    });
  }

  // 2. Compare Event Cards -> High Priority (1) Red "Consensus" Reminders
  type ScoredCardPair = {
    gIdx: number;
    fIdx: number;
    score: number;
    agreedStartDay: number;
    agreedEndDay: number;
    agreedWindowLabel: string;
    targetIso: string;
  };
  const cardCandidates: ScoredCardPair[] = [];

  for (let gi = 0; gi < geminiExtracted.reminderCards.length; gi++) {
    const g = geminiExtracted.reminderCards[gi];
    const gWin = parseEventWindow(g.whenLabel || `${monthName} ${year}`, monthName, year);
    const gStartDay = toDayIndex(gWin.startDate);
    const gEndDay = toDayIndex(gWin.endDate);
    const gTitle = (g.rawTitle || g.title.replace(/\s*\([^)]*\)\s*$/, '')).trim();
    const gHow = (g.rawHowText || '').trim();
    const gFull = `${gTitle} ${gHow}`;
    const gTokens = extractConceptTokens(gFull);
    const gPolarity = getPolarity(gFull);
    const gExplicit = hasExplicitDayInLabel(g.whenLabel);

    for (let fi = 0; fi < fableExtracted.reminderCards.length; fi++) {
      const f = fableExtracted.reminderCards[fi];
      const fWin = parseEventWindow(f.whenLabel || `${monthName} ${year}`, monthName, year);
      const fStartDay = toDayIndex(fWin.startDate);
      const fEndDay = toDayIndex(fWin.endDate);
      const fTitle = (f.rawTitle || f.title.replace(/\s*\([^)]*\)\s*$/, '')).trim();
      const fHow = (f.rawHowText || '').trim();
      const fFull = `${fTitle} ${fHow}`;
      const fTokens = extractConceptTokens(fFull);
      const fPolarity = getPolarity(fFull);
      const fExplicit = hasExplicitDayInLabel(f.whenLabel);

      // Avoid merging explicitly opposite outcomes (e.g. "Receive Bonus" vs "Financial Loss")
      if (
        gPolarity !== 'neutral' &&
        fPolarity !== 'neutral' &&
        gPolarity !== fPolarity
      ) {
        continue;
      }

      const rel = computeDayWindowRelation(gStartDay, gEndDay, fStartDay, fEndDay);
      const sharedConcepts = countSharedConcepts(gTokens, fTokens);

      let qualifies = false;
      if (gExplicit && fExplicit) {
        if (rel.gapDays <= 2 && sharedConcepts >= 1) {
          qualifies = true;
        } else if (rel.overlapDays >= 1) {
          qualifies = true;
        }
      } else {
        qualifies = sharedConcepts >= 2 && rel.gapDays <= 5;
      }

      if (!qualifies) continue;

      const score =
        (rel.overlapDays >= 1 ? 100 + rel.overlapDays * 10 : Math.max(20, 60 - rel.gapDays * 15)) +
        sharedConcepts * 30 +
        (gPolarity !== 'neutral' && gPolarity === fPolarity ? 12 : 0);

      const remindHours = !gWin.allDay
        ? gWin.startDate.getHours()
        : !fWin.allDay
          ? fWin.startDate.getHours()
          : 9;
      const remindMins = !gWin.allDay
        ? gWin.startDate.getMinutes()
        : !fWin.allDay
          ? fWin.startDate.getMinutes()
          : 0;
      const targetDt = dayIndexToLocalDate(pairStartOrOverlapDay(rel), remindHours, remindMins);

      cardCandidates.push({
        gIdx: gi,
        fIdx: fi,
        score,
        agreedStartDay: rel.agreedStartDay,
        agreedEndDay: rel.agreedEndDay,
        agreedWindowLabel: formatWindowSpanLabel(rel.agreedStartDay, rel.agreedEndDay),
        targetIso: targetDt.toISOString(),
      });
    }
  }

  cardCandidates.sort((a, b) => b.score - a.score);
  const usedGeminiCards = new Set<number>();
  const usedFableCards = new Set<number>();
  const consensusReminderCards: ReminderCardSyncPayloadItem[] = [];

  for (const pair of cardCandidates) {
    if (usedGeminiCards.has(pair.gIdx) || usedFableCards.has(pair.fIdx)) continue;
    usedGeminiCards.add(pair.gIdx);
    usedFableCards.add(pair.fIdx);

    const g = geminiExtracted.reminderCards[pair.gIdx];
    const f = fableExtracted.reminderCards[pair.fIdx];
    const gTitle = (g.rawTitle || g.title.replace(/\s*\([^)]*\)\s*$/, '')).trim();
    const fTitle = (f.rawTitle || f.title.replace(/\s*\([^)]*\)\s*$/, '')).trim();
    const baseTitle = gTitle.length <= fTitle.length ? gTitle : fTitle;

    const uid = buildDeterministicUid(
      'pa-consensus-card',
      `${domainCode}|${yearMonthKey}|${pair.agreedWindowLabel}|${g.uid}|${f.uid}`,
    );

    const combinedTitle = `${baseTitle} (Gemini + Fable)`;
    const combinedProb = [
      g.probabilityLabel ? `Gemini ${g.probabilityLabel}` : '',
      f.probabilityLabel ? `Fable ${f.probabilityLabel}` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    const bodyLines = [
      'Priority: High (Gemini + Fable Agreement)',
      `When: ${pair.agreedWindowLabel}`,
      combinedProb ? `Probability: ${combinedProb}` : '',
      `Domain: ${domainLabel}`,
      'Provider: Gemini + Fable',
      '',
      `Gemini (${g.whenLabel || pair.agreedWindowLabel}${g.probabilityLabel ? ` · ${g.probabilityLabel}` : ''}):`,
      g.rawHowText || gTitle,
      '',
      `Fable (${f.whenLabel || pair.agreedWindowLabel}${f.probabilityLabel ? ` · ${f.probabilityLabel}` : ''}):`,
      f.rawHowText || fTitle,
      '',
      `[PA-UID:${uid}]`,
    ].filter((line, i, arr) => !(line === '' && (arr[i - 1] === '' || i === 0)));

    consensusReminderCards.push({
      uid,
      title: combinedTitle,
      body: bodyLines.join('\n').trim(),
      dueIso: pair.targetIso,
      remindIso: pair.targetIso,
      priority: 1, // High Priority (red !!! in Apple Reminders)
      category: domainLabel,
      providerLabel: CONSENSUS_CALENDAR_NAME,
      whenLabel: pair.agreedWindowLabel,
      probabilityLabel: combinedProb || 'High',
      rawTitle: baseTitle,
    });
  }

  return {
    domainLabel,
    monthName,
    year,
    watchOutEvents: consensusWatchOutEvents,
    reminderCards: consensusReminderCards,
  };
}

function pairStartOrOverlapDay(rel: {
  overlapDays: number;
  agreedStartDay: number;
  agreedEndDay: number;
}): number {
  return rel.agreedStartDay;
}

// ---------------------------------------------------------------------------
// macOS Native JXA Runner (osascript -l JavaScript -)
// Zero shell interpolation: static JXA reads JSON from PA_SYNC_PAYLOAD env.
// ---------------------------------------------------------------------------

function runOsaScriptJson<T>(scriptSource: string, payload: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'darwin') {
      reject(new Error('Native Calendar & Reminders automation is only available on macOS.'));
      return;
    }
    const child = execFile(
      'osascript',
      ['-l', 'JavaScript', '-'],
      {
        env: {
          ...process.env,
          PA_SYNC_PAYLOAD: JSON.stringify(payload),
        },
        timeout: 45000,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || err.message || 'osascript failed').trim();
          reject(
            new Error(
              `macOS Calendar/Reminders automation failed: ${detail}. Grant Calendar & Reminders automation permission in System Settings > Privacy & Security.`,
            ),
          );
          return;
        }
        try {
          const parsed = JSON.parse((stdout || '').trim() || '{}') as T;
          resolve(parsed);
        } catch {
          reject(new Error(`Unexpected response from macOS osascript: ${stdout}`));
        }
      },
    );
    child.stdin?.write(scriptSource);
    child.stdin?.end();
  });
}

const JXA_TEST_SCRIPT = `
ObjC.import('Foundation');
function run() {
  var calNames = [];
  var remNames = [];
  var calApp = Application('Calendar');
  var cals = calApp.calendars();
  for (var i = 0; i < cals.length; i++) {
    try {
      if (cals[i].writable()) calNames.push(cals[i].name());
    } catch (e) {}
  }
  var remApp = Application('Reminders');
  var lists = remApp.lists();
  for (var j = 0; j < lists.length; j++) {
    try {
      remNames.push(lists[j].name());
    } catch (e) {}
  }
  return JSON.stringify({ calendars: calNames, reminderLists: remNames });
}
`;

const JXA_SYNC_SCRIPT = `
ObjC.import('Foundation');
try { ObjC.import('EventKit'); } catch (e) {}
try { ObjC.import('CoreGraphics'); } catch (e) {}

function normText(s) {
  return String(s || '').trim().toLowerCase().replace(/\\s+/g, ' ');
}

function sameCalendarDay(a, b) {
  if (!a || !b) return false;
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function isObjCNil(obj) {
  if (!obj) return true;
  try {
    if (typeof obj.isNil === 'function' && obj.isNil()) return true;
  } catch (e) {}
  return false;
}

function unwrapStr(val) {
  if (isObjCNil(val)) return '';
  try {
    return String(ObjC.unwrap(val) || '');
  } catch (e) {
    return '';
  }
}

function isProviderCollectionName(name) {
  var n = normText(name);
  return n === 'gemini' || n === 'fable' || n === 'consensus';
}

function isoToNSDate(isoStr) {
  if (!isoStr) return null;
  var ms = new Date(isoStr).getTime();
  if (!Number.isFinite(ms)) return null;
  return $.NSDate.dateWithTimeIntervalSince1970(ms / 1000);
}

function nsDateToJsDate(nsDt) {
  if (isObjCNil(nsDt)) return null;
  try {
    var sec = Number(nsDt.timeIntervalSince1970);
    return Number.isFinite(sec) ? new Date(sec * 1000) : null;
  } catch (e) {
    return null;
  }
}

function jsDateToNSDateComponents(dt) {
  var dc = $.NSDateComponents.alloc.init;
  dc.calendar = $.NSCalendar.currentCalendar;
  dc.timeZone = $.NSTimeZone.localTimeZone;
  dc.year = dt.getFullYear();
  dc.month = dt.getMonth() + 1;
  dc.day = dt.getDate();
  dc.hour = dt.getHours();
  dc.minute = dt.getMinutes();
  dc.second = 0;
  return dc;
}

function createEventKitState() {
  var state = {
    available: false,
    eventsAuth: -1,
    remindersAuth: -1,
    eventsAuthorized: false,
    remindersAuthorized: false,
    store: null
  };
  try {
    if (typeof $.EKEventStore === 'undefined') return state;
    state.available = true;
    state.eventsAuth = Number($.EKEventStore.authorizationStatusForEntityType(0));
    state.remindersAuth = Number($.EKEventStore.authorizationStatusForEntityType(1));
    state.eventsAuthorized = state.eventsAuth === 3;
    state.remindersAuthorized = state.remindersAuth === 3;
    if (state.eventsAuthorized || state.remindersAuthorized) {
      state.store = $.EKEventStore.alloc.init;
    }
  } catch (e) {}
  return state;
}

function pickBestEKSource(store, entityType) {
  var sources = store.sources;
  var caldavFallback = null;
  var defaultFallback = null;
  var localFallback = null;

  for (var s = 0; s < sources.count; s++) {
    var src = sources.objectAtIndex(s);
    var srcType = Number(src.sourceType);
    var srcTitle = unwrapStr(src.title).trim().toLowerCase();
    if (srcType === 2 && srcTitle === 'icloud') {
      return src;
    }
    if (srcType === 2 && !caldavFallback) {
      caldavFallback = src;
    }
    if (srcType === 0 && !localFallback) {
      localFallback = src;
    }
  }
  if (caldavFallback) return caldavFallback;
  try {
    var defCal = entityType === 0
      ? store.defaultCalendarForNewEvents
      : store.defaultCalendarForNewReminders();
    if (!isObjCNil(defCal) && !isObjCNil(defCal.source)) {
      defaultFallback = defCal.source;
    }
  } catch (e) {}
  return defaultFallback || localFallback;
}

function ensureEventKitCollection(store, entityType, desiredName, rgbFloat, autoCreate) {
  var result = {
    calendar: null,
    created: false,
    colored: false,
    isICloud: false,
    calendarId: '',
    error: ''
  };
  if (isObjCNil(store) || !desiredName) return result;
  try {
    var existingList = store.calendarsForEntityType(entityType);
    var desiredLower = desiredName.trim().toLowerCase();
    var target = null;
    var localCandidate = null;

    for (var i = 0; i < existingList.count; i++) {
      var cal = existingList.objectAtIndex(i);
      if (!cal.allowsContentModifications) continue;
      var title = unwrapStr(cal.title).trim().toLowerCase();
      if (title !== desiredLower) continue;
      var srcType = -1;
      try { srcType = Number(cal.source.sourceType); } catch (eS) {}
      if (srcType === 2) {
        target = cal;
        result.isICloud = true;
        break;
      }
      if (!localCandidate) localCandidate = cal;
    }

    var bestSource = pickBestEKSource(store, entityType);
    var bestSourceIsCloud = bestSource ? Number(bestSource.sourceType) === 2 : false;

    // Prefer creating a real iCloud calendar/list if only a local one existed and iCloud is signed in
    if (!target && (!localCandidate || bestSourceIsCloud) && autoCreate && bestSource) {
      target = $.EKCalendar.calendarForEntityTypeEventStore(entityType, store);
      target.title = desiredName;
      target.source = bestSource;
      result.created = true;
      result.isICloud = bestSourceIsCloud;
    } else if (!target && localCandidate) {
      target = localCandidate;
    }

    if (!target) return result;

    if (
      Array.isArray(rgbFloat) &&
      rgbFloat.length === 3 &&
      typeof $.CGColorCreateGenericRGB !== 'undefined'
    ) {
      try {
        var cgCol = $.CGColorCreateGenericRGB(rgbFloat[0], rgbFloat[1], rgbFloat[2], 1.0);
        target.CGColor = cgCol;
        result.colored = true;
      } catch (eCol) {}
    }

    var errRef = Ref();
    if (store.saveCalendarCommitError(target, true, errRef)) {
      result.calendar = target;
      try { result.calendarId = unwrapStr(target.calendarIdentifier); } catch (eId) {}
    } else {
      result.error = errRef[0] ? unwrapStr(errRef[0].localizedDescription) : 'Failed to save calendar/list.';
    }
  } catch (e) {
    result.error = String(e && e.message ? e.message : e);
  }
  return result;
}

function findRemindersAccountLists(remApp) {
  var iCloudLists = [];
  var allLists = [];
  try {
    var accs = remApp.accounts();
    for (var a = 0; a < accs.length; a++) {
      var accName = '';
      try { accName = String(accs[a].name() || '').trim().toLowerCase(); } catch (eN) {}
      if (accName === 'icloud') {
        try { iCloudLists = accs[a].lists(); } catch (eL) { iCloudLists = []; }
        break;
      }
    }
  } catch (eAcc) {}
  try { allLists = remApp.lists(); } catch (eAll) { allLists = []; }
  return { iCloudLists: iCloudLists, allLists: allLists };
}

function findMatchingReminderList(remApp, desiredLower) {
  if (!desiredLower) return null;
  var grouped = findRemindersAccountLists(remApp);
  for (var i = 0; i < grouped.iCloudLists.length; i++) {
    try {
      if ((grouped.iCloudLists[i].name() || '').trim().toLowerCase() === desiredLower) {
        return grouped.iCloudLists[i];
      }
    } catch (e) {}
  }
  for (var j = 0; j < grouped.allLists.length; j++) {
    try {
      if ((grouped.allLists[j].name() || '').trim().toLowerCase() === desiredLower) {
        return grouped.allLists[j];
      }
    } catch (e2) {}
  }
  return null;
}

function syncSingleTarget(calApp, remApp, ekState, payload) {
  var watchOutSynced = 0;
  var remindersSynced = 0;
  var usedCalendarName = '';
  var usedRemindersListName = '';
  var warnings = [];
  var calendarMissing = false;
  var remindersListMissing = false;

  // -------------------------------------------------------------------------
  // 1. Watch-Out Calendar Events
  // -------------------------------------------------------------------------
  if (payload.watchOutEvents && payload.watchOutEvents.length > 0) {
    var desiredCalRaw = (payload.calendarName || '').trim();
    var desiredCal = desiredCalRaw.toLowerCase();
    var syncedCalViaEventKit = false;

    if (ekState.eventsAuthorized && ekState.store) {
      var ekCalTarget = null;
      if (desiredCalRaw) {
        var ekCalRes = ensureEventKitCollection(
          ekState.store,
          0,
          desiredCalRaw,
          payload.providerColorRgb,
          Boolean(payload.autoCreateCalendar)
        );
        if (ekCalRes.calendar) {
          ekCalTarget = ekCalRes.calendar;
        } else if (ekCalRes.error) {
          warnings.push('EventKit Calendar "' + desiredCalRaw + '": ' + ekCalRes.error);
        }
      } else {
        try { ekCalTarget = ekState.store.defaultCalendarForNewEvents; } catch (eDef) {}
      }

      if (!isObjCNil(ekCalTarget)) {
        syncedCalViaEventKit = true;
        usedCalendarName = unwrapStr(ekCalTarget.title) || desiredCalRaw;

        var minMs = Infinity;
        var maxMs = -Infinity;
        for (var wi = 0; wi < payload.watchOutEvents.length; wi++) {
          var sMs = new Date(payload.watchOutEvents[wi].startIso).getTime();
          var eMs = new Date(payload.watchOutEvents[wi].endIso).getTime();
          if (Number.isFinite(sMs) && sMs < minMs) minMs = sMs;
          if (Number.isFinite(eMs) && eMs > maxMs) maxMs = eMs;
        }
        var existingEkEvents = [];
        if (Number.isFinite(minMs) && Number.isFinite(maxMs)) {
          try {
            var minNs = $.NSDate.dateWithTimeIntervalSince1970((minMs - 48 * 3600 * 1000) / 1000);
            var maxNs = $.NSDate.dateWithTimeIntervalSince1970((maxMs + 48 * 3600 * 1000) / 1000);
            var calArr = $.NSArray.arrayWithObject(ekCalTarget);
            var pred = ekState.store.predicateForEventsWithStartDateEndDateCalendars(minNs, maxNs, calArr);
            var matchedArr = ekState.store.eventsMatchingPredicate(pred);
            if (!isObjCNil(matchedArr)) {
              for (var ei = 0; ei < matchedArr.count; ei++) {
                existingEkEvents.push(matchedArr.objectAtIndex(ei));
              }
            }
          } catch (ePred) {}
        }

        for (var w = 0; w < payload.watchOutEvents.length; w++) {
          var ev = payload.watchOutEvents[w];
          var sDate = new Date(ev.startIso);
          var uidTag = '[PA-UID:' + ev.uid + ']';
          var targetSummaryNorm = normText(ev.summary);
          var legacySummaryNorm = ev.legacySummary ? normText(ev.legacySummary) : '';
          var matchedEk = null;

          for (var c = 0; c < existingEkEvents.length; c++) {
            var cand = existingEkEvents[c];
            var candNotes = unwrapStr(cand.notes);
            if (candNotes.indexOf(uidTag) !== -1) {
              matchedEk = cand;
              break;
            }
            var candSumNorm = normText(unwrapStr(cand.title));
            var sumMatches =
              candSumNorm === targetSummaryNorm ||
              (legacySummaryNorm && candSumNorm === legacySummaryNorm);
            if (sumMatches) {
              var hasWindowLine = candNotes.indexOf('WatchOut Window: ') !== -1;
              var windowMatched = Boolean(ev.rawDateLabel && candNotes.indexOf('WatchOut Window: ' + ev.rawDateLabel) !== -1);
              var candStartJs = nsDateToJsDate(cand.startDate);
              if (
                windowMatched ||
                normText(candNotes) === normText(ev.description) ||
                (!hasWindowLine && sameCalendarDay(candStartJs, sDate))
              ) {
                matchedEk = cand;
                break;
              }
            }
          }

          var ekEvt = matchedEk || $.EKEvent.eventWithEventStore(ekState.store);
          ekEvt.calendar = ekCalTarget;
          ekEvt.title = ev.summary;
          ekEvt.notes = ev.description;
          ekEvt.allDay = Boolean(ev.allDay);
          var startNs = isoToNSDate(ev.startIso);
          var endNs = isoToNSDate(ev.endIso);
          if (startNs) ekEvt.startDate = startNs;
          if (endNs) ekEvt.endDate = endNs;

          try {
            var alarmOffset = ev.allDay ? (9 * 3600) : (-30 * 60);
            var ekAlarm = $.EKAlarm.alarmWithRelativeOffset(alarmOffset);
            ekEvt.alarms = $.NSArray.arrayWithObject(ekAlarm);
          } catch (eEkAl) {
            warnings.push('Could not attach Calendar notification for "' + ev.summary + '".');
          }

          var saveErr = Ref();
          if (ekState.store.saveEventSpanCommitError(ekEvt, 0, true, saveErr)) {
            watchOutSynced++;
          } else {
            var errMsg = saveErr[0] ? unwrapStr(saveErr[0].localizedDescription) : 'save failed';
            warnings.push('Failed saving Calendar event "' + ev.summary + '": ' + errMsg);
          }
        }
      }
    }

    // Fallback to Calendar.app JXA if EventKit Calendars Full Access is not granted
    if (!syncedCalViaEventKit) {
      if (!calApp) calApp = Application('Calendar');

      var findWritableCalByName = function(targetLower) {
        var list = calApp.calendars();
        var writables = [];
        var found = null;
        for (var i = 0; i < list.length; i++) {
          try {
            if (!list[i].writable()) continue;
            writables.push(list[i]);
            if (targetLower && (list[i].name() || '').trim().toLowerCase() === targetLower) {
              found = list[i];
            }
          } catch (e) {}
        }
        return { found: found, writables: writables };
      };

      var scan = findWritableCalByName(desiredCal);
      var targetCal = scan.found;
      var writableCals = scan.writables;

      if (!targetCal && desiredCalRaw && payload.autoCreateCalendar) {
        try {
          var newCal = calApp.Calendar({ name: desiredCalRaw });
          calApp.calendars.push(newCal);
          delay(0.25);
          scan = findWritableCalByName(desiredCal);
          targetCal = scan.found;
          writableCals = scan.writables;
        } catch (e) {}
      }

      if (targetCal && Array.isArray(payload.providerColorRgb) && payload.providerColorRgb.length === 3) {
        try { targetCal.color = payload.providerColorRgb; } catch (e) {}
      }

      // NEVER cross-dump Gemini / Fable / Consensus into another provider's calendar!
      if (!targetCal && desiredCalRaw && isProviderCollectionName(desiredCalRaw)) {
        calendarMissing = true;
        var authHint = ekState.eventsAuth === 2
          ? 'Calendars permission is Denied for Terminal/Node in System Settings > Privacy & Security > Calendars.'
          : 'macOS EventKit Full Access for Calendars is not granted yet, and AppleScript cannot auto-create "' + desiredCalRaw + '".';
        warnings.push(
          'Skipped Calendar events for "' + desiredCalRaw + '": ' + authHint + ' Create an iCloud calendar named "' + desiredCalRaw + '" once in Apple Calendar OR enter iCloud CalDAV credentials in Settings -> Apple Sync.'
        );
      } else {
        if (!targetCal && writableCals.length > 0) {
          var nonProviderWritables = writableCals.filter(function(cItem) {
            try { return !isProviderCollectionName(cItem.name()); } catch (e) { return true; }
          });
          var preferred = ['home', 'personal', 'calendar', 'work'];
          for (var p = 0; p < preferred.length && !targetCal; p++) {
            for (var k = 0; k < nonProviderWritables.length; k++) {
              if ((nonProviderWritables[k].name() || '').trim().toLowerCase() === preferred[p]) {
                targetCal = nonProviderWritables[k];
                break;
              }
            }
          }
          if (!targetCal && nonProviderWritables.length > 0) {
            targetCal = nonProviderWritables[0];
          }
        }

        if (!targetCal) {
          calendarMissing = true;
          warnings.push('No suitable non-conflicting writable calendar found in macOS Calendar.app.');
        } else {
          usedCalendarName = targetCal.name();
          for (var w2 = 0; w2 < payload.watchOutEvents.length; w2++) {
            var ev2 = payload.watchOutEvents[w2];
            var sDate2 = new Date(ev2.startIso);
            var eDate2 = new Date(ev2.endIso);
            var uidTag2 = '[PA-UID:' + ev2.uid + ']';
            var dayBefore2 = new Date(sDate2.getTime() - 36 * 3600 * 1000);
            var dayAfter2 = new Date(eDate2.getTime() + 36 * 3600 * 1000);
            var targetSummaryNorm2 = normText(ev2.summary);
            var legacySummaryNorm2 = ev2.legacySummary ? normText(ev2.legacySummary) : '';
            var matchedEvent2 = null;

            try {
              var cands2 = targetCal.events.whose({
                _and: [
                  { startDate: { _greaterThan: dayBefore2 } },
                  { startDate: { _lessThan: dayAfter2 } }
                ]
              })();
              for (var c2 = 0; c2 < cands2.length; c2++) {
                var d2 = '';
                var cs2 = '';
                var cdt2 = null;
                try { d2 = cands2[c2].description() || ''; } catch (errD2) { d2 = ''; }
                try { cs2 = cands2[c2].summary() || ''; } catch (errS2) { cs2 = ''; }
                try { cdt2 = cands2[c2].startDate(); } catch (errDt2) { cdt2 = null; }
                if (d2.indexOf(uidTag2) !== -1) {
                  matchedEvent2 = cands2[c2];
                  break;
                }
                var candSumNorm2 = normText(cs2);
                if (
                  candSumNorm2 === targetSummaryNorm2 ||
                  (legacySummaryNorm2 && candSumNorm2 === legacySummaryNorm2)
                ) {
                  var hasWin2 = d2.indexOf('WatchOut Window: ') !== -1;
                  var winMatch2 = Boolean(ev2.rawDateLabel && d2.indexOf('WatchOut Window: ' + ev2.rawDateLabel) !== -1);
                  if (winMatch2 || (!hasWin2 && sameCalendarDay(cdt2, sDate2))) {
                    matchedEvent2 = cands2[c2];
                    break;
                  }
                }
              }
            } catch (errQ2) {}

            if (matchedEvent2) {
              matchedEvent2.summary = ev2.summary;
              matchedEvent2.startDate = sDate2;
              matchedEvent2.endDate = eDate2;
              matchedEvent2.description = ev2.description;
              matchedEvent2.alldayEvent = Boolean(ev2.allDay);
              try {
                var curAlarms = matchedEvent2.displayAlarms();
                if (!curAlarms || curAlarms.length === 0) {
                  matchedEvent2.displayAlarms.push(
                    calApp.DisplayAlarm({ triggerInterval: ev2.allDay ? 540 : -30 })
                  );
                }
              } catch (eAlUpd) {}
            } else {
              var newEvt2 = calApp.Event({
                summary: ev2.summary,
                startDate: sDate2,
                endDate: eDate2,
                description: ev2.description,
                alldayEvent: Boolean(ev2.allDay)
              });
              targetCal.events.push(newEvt2);
              // Attach DisplayAlarm on the LIVE pushed event specifier, not the template
              try {
                var pushedCands = targetCal.events.whose({
                  _and: [
                    { startDate: { _greaterThan: dayBefore2 } },
                    { startDate: { _lessThan: dayAfter2 } }
                  ]
                })();
                for (var pc = pushedCands.length - 1; pc >= 0; pc--) {
                  var pDesc = '';
                  try { pDesc = pushedCands[pc].description() || ''; } catch (ePD) {}
                  if (pDesc.indexOf(uidTag2) !== -1) {
                    pushedCands[pc].displayAlarms.push(
                      calApp.DisplayAlarm({ triggerInterval: ev2.allDay ? 540 : -30 })
                    );
                    break;
                  }
                }
              } catch (eAlNew) {}
            }
            watchOutSynced++;
          }
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. Reminders Event Cards (Real Notifications + iCloud Lists)
  // -------------------------------------------------------------------------
  if (payload.reminderCards && payload.reminderCards.length > 0) {
    if (!remApp) remApp = Application('Reminders');
    var desiredListRaw = (payload.remindersListName || '').trim();
    var desiredList = desiredListRaw.toLowerCase();

    var ekRemTarget = null;
    if (ekState.remindersAuthorized && ekState.store) {
      if (desiredListRaw) {
        var ekRemRes = ensureEventKitCollection(
          ekState.store,
          1,
          desiredListRaw,
          payload.providerColorRgb,
          Boolean(payload.autoCreateList)
        );
        if (ekRemRes.calendar) {
          ekRemTarget = ekRemRes.calendar;
          if (ekRemRes.created) delay(0.35);
        } else if (ekRemRes.error) {
          warnings.push('EventKit Reminders "' + desiredListRaw + '": ' + ekRemRes.error);
        }
      } else {
        try { ekRemTarget = ekState.store.defaultCalendarForNewReminders(); } catch (eDefR) {}
      }
    }

    var targetList = findMatchingReminderList(remApp, desiredList);
    if (!targetList && desiredListRaw && payload.autoCreateList && isObjCNil(ekRemTarget)) {
      try {
        var groupedAcc = findRemindersAccountLists(remApp);
        var iCloudAcc = null;
        var accs = remApp.accounts();
        for (var ai = 0; ai < accs.length; ai++) {
          var an = '';
          try { an = String(accs[ai].name() || '').trim().toLowerCase(); } catch (eAN) {}
          if (an === 'icloud') { iCloudAcc = accs[ai]; break; }
        }
        var newList = remApp.List({ name: desiredListRaw });
        if (iCloudAcc) {
          iCloudAcc.lists.push(newList);
        } else {
          remApp.lists.push(newList);
        }
        delay(0.3);
        targetList = findMatchingReminderList(remApp, desiredList);
        if (targetList && payload.providerColorHex) {
          try { targetList.color = payload.providerColorHex; } catch (eLC) {}
        }
      } catch (eCreateList) {}
    }

    // NEVER silently dump Fable or Consensus into Gemini!
    if (!targetList && isObjCNil(ekRemTarget)) {
      if (desiredListRaw && isProviderCollectionName(desiredListRaw)) {
        remindersListMissing = true;
        warnings.push(
          'Skipped Reminders for "' + desiredListRaw + '" because macOS prevented creating list "' + desiredListRaw + '" (did not dump into another provider list). Grant Reminders Full Access in System Settings > Privacy & Security > Reminders or create an iCloud list named "' + desiredListRaw + '".'
        );
      } else {
        var neutralLists = findRemindersAccountLists(remApp).allLists.filter(function(lItem) {
          try { return !isProviderCollectionName(lItem.name()); } catch (e) { return true; }
        });
        try {
          var defList = remApp.defaultList();
          if (defList && !isProviderCollectionName(defList.name())) targetList = defList;
        } catch (eDefL) {}
        if (!targetList && neutralLists.length > 0) targetList = neutralLists[0];
        if (!targetList) {
          remindersListMissing = true;
          warnings.push('No suitable reminder list found in macOS Reminders.app.');
        }
      }
    }

    if (targetList || !isObjCNil(ekRemTarget)) {
      usedRemindersListName = !isObjCNil(ekRemTarget)
        ? (unwrapStr(ekRemTarget.title) || desiredListRaw)
        : targetList.name();

      var existingRems = [];
      if (targetList) {
        try { existingRems = targetList.reminders.whose({ completed: false })(); } catch (eExR) { existingRems = []; }
      }

      for (var r = 0; r < payload.reminderCards.length; r++) {
        var card = payload.reminderCards[r];
        var remUidTag = '[PA-UID:' + card.uid + ']';
        var cardTitleNorm = normText(card.title);
        var matchedRem = null;

        for (var er = 0; er < existingRems.length; er++) {
          var rBody = '';
          var rName = '';
          try { rBody = existingRems[er].body() || ''; } catch (e) { rBody = ''; }
          try { rName = existingRems[er].name() || ''; } catch (e) { rName = ''; }
          if (rBody.indexOf(remUidTag) !== -1) {
            matchedRem = existingRems[er];
            break;
          }
          if (
            normText(rName) === cardTitleNorm &&
            (
              (!card.whenLabel && !card.category) ||
              (card.whenLabel && rBody.indexOf('When: ' + card.whenLabel) !== -1) ||
              (card.category && rBody.indexOf('Domain: ' + card.category) !== -1)
            )
          ) {
            matchedRem = existingRems[er];
            break;
          }
        }

        if (ekState.remindersAuthorized && ekState.store && !isObjCNil(ekRemTarget)) {
          var ekRem = null;
          if (matchedRem) {
            try {
              var remIdRaw = String(matchedRem.id() || '');
              var remUuid = remIdRaw.replace(/^x-apple-reminder:\\/\\//i, '').trim();
              if (remUuid) {
                var candEk = ekState.store.calendarItemWithIdentifier(remUuid);
                if (!isObjCNil(candEk)) {
                  ekRem = candEk;
                }
              }
            } catch (eLookup) {}
            if (!ekRem) {
              try { remApp.delete(matchedRem); } catch (eDelOld) {}
            }
          }
          if (!ekRem) {
            ekRem = $.EKReminder.reminderWithEventStore(ekState.store);
          }

          ekRem.calendar = ekRemTarget;
          ekRem.title = card.title;
          ekRem.notes = card.body;
          ekRem.priority = Number(card.priority || 0);
          if (card.dueIso) {
            var dueDt = new Date(card.dueIso);
            if (!Number.isNaN(dueDt.getTime())) {
              ekRem.dueDateComponents = jsDateToNSDateComponents(dueDt);
            }
          }
          if (card.remindIso) {
            var remNs = isoToNSDate(card.remindIso);
            if (remNs) {
              ekRem.alarms = $.NSArray.arrayWithObject($.EKAlarm.alarmWithAbsoluteDate(remNs));
            }
          }

          var remSaveErr = Ref();
          if (ekState.store.saveReminderCommitError(ekRem, true, remSaveErr)) {
            remindersSynced++;
          } else {
            var remErrTxt = remSaveErr[0] ? unwrapStr(remSaveErr[0].localizedDescription) : 'save failed';
            warnings.push('Failed saving Reminder "' + card.title + '": ' + remErrTxt);
          }
        } else if (targetList) {
          // Reminders.app JXA path: pass remindMeDate INSIDE props AND verify on live item!
          if (matchedRem) {
            matchedRem.name = card.title;
            matchedRem.body = card.body;
            matchedRem.priority = card.priority || 0;
            if (card.dueIso) matchedRem.dueDate = new Date(card.dueIso);
            if (card.remindIso) {
              try {
                matchedRem.remindMeDate = new Date(card.remindIso);
              } catch (eRmUpd) {
                warnings.push('Reminder notification time could not be updated for "' + card.title + '".');
              }
            }
          } else {
            var remProps = {
              name: card.title,
              body: card.body,
              priority: card.priority || 0
            };
            if (card.dueIso) remProps.dueDate = new Date(card.dueIso);
            if (card.remindIso) remProps.remindMeDate = new Date(card.remindIso);
            var newRem = remApp.Reminder(remProps);
            targetList.reminders.push(newRem);

            if (card.remindIso) {
              try {
                var liveCands = targetList.reminders.whose({ completed: false })();
                for (var lc = liveCands.length - 1; lc >= 0; lc--) {
                  var lb = '';
                  try { lb = liveCands[lc].body() || ''; } catch (eLB) {}
                  if (lb.indexOf(remUidTag) !== -1) {
                    var curRmd = null;
                    try { curRmd = liveCands[lc].remindMeDate(); } catch (eGR) { curRmd = null; }
                    if (!curRmd) {
                      liveCands[lc].remindMeDate = new Date(card.remindIso);
                    }
                    break;
                  }
                }
              } catch (eLiveRem) {
                warnings.push('Reminder notification trigger could not be verified for "' + card.title + '". Grant Reminders permission in System Settings > Privacy & Security > Reminders for guaranteed alerts.');
              }
            }
          }
          remindersSynced++;
        }
      }
    }
  }

  return {
    providerLabel: payload.providerLabel || '',
    watchOutSynced: watchOutSynced,
    remindersSynced: remindersSynced,
    calendarName: usedCalendarName,
    remindersListName: usedRemindersListName,
    calendarMissing: calendarMissing,
    remindersListMissing: remindersListMissing,
    warnings: warnings
  };
}

function run() {
  var rawEnv = $.NSProcessInfo.processInfo.environment.objectForKey('PA_SYNC_PAYLOAD');
  var payload = JSON.parse(ObjC.unwrap(rawEnv));
  var targets = Array.isArray(payload.targets) && payload.targets.length > 0 ? payload.targets : [payload];
  var calApp = null;
  var remApp = null;
  var ekState = createEventKitState();
  var totalWatchOut = 0;
  var totalReminders = 0;
  var firstCalName = '';
  var firstRemName = '';
  var allWarnings = [];
  var seenWarnings = {};
  var targetResults = [];

  var addWarning = function(msg) {
    if (msg && !seenWarnings[msg]) {
      seenWarnings[msg] = true;
      allWarnings.push(msg);
    }
  };

  for (var t = 0; t < targets.length; t++) {
    var tgt = targets[t];
    if ((!tgt.watchOutEvents || tgt.watchOutEvents.length === 0) && (!tgt.reminderCards || tgt.reminderCards.length === 0)) {
      targetResults.push({
        providerLabel: tgt.providerLabel || '',
        watchOutSynced: 0,
        remindersSynced: 0,
        calendarName: '',
        remindersListName: '',
        calendarMissing: false,
        remindersListMissing: false
      });
      continue;
    }
    var res = syncSingleTarget(calApp, remApp, ekState, tgt);
    totalWatchOut += res.watchOutSynced;
    totalReminders += res.remindersSynced;
    if (!firstCalName && res.calendarName) firstCalName = res.calendarName;
    if (!firstRemName && res.remindersListName) firstRemName = res.remindersListName;
    if (res.warnings && res.warnings.length > 0) {
      for (var wi = 0; wi < res.warnings.length; wi++) {
        addWarning(res.warnings[wi]);
      }
    }
    targetResults.push({
      providerLabel: res.providerLabel,
      watchOutSynced: res.watchOutSynced,
      remindersSynced: res.remindersSynced,
      calendarName: res.calendarName,
      remindersListName: res.remindersListName,
      calendarMissing: Boolean(res.calendarMissing),
      remindersListMissing: Boolean(res.remindersListMissing)
    });
  }

  return JSON.stringify({
    watchOutSynced: totalWatchOut,
    remindersSynced: totalReminders,
    calendarName: firstCalName,
    remindersListName: firstRemName,
    ekEventsAuth: ekState.eventsAuth,
    ekRemindersAuth: ekState.remindersAuth,
    targetResults: targetResults,
    warnings: allWarnings
  });
}
`;

const JXA_UNSYNC_SCRIPT = `
ObjC.import('Foundation');
try { ObjC.import('EventKit'); } catch (e) {}

function normText(s) {
  return String(s || '').trim().toLowerCase().replace(/\\s+/g, ' ');
}

function sameCalendarDay(a, b) {
  if (!a || !b) return false;
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function isObjCNil(obj) {
  if (!obj) return true;
  try {
    if (typeof obj.isNil === 'function' && obj.isNil()) return true;
  } catch (e) {}
  return false;
}

function unwrapStr(val) {
  if (isObjCNil(val)) return '';
  try {
    return String(ObjC.unwrap(val) || '');
  } catch (e) {
    return '';
  }
}

function prioritizeNamedItems(items, primaryLower, commonNames) {
  var ranked = [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    var nm = '';
    try { nm = (item.name() || '').trim().toLowerCase(); } catch (e) { nm = ''; }
    var score = 3;
    if (primaryLower && nm === primaryLower) {
      score = 0;
    } else if (nm === 'gemini' || nm === 'fable' || nm === 'consensus') {
      score = 1;
    } else if (commonNames.indexOf(nm) !== -1) {
      score = 2;
    }
    ranked.push({ item: item, score: score, idx: i });
  }
  ranked.sort(function(a, b) {
    return a.score !== b.score ? a.score - b.score : a.idx - b.idx;
  });
  return ranked.map(function(entry) { return entry.item; });
}

function unsyncSingleTarget(ekStore, ekEventsAuthorized, payload) {
  var watchOutRemoved = 0;
  var remindersRemoved = 0;
  var warnings = [];

  if (payload.watchOutEvents && payload.watchOutEvents.length > 0) {
    if (ekEventsAuthorized && !isObjCNil(ekStore)) {
      try {
        var ekCals = ekStore.calendarsForEntityType(0);
        var desiredLower = (payload.calendarName || '').trim().toLowerCase();
        var orderedEkCals = [];
        for (var ci0 = 0; ci0 < ekCals.count; ci0++) {
          var ekCal = ekCals.objectAtIndex(ci0);
          if (!ekCal.allowsContentModifications) continue;
          var cTitle = unwrapStr(ekCal.title).trim().toLowerCase();
          if (desiredLower && cTitle === desiredLower) {
            orderedEkCals.unshift(ekCal);
          } else {
            orderedEkCals.push(ekCal);
          }
        }
        var calNsArr = $.NSMutableArray.alloc.init;
        for (var ci1 = 0; ci1 < orderedEkCals.length; ci1++) {
          calNsArr.addObject(orderedEkCals[ci1]);
        }
        if (calNsArr.count > 0) {
          for (var w0 = 0; w0 < payload.watchOutEvents.length; w0++) {
            var ev0 = payload.watchOutEvents[w0];
            var sDate0 = new Date(ev0.startIso);
            var eDate0 = new Date(ev0.endIso);
            var uidTag0 = '[PA-UID:' + ev0.uid + ']';
            var minNs0 = $.NSDate.dateWithTimeIntervalSince1970((sDate0.getTime() - 36 * 3600 * 1000) / 1000);
            var maxNs0 = $.NSDate.dateWithTimeIntervalSince1970((eDate0.getTime() + 36 * 3600 * 1000) / 1000);
            var pred0 = ekStore.predicateForEventsWithStartDateEndDateCalendars(minNs0, maxNs0, calNsArr);
            var cands0 = ekStore.eventsMatchingPredicate(pred0);
            if (!isObjCNil(cands0)) {
              for (var k0 = cands0.count - 1; k0 >= 0; k0--) {
                var item0 = cands0.objectAtIndex(k0);
                var notes0 = unwrapStr(item0.notes);
                if (notes0.indexOf(uidTag0) !== -1) {
                  var remErr0 = Ref();
                  if (ekStore.removeEventSpanCommitError(item0, 0, true, remErr0)) {
                    watchOutRemoved++;
                  }
                }
              }
            }
          }
        }
      } catch (eEkU) {}
    }

    var calApp = Application('Calendar');
    var allCals = calApp.calendars();
    var writableCals = [];
    for (var i = 0; i < allCals.length; i++) {
      try {
        if (allCals[i].writable()) writableCals.push(allCals[i]);
      } catch (e) {}
    }
    var desiredCalLower = (payload.calendarName || '').trim().toLowerCase();
    writableCals = prioritizeNamedItems(writableCals, desiredCalLower, ['home', 'personal', 'calendar', 'work']);

    for (var w = 0; w < payload.watchOutEvents.length; w++) {
      var ev = payload.watchOutEvents[w];
      var sDate = new Date(ev.startIso);
      var eDate = new Date(ev.endIso);
      var uidTag = '[PA-UID:' + ev.uid + ']';
      var dayBefore = new Date(sDate.getTime() - 36 * 3600 * 1000);
      var dayAfter = new Date(eDate.getTime() + 36 * 3600 * 1000);
      var targetSummaryNorm = normText(ev.summary);
      var legacySummaryNorm = ev.legacySummary ? normText(ev.legacySummary) : '';

      for (var ci = 0; ci < writableCals.length; ci++) {
        var cal = writableCals[ci];
        var toDelete = [];
        try {
          var candidates = cal.events.whose({
            _and: [
              { startDate: { _greaterThan: dayBefore } },
              { startDate: { _lessThan: dayAfter } }
            ]
          })();
          for (var c = 0; c < candidates.length; c++) {
            var candSummary = '';
            try { candSummary = candidates[c].summary() || ''; } catch (errS) { candSummary = ''; }
            var candSumNorm = normText(candSummary);
            var summaryMatched =
              candSumNorm === targetSummaryNorm ||
              (legacySummaryNorm && candSumNorm === legacySummaryNorm);

            var desc = '';
            try { desc = candidates[c].description() || ''; } catch (errD) { desc = ''; }
            if (desc.indexOf(uidTag) !== -1) {
              toDelete.push(candidates[c]);
              continue;
            }
            if (summaryMatched) {
              var hasWindowLine = desc.indexOf('WatchOut Window: ') !== -1;
              var windowMatched = Boolean(
                ev.rawDateLabel && desc.indexOf('WatchOut Window: ' + ev.rawDateLabel) !== -1
              );
              var descMatched = normText(desc) === normText(ev.description);
              var candStart = null;
              try { candStart = candidates[c].startDate(); } catch (errDt) { candStart = null; }
              if (
                windowMatched ||
                descMatched ||
                ((!hasWindowLine || !ev.rawDateLabel) && sameCalendarDay(candStart, sDate))
              ) {
                toDelete.push(candidates[c]);
              }
            }
          }
        } catch (errQ) {}

        for (var di = toDelete.length - 1; di >= 0; di--) {
          try {
            calApp.delete(toDelete[di]);
            watchOutRemoved++;
          } catch (delErr1) {
            try {
              toDelete[di].delete();
              watchOutRemoved++;
            } catch (delErr2) {}
          }
        }
      }
    }
  }

  if (payload.reminderCards && payload.reminderCards.length > 0) {
    var remApp = Application('Reminders');
    var allLists = remApp.lists();
    var desiredListLower = (payload.remindersListName || '').trim().toLowerCase();
    allLists = prioritizeNamedItems(allLists, desiredListLower, ['reminders', 'home', 'personal', 'tasks', 'work']);

    for (var li = 0; li < allLists.length; li++) {
      var remList = allLists[li];
      var incompleteFallback = null;

      for (var r = 0; r < payload.reminderCards.length; r++) {
        var card = payload.reminderCards[r];
        var remUidTag = '[PA-UID:' + card.uid + ']';
        var cardTitleNorm = normText(card.title);
        var candidates = [];
        var usedWhose = false;

        try {
          candidates = remList.reminders.whose({ name: card.title })();
          usedWhose = true;
        } catch (eWhose) {
          usedWhose = false;
        }

        if (!usedWhose) {
          if (incompleteFallback === null) {
            try {
              incompleteFallback = remList.reminders.whose({ completed: false })();
            } catch (eFallback) {
              incompleteFallback = [];
            }
          }
          candidates = incompleteFallback;
        }

        var remsToDelete = [];
        for (var er = 0; er < candidates.length; er++) {
          var cand = candidates[er];
          var rName = '';
          if (usedWhose) {
            rName = card.title;
          } else {
            try { rName = cand.name() || ''; } catch (eN) { rName = ''; }
            if (normText(rName) !== cardTitleNorm) continue;
          }

          var rBody = '';
          try { rBody = cand.body() || ''; } catch (eB) { rBody = ''; }

          if (rBody.indexOf(remUidTag) !== -1) {
            remsToDelete.push(cand);
            continue;
          }
          if (
            rBody.indexOf('Provider: ') !== -1 &&
            (
              (!card.whenLabel && !card.category) ||
              (card.whenLabel && rBody.indexOf('When: ' + card.whenLabel) !== -1) ||
              (card.category && rBody.indexOf('Domain: ' + card.category) !== -1)
            )
          ) {
            remsToDelete.push(cand);
          }
        }

        for (var ri = remsToDelete.length - 1; ri >= 0; ri--) {
          try {
            remApp.delete(remsToDelete[ri]);
            remindersRemoved++;
          } catch (delR1) {
            try {
              remsToDelete[ri].delete();
              remindersRemoved++;
            } catch (delR2) {}
          }
        }
      }
    }
  }

  return {
    providerLabel: payload.providerLabel || '',
    watchOutRemoved: watchOutRemoved,
    remindersRemoved: remindersRemoved,
    warnings: warnings
  };
}

function run() {
  var rawEnv = $.NSProcessInfo.processInfo.environment.objectForKey('PA_SYNC_PAYLOAD');
  var payload = JSON.parse(ObjC.unwrap(rawEnv));
  var targets = Array.isArray(payload.targets) && payload.targets.length > 0 ? payload.targets : [payload];
  var ekEventsAuthorized = false;
  var ekStore = null;
  try {
    if (typeof $.EKEventStore !== 'undefined') {
      ekEventsAuthorized = Number($.EKEventStore.authorizationStatusForEntityType(0)) === 3;
      if (ekEventsAuthorized) ekStore = $.EKEventStore.alloc.init;
    }
  } catch (eEk) {}

  var totalWatchOutRemoved = 0;
  var totalRemindersRemoved = 0;
  var allWarnings = [];
  var targetResults = [];

  for (var t = 0; t < targets.length; t++) {
    var res = unsyncSingleTarget(ekStore, ekEventsAuthorized, targets[t]);
    totalWatchOutRemoved += res.watchOutRemoved;
    totalRemindersRemoved += res.remindersRemoved;
    if (res.warnings && res.warnings.length > 0) {
      for (var wi = 0; wi < res.warnings.length; wi++) {
        allWarnings.push(res.warnings[wi]);
      }
    }
    targetResults.push({
      providerLabel: res.providerLabel,
      watchOutRemoved: res.watchOutRemoved,
      remindersRemoved: res.remindersRemoved
    });
  }

  return JSON.stringify({
    watchOutRemoved: totalWatchOutRemoved,
    remindersRemoved: totalRemindersRemoved,
    targetResults: targetResults,
    warnings: allWarnings
  });
}
`;

// ---------------------------------------------------------------------------
// Direct iCloud CalDAV Client (HTTPS https://caldav.icloud.com)
// Strictly validates Apple iCloud/Apple redirect hosts (SSRF-safe).
// ---------------------------------------------------------------------------

function isAllowedAppleCalDavUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'caldav.icloud.com' || host.endsWith('.icloud.com') || host.endsWith('.apple.com');
  } catch {
    return false;
  }
}

async function calDavFetch(
  targetUrl: string,
  authHeader: string,
  init: RequestInit,
  redirectDepth = 0,
): Promise<{ status: number; text: string; finalUrl: string }> {
  if (!isAllowedAppleCalDavUrl(targetUrl)) {
    throw new Error(`Refused non-iCloud CalDAV URL: ${targetUrl}`);
  }
  const response = await fetch(targetUrl, {
    ...init,
    redirect: 'manual',
    headers: {
      Authorization: authHeader,
      'User-Agent': 'PersonalAssistantWorkbench/1.0',
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(20000),
  });

  if ([301, 302, 303, 307, 308].includes(response.status) && redirectDepth < 5) {
    const loc = response.headers.get('location');
    if (loc) {
      const nextUrl = new URL(loc, targetUrl).toString();
      return calDavFetch(nextUrl, authHeader, init, redirectDepth + 1);
    }
  }

  const text = await response.text();
  return { status: response.status, text, finalUrl: targetUrl };
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractFirstHrefTag(xml: string, tagLocalName: string): string | null {
  const blockRegex = new RegExp(
    `<(?:[a-z0-9_-]+:)?${tagLocalName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-z0-9_-]+:)?${tagLocalName}>`,
    'i',
  );
  const blockMatch = xml.match(blockRegex);
  if (!blockMatch) return null;
  const hrefMatch = blockMatch[1].match(
    /<(?:[a-z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?href>/i,
  );
  return hrefMatch ? decodeXmlEntities(hrefMatch[1].trim()) : null;
}

function escapeXmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

interface CalDavCollection {
  url: string;
  displayName: string;
  supportsVEvent: boolean;
  supportsVTodo: boolean;
}

async function discoverICloudCollections(
  appleId: string,
  appPassword: string,
): Promise<{
  homeUrl: string;
  calendarCollections: CalDavCollection[];
  reminderCollections: CalDavCollection[];
}> {
  const authHeader = `Basic ${Buffer.from(`${appleId}:${appPassword}`, 'utf-8').toString('base64')}`;

  // 1. Discover current-user-principal
  const principalRes = await calDavFetch('https://caldav.icloud.com/', authHeader, {
    method: 'PROPFIND',
    headers: {
      Depth: '0',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop><d:current-user-principal/></d:prop>
</d:propfind>`,
  });

  if (principalRes.status === 401 || principalRes.status === 403) {
    throw new Error(
      'iCloud CalDAV rejected credentials (HTTP 401/403). Verify your Apple ID email and App-Specific Password from account.apple.com.',
    );
  }
  if (principalRes.status >= 400) {
    throw new Error(`iCloud CalDAV principal lookup returned HTTP ${principalRes.status}.`);
  }

  const principalHref = extractFirstHrefTag(principalRes.text, 'current-user-principal');
  if (!principalHref) {
    throw new Error('Could not discover iCloud current-user-principal URL.');
  }
  const principalUrl = new URL(principalHref, principalRes.finalUrl).toString();

  // 2. Discover calendar-home-set
  const homeRes = await calDavFetch(principalUrl, authHeader, {
    method: 'PROPFIND',
    headers: {
      Depth: '0',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><c:calendar-home-set/></d:prop>
</d:propfind>`,
  });

  if (homeRes.status >= 400) {
    throw new Error(`iCloud CalDAV calendar-home-set lookup returned HTTP ${homeRes.status}.`);
  }

  const homeHref = extractFirstHrefTag(homeRes.text, 'calendar-home-set');
  if (!homeHref) {
    throw new Error('Could not discover iCloud calendar-home-set URL.');
  }
  const homeUrl = new URL(homeHref, homeRes.finalUrl).toString();

  // 3. List Depth:1 collections
  const listRes = await calDavFetch(homeUrl, authHeader, {
    method: 'PROPFIND',
    headers: {
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
    <c:supported-calendar-component-set/>
  </d:prop>
</d:propfind>`,
  });

  if (listRes.status >= 400) {
    throw new Error(`iCloud CalDAV collection list returned HTTP ${listRes.status}.`);
  }

  const responseBlocks =
    listRes.text.match(/<(?:[a-z0-9_-]+:)?response\b[\s\S]*?<\/(?:[a-z0-9_-]+:)?response>/gi) ||
    [];

  const calendarCollections: CalDavCollection[] = [];
  const reminderCollections: CalDavCollection[] = [];

  for (const block of responseBlocks) {
    const hrefMatch = block.match(
      /<(?:[a-z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?href>/i,
    );
    if (!hrefMatch) continue;
    const colUrl = new URL(decodeXmlEntities(hrefMatch[1].trim()), listRes.finalUrl).toString();
    if (colUrl.replace(/\/+$/, '') === homeUrl.replace(/\/+$/, '')) continue;
    if (!/<(?:[a-z0-9_-]+:)?calendar\b/i.test(block)) continue;
    if (/(?:inbox|outbox|notification)/i.test(colUrl)) continue;

    const nameMatch = block.match(
      /<(?:[a-z0-9_-]+:)?displayname\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?displayname>/i,
    );
    const displayName = nameMatch ? decodeXmlEntities(nameMatch[1].trim()) : 'Calendar';
    const supportsVEvent = /name=["']VEVENT["']/i.test(block);
    const supportsVTodo = /name=["']VTODO["']/i.test(block);

    const item: CalDavCollection = {
      url: colUrl.endsWith('/') ? colUrl : `${colUrl}/`,
      displayName,
      supportsVEvent,
      supportsVTodo,
    };

    if (supportsVEvent) calendarCollections.push(item);
    if (supportsVTodo) reminderCollections.push(item);
  }

  return { homeUrl, calendarCollections, reminderCollections };
}

function formatIcsUtcStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

function formatIcsLocalDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

function formatIcsLocalDateTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}T${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function escapeIcsText(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function buildVEventIcs(ev: WatchOutSyncPayloadItem): string {
  const start = new Date(ev.startIso);
  const end = new Date(ev.endIso);
  const dtStamp = formatIcsUtcStamp(new Date());

  let dtStartLine: string;
  let dtEndLine: string;
  if (ev.allDay) {
    const endExclusive = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);
    dtStartLine = `DTSTART;VALUE=DATE:${formatIcsLocalDate(start)}`;
    dtEndLine = `DTEND;VALUE=DATE:${formatIcsLocalDate(endExclusive)}`;
  } else {
    dtStartLine = `DTSTART:${formatIcsLocalDateTime(start)}`;
    dtEndLine = `DTEND:${formatIcsLocalDateTime(end)}`;
  }

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Personal Assistant Workbench//Apple Sync//EN',
    'BEGIN:VEVENT',
    `UID:${ev.uid}@whatsup.local`,
    `DTSTAMP:${dtStamp}`,
    dtStartLine,
    dtEndLine,
    `SUMMARY:${escapeIcsText(ev.summary)}`,
    `DESCRIPTION:${escapeIcsText(ev.description)}`,
    `CATEGORIES:${escapeIcsText(`${ev.domain},${ev.providerLabel},WatchOut${ev.highPriority ? ',HighPriority' : ''}`)}`,
  ];

  if (ev.highPriority || ev.severity === 'high') {
    lines.push('PRIORITY:1');
  }

  lines.push(
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(ev.summary)}`,
    ev.allDay ? 'TRIGGER;VALUE=DURATION:PT9H' : 'TRIGGER:-PT30M',
    'END:VALARM',
  );

  lines.push('END:VEVENT', 'END:VCALENDAR', '');
  return lines.join('\r\n');
}

function buildVTodoIcs(card: ReminderCardSyncPayloadItem): string {
  const dtStamp = formatIcsUtcStamp(new Date());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Personal Assistant Workbench//Apple Sync//EN',
    'BEGIN:VTODO',
    `UID:${card.uid}@whatsup.local`,
    `DTSTAMP:${dtStamp}`,
    `SUMMARY:${escapeIcsText(card.title)}`,
    `DESCRIPTION:${escapeIcsText(card.body)}`,
    `PRIORITY:${card.priority || 0}`,
    `CATEGORIES:${escapeIcsText(`${card.category},${card.providerLabel}`)}`,
    'STATUS:NEEDS-ACTION',
  ];

  if (card.dueIso) {
    const due = new Date(card.dueIso);
    lines.push(`DUE:${formatIcsLocalDateTime(due)}`);
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeIcsText(card.title)}`,
      'TRIGGER;RELATED=START:PT0S',
      'END:VALARM',
    );
  }

  lines.push('END:VTODO', 'END:VCALENDAR', '');
  return lines.join('\r\n');
}

function pickTargetCollection(
  collections: CalDavCollection[],
  preferredName?: string,
  fallbackNames: string[] = [],
): CalDavCollection | null {
  if (collections.length === 0) return null;
  const desired = (preferredName || '').trim().toLowerCase();
  if (desired) {
    const match = collections.find((c) => c.displayName.trim().toLowerCase() === desired);
    if (match) return match;
  }
  for (const name of fallbackNames) {
    const match = collections.find((c) => c.displayName.trim().toLowerCase() === name);
    if (match) return match;
  }
  return collections[0];
}

async function ensureICloudCalDavCollection(params: {
  homeUrl: string;
  authHeader: string;
  collections: CalDavCollection[];
  desiredName: string;
  componentType: 'VEVENT' | 'VTODO';
  colorHex8?: string;
  autoCreate: boolean;
}): Promise<CalDavCollection | null> {
  const desiredLower = params.desiredName.trim().toLowerCase();
  if (!desiredLower) return null;

  const existing = params.collections.find(
    (c) => c.displayName.trim().toLowerCase() === desiredLower,
  );
  if (existing) {
    if (params.colorHex8) {
      try {
        await calDavFetch(existing.url, params.authHeader, {
          method: 'PROPPATCH',
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
          },
          body: `<?xml version="1.0" encoding="utf-8"?>
<d:propertyupdate xmlns:d="DAV:" xmlns:a="http://apple.com/ns/ical/">
  <d:set>
    <d:prop>
      <a:calendar-color>${params.colorHex8}</a:calendar-color>
    </d:prop>
  </d:set>
</d:propertyupdate>`,
        });
      } catch {
        // Non-fatal: server may restrict color PROPPATCH
      }
    }
    return existing;
  }

  if (!params.autoCreate || !params.homeUrl) return null;

  const normalizedHome = params.homeUrl.endsWith('/') ? params.homeUrl : `${params.homeUrl}/`;
  const newCollectionUrl = `${normalizedHome}${crypto.randomUUID().toUpperCase()}/`;
  const colorNode = params.colorHex8
    ? `\n      <a:calendar-color>${params.colorHex8}</a:calendar-color>`
    : '';
  const mkRes = await calDavFetch(newCollectionUrl, params.authHeader, {
    method: 'MKCALENDAR',
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: `<?xml version="1.0" encoding="utf-8"?>
<c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/">
  <d:set>
    <d:prop>
      <d:displayname>${escapeXmlText(params.desiredName.trim())}</d:displayname>${colorNode}
      <c:supported-calendar-component-set>
        <c:comp name="${params.componentType}"/>
      </c:supported-calendar-component-set>
    </d:prop>
  </d:set>
</c:mkcalendar>`,
  });

  if (mkRes.status >= 200 && mkRes.status < 300) {
    const created: CalDavCollection = {
      url: newCollectionUrl,
      displayName: params.desiredName.trim(),
      supportsVEvent: params.componentType === 'VEVENT',
      supportsVTodo: params.componentType === 'VTODO',
    };
    params.collections.push(created);
    return created;
  }

  return null;
}

interface AppleSyncTargetPayload {
  providerLabel: string;
  calendarName: string;
  remindersListName: string;
  explicitCalendarName: string;
  explicitRemindersListName: string;
  autoCreateCalendar: boolean;
  autoCreateList: boolean;
  providerColorHex: string;
  providerColorHex8: string;
  providerColorRgb: [number, number, number] | null;
  watchOutEvents: WatchOutSyncPayloadItem[];
  reminderCards: ReminderCardSyncPayloadItem[];
}

function buildSingleProviderTarget(params: {
  providerLabel: string;
  watchOutEvents: WatchOutSyncPayloadItem[];
  reminderCards: ReminderCardSyncPayloadItem[];
  explicitCalendarName: string;
  explicitRemindersListName: string;
}): AppleSyncTargetPayload {
  const isConsensus = params.providerLabel.trim().toLowerCase() === 'consensus';
  const style = resolveProviderCalendarStyle(params.providerLabel);
  const explicitCal = isConsensus ? '' : params.explicitCalendarName.trim();
  const explicitRem = isConsensus ? '' : params.explicitRemindersListName.trim();
  const targetCal = explicitCal || style?.targetName || '';
  const targetRem = explicitRem || style?.targetName || '';
  return {
    providerLabel: params.providerLabel,
    calendarName: targetCal,
    remindersListName: targetRem,
    explicitCalendarName: explicitCal,
    explicitRemindersListName: explicitRem,
    autoCreateCalendar: !explicitCal && Boolean(style),
    autoCreateList: !explicitRem && Boolean(style),
    providerColorHex: style?.hexColor6 || '',
    providerColorHex8: style?.hexColor8 || '',
    providerColorRgb: style?.rgbFloat || null,
    watchOutEvents: params.watchOutEvents,
    reminderCards: params.reminderCards,
  };
}

function buildSyntheticRecordFromFallback(
  recordId: string,
  fallback?: AppleSyncFallbackPayload,
): RatedThreadRecord | null {
  if (!fallback) return null;
  const prov = (fallback.providerLabel || '').trim().toLowerCase();
  const adapterId: AnyAdapterId = prov === 'fable' ? 'fable' : 'gemini';
  return {
    id: recordId,
    ratedAt: new Date().toISOString(),
    turns: [
      {
        id: `${recordId}-q`,
        exchangeId: recordId,
        role: 'user',
        content: fallback.title || 'Report',
        timestamp: new Date().toISOString(),
        scope: 'public',
        adapterId,
        model: '',
        promptDomain: fallback.promptDomain,
        threadName: fallback.title,
        threadMonth: fallback.threadMonth,
        threadYear: fallback.threadYear,
      },
      {
        id: `${recordId}-a`,
        exchangeId: recordId,
        role: 'assistant',
        content: '',
        timestamp: new Date().toISOString(),
        scope: 'public',
        adapterId,
        model: '',
        carefulDates: fallback.carefulDates,
        eventCards: fallback.eventCards,
      },
    ],
  };
}

function resolveSyncTargetsBundle(params: {
  record: RatedThreadRecord | null;
  fallback?: AppleSyncFallbackPayload;
  siblingReports?: RatedThreadRecord[];
  explicitCalendarName: string;
  explicitRemindersListName: string;
  mode: 'sync' | 'unsync';
}): {
  primaryProviderLabel: string;
  reportTitle: string;
  hasConsensusPair: boolean;
  syncedReportIds: string[];
  targets: AppleSyncTargetPayload[];
} {
  const primaryExtracted = buildSyncItemsFromReport(params.record, params.fallback);
  const effectivePrimaryRecord =
    params.record ??
    buildSyntheticRecordFromFallback(primaryExtracted.reportId, params.fallback);

  const candidates = Array.isArray(params.siblingReports) ? params.siblingReports : [];
  let counterpartRecord: RatedThreadRecord | null = null;
  let primaryIdentity: ReportSyncIdentity | null = null;

  if (effectivePrimaryRecord && candidates.length > 0) {
    primaryIdentity = extractReportSyncIdentity(effectivePrimaryRecord, params.fallback);
    counterpartRecord = findCounterpartProviderReport(primaryIdentity, candidates);
  }

  if (
    counterpartRecord &&
    effectivePrimaryRecord &&
    primaryIdentity &&
    (primaryIdentity.provider === 'gemini' || primaryIdentity.provider === 'fable')
  ) {
    const isPrimaryGemini = primaryIdentity.provider === 'gemini';
    const geminiRecord = isPrimaryGemini ? effectivePrimaryRecord : counterpartRecord;
    const fableRecord = isPrimaryGemini ? counterpartRecord : effectivePrimaryRecord;
    const geminiFallback = isPrimaryGemini ? params.fallback : undefined;
    const fableFallback = isPrimaryGemini ? undefined : params.fallback;

    const geminiExtracted = isPrimaryGemini
      ? primaryExtracted
      : buildSyncItemsFromReport(geminiRecord, geminiFallback);
    const fableExtracted = isPrimaryGemini
      ? buildSyncItemsFromReport(fableRecord, fableFallback)
      : primaryExtracted;

    const consensus = buildConsensusSyncItems({
      geminiRecord,
      fableRecord,
      geminiFallback,
      fableFallback,
    });

    const geminiTarget = buildSingleProviderTarget({
      providerLabel: 'Gemini',
      watchOutEvents: geminiExtracted.watchOutEvents,
      reminderCards: geminiExtracted.reminderCards,
      explicitCalendarName: params.explicitCalendarName,
      explicitRemindersListName: params.explicitRemindersListName,
    });

    const fableTarget = buildSingleProviderTarget({
      providerLabel: 'Fable',
      watchOutEvents: fableExtracted.watchOutEvents,
      reminderCards: fableExtracted.reminderCards,
      explicitCalendarName: params.explicitCalendarName,
      explicitRemindersListName: params.explicitRemindersListName,
    });

    const consensusTarget = buildSingleProviderTarget({
      providerLabel: CONSENSUS_CALENDAR_NAME,
      watchOutEvents: consensus.watchOutEvents,
      reminderCards: consensus.reminderCards,
      explicitCalendarName: '',
      explicitRemindersListName: '',
    });

    const primaryTarget = isPrimaryGemini ? geminiTarget : fableTarget;
    const targets =
      params.mode === 'sync'
        ? [geminiTarget, fableTarget, consensusTarget]
        : [primaryTarget, consensusTarget];

    const syncedIds = Array.from(
      new Set([geminiRecord.id, fableRecord.id].filter((id) => Boolean(id))),
    );

    return {
      primaryProviderLabel: primaryExtracted.providerLabel,
      reportTitle: primaryExtracted.reportTitle,
      hasConsensusPair: true,
      syncedReportIds: syncedIds,
      targets,
    };
  }

  const singleTarget = buildSingleProviderTarget({
    providerLabel: primaryExtracted.providerLabel,
    watchOutEvents: primaryExtracted.watchOutEvents,
    reminderCards: primaryExtracted.reminderCards,
    explicitCalendarName: params.explicitCalendarName,
    explicitRemindersListName: params.explicitRemindersListName,
  });

  return {
    primaryProviderLabel: primaryExtracted.providerLabel,
    reportTitle: primaryExtracted.reportTitle,
    hasConsensusPair: false,
    syncedReportIds: params.record?.id ? [params.record.id] : [],
    targets: [singleTarget],
  };
}

interface CalDavTargetSyncSummary {
  providerLabel: string;
  watchOutSynced: number;
  remindersSynced: number;
  calendarName?: string;
  remindersListName?: string;
}

async function syncMultiViaICloudCalDav(params: {
  appleId: string;
  appPassword: string;
  targets: AppleSyncTargetPayload[];
}): Promise<{
  watchOutSynced: number;
  remindersSynced: number;
  calendarName?: string;
  remindersListName?: string;
  targetResults: CalDavTargetSyncSummary[];
  warnings: string[];
}> {
  const { appleId, appPassword, targets } = params;
  const warnings: string[] = [];
  const seenWarnings = new Set<string>();
  const pushWarning = (msg: string) => {
    if (!seenWarnings.has(msg)) {
      seenWarnings.add(msg);
      warnings.push(msg);
    }
  };

  const { homeUrl, calendarCollections, reminderCollections } = await discoverICloudCollections(
    appleId,
    appPassword,
  );
  const authHeader = `Basic ${Buffer.from(`${appleId}:${appPassword}`, 'utf-8').toString('base64')}`;

  let totalWatchOutSynced = 0;
  let totalRemindersSynced = 0;
  let firstCalName: string | undefined;
  let firstRemName: string | undefined;
  const targetResults: CalDavTargetSyncSummary[] = [];

  for (const tgt of targets) {
    let targetWatchOutSynced = 0;
    let targetRemindersSynced = 0;
    let usedCalName: string | undefined;
    let usedRemName: string | undefined;

    if (tgt.watchOutEvents.length > 0) {
      let targetCal: CalDavCollection | null = null;
      if (tgt.calendarName) {
        targetCal = await ensureICloudCalDavCollection({
          homeUrl,
          authHeader,
          collections: calendarCollections,
          desiredName: tgt.calendarName,
          componentType: 'VEVENT',
          colorHex8: tgt.providerColorHex8 || undefined,
          autoCreate: tgt.autoCreateCalendar,
        });
      }
      if (!targetCal) {
        targetCal = pickTargetCollection(calendarCollections, tgt.explicitCalendarName, [
          'home',
          'personal',
          'calendar',
          'work',
        ]);
        if (tgt.autoCreateCalendar && tgt.calendarName && targetCal) {
          pushWarning(
            `Synced ${tgt.providerLabel} Calendar events to "${targetCal.displayName}" because iCloud CalDAV declined creating a "${tgt.calendarName}" calendar.`,
          );
        }
      }
      if (!targetCal) {
        pushWarning('No writable VEVENT calendar collection was returned by iCloud CalDAV.');
      } else {
        usedCalName = targetCal.displayName;
        await Promise.all(
          tgt.watchOutEvents.map(async (ev) => {
            const icsUrl = `${targetCal!.url}${encodeURIComponent(ev.uid)}.ics`;
            const putRes = await calDavFetch(icsUrl, authHeader, {
              method: 'PUT',
              headers: {
                'Content-Type': 'text/calendar; charset=utf-8',
              },
              body: buildVEventIcs(ev),
            });
            if (putRes.status >= 200 && putRes.status < 300) {
              targetWatchOutSynced += 1;
            } else {
              pushWarning(
                `Calendar PUT for "${ev.summary}" returned HTTP ${putRes.status}.`,
              );
            }
          }),
        );
      }
    }

    if (tgt.reminderCards.length > 0) {
      let targetRem: CalDavCollection | null = null;
      if (tgt.remindersListName && reminderCollections.length > 0) {
        targetRem = await ensureICloudCalDavCollection({
          homeUrl,
          authHeader,
          collections: reminderCollections,
          desiredName: tgt.remindersListName,
          componentType: 'VTODO',
          colorHex8: tgt.providerColorHex8 || undefined,
          autoCreate: tgt.autoCreateList,
        });
      }
      if (!targetRem) {
        targetRem = pickTargetCollection(reminderCollections, tgt.explicitRemindersListName, [
          'reminders',
          'tasks',
          'personal',
        ]);
      }
      if (!targetRem) {
        pushWarning(
          'iCloud CalDAV did not expose a VTODO Reminders collection (Apple restricts CalDAV VTODO on upgraded Reminders accounts). Use "Auto" or "MacBook Calendar & Reminders" mode on macOS to sync Event Cards directly into Reminders.app.',
        );
      } else {
        usedRemName = targetRem.displayName;
        await Promise.all(
          tgt.reminderCards.map(async (card) => {
            const icsUrl = `${targetRem!.url}${encodeURIComponent(card.uid)}.ics`;
            const putRes = await calDavFetch(icsUrl, authHeader, {
              method: 'PUT',
              headers: {
                'Content-Type': 'text/calendar; charset=utf-8',
              },
              body: buildVTodoIcs(card),
            });
            if (putRes.status >= 200 && putRes.status < 300) {
              targetRemindersSynced += 1;
            } else {
              pushWarning(
                `Reminders PUT for "${card.title}" returned HTTP ${putRes.status}.`,
              );
            }
          }),
        );
      }
    }

    totalWatchOutSynced += targetWatchOutSynced;
    totalRemindersSynced += targetRemindersSynced;
    if (!firstCalName && usedCalName) firstCalName = usedCalName;
    if (!firstRemName && usedRemName) firstRemName = usedRemName;
    targetResults.push({
      providerLabel: tgt.providerLabel,
      watchOutSynced: targetWatchOutSynced,
      remindersSynced: targetRemindersSynced,
      calendarName: usedCalName,
      remindersListName: usedRemName,
    });
  }

  return {
    watchOutSynced: totalWatchOutSynced,
    remindersSynced: totalRemindersSynced,
    calendarName: firstCalName,
    remindersListName: firstRemName,
    targetResults,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Public Entry Points
// ---------------------------------------------------------------------------

function resolveEffectiveCredentials(config?: Partial<AppleSyncConfig>): {
  mode: AppleSyncMode;
  appleId: string;
  appPassword: string;
  calendarName: string;
  remindersListName: string;
} {
  const mode: AppleSyncMode =
    config?.mode === 'macos' || config?.mode === 'caldav' ? config.mode : 'auto';
  const appleId = (config?.appleId || process.env.ICLOUD_APPLE_ID || '').trim();
  const appPassword = (config?.appPassword || process.env.ICLOUD_APP_PASSWORD || '').trim();
  const calendarName = (config?.calendarName || '').trim();
  const remindersListName = (config?.remindersListName || '').trim();
  return { mode, appleId, appPassword, calendarName, remindersListName };
}

export async function testAppleSyncConnection(
  config?: Partial<AppleSyncConfig>,
): Promise<{
  ok: boolean;
  transport: 'macos' | 'caldav';
  message: string;
  calendars?: string[];
  reminderLists?: string[];
}> {
  const resolved = resolveEffectiveCredentials(config);
  const useMacOs =
    resolved.mode === 'macos' ||
    (resolved.mode === 'auto' && process.platform === 'darwin');

  if (useMacOs) {
    if (process.platform !== 'darwin') {
      return {
        ok: false,
        transport: 'macos',
        message:
          'MacBook native Calendar & Reminders sync requires running the Node.js server on macOS (darwin). Switch to iCloud CalDAV mode if running from a non-Mac host.',
      };
    }
    const info = await runOsaScriptJson<{ calendars?: string[]; reminderLists?: string[] }>(
      JXA_TEST_SCRIPT,
      {},
    );
    const cals = Array.isArray(info.calendars) ? info.calendars : [];
    const rems = Array.isArray(info.reminderLists) ? info.reminderLists : [];
    return {
      ok: true,
      transport: 'macos',
      message: `Connected to macOS Calendar (${cals.length} writable) & Reminders (${rems.length} lists).`,
      calendars: cals,
      reminderLists: rems,
    };
  }

  if (!resolved.appleId || !resolved.appPassword) {
    return {
      ok: false,
      transport: 'caldav',
      message:
        'Enter your iCloud Apple ID and App-Specific Password (from account.apple.com) to test iCloud CalDAV.',
    };
  }

  const { calendarCollections, reminderCollections } = await discoverICloudCollections(
    resolved.appleId,
    resolved.appPassword,
  );
  return {
    ok: true,
    transport: 'caldav',
    message: `Connected to iCloud CalDAV (${calendarCollections.length} calendar(s), ${reminderCollections.length} VTODO reminder list(s)).`,
    calendars: calendarCollections.map((c) => c.displayName),
    reminderLists: reminderCollections.map((r) => r.displayName),
  };
}

export async function syncReportToApple(params: {
  record: RatedThreadRecord | null;
  fallback?: AppleSyncFallbackPayload;
  siblingReports?: RatedThreadRecord[];
  config?: Partial<AppleSyncConfig>;
}): Promise<AppleSyncResult> {
  const resolved = resolveEffectiveCredentials(params.config);
  const bundle = resolveSyncTargetsBundle({
    record: params.record,
    fallback: params.fallback,
    siblingReports: params.siblingReports,
    explicitCalendarName: resolved.calendarName,
    explicitRemindersListName: resolved.remindersListName,
    mode: 'sync',
  });

  const totalItems = bundle.targets.reduce(
    (sum, t) => sum + t.watchOutEvents.length + t.reminderCards.length,
    0,
  );
  if (totalItems === 0) {
    return {
      ok: false,
      transport: process.platform === 'darwin' ? 'macos' : 'caldav',
      providerLabel: bundle.primaryProviderLabel,
      reportTitle: bundle.reportTitle,
      watchOutSyncedCount: 0,
      eventCardsSyncedCount: 0,
      error:
        'No WatchOut dates or Event Cards were found in this report to sync.',
    };
  }

  const useMacOsNative =
    resolved.mode === 'macos' ||
    (resolved.mode === 'auto' && process.platform === 'darwin');

  const firstTarget = bundle.targets[0];

  if (useMacOsNative) {
    if (process.platform !== 'darwin') {
      return {
        ok: false,
        transport: 'macos',
        providerLabel: bundle.primaryProviderLabel,
        reportTitle: bundle.reportTitle,
        watchOutSyncedCount: 0,
        eventCardsSyncedCount: 0,
        error:
          'MacBook native Calendar & Reminders sync requires running on macOS. Configure iCloud CalDAV credentials in Settings if running from another OS.',
      };
    }

    const osaRes = await runOsaScriptJson<{
      watchOutSynced?: number;
      remindersSynced?: number;
      calendarName?: string;
      remindersListName?: string;
      ekEventsAuth?: number;
      ekRemindersAuth?: number;
      targetResults?: Array<{
        providerLabel?: string;
        watchOutSynced?: number;
        remindersSynced?: number;
        calendarName?: string;
        remindersListName?: string;
        calendarMissing?: boolean;
        remindersListMissing?: boolean;
      }>;
      warnings?: string[];
    }>(JXA_SYNC_SCRIPT, {
      providerLabel: firstTarget.providerLabel,
      calendarName: firstTarget.calendarName,
      remindersListName: firstTarget.remindersListName,
      autoCreateCalendar: firstTarget.autoCreateCalendar,
      autoCreateList: firstTarget.autoCreateList,
      providerColorHex: firstTarget.providerColorHex,
      providerColorRgb: firstTarget.providerColorRgb,
      watchOutEvents: firstTarget.watchOutEvents,
      reminderCards: firstTarget.reminderCards,
      targets: bundle.targets.map((t) => ({
        providerLabel: t.providerLabel,
        calendarName: t.calendarName,
        remindersListName: t.remindersListName,
        autoCreateCalendar: t.autoCreateCalendar,
        autoCreateList: t.autoCreateList,
        providerColorHex: t.providerColorHex,
        providerColorRgb: t.providerColorRgb,
        watchOutEvents: t.watchOutEvents,
        reminderCards: t.reminderCards,
      })),
    });

    const targetResults = Array.isArray(osaRes.targetResults) ? osaRes.targetResults : [];
    let finalWatchOutSynced = osaRes.watchOutSynced ?? 0;
    const finalRemindersSynced = osaRes.remindersSynced ?? 0;
    let finalCalName = osaRes.calendarName || undefined;
    let transport: AppleSyncResult['transport'] = 'macos';
    let finalWarnings = Array.isArray(osaRes.warnings) ? [...osaRes.warnings] : [];

    // If macOS Calendar.app lacked EventKit permission to create iCloud calendars AND CalDAV credentials exist,
    // automatically upgrade Calendar Watch-Out sync to iCloud CalDAV (preserving native EventKit/Reminders sync).
    const missingCalTargets = bundle.targets.filter((t) => {
      const tr = targetResults.find(
        (r) => (r.providerLabel || '').trim().toLowerCase() === t.providerLabel.trim().toLowerCase(),
      );
      return Boolean(tr?.calendarMissing) && t.watchOutEvents.length > 0;
    });

    if (missingCalTargets.length > 0 && resolved.appleId && resolved.appPassword) {
      try {
        const calDavCalRes = await syncMultiViaICloudCalDav({
          appleId: resolved.appleId,
          appPassword: resolved.appPassword,
          targets: missingCalTargets.map((t) => ({
            ...t,
            reminderCards: [],
          })),
        });
        if (calDavCalRes.watchOutSynced > 0) {
          finalWatchOutSynced += calDavCalRes.watchOutSynced;
          finalCalName = finalCalName || calDavCalRes.calendarName;
          transport = finalRemindersSynced > 0 ? 'hybrid' : 'caldav';
          finalWarnings = finalWarnings.filter((w) => !w.includes('Skipped Calendar events'));
          for (const cr of calDavCalRes.targetResults) {
            const match = targetResults.find(
              (r) =>
                (r.providerLabel || '').trim().toLowerCase() ===
                cr.providerLabel.trim().toLowerCase(),
            );
            if (match) {
              match.watchOutSynced = (match.watchOutSynced ?? 0) + cr.watchOutSynced;
              match.calendarName = cr.calendarName || match.calendarName;
              match.calendarMissing = false;
            }
          }
        }
        if (calDavCalRes.warnings.length > 0) {
          finalWarnings.push(...calDavCalRes.warnings);
        }
      } catch (calErr) {
        finalWarnings.push(
          calErr instanceof Error
            ? calErr.message
            : 'iCloud CalDAV fallback for Calendar events failed.',
        );
      }
    }

    const consensusRes = targetResults.find(
      (r) => (r.providerLabel || '').trim().toLowerCase() === 'consensus',
    );
    const syncedProviders = bundle.targets
      .filter((t) => t.watchOutEvents.length > 0 || t.reminderCards.length > 0)
      .map((t) => t.providerLabel);

    const anythingSynced = finalWatchOutSynced > 0 || finalRemindersSynced > 0;

    return {
      ok: anythingSynced,
      transport,
      providerLabel: bundle.hasConsensusPair ? 'Gemini + Fable' : bundle.primaryProviderLabel,
      reportTitle: bundle.reportTitle,
      watchOutSyncedCount: finalWatchOutSynced,
      eventCardsSyncedCount: finalRemindersSynced,
      calendarName: finalCalName,
      remindersListName: osaRes.remindersListName || undefined,
      ...(bundle.hasConsensusPair
        ? {
            consensusWatchOutSyncedCount: consensusRes?.watchOutSynced ?? 0,
            consensusEventCardsSyncedCount: consensusRes?.remindersSynced ?? 0,
            consensusCalendarName: consensusRes?.calendarName || CONSENSUS_CALENDAR_NAME,
            consensusRemindersListName:
              consensusRes?.remindersListName || CONSENSUS_CALENDAR_NAME,
          }
        : {}),
      syncedProviders,
      syncedReportIds: bundle.syncedReportIds,
      ...(finalWarnings.length > 0 ? { warnings: finalWarnings } : {}),
      ...(!anythingSynced
        ? {
            error:
              finalWarnings[0] ||
              'No items could be synced to Apple Calendar or Reminders. Verify Calendar & Reminders permissions in System Settings.',
          }
        : {}),
    };
  }

  if (!resolved.appleId || !resolved.appPassword) {
    return {
      ok: false,
      transport: 'caldav',
      providerLabel: bundle.primaryProviderLabel,
      reportTitle: bundle.reportTitle,
      watchOutSyncedCount: 0,
      eventCardsSyncedCount: 0,
      error:
        'iCloud Apple ID and App-Specific Password are required in Settings -> Apple Sync (or run Node.js directly on your MacBook for native Calendar & Reminders sync).',
    };
  }

  const calDavRes = await syncMultiViaICloudCalDav({
    appleId: resolved.appleId,
    appPassword: resolved.appPassword,
    targets: bundle.targets,
  });

  // If iCloud CalDAV couldn't sync Reminders (due to upgraded Reminders VTODO restriction) AND we are on macOS,
  // automatically complete the Event Cards sync via native macOS Reminders.app across all targets!
  let finalRemindersSynced = calDavRes.remindersSynced;
  let finalRemListName = calDavRes.remindersListName;
  let warnings = calDavRes.warnings;
  let transport: AppleSyncResult['transport'] = 'caldav';
  const mergedTargetResults = calDavRes.targetResults.map((r) => ({ ...r }));

  const totalReminderCardsRequested = bundle.targets.reduce(
    (s, t) => s + t.reminderCards.length,
    0,
  );
  if (
    process.platform === 'darwin' &&
    totalReminderCardsRequested > 0 &&
    calDavRes.remindersSynced === 0
  ) {
    try {
      const remFallback = await runOsaScriptJson<{
        remindersSynced?: number;
        remindersListName?: string;
        targetResults?: Array<{
          providerLabel?: string;
          remindersSynced?: number;
          remindersListName?: string;
        }>;
        warnings?: string[];
      }>(JXA_SYNC_SCRIPT, {
        targets: bundle.targets.map((t) => ({
          providerLabel: t.providerLabel,
          calendarName: t.calendarName,
          remindersListName: t.remindersListName,
          autoCreateCalendar: false,
          autoCreateList: t.autoCreateList,
          providerColorHex: t.providerColorHex,
          providerColorRgb: t.providerColorRgb,
          watchOutEvents: [],
          reminderCards: t.reminderCards,
        })),
      });
      if ((remFallback.remindersSynced ?? 0) > 0) {
        finalRemindersSynced = remFallback.remindersSynced ?? 0;
        finalRemListName = remFallback.remindersListName || finalRemListName;
        transport = 'hybrid';
        warnings = warnings.filter((w) => !w.includes('VTODO'));
        if (Array.isArray(remFallback.targetResults)) {
          for (const tr of remFallback.targetResults) {
            const match = mergedTargetResults.find(
              (m) =>
                m.providerLabel.toLowerCase() ===
                (tr.providerLabel || '').trim().toLowerCase(),
            );
            if (match) {
              match.remindersSynced = tr.remindersSynced ?? match.remindersSynced;
              match.remindersListName = tr.remindersListName || match.remindersListName;
            }
          }
        }
        if (Array.isArray(remFallback.warnings) && remFallback.warnings.length > 0) {
          warnings.push(...remFallback.warnings);
        }
      }
    } catch {
      // Keep original CalDAV warning
    }
  }

  const consensusRes = mergedTargetResults.find(
    (r) => r.providerLabel.trim().toLowerCase() === 'consensus',
  );
  const syncedProviders = bundle.targets
    .filter((t) => t.watchOutEvents.length > 0 || t.reminderCards.length > 0)
    .map((t) => t.providerLabel);

  return {
    ok: calDavRes.watchOutSynced > 0 || finalRemindersSynced > 0,
    transport,
    providerLabel: bundle.hasConsensusPair ? 'Gemini + Fable' : bundle.primaryProviderLabel,
    reportTitle: bundle.reportTitle,
    watchOutSyncedCount: calDavRes.watchOutSynced,
    eventCardsSyncedCount: finalRemindersSynced,
    calendarName: calDavRes.calendarName,
    remindersListName: finalRemListName,
    ...(bundle.hasConsensusPair
      ? {
          consensusWatchOutSyncedCount: consensusRes?.watchOutSynced ?? 0,
          consensusEventCardsSyncedCount: consensusRes?.remindersSynced ?? 0,
          consensusCalendarName: consensusRes?.calendarName || CONSENSUS_CALENDAR_NAME,
          consensusRemindersListName:
            consensusRes?.remindersListName || CONSENSUS_CALENDAR_NAME,
        }
      : {}),
    syncedProviders,
    syncedReportIds: bundle.syncedReportIds,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}

function normalizeCompareText(raw: string): string {
  return String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function unescapeIcsPropertyValue(raw: string): string {
  return raw
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

function extractIcsProperty(unfoldedBlock: string, propName: string): string {
  const regex = new RegExp(`^${propName}(?:;[^:]*)?:(.*)$`, 'im');
  const match = unfoldedBlock.match(regex);
  return match ? unescapeIcsPropertyValue(match[1].trim()) : '';
}

function parseIcsDateToLocalDate(rawVal: string): Date | null {
  const cleaned = rawVal.trim();
  const m = cleaned.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?/i);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  if (m[4] !== undefined) {
    const hour = Number(m[4]);
    const min = Number(m[5]);
    const sec = Number(m[6]);
    if (m[7]) {
      return new Date(Date.UTC(year, month, day, hour, min, sec));
    }
    return new Date(year, month, day, hour, min, sec);
  }
  return new Date(year, month, day, 0, 0, 0);
}

function isSameOrAdjacentCalendarDay(a: Date | null, b: Date): boolean {
  if (!a) return false;
  if (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  ) {
    return true;
  }
  return Math.abs(a.getTime() - b.getTime()) <= 24 * 3600 * 1000;
}

interface CalDavQueryResource {
  url: string;
  uid: string;
  summary: string;
  description: string;
  dtStartRaw: string;
}

function parseCalDavReportResources(
  xmlText: string,
  collectionUrl: string,
  componentName: 'VEVENT' | 'VTODO',
): CalDavQueryResource[] {
  const blocks =
    xmlText.match(/<(?:[a-z0-9_-]+:)?response\b[\s\S]*?<\/(?:[a-z0-9_-]+:)?response>/gi) || [];
  const results: CalDavQueryResource[] = [];

  for (const block of blocks) {
    const hrefMatch = block.match(
      /<(?:[a-z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?href>/i,
    );
    const calDataMatch = block.match(
      /<(?:[a-z0-9_-]+:)?calendar-data\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?calendar-data>/i,
    );
    if (!hrefMatch || !calDataMatch) continue;

    const rawHref = decodeXmlEntities(hrefMatch[1].trim());
    if (!rawHref) continue;
    let resourceUrl = '';
    try {
      resourceUrl = new URL(rawHref, collectionUrl).toString();
    } catch {
      continue;
    }

    let icsRaw = calDataMatch[1].trim();
    const cdataMatch = icsRaw.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i);
    if (cdataMatch) {
      icsRaw = cdataMatch[1];
    } else {
      icsRaw = decodeXmlEntities(icsRaw);
    }

    const unfolded = icsRaw.replace(/\r?\n[ \t]/g, '');
    const compRegex = new RegExp(`BEGIN:${componentName}[\\s\\S]*?END:${componentName}`, 'i');
    const compMatch = unfolded.match(compRegex);
    const targetBlock = compMatch ? compMatch[0] : unfolded;

    results.push({
      url: resourceUrl,
      uid: extractIcsProperty(targetBlock, 'UID'),
      summary: extractIcsProperty(targetBlock, 'SUMMARY'),
      description: extractIcsProperty(targetBlock, 'DESCRIPTION'),
      dtStartRaw: extractIcsProperty(targetBlock, 'DTSTART'),
    });
  }

  return results;
}

async function queryCalDavEventsInRange(
  collectionUrl: string,
  authHeader: string,
  events: WatchOutSyncPayloadItem[],
): Promise<CalDavQueryResource[]> {
  if (events.length === 0) return [];
  let minMs = Infinity;
  let maxMs = -Infinity;
  for (const ev of events) {
    const s = new Date(ev.startIso).getTime();
    const e = new Date(ev.endIso).getTime();
    if (Number.isFinite(s) && s < minMs) minMs = s;
    if (Number.isFinite(e) && e > maxMs) maxMs = e;
  }
  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) return [];
  const startUtc = formatIcsUtcStamp(new Date(minMs - 48 * 3600 * 1000));
  const endUtc = formatIcsUtcStamp(new Date(maxMs + 48 * 3600 * 1000));

  const reportBody = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag/>
    <c:calendar-data/>
  </d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT">
        <c:time-range start="${startUtc}" end="${endUtc}"/>
      </c:comp-filter>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`;

  const res = await calDavFetch(collectionUrl, authHeader, {
    method: 'REPORT',
    headers: {
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: reportBody,
  });
  if (res.status < 200 || res.status >= 300) {
    return [];
  }
  return parseCalDavReportResources(res.text, collectionUrl, 'VEVENT');
}

async function queryCalDavTodos(
  collectionUrl: string,
  authHeader: string,
): Promise<CalDavQueryResource[]> {
  const reportBody = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag/>
    <c:calendar-data/>
  </d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VTODO"/>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`;

  const res = await calDavFetch(collectionUrl, authHeader, {
    method: 'REPORT',
    headers: {
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: reportBody,
  });
  if (res.status < 200 || res.status >= 300) {
    return [];
  }
  return parseCalDavReportResources(res.text, collectionUrl, 'VTODO');
}

interface CalDavTargetUnsyncSummary {
  providerLabel: string;
  watchOutRemoved: number;
  remindersRemoved: number;
}

async function unsyncMultiViaICloudCalDav(params: {
  appleId: string;
  appPassword: string;
  targets: AppleSyncTargetPayload[];
}): Promise<{
  watchOutRemoved: number;
  remindersRemoved: number;
  targetResults: CalDavTargetUnsyncSummary[];
  warnings: string[];
}> {
  const { appleId, appPassword, targets } = params;
  const warnings: string[] = [];
  const seenWarnings = new Set<string>();
  const pushWarning = (msg: string) => {
    if (!seenWarnings.has(msg)) {
      seenWarnings.add(msg);
      warnings.push(msg);
    }
  };

  const { calendarCollections, reminderCollections } = await discoverICloudCollections(
    appleId,
    appPassword,
  );
  const authHeader = `Basic ${Buffer.from(`${appleId}:${appPassword}`, 'utf-8').toString('base64')}`;

  const sortCollections = (
    cols: CalDavCollection[],
    primaryName: string,
    secondaryName: string,
  ): CalDavCollection[] => {
    const score = (c: CalDavCollection) => {
      const name = c.displayName.trim().toLowerCase();
      if (primaryName && name === primaryName) return 0;
      if (secondaryName && name === secondaryName) return 1;
      if (['home', 'personal', 'calendar', 'work', 'reminders', 'tasks'].includes(name)) return 2;
      return 3;
    };
    return [...cols].sort((a, b) => score(a) - score(b));
  };

  let totalWatchOutRemoved = 0;
  let totalRemindersRemoved = 0;
  const targetResults: CalDavTargetUnsyncSummary[] = [];

  for (const tgt of targets) {
    let targetWatchRemoved = 0;
    let targetRemRemoved = 0;

    const explicitCalName = tgt.explicitCalendarName.trim().toLowerCase();
    const explicitRemName = tgt.explicitRemindersListName.trim().toLowerCase();
    const providerCalName = tgt.calendarName.trim().toLowerCase();
    const providerRemName = tgt.remindersListName.trim().toLowerCase();

    if (tgt.watchOutEvents.length > 0 && calendarCollections.length > 0) {
      const orderedCals = sortCollections(calendarCollections, explicitCalName, providerCalName);
      let remainingEvents = [...tgt.watchOutEvents];
      for (const col of orderedCals) {
        if (remainingEvents.length === 0) break;
        const stillRemaining: WatchOutSyncPayloadItem[] = [];
        await Promise.all(
          remainingEvents.map(async (ev) => {
            const icsUrl = `${col.url}${encodeURIComponent(ev.uid)}.ics`;
            const delRes = await calDavFetch(icsUrl, authHeader, { method: 'DELETE' });
            if ((delRes.status >= 200 && delRes.status < 300) || delRes.status === 204) {
              targetWatchRemoved += 1;
              return;
            }
            if (delRes.status !== 404 && delRes.status !== 410 && delRes.status >= 400) {
              pushWarning(
                `Calendar DELETE for "${ev.summary}" in "${col.displayName}" returned HTTP ${delRes.status}.`,
              );
            }
            stillRemaining.push(ev);
          }),
        );

        if (stillRemaining.length > 0) {
          const queried = await queryCalDavEventsInRange(col.url, authHeader, stillRemaining);
          if (queried.length > 0) {
            const urlsToDelete = new Set<string>();
            const matchedEventUids = new Set<string>();
            for (const ev of stillRemaining) {
              const targetSummaryNorm = normalizeCompareText(ev.summary);
              const legacySummaryNorm = ev.legacySummary
                ? normalizeCompareText(ev.legacySummary)
                : '';
              const targetStart = new Date(ev.startIso);
              const uidTag = `[PA-UID:${ev.uid}]`;
              for (const resItem of queried) {
                const uidMatch =
                  resItem.uid === ev.uid ||
                  resItem.uid.startsWith(`${ev.uid}@`) ||
                  resItem.description.includes(uidTag);
                const resSummaryNorm = normalizeCompareText(resItem.summary);
                const summaryMatches =
                  resSummaryNorm === targetSummaryNorm ||
                  (Boolean(legacySummaryNorm) && resSummaryNorm === legacySummaryNorm);
                let contentMatch = false;
                if (!uidMatch && summaryMatches) {
                  const hasWindowLine = resItem.description.includes('WatchOut Window: ');
                  const windowMatched = Boolean(
                    ev.rawDateLabel &&
                      resItem.description.includes(`WatchOut Window: ${ev.rawDateLabel}`),
                  );
                  const descMatched =
                    normalizeCompareText(resItem.description) ===
                    normalizeCompareText(ev.description);
                  if (windowMatched || descMatched) {
                    contentMatch = true;
                  } else if (!hasWindowLine || !ev.rawDateLabel) {
                    const candStart = parseIcsDateToLocalDate(resItem.dtStartRaw);
                    if (isSameOrAdjacentCalendarDay(candStart, targetStart)) {
                      contentMatch = true;
                    }
                  }
                }
                if (uidMatch || contentMatch) {
                  urlsToDelete.add(resItem.url);
                  matchedEventUids.add(ev.uid);
                }
              }
            }

            if (urlsToDelete.size > 0) {
              await Promise.all(
                Array.from(urlsToDelete).map(async (targetUrl) => {
                  const delRes = await calDavFetch(targetUrl, authHeader, { method: 'DELETE' });
                  if ((delRes.status >= 200 && delRes.status < 300) || delRes.status === 204) {
                    targetWatchRemoved += 1;
                  }
                }),
              );
            }
            remainingEvents = stillRemaining.filter((ev) => !matchedEventUids.has(ev.uid));
            continue;
          }
        }

        remainingEvents = stillRemaining;
      }
    }

    if (tgt.reminderCards.length > 0) {
      if (reminderCollections.length === 0) {
        pushWarning(
          'Apple restricts CalDAV access to upgraded iCloud Reminders on Windows; Calendar WatchOut events were removed, while Event Cards in iPhone Reminders must be removed on Mac or iPhone.',
        );
      } else {
        const orderedRems = sortCollections(
          reminderCollections,
          explicitRemName,
          providerRemName,
        );
        let remainingCards = [...tgt.reminderCards];
        for (const col of orderedRems) {
          if (remainingCards.length === 0) break;
          const stillRemaining: ReminderCardSyncPayloadItem[] = [];
          await Promise.all(
            remainingCards.map(async (card) => {
              const icsUrl = `${col.url}${encodeURIComponent(card.uid)}.ics`;
              const delRes = await calDavFetch(icsUrl, authHeader, { method: 'DELETE' });
              if ((delRes.status >= 200 && delRes.status < 300) || delRes.status === 204) {
                targetRemRemoved += 1;
                return;
              }
              if (delRes.status !== 404 && delRes.status !== 410 && delRes.status >= 400) {
                pushWarning(
                  `Reminders DELETE for "${card.title}" in "${col.displayName}" returned HTTP ${delRes.status}.`,
                );
              }
              stillRemaining.push(card);
            }),
          );

          if (stillRemaining.length > 0) {
            const queried = await queryCalDavTodos(col.url, authHeader);
            if (queried.length > 0) {
              const urlsToDelete = new Set<string>();
              const matchedCardUids = new Set<string>();
              for (const card of stillRemaining) {
                const targetTitleNorm = normalizeCompareText(card.title);
                const uidTag = `[PA-UID:${card.uid}]`;
                for (const resItem of queried) {
                  const uidMatch =
                    resItem.uid === card.uid ||
                    resItem.uid.startsWith(`${card.uid}@`) ||
                    resItem.description.includes(uidTag);
                  const contentMatch =
                    !uidMatch &&
                    normalizeCompareText(resItem.summary) === targetTitleNorm &&
                    resItem.description.includes('Provider: ') &&
                    ((!card.whenLabel && !card.category) ||
                      (card.whenLabel &&
                        resItem.description.includes(`When: ${card.whenLabel}`)) ||
                      (card.category &&
                        resItem.description.includes(`Domain: ${card.category}`)));
                  if (uidMatch || contentMatch) {
                    urlsToDelete.add(resItem.url);
                    matchedCardUids.add(card.uid);
                  }
                }
              }

              if (urlsToDelete.size > 0) {
                await Promise.all(
                  Array.from(urlsToDelete).map(async (targetUrl) => {
                    const delRes = await calDavFetch(targetUrl, authHeader, {
                      method: 'DELETE',
                    });
                    if ((delRes.status >= 200 && delRes.status < 300) || delRes.status === 204) {
                      targetRemRemoved += 1;
                    }
                  }),
                );
              }
              remainingCards = stillRemaining.filter((c) => !matchedCardUids.has(c.uid));
              continue;
            }
          }

          remainingCards = stillRemaining;
        }
      }
    }

    totalWatchOutRemoved += targetWatchRemoved;
    totalRemindersRemoved += targetRemRemoved;
    targetResults.push({
      providerLabel: tgt.providerLabel,
      watchOutRemoved: targetWatchRemoved,
      remindersRemoved: targetRemRemoved,
    });
  }

  return {
    watchOutRemoved: totalWatchOutRemoved,
    remindersRemoved: totalRemindersRemoved,
    targetResults,
    warnings,
  };
}

export async function unsyncReportFromApple(params: {
  record: RatedThreadRecord | null;
  fallback?: AppleSyncFallbackPayload;
  siblingReports?: RatedThreadRecord[];
  config?: Partial<AppleSyncConfig>;
}): Promise<AppleUnsyncResult> {
  const resolved = resolveEffectiveCredentials(params.config);
  const bundle = resolveSyncTargetsBundle({
    record: params.record,
    fallback: params.fallback,
    siblingReports: params.siblingReports,
    explicitCalendarName: resolved.calendarName,
    explicitRemindersListName: resolved.remindersListName,
    mode: 'unsync',
  });

  const totalItems = bundle.targets.reduce(
    (sum, t) => sum + t.watchOutEvents.length + t.reminderCards.length,
    0,
  );
  if (totalItems === 0) {
    return {
      ok: true,
      transport: process.platform === 'darwin' ? 'macos' : 'caldav',
      providerLabel: bundle.primaryProviderLabel,
      reportTitle: bundle.reportTitle,
      watchOutRemovedCount: 0,
      eventCardsRemovedCount: 0,
    };
  }

  const useMacOsNative =
    resolved.mode === 'macos' ||
    (resolved.mode === 'auto' && process.platform === 'darwin');
  const firstTarget = bundle.targets[0];

  if (useMacOsNative) {
    if (process.platform !== 'darwin') {
      return {
        ok: false,
        transport: 'macos',
        providerLabel: bundle.primaryProviderLabel,
        reportTitle: bundle.reportTitle,
        watchOutRemovedCount: 0,
        eventCardsRemovedCount: 0,
        error:
          'MacBook native Calendar & Reminders unsync requires running on macOS. Configure iCloud CalDAV credentials in Settings if running from another OS.',
      };
    }

    const osaRes = await runOsaScriptJson<{
      watchOutRemoved?: number;
      remindersRemoved?: number;
      targetResults?: Array<{
        providerLabel?: string;
        watchOutRemoved?: number;
        remindersRemoved?: number;
      }>;
      warnings?: string[];
    }>(JXA_UNSYNC_SCRIPT, {
      providerLabel: firstTarget.providerLabel,
      calendarName: firstTarget.calendarName,
      remindersListName: firstTarget.remindersListName,
      watchOutEvents: firstTarget.watchOutEvents,
      reminderCards: firstTarget.reminderCards,
      targets: bundle.targets.map((t) => ({
        providerLabel: t.providerLabel,
        calendarName: t.calendarName,
        remindersListName: t.remindersListName,
        watchOutEvents: t.watchOutEvents,
        reminderCards: t.reminderCards,
      })),
    });

    const targetResults = Array.isArray(osaRes.targetResults) ? osaRes.targetResults : [];
    const consensusRes = targetResults.find(
      (r) => (r.providerLabel || '').trim().toLowerCase() === 'consensus',
    );

    return {
      ok: true,
      transport: 'macos',
      providerLabel: bundle.primaryProviderLabel,
      reportTitle: bundle.reportTitle,
      watchOutRemovedCount: osaRes.watchOutRemoved ?? 0,
      eventCardsRemovedCount: osaRes.remindersRemoved ?? 0,
      ...(consensusRes
        ? {
            consensusWatchOutRemovedCount: consensusRes.watchOutRemoved ?? 0,
            consensusEventCardsRemovedCount: consensusRes.remindersRemoved ?? 0,
          }
        : {}),
      warnings: Array.isArray(osaRes.warnings) && osaRes.warnings.length > 0 ? osaRes.warnings : undefined,
    };
  }

  if (!resolved.appleId || !resolved.appPassword) {
    return {
      ok: false,
      transport: 'caldav',
      providerLabel: bundle.primaryProviderLabel,
      reportTitle: bundle.reportTitle,
      watchOutRemovedCount: 0,
      eventCardsRemovedCount: 0,
      error:
        'iCloud Apple ID and App-Specific Password are required in Settings -> Apple Sync (or run Node.js directly on your MacBook for native Calendar & Reminders sync).',
    };
  }

  const calDavRes = await unsyncMultiViaICloudCalDav({
    appleId: resolved.appleId,
    appPassword: resolved.appPassword,
    targets: bundle.targets,
  });

  let finalRemindersRemoved = calDavRes.remindersRemoved;
  const warnings = [...calDavRes.warnings];
  let transport: AppleUnsyncResult['transport'] = 'caldav';
  const mergedTargetResults = calDavRes.targetResults.map((r) => ({ ...r }));

  const totalReminderCardsRequested = bundle.targets.reduce(
    (s, t) => s + t.reminderCards.length,
    0,
  );
  if (
    process.platform === 'darwin' &&
    totalReminderCardsRequested > 0 &&
    calDavRes.remindersRemoved === 0
  ) {
    try {
      const remFallback = await runOsaScriptJson<{
        remindersRemoved?: number;
        targetResults?: Array<{
          providerLabel?: string;
          remindersRemoved?: number;
        }>;
        warnings?: string[];
      }>(JXA_UNSYNC_SCRIPT, {
        targets: bundle.targets.map((t) => ({
          providerLabel: t.providerLabel,
          calendarName: t.calendarName,
          remindersListName: t.remindersListName,
          watchOutEvents: [],
          reminderCards: t.reminderCards,
        })),
      });
      if ((remFallback.remindersRemoved ?? 0) > 0) {
        finalRemindersRemoved = remFallback.remindersRemoved ?? 0;
        transport = 'hybrid';
      }
      if (Array.isArray(remFallback.targetResults)) {
        for (const tr of remFallback.targetResults) {
          const match = mergedTargetResults.find(
            (m) =>
              m.providerLabel.toLowerCase() ===
              (tr.providerLabel || '').trim().toLowerCase(),
          );
          if (match) {
            match.remindersRemoved = tr.remindersRemoved ?? match.remindersRemoved;
          }
        }
      }
      if (Array.isArray(remFallback.warnings) && remFallback.warnings.length > 0) {
        warnings.push(...remFallback.warnings);
      }
    } catch {
      // Keep original CalDAV state
    }
  }

  const consensusRes = mergedTargetResults.find(
    (r) => r.providerLabel.trim().toLowerCase() === 'consensus',
  );

  return {
    ok: true,
    transport,
    providerLabel: bundle.primaryProviderLabel,
    reportTitle: bundle.reportTitle,
    watchOutRemovedCount: calDavRes.watchOutRemoved,
    eventCardsRemovedCount: finalRemindersRemoved,
    ...(consensusRes
      ? {
          consensusWatchOutRemovedCount: consensusRes.watchOutRemoved,
          consensusEventCardsRemovedCount: consensusRes.remindersRemoved,
        }
      : {}),
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}
