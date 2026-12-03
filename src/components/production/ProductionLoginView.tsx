import { ArrowRight, Loader2, RefreshCw, Settings, UserRound } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import type { PersonProfile, ReferenceContextApiConfig } from '../../types/workbench';
import { buildPersonsApiUrl, fetchPersonsFromApi } from '../../utils/referenceContextFetch';
import { PROD_LAST_PERSON_ID_KEY } from '../../utils/storage';
import { WhatsAppSymbol } from '../WhatsAppSymbol';

interface ProductionLoginViewProps {
  apiConfig: ReferenceContextApiConfig;
  isDarkTheme: boolean;
  onLogin: (person: PersonProfile) => void;
  onOpenSettings: () => void;
}

export function ProductionLoginView({
  apiConfig,
  isDarkTheme,
  onLogin,
  onOpenSettings,
}: ProductionLoginViewProps) {
  const [persons, setPersons] = useState<PersonProfile[]>([]);
  const [selectedId, setSelectedId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(PROD_LAST_PERSON_ID_KEY) || '';
    } catch {
      return '';
    }
  });
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const personsEndpointUrl = useMemo(
    () => buildPersonsApiUrl(apiConfig),
    [apiConfig],
  );

  const loadPersons = useCallback(
    async (signal?: AbortSignal) => {
      setIsLoading(true);
      setErrorMessage(null);
      try {
        const result = await fetchPersonsFromApi({ apiConfig, signal });
        if (signal?.aborted) return;
        setPersons(result.persons);
        setSelectedId((prev) => {
          if (prev && result.persons.some((p) => p.id === prev)) {
            return prev;
          }
          try {
            const remembered = window.localStorage.getItem(PROD_LAST_PERSON_ID_KEY) || '';
            if (remembered && result.persons.some((p) => p.id === remembered)) {
              return remembered;
            }
          } catch {
            // Ignore storage errors
          }
          return result.persons[0]?.id || '';
        });
      } catch (err) {
        if (
          signal?.aborted ||
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err instanceof Error && err.name === 'AbortError')
        ) {
          return;
        }
        setPersons([]);
        setErrorMessage(
          err instanceof Error
            ? err.message
            : `Unable to load profiles from ${personsEndpointUrl}.`,
        );
      } finally {
        if (!signal?.aborted) {
          setIsLoading(false);
        }
      }
    },
    [apiConfig, personsEndpointUrl],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadPersons(controller.signal);
    return () => controller.abort();
  }, [loadPersons]);

  const selectedPerson = useMemo(
    () => persons.find((p) => p.id === selectedId) ?? null,
    [persons, selectedId],
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!selectedPerson) return;
    try {
      window.localStorage.setItem(PROD_LAST_PERSON_ID_KEY, selectedPerson.id);
    } catch {
      // Ignore storage errors
    }
    onLogin(selectedPerson);
  };

  return (
    <div className="flex-1 min-h-0 flex items-center justify-center p-4 sm:p-8 overflow-y-auto">
      <div className="w-full max-w-md space-y-4">
        <form
          onSubmit={handleSubmit}
          className="pa-glass-card rounded-[28px] p-6 sm:p-8 space-y-6"
        >
          {/* Brand Header */}
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              <div
                className={`pa-glass-pill w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${
                  isDarkTheme ? 'text-sky-300' : 'text-sky-600'
                }`}
              >
                <WhatsAppSymbol className="w-8 h-8" />
              </div>
              <div className="min-w-0">
                <h1
                  className={`font-display text-2xl font-bold tracking-tight ${
                    isDarkTheme ? 'text-white' : 'text-slate-900'
                  }`}
                >
                  What&apos;s up
                </h1>
                <p
                  className={`text-xs mt-0.5 ${
                    isDarkTheme ? 'text-slate-300/85' : 'text-slate-600'
                  }`}
                >
                  Choose your profile to open reports and timelines
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="Settings"
              title="Settings (API Port, Reports Folder & Theme)"
              className={`pa-glass-pill inline-flex h-9 w-9 items-center justify-center rounded-xl transition-all shrink-0 cursor-pointer ${
                isDarkTheme
                  ? 'text-slate-200 hover:text-sky-300 hover:brightness-115'
                  : 'text-slate-700 hover:text-sky-600 hover:brightness-105'
              }`}
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>

          {/* Profile Picker Row: User Icon + ID (Alias) Dropdown + Go Button */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="prod-login-person-select"
                className={`text-[11px] font-bold uppercase tracking-wider ${
                  isDarkTheme ? 'text-sky-300' : 'text-sky-800'
                }`}
              >
                Profile
              </label>
              <button
                type="button"
                onClick={() => void loadPersons()}
                disabled={isLoading}
                aria-label="Refresh profiles"
                title={`Reload profiles from ${personsEndpointUrl}`}
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                  isDarkTheme
                    ? 'text-slate-300 hover:text-white hover:bg-white/10'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-900/5'
                }`}
              >
                <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            <div className="flex items-center gap-2.5">
              <div
                aria-hidden="true"
                className={`pa-glass-pill w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                  isDarkTheme ? 'text-sky-300' : 'text-sky-600'
                }`}
              >
                {isLoading ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <UserRound className="w-5 h-5" />
                )}
              </div>

              <select
                id="prod-login-person-select"
                aria-label="Select profile"
                disabled={isLoading || persons.length === 0}
                value={selectedId}
                onChange={(e) => setSelectedId(e.target.value)}
                className={`flex-1 min-w-0 h-11 rounded-xl border px-3 text-sm font-medium focus:outline-none transition-colors ${
                  isDarkTheme
                    ? 'border-white/15 bg-slate-950/70 text-slate-100 focus:border-sky-400 disabled:opacity-60'
                    : 'border-sky-200/90 bg-white/90 text-slate-900 focus:border-sky-500 focus:bg-white disabled:opacity-60'
                }`}
              >
                {isLoading ? (
                  <option value="">Loading profiles...</option>
                ) : persons.length === 0 ? (
                  <option value="">No profiles available</option>
                ) : (
                  persons.map((person) => {
                    const displayLabel = (person.label || person.alias || '').trim();
                    return (
                      <option key={person.id} value={person.id}>
                        {displayLabel && displayLabel !== person.id
                          ? `${person.id} (${displayLabel})`
                          : person.id}
                      </option>
                    );
                  })
                )}
              </select>

              <button
                type="submit"
                disabled={isLoading || !selectedPerson}
                className="h-11 px-4 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-45 disabled:hover:bg-sky-600 text-white font-semibold text-sm inline-flex items-center gap-1.5 shadow-sm transition-colors shrink-0 cursor-pointer disabled:cursor-not-allowed"
              >
                <span>Go</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            {selectedPerson && (
              <p
                className={`text-[11px] font-mono truncate ${
                  isDarkTheme ? 'text-slate-300/80' : 'text-slate-600'
                }`}
              >
                personId={selectedPerson.id} · folder /{selectedPerson.id}
              </p>
            )}
          </div>

          {errorMessage && (
            <div
              role="alert"
              className={`rounded-2xl border px-3.5 py-3 text-xs space-y-1.5 ${
                isDarkTheme
                  ? 'border-rose-400/35 bg-rose-950/40 text-rose-200'
                  : 'border-rose-300 bg-rose-50/90 text-rose-800'
              }`}
            >
              <p className="font-semibold">Unable to load profiles</p>
              <p className="leading-relaxed break-words opacity-90">{errorMessage}</p>
            </div>
          )}

          {!isLoading && !errorMessage && persons.length === 0 && (
            <div
              className={`rounded-2xl border px-3.5 py-3 text-xs ${
                isDarkTheme
                  ? 'border-amber-400/30 bg-amber-950/30 text-amber-200'
                  : 'border-amber-300 bg-amber-50/90 text-amber-800'
              }`}
            >
              No users returned from <span className="font-mono">{personsEndpointUrl}</span>.
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
