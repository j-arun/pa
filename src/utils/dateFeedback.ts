import type {
  CarefulDateItem,
  EventCardItem,
  ItemFeedbackOutcome,
  ItemOutcomeFeedback,
  ReportFeedbackStore,
} from '../types/workbench';

const MONTH_INDEX_BY_KEY: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const MONTH_WORD_SOURCE =
  'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Sept|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?';

export interface DateWindowEvaluation {
  isPassed: boolean;
  endDate: Date | null;
  endDateLabel: string;
}

function parseMonthIndex(raw?: string | null): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/\.$/, '');
  if (cleaned in MONTH_INDEX_BY_KEY) {
    return MONTH_INDEX_BY_KEY[cleaned];
  }
  const short = cleaned.slice(0, 3);
  if (short in MONTH_INDEX_BY_KEY) {
    return MONTH_INDEX_BY_KEY[short];
  }
  return null;
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function makeClampedLocalDate(year: number, monthIndex: number, day: number): Date {
  const safeYear = Math.min(2099, Math.max(1990, Math.round(year)));
  const safeMonth = Math.min(11, Math.max(0, Math.round(monthIndex)));
  const safeDay = Math.min(daysInMonth(safeYear, safeMonth), Math.max(1, Math.round(day)));
  return new Date(safeYear, safeMonth, safeDay);
}

function toDayKey(date: Date): number {
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
}

function inferYearFromContext(
  monthIndex: number,
  fallbackYear: number,
  fallbackMonthIndex: number | null,
): number {
  if (fallbackMonthIndex === null) return fallbackYear;
  if (fallbackMonthIndex >= 10 && monthIndex <= 1) return fallbackYear + 1;
  if (fallbackMonthIndex <= 1 && monthIndex >= 10) return fallbackYear - 1;
  return fallbackYear;
}

function parsePeriodFallback(
  periodLabel?: string,
  threadMonth?: string,
  threadYear?: number,
  referenceToday = new Date(),
): { year: number; monthIndex: number | null } {
  let year =
    typeof threadYear === 'number' && Number.isFinite(threadYear)
      ? Math.round(threadYear)
      : referenceToday.getFullYear();
  let monthIndex = parseMonthIndex(threadMonth);

  const trimmed = (periodLabel || '').trim();
  if (trimmed) {
    const yearMatch = trimmed.match(/\b(19\d{2}|20\d{2})\b/);
    if (yearMatch) {
      year = Number(yearMatch[1]);
    }
    const monthMatch = trimmed.match(new RegExp(`\\b(${MONTH_WORD_SOURCE})\\b`, 'i'));
    if (monthMatch) {
      const parsed = parseMonthIndex(monthMatch[1]);
      if (parsed !== null) {
        monthIndex = parsed;
      }
    }
  }

  return { year, monthIndex };
}

function stripTimeFragments(raw: string): string {
  return raw
    .replace(
      /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:[AP]\.?M\.?)?(?:\s*(?:IST|EST|EDT|CST|CDT|MST|MDT|PST|PDT|UTC|GMT|LOCAL))?(?:\s*(?:to|–|-|—|through|thru|~)\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:[AP]\.?M\.?)?(?:\s*(?:IST|EST|EDT|CST|CDT|MST|MDT|PST|PDT|UTC|GMT|LOCAL))?)?/gi,
      ' ',
    )
    .replace(
      /\b\d{1,2}\s*[AP]\.?M\.?(?:\s*(?:to|–|-|—|through|thru|~)\s*\d{1,2}(?::\d{2})?\s*[AP]\.?M\.?)?(?:\s*(?:IST|EST|EDT|CST|CDT|MST|MDT|PST|PDT|UTC|GMT|LOCAL))?/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveEndDateFromText(
  rawText?: string,
  options?: {
    periodLabel?: string;
    threadMonth?: string;
    threadYear?: number;
    today?: Date;
  },
): Date | null {
  const today = options?.today ?? new Date();
  const { year: fallbackYear, monthIndex: fallbackMonthIndex } = parsePeriodFallback(
    options?.periodLabel,
    options?.threadMonth,
    options?.threadYear,
    today,
  );

  const cleaned = stripTimeFragments((rawText || '').trim());
  if (!cleaned) return null;

  const candidates: Date[] = [];

  // 1. ISO date or range: YYYY-MM-DD (optionally followed by range to YYYY-MM-DD, MM-DD, or DD)
  const isoRegex =
    /\b(\d{4})-(\d{1,2})-(\d{1,2})(?:\s*(?:to|–|-|—|through|thru)\s*(?:(?:(\d{4})-)?(\d{1,2})-)?(\d{1,2}))?\b/gi;
  for (const match of cleaned.matchAll(isoRegex)) {
    const startYear = Number(match[1]);
    const startMonth = Number(match[2]) - 1;
    const startDay = Number(match[3]);
    if (startMonth < 0 || startMonth > 11) continue;

    if (match[6]) {
      const endYear = match[4] ? Number(match[4]) : startYear;
      const endMonth = match[5] ? Number(match[5]) - 1 : startMonth;
      const endDay = Number(match[6]);
      if (endMonth >= 0 && endMonth <= 11) {
        const resolvedEndYear =
          !match[4] && endMonth < startMonth ? endYear + 1 : endYear;
        candidates.push(makeClampedLocalDate(resolvedEndYear, endMonth, endDay));
        continue;
      }
    }
    candidates.push(makeClampedLocalDate(startYear, startMonth, startDay));
  }

  // 2. Month-first date / range / list: "Dec 4–12", "Dec 29 – Jan 2", "Dec 4, 8 & 15, 2026"
  const monthFirstRegex = new RegExp(
    `\\b(${MONTH_WORD_SOURCE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?((?:\\s*(?:to|–|-|—|through|thru|&|,)\\s*(?:(?:${MONTH_WORD_SOURCE})\\.?\\s+)?\\d{1,2}(?:st|nd|rd|th)?)*)(?:,?\\s*(19\\d{2}|20\\d{2}))?\\b`,
    'gi',
  );
  for (const match of cleaned.matchAll(monthFirstRegex)) {
    const startMonth = parseMonthIndex(match[1]);
    const startDay = Number(match[2]);
    if (startMonth === null) continue;
    const explicitTailYear = match[4] ? Number(match[4]) : null;
    const startYear =
      explicitTailYear ?? inferYearFromContext(startMonth, fallbackYear, fallbackMonthIndex);

    let lastMonth = startMonth;
    let lastDay = startDay;
    let lastYear = startYear;

    const tail = match[3] || '';
    if (tail.trim()) {
      const segmentRegex = new RegExp(
        `(?:(${MONTH_WORD_SOURCE})\\.?\\s+)?(\\d{1,2})(?:st|nd|rd|th)?`,
        'gi',
      );
      for (const seg of tail.matchAll(segmentRegex)) {
        const segMonth = seg[1] ? parseMonthIndex(seg[1]) : lastMonth;
        const segDay = Number(seg[2]);
        if (segMonth === null || !Number.isFinite(segDay) || segDay < 1 || segDay > 31) {
          continue;
        }
        if (explicitTailYear !== null) {
          lastYear = explicitTailYear;
        } else if (segMonth < lastMonth) {
          lastYear = lastYear + 1;
        }
        lastMonth = segMonth;
        lastDay = segDay;
      }
    }

    candidates.push(makeClampedLocalDate(lastYear, lastMonth, lastDay));
  }

  // 3. Day-first date / range: "4–12 Dec 2026", "14th November"
  const dayFirstRegex = new RegExp(
    `\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*(?:to|–|-|—|through|thru|&|,)\\s*(\\d{1,2})(?:st|nd|rd|th)?)*\\s+(${MONTH_WORD_SOURCE})\\.?(?:,?\\s*(19\\d{2}|20\\d{2}))?\\b`,
    'gi',
  );
  for (const match of cleaned.matchAll(dayFirstRegex)) {
    const monthIdx = parseMonthIndex(match[3]);
    if (monthIdx === null) continue;
    const fullPrefix = match[0].slice(0, match[0].toLowerCase().lastIndexOf(match[3].toLowerCase()));
    const dayMatches = Array.from(fullPrefix.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\b/g));
    const lastDay = dayMatches.length > 0 ? Number(dayMatches[dayMatches.length - 1][1]) : Number(match[1]);
    const year = match[4]
      ? Number(match[4])
      : inferYearFromContext(monthIdx, fallbackYear, fallbackMonthIndex);
    candidates.push(makeClampedLocalDate(year, monthIdx, lastDay));
  }

  // 4. Relative month qualifiers if no explicit day numbers matched: "early Dec", "mid Dec", "late Dec", or bare "Dec 2026"
  if (candidates.length === 0) {
    const qualifiedMonthRegex = new RegExp(
      `\\b(?:(early|mid|late)[\\s-]+)?(${MONTH_WORD_SOURCE})\\.?(?:,?\\s*(19\\d{2}|20\\d{2}))?\\b`,
      'gi',
    );
    for (const match of cleaned.matchAll(qualifiedMonthRegex)) {
      const monthIdx = parseMonthIndex(match[2]);
      if (monthIdx === null) continue;
      const year = match[3]
        ? Number(match[3])
        : inferYearFromContext(monthIdx, fallbackYear, fallbackMonthIndex);
      const qualifier = (match[1] || '').toLowerCase();
      const day =
        qualifier === 'early'
          ? 10
          : qualifier === 'mid'
            ? 20
            : daysInMonth(year, monthIdx);
      candidates.push(makeClampedLocalDate(year, monthIdx, day));
    }
  }

  if (candidates.length === 0) return null;

  let latest = candidates[0];
  let latestKey = toDayKey(latest);
  for (let i = 1; i < candidates.length; i += 1) {
    const key = toDayKey(candidates[i]);
    if (key > latestKey) {
      latest = candidates[i];
      latestKey = key;
    }
  }
  return latest;
}

export function formatShortCalendarDate(date: Date): string {
  return `${SHORT_MONTH_NAMES[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

export function evaluateDateWindowPassed(
  rawText?: string,
  options?: {
    periodLabel?: string;
    threadMonth?: string;
    threadYear?: number;
    today?: Date;
  },
): DateWindowEvaluation {
  const today = options?.today ?? new Date();
  const endDate = resolveEndDateFromText(rawText, { ...options, today });
  if (!endDate) {
    return {
      isPassed: false,
      endDate: null,
      endDateLabel: '',
    };
  }
  const todayMidnight = makeClampedLocalDate(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  return {
    isPassed: toDayKey(endDate) < toDayKey(todayMidnight),
    endDate,
    endDateLabel: formatShortCalendarDate(endDate),
  };
}

export function normalizeFeedbackKeyPart(value?: string): string {
  return (value || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function getEventFeedbackKey(
  card: Pick<EventCardItem, 'id' | 'title' | 'when' | 'dateRange' | 'timeframe'>,
): string {
  const titlePart = normalizeFeedbackKeyPart(card.title);
  const whenPart = normalizeFeedbackKeyPart(card.when || card.dateRange || card.timeframe);
  if (titlePart || whenPart) {
    return `${titlePart}|${whenPart}`;
  }
  return `id:${normalizeFeedbackKeyPart(card.id)}`;
}

export function getWatchOutFeedbackKey(
  item: Pick<CarefulDateItem, 'id' | 'domain' | 'date' | 'note'>,
): string {
  const domainPart = normalizeFeedbackKeyPart(item.domain || 'General');
  const datePart = normalizeFeedbackKeyPart(item.date);
  const notePart = normalizeFeedbackKeyPart(item.note).slice(0, 96);
  if (domainPart || datePart || notePart) {
    return `${domainPart}|${datePart}|${notePart}`;
  }
  return `id:${normalizeFeedbackKeyPart(item.id)}`;
}

export function createEmptyReportFeedbackStore(): ReportFeedbackStore {
  return {
    events: {},
    watchOuts: {},
  };
}

export function normalizeReportFeedbackStore(raw: unknown): ReportFeedbackStore | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as {
    events?: Record<string, unknown>;
    watchOuts?: Record<string, unknown>;
  };

  const sanitizeMap = (
    input: Record<string, unknown> | undefined,
  ): Record<string, ItemOutcomeFeedback> => {
    const out: Record<string, ItemOutcomeFeedback> = {};
    if (!input || typeof input !== 'object') return out;
    for (const [key, val] of Object.entries(input)) {
      if (!key.trim() || !val || typeof val !== 'object') continue;
      const entry = val as Partial<ItemOutcomeFeedback>;
      if (
        entry.outcome !== 'yes' &&
        entry.outcome !== 'partial' &&
        entry.outcome !== 'no'
      ) {
        continue;
      }
      out[key] = {
        outcome: entry.outcome,
        note: typeof entry.note === 'string' ? entry.note.trim() : '',
        updatedAt:
          typeof entry.updatedAt === 'string' && entry.updatedAt.trim()
            ? entry.updatedAt
            : new Date().toISOString(),
      };
    }
    return out;
  };

  const events = sanitizeMap(candidate.events);
  const watchOuts = sanitizeMap(candidate.watchOuts);
  if (Object.keys(events).length === 0 && Object.keys(watchOuts).length === 0) {
    return undefined;
  }
  return { events, watchOuts };
}

export function getFeedbackOutcomeLabel(outcome: ItemFeedbackOutcome): string {
  switch (outcome) {
    case 'yes':
      return 'Yes';
    case 'partial':
      return 'Partial';
    case 'no':
      return 'No';
  }
}
