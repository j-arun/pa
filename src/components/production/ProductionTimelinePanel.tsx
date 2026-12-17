import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Check,
  ChevronRight,
  Minus,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CarefulDateItem,
  ItemFeedbackOutcome,
  ItemOutcomeFeedback,
} from '../../types/workbench';
import {
  evaluateDateWindowPassed,
  getFeedbackOutcomeLabel,
} from '../../utils/dateFeedback';
import { EventCategoryEmblem } from '../DomainEmblem';

interface ProductionTimelinePanelProps {
  carefulDates: CarefulDateItem[];
  periodLabel?: string;
  threadMonth?: string;
  threadYear?: number;
  isDarkTheme?: boolean;
  onSaveWatchOutFeedback?: (
    item: CarefulDateItem,
    feedback: ItemOutcomeFeedback,
  ) => void;
  onClose: () => void;
}

const SEVERITY_META: Record<
  NonNullable<CarefulDateItem['severity']>,
  { label: string; dotColor: string; ringBorder: string }
> = {
  high: {
    label: 'High Care',
    dotColor: '#ef4444',
    ringBorder: 'rgba(252, 165, 165, 0.72)',
  },
  caution: {
    label: 'Caution',
    dotColor: '#f59e0b',
    ringBorder: 'rgba(253, 230, 138, 0.65)',
  },
  watch: {
    label: 'Watch',
    dotColor: '#38bdf8',
    ringBorder: 'rgba(186, 230, 253, 0.68)',
  },
};

function DomainNodeGlyph({ domain }: { domain: string }) {
  const lower = domain.toLowerCase();
  if (/(career|work|business|retail|profession|job)/.test(lower)) {
    return <EventCategoryEmblem icon="briefcase" className="w-4 h-4 shrink-0" />;
  }
  if (/(finance|money|wealth|invest|budget|income)/.test(lower)) {
    return <EventCategoryEmblem icon="coins" className="w-4 h-4 shrink-0" />;
  }
  if (/(family|home|domestic|household)/.test(lower)) {
    return <EventCategoryEmblem icon="layers" className="w-4 h-4 shrink-0" />;
  }
  if (/(love|relationship|romance|marriage|partner)/.test(lower)) {
    return <EventCategoryEmblem icon="heart" className="w-4 h-4 shrink-0" />;
  }
  if (/(litigation|legal|lawsuit|court|dispute)/.test(lower)) {
    return <EventCategoryEmblem icon="scales" className="w-4 h-4 shrink-0" />;
  }
  if (/(health|wellness|medical|vitality|body)/.test(lower)) {
    return <EventCategoryEmblem icon="shield" className="w-4 h-4 shrink-0" />;
  }
  return <Calendar className="w-4 h-4 text-amber-400" />;
}

function WatchOutOutcomeBadge({
  feedback,
  isDarkTheme,
}: {
  feedback: ItemOutcomeFeedback;
  isDarkTheme: boolean;
}) {
  const label = getFeedbackOutcomeLabel(feedback.outcome);
  const styleClass =
    feedback.outcome === 'yes'
      ? isDarkTheme
        ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40'
        : 'bg-emerald-500/15 text-emerald-800 border-emerald-500/40'
      : feedback.outcome === 'partial'
        ? isDarkTheme
          ? 'bg-amber-500/20 text-amber-200 border-amber-400/40'
          : 'bg-amber-500/15 text-amber-800 border-amber-500/40'
        : isDarkTheme
          ? 'bg-rose-500/20 text-rose-200 border-rose-400/40'
          : 'bg-rose-500/15 text-rose-800 border-rose-500/40';

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold leading-none whitespace-nowrap shrink-0 ${styleClass}`}
    >
      {feedback.outcome === 'yes' ? (
        <Check className="w-2.5 h-2.5 shrink-0" strokeWidth={2.75} />
      ) : feedback.outcome === 'partial' ? (
        <Minus className="w-2.5 h-2.5 shrink-0" strokeWidth={2.75} />
      ) : (
        <X className="w-2.5 h-2.5 shrink-0" strokeWidth={2.75} />
      )}
      <span>{label}</span>
    </span>
  );
}

export function ProductionTimelinePanel({
  carefulDates,
  periodLabel,
  threadMonth,
  threadYear,
  isDarkTheme = true,
  onSaveWatchOutFeedback,
  onClose,
}: ProductionTimelinePanelProps) {
  const [selectedDomain, setSelectedDomain] = useState<string>('All');
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [draftOutcome, setDraftOutcome] = useState<ItemFeedbackOutcome | undefined>(
    undefined,
  );
  const [draftNote, setDraftNote] = useState('');
  const noteInputRef = useRef<HTMLTextAreaElement | null>(null);

  const domains = useMemo(() => {
    const unique = Array.from(
      new Set(carefulDates.map((item) => item.domain.trim() || 'General')),
    );
    return ['All', ...unique];
  }, [carefulDates]);

  const activeDomain = domains.includes(selectedDomain) ? selectedDomain : 'All';

  const visibleItems = useMemo(() => {
    if (activeDomain === 'All') return carefulDates;
    return carefulDates.filter(
      (item) => (item.domain.trim() || 'General') === activeDomain,
    );
  }, [activeDomain, carefulDates]);

  const activeItem = useMemo(
    () => carefulDates.find((item) => item.id === activeItemId) ?? null,
    [activeItemId, carefulDates],
  );

  const openFeedbackPopup = (item: CarefulDateItem) => {
    setActiveItemId(item.id);
    setDraftOutcome(item.feedback?.outcome);
    setDraftNote(item.feedback?.note ?? '');
  };

  const closeFeedbackPopup = () => {
    setActiveItemId(null);
    setDraftOutcome(undefined);
    setDraftNote('');
  };

  useEffect(() => {
    if (!activeItem) return;
    const t = window.setTimeout(() => noteInputRef.current?.focus(), 60);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeFeedbackPopup();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeItem]);

  return (
    <>
      <aside
        aria-label="Dates & Events to Watch Out"
        className="pa-glass-card fixed top-14 right-0 bottom-9 z-30 w-[480px] max-w-[96vw] flex flex-col border-l overflow-hidden select-text"
      >
        {/* Frosted Drawer Header */}
        <div
          className={`shrink-0 px-5 py-3.5 border-b flex items-center justify-between gap-3 ${
            isDarkTheme
              ? 'border-white/12 bg-white/5'
              : 'border-white/75 bg-white/55'
          }`}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ShieldAlert
                className={`w-4 h-4 shrink-0 ${
                  isDarkTheme ? 'text-amber-400' : 'text-amber-600'
                }`}
              />
              <h2
                className={`font-display text-sm font-bold tracking-wide truncate ${
                  isDarkTheme ? 'text-white' : 'text-slate-900'
                }`}
              >
                Dates &amp; Events to Watch Out
              </h2>
            </div>
            <p
              className={`text-[11px] font-medium mt-0.5 tabular-nums truncate ${
                isDarkTheme ? 'text-slate-300/80' : 'text-slate-600'
              }`}
            >
              {periodLabel ? `${periodLabel} · ` : ''}
              {carefulDates.length} item{carefulDates.length === 1 ? '' : 's'} flagged
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Watch Out Timeline"
            title="Close"
            className={`pa-glass-pill inline-flex h-8 w-8 items-center justify-center rounded-xl transition-all shrink-0 cursor-pointer ${
              isDarkTheme
                ? 'text-slate-200 hover:text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Domain Filter Strip when multiple domains present */}
        {domains.length > 2 && (
          <div
            className={`shrink-0 px-4 py-2 border-b flex items-center gap-1.5 overflow-x-auto fluent-scroll ${
              isDarkTheme
                ? 'border-white/10 bg-white/4'
                : 'border-white/65 bg-white/40'
            }`}
          >
            {domains.map((dom) => (
              <button
                key={dom}
                type="button"
                onClick={() => setSelectedDomain(dom)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeDomain === dom
                    ? isDarkTheme
                      ? 'bg-sky-500/25 text-sky-200 border border-sky-400/45'
                      : 'bg-sky-600 text-white'
                    : isDarkTheme
                      ? 'text-slate-300 hover:bg-white/10'
                      : 'text-slate-700 hover:bg-white/75'
                }`}
              >
                {dom}
              </button>
            ))}
          </div>
        )}

        {/* Scrollable Glassy Timeline */}
        <div className="relative flex-1 min-h-0 overflow-y-auto fluent-scroll px-4 sm:px-5 py-5">
          {visibleItems.length > 0 && (
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute top-5 bottom-5 left-[2.15rem] w-[2px] ${
                isDarkTheme ? 'bg-white/14' : 'bg-sky-300/60'
              }`}
            />
          )}

          {visibleItems.length === 0 ? (
            <div className="pa-glass-subwell max-w-xs mx-auto mt-10 rounded-2xl p-5 text-center space-y-2">
              <AlertTriangle
                className={`w-5 h-5 mx-auto ${
                  isDarkTheme ? 'text-amber-300' : 'text-amber-600'
                }`}
              />
              <p
                className={`text-xs font-bold tracking-wide ${
                  isDarkTheme ? 'text-white' : 'text-slate-900'
                }`}
              >
                No Watch-Out Dates Flagged
              </p>
              <p
                className={`text-[11px] leading-relaxed ${
                  isDarkTheme ? 'text-slate-300/85' : 'text-slate-600'
                }`}
              >
                Dates requiring extra care across domains appear along this timeline when present in the report.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {visibleItems.map((item) => {
                const sev = SEVERITY_META[item.severity || 'caution'];
                const dateEval = evaluateDateWindowPassed(item.date, {
                  periodLabel,
                  threadMonth,
                  threadYear,
                });
                const isInteractive = dateEval.isPassed;

                return (
                  <div key={item.id} className="relative flex items-start gap-3">
                    <div
                      className="pa-glass-pill relative z-10 shrink-0 w-9 h-9 rounded-full flex items-center justify-center mt-0.5 shadow-md"
                      style={{ borderColor: sev.ringBorder }}
                      title={`${item.domain} · ${sev.label}`}
                    >
                      <DomainNodeGlyph domain={item.domain} />
                    </div>

                    <div
                      role={isInteractive ? 'button' : undefined}
                      tabIndex={isInteractive ? 0 : undefined}
                      onClick={isInteractive ? () => openFeedbackPopup(item) : undefined}
                      onKeyDown={
                        isInteractive
                          ? (e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                openFeedbackPopup(item);
                              }
                            }
                          : undefined
                      }
                      aria-label={
                        isInteractive
                          ? `${item.domain || 'General'} watch-out for ${item.date}. Click to record feedback.`
                          : undefined
                      }
                      className={`pa-glass-subwell flex-1 rounded-2xl px-4 py-3 space-y-1.5 transition-all ${
                        isInteractive
                          ? isDarkTheme
                            ? 'cursor-pointer hover:border-sky-400/55 hover:bg-white/8'
                            : 'cursor-pointer hover:border-sky-500/55 hover:bg-white/80'
                          : ''
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="inline-block w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: sev.dotColor }}
                            aria-hidden="true"
                          />
                          <h3
                            className={`text-xs font-bold tracking-wide truncate ${
                              isDarkTheme ? 'text-white' : 'text-slate-900'
                            }`}
                          >
                            {item.domain || 'General'} · {sev.label}
                          </h3>
                          {item.feedback && (
                            <WatchOutOutcomeBadge
                              feedback={item.feedback}
                              isDarkTheme={isDarkTheme}
                            />
                          )}
                        </div>
                        <span
                          className={`text-[11px] font-mono font-semibold tabular-nums ${
                            isDarkTheme ? 'text-amber-200' : 'text-amber-700'
                          }`}
                        >
                          {item.date}
                        </span>
                      </div>

                      <p
                        className={`text-xs leading-relaxed ${
                          isDarkTheme ? 'text-slate-200/90' : 'text-slate-700'
                        }`}
                      >
                        {item.note}
                      </p>

                      {item.feedback?.note && (
                        <p
                          className={`text-[11px] leading-snug pt-1 border-t ${
                            isDarkTheme
                              ? 'border-white/10 text-sky-200/85'
                              : 'border-slate-900/10 text-sky-800'
                          }`}
                        >
                          {item.feedback.note}
                        </p>
                      )}

                      {isInteractive && (
                        <div
                          className={`flex items-center justify-end gap-1 pt-0.5 text-[10.5px] font-semibold ${
                            isDarkTheme ? 'text-sky-300/90' : 'text-sky-700'
                          }`}
                        >
                          <span>{item.feedback ? 'Update feedback' : 'Add feedback'}</span>
                          <ChevronRight className="w-3 h-3 shrink-0" />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* Watch-Out Item Feedback Popup (Only opens for passed dates) */}
      {activeItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/55 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-labelledby="watchout-feedback-title"
          onClick={closeFeedbackPopup}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="pa-glass-card relative w-full max-w-md rounded-[26px] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="pa-glass-pill shrink-0 w-9 h-9 rounded-full flex items-center justify-center">
                  <DomainNodeGlyph domain={activeItem.domain} />
                </div>
                <div className="min-w-0">
                  <h3
                    id="watchout-feedback-title"
                    className={`font-display text-sm font-bold truncate ${
                      isDarkTheme ? 'text-white' : 'text-slate-900'
                    }`}
                  >
                    {activeItem.domain || 'General'} ·{' '}
                    {SEVERITY_META[activeItem.severity || 'caution'].label}
                  </h3>
                  <p
                    className={`text-[11px] font-mono font-semibold tabular-nums ${
                      isDarkTheme ? 'text-amber-200' : 'text-amber-700'
                    }`}
                  >
                    {activeItem.date}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={closeFeedbackPopup}
                aria-label="Back to watch-out list"
                className={`pa-glass-pill inline-flex h-8 w-8 items-center justify-center rounded-xl transition-all cursor-pointer shrink-0 ${
                  isDarkTheme
                    ? 'text-slate-200 hover:text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div
              className={`pa-glass-subwell rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                isDarkTheme ? 'text-slate-200/95' : 'text-slate-700'
              }`}
            >
              {activeItem.note}
            </div>

            <div className="space-y-2.5">
              <div
                className={`text-[11px] font-bold uppercase tracking-wider ${
                  isDarkTheme ? 'text-amber-300' : 'text-amber-700'
                }`}
              >
                Did it happen?
              </div>

              <div
                role="radiogroup"
                aria-label="Did this watch-out happen?"
                className={`grid grid-cols-3 gap-1.5 p-1 rounded-xl border ${
                  isDarkTheme
                    ? 'bg-slate-950/55 border-white/14'
                    : 'bg-white/65 border-slate-300/80'
                }`}
              >
                {(['yes', 'partial', 'no'] as const).map((option) => {
                  const selected = draftOutcome === option;
                  const label = getFeedbackOutcomeLabel(option);
                  const activeClasses =
                    option === 'yes'
                      ? isDarkTheme
                        ? 'bg-emerald-500/28 text-emerald-100 border-emerald-400/60'
                        : 'bg-emerald-600 text-white border-emerald-600'
                      : option === 'partial'
                        ? isDarkTheme
                          ? 'bg-amber-500/28 text-amber-100 border-amber-400/60'
                          : 'bg-amber-500 text-white border-amber-500'
                        : isDarkTheme
                          ? 'bg-rose-500/28 text-rose-100 border-rose-400/60'
                          : 'bg-rose-600 text-white border-rose-600';
                  return (
                    <button
                      key={option}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setDraftOutcome(option)}
                      className={`px-3 py-2 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        selected
                          ? activeClasses
                          : isDarkTheme
                            ? 'border-transparent text-slate-300 hover:bg-white/10'
                            : 'border-transparent text-slate-700 hover:bg-slate-900/5'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              <div>
                <label
                  htmlFor="watchout-feedback-note"
                  className={`block text-[11px] font-semibold mb-1 ${
                    isDarkTheme ? 'text-slate-300' : 'text-slate-700'
                  }`}
                >
                  What actually happened or how did you feel?
                </label>
                <textarea
                  id="watchout-feedback-note"
                  ref={noteInputRef}
                  rows={3}
                  value={draftNote}
                  onChange={(e) => setDraftNote(e.target.value)}
                  placeholder="Add a brief note about your experience..."
                  className={`w-full resize-none rounded-2xl border px-3.5 py-2.5 text-xs leading-relaxed focus:outline-none ${
                    isDarkTheme
                      ? 'border-white/18 bg-slate-950/55 text-white placeholder:text-slate-400 focus:border-sky-400'
                      : 'border-sky-200/90 bg-white/85 text-slate-900 placeholder:text-slate-500 focus:border-sky-500 focus:bg-white'
                  }`}
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={closeFeedbackPopup}
                className="pa-glass-pill inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>

              <button
                type="button"
                disabled={!draftOutcome || !onSaveWatchOutFeedback}
                onClick={() => {
                  if (!draftOutcome || !onSaveWatchOutFeedback) return;
                  onSaveWatchOutFeedback(activeItem, {
                    outcome: draftOutcome,
                    note: draftNote.trim(),
                    updatedAt: new Date().toISOString(),
                  });
                  closeFeedbackPopup();
                }}
                className={`inline-flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                  draftOutcome && onSaveWatchOutFeedback
                    ? 'bg-sky-600 hover:bg-sky-500 text-white shadow-sm cursor-pointer'
                    : isDarkTheme
                      ? 'bg-white/10 text-slate-400 cursor-not-allowed'
                      : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                }`}
              >
                <Check className="w-3.5 h-3.5" />
                <span>Save</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

