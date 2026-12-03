import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import type {
  AnyAdapterId,
  ConversationScope,
  RatedThreadRecord,
  WorkbenchSettings,
} from './src/types/workbench.ts';
import { adapterRegistry } from './server/adapters/registry.ts';
import type { AdapterRuntimeOptions, ChatHistoryItem } from './server/adapters/types.ts';
import {
  detectWindowsAccountProfile,
  formatProductionReportsDirDisplay,
  readLocalConfigFile,
  resolveProductionReportsDir,
  resolveProductionUserReportsDir,
  sanitizeConfigForClient,
  sanitizePersonFolderSegment,
  writeLocalConfigFile,
} from './server/configStore.ts';
import {
  buildPersonsApiUrl,
  buildReferenceContextUrl,
  extractPlainTextResponse,
  isSpaHtmlShellResponse,
  normalizePersonsPayload,
} from './src/utils/referenceContextFetch.ts';
import {
  deleteStoredReport,
  deleteStoredReportsBulk,
  getStoredReportById,
  listStoredReports,
  readStoredReportHtml,
  saveStoredReport,
  updateStoredReportMetadata,
  type ReportFolderLayout,
  type ReportMetadataUpdatePayload,
} from './server/reportStore.ts';
import {
  getAppleSyncCapabilities,
  syncReportToApple,
  testAppleSyncConnection,
  unsyncReportFromApple,
  type AppleSyncFallbackPayload,
} from './server/appleSync.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseCliPort(argv: string[]): number | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') {
      const next = Number(argv[i + 1]);
      if (Number.isInteger(next) && next > 0 && next <= 65535) {
        return next;
      }
    } else if (arg.startsWith('--port=')) {
      const val = Number(arg.slice('--port='.length));
      if (Number.isInteger(val) && val > 0 && val <= 65535) {
        return val;
      }
    }
  }
  return undefined;
}

async function startServer() {
  const app = express();
  const isProd = process.env.NODE_ENV === 'production';
  const cliPort = parseCliPort(process.argv.slice(2));
  const envPort = Number(process.env.PORT);
  const hasValidEnvPort = Number.isInteger(envPort) && envPort > 0 && envPort <= 65535;
  const defaultPort = isProd ? 5000 : 4000;
  const port = cliPort ?? (hasValidEnvPort ? envPort : defaultPort);

  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/config', (_req, res) => {
    try {
      const result = readLocalConfigFile();
      const defaultProdDir = resolveProductionReportsDir();
      const effectiveProdDir = resolveProductionReportsDir(result.config.prodReportsDir);
      return res.json({
        ...result,
        config: sanitizeConfigForClient(result.config),
        defaultProductionReportsDir: formatProductionReportsDirDisplay(defaultProdDir),
        productionReportsDir: formatProductionReportsDirDisplay(effectiveProdDir),
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to read workbench.config.json.',
      });
    }
  });

  app.put('/api/config', (req, res) => {
    try {
      const next = (req.body || {}) as Partial<WorkbenchSettings>;
      const result = writeLocalConfigFile(next);
      const defaultProdDir = resolveProductionReportsDir();
      const effectiveProdDir = resolveProductionReportsDir(result.config.prodReportsDir);
      return res.json({
        ...result,
        config: sanitizeConfigForClient(result.config),
        defaultProductionReportsDir: formatProductionReportsDirDisplay(defaultProdDir),
        productionReportsDir: formatProductionReportsDirDisplay(effectiveProdDir),
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to write workbench.config.json.',
      });
    }
  });

  const resolveEffectiveProdReportsDir = (explicitDir?: string, personId?: string): string => {
    const trimmed = (explicitDir || '').trim();
    const baseCustomDir = trimmed || readLocalConfigFile().config.prodReportsDir;
    return resolveProductionUserReportsDir(baseCustomDir, personId);
  };

  app.get('/api/reports', (req, res) => {
    try {
      const isProductionReq = req.query.mode === 'production';
      const layout: ReportFolderLayout = isProductionReq ? 'production' : 'dev';
      const explicitDir = typeof req.query.dir === 'string' ? req.query.dir.trim() : '';
      const personId =
        isProductionReq && typeof req.query.personId === 'string'
          ? sanitizePersonFolderSegment(req.query.personId)
          : '';
      const prodUserDir = isProductionReq
        ? resolveEffectiveProdReportsDir(explicitDir, personId)
        : '';
      const queryDir = isProductionReq
        ? prodUserDir
        : explicitDir || readLocalConfigFile().config.reportsDir;
      if (isProductionReq && personId && prodUserDir && !fs.existsSync(prodUserDir)) {
        fs.mkdirSync(prodUserDir, { recursive: true });
      }
      const result = listStoredReports(queryDir, layout);
      return res.json({
        ...result,
        personId: personId || undefined,
        defaultProductionReportsDir: formatProductionReportsDirDisplay(
          resolveProductionReportsDir(),
        ),
        displayReportsDir: isProductionReq
          ? formatProductionReportsDirDisplay(result.reportsDir)
          : result.reportsDir,
      });
    } catch (err) {
      return res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to list reports from local filesystem.',
      });
    }
  });

  app.get('/api/reports/:id/html', (req, res) => {
    try {
      const reportId = decodeURIComponent(req.params.id || '');
      const isProductionReq = req.query.mode === 'production';
      const explicitDir = typeof req.query.dir === 'string' ? req.query.dir.trim() : '';
      const personId =
        isProductionReq && typeof req.query.personId === 'string'
          ? sanitizePersonFolderSegment(req.query.personId)
          : '';
      const queryDir = isProductionReq
        ? resolveEffectiveProdReportsDir(explicitDir, personId)
        : explicitDir || readLocalConfigFile().config.reportsDir;
      const result = readStoredReportHtml(reportId, queryDir);
      if (!result) {
        return res.status(404).json({ error: 'Report HTML file not found on disk.' });
      }
      return res.json(result);
    } catch (err) {
      return res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to read report HTML from local filesystem.',
      });
    }
  });

  app.put('/api/reports/:id', (req, res) => {
    try {
      const reportId = decodeURIComponent(req.params.id || '');
      const { record, html, reportsDir, mode, personId } = req.body as {
        record?: RatedThreadRecord;
        html?: string;
        reportsDir?: string;
        mode?: string;
        personId?: string;
      };
      if (!record || !Array.isArray(record.turns)) {
        return res.status(400).json({ error: 'Valid report record is required.' });
      }
      const isProductionReq = req.query.mode === 'production' || mode === 'production';
      const layout: ReportFolderLayout = isProductionReq ? 'production' : 'dev';
      const explicitDir = typeof reportsDir === 'string' ? reportsDir.trim() : '';
      const rawPersonId =
        typeof personId === 'string'
          ? personId
          : typeof req.query.personId === 'string'
            ? req.query.personId
            : '';
      const resolvedPersonId = isProductionReq
        ? sanitizePersonFolderSegment(rawPersonId)
        : '';
      const targetDir = isProductionReq
        ? resolveEffectiveProdReportsDir(explicitDir, resolvedPersonId)
        : explicitDir || readLocalConfigFile().config.reportsDir;
      const saved = saveStoredReport(
        { ...record, id: reportId || record.id },
        targetDir,
        html,
        layout,
      );
      return res.json({
        ...saved,
        displayReportsDir: isProductionReq
          ? formatProductionReportsDirDisplay(saved.reportsDir)
          : saved.reportsDir,
      });
    } catch (err) {
      return res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to save report to local filesystem.',
      });
    }
  });

  app.delete('/api/reports/:id', (req, res) => {
    try {
      const reportId = decodeURIComponent(req.params.id || '');
      const isProductionReq = req.query.mode === 'production';
      const explicitDir = typeof req.query.dir === 'string' ? req.query.dir.trim() : '';
      const personId =
        isProductionReq && typeof req.query.personId === 'string'
          ? sanitizePersonFolderSegment(req.query.personId)
          : '';
      const queryDir = isProductionReq
        ? resolveEffectiveProdReportsDir(explicitDir, personId)
        : explicitDir || readLocalConfigFile().config.reportsDir;
      const result = deleteStoredReport(reportId, queryDir);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to delete report from local filesystem.',
      });
    }
  });

  app.post('/api/reports/bulk-delete', (req, res) => {
    try {
      const { reportIds, reportsDir, mode, personId } = req.body as {
        reportIds?: string[];
        reportsDir?: string;
        mode?: string;
        personId?: string;
      };
      if (!Array.isArray(reportIds) || reportIds.length === 0) {
        return res.status(400).json({ error: 'reportIds array is required.' });
      }
      const isProductionReq = req.query.mode === 'production' || mode === 'production';
      const explicitDir = typeof reportsDir === 'string' ? reportsDir.trim() : '';
      const rawPersonId =
        typeof personId === 'string'
          ? personId
          : typeof req.query.personId === 'string'
            ? req.query.personId
            : '';
      const resolvedPersonId = isProductionReq
        ? sanitizePersonFolderSegment(rawPersonId)
        : '';
      const targetDir = isProductionReq
        ? resolveEffectiveProdReportsDir(explicitDir, resolvedPersonId)
        : explicitDir || readLocalConfigFile().config.reportsDir;
      const result = deleteStoredReportsBulk(reportIds, targetDir);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to bulk delete reports from local filesystem.',
      });
    }
  });

  app.get('/api/apple-sync/capabilities', (_req, res) => {
    return res.json(getAppleSyncCapabilities());
  });

  app.post('/api/apple-sync/test', async (req, res) => {
    try {
      const { appleSync } = (req.body || {}) as {
        appleSync?: WorkbenchSettings['appleSync'];
      };
      const storedApple = readLocalConfigFile().config.appleSync;
      const effectiveConfig = {
        mode: appleSync?.mode ?? storedApple?.mode ?? 'auto',
        appleId: (appleSync?.appleId ?? storedApple?.appleId ?? '').trim(),
        appPassword: appleSync?.clearAppPassword
          ? ''
          : (appleSync?.appPassword?.trim() || storedApple?.appPassword || ''),
        calendarName: (appleSync?.calendarName ?? storedApple?.calendarName ?? '').trim(),
        remindersListName: (
          appleSync?.remindersListName ??
          storedApple?.remindersListName ??
          ''
        ).trim(),
      };
      const result = await testAppleSyncConnection(effectiveConfig);
      return res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      return res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Apple Calendar/Reminders connection test failed.',
      });
    }
  });

  app.post('/api/reports/:id/sync-apple', async (req, res) => {
    try {
      const reportId = decodeURIComponent(req.params.id || '');
      const {
        reportsDir,
        mode,
        personId,
        record: clientRecord,
        siblingRecords,
        fallback,
        appleSync,
      } = (req.body || {}) as {
        reportsDir?: string;
        mode?: string;
        personId?: string;
        record?: RatedThreadRecord;
        siblingRecords?: RatedThreadRecord[];
        fallback?: AppleSyncFallbackPayload;
        appleSync?: WorkbenchSettings['appleSync'];
      };
      const isProductionReq = req.query.mode === 'production' || mode === 'production';
      const layout: ReportFolderLayout = isProductionReq ? 'production' : 'dev';
      const explicitDir = typeof reportsDir === 'string' ? reportsDir.trim() : '';
      const rawPersonId =
        typeof personId === 'string'
          ? personId
          : typeof req.query.personId === 'string'
            ? req.query.personId
            : '';
      const resolvedPersonId = isProductionReq
        ? sanitizePersonFolderSegment(rawPersonId)
        : '';
      const targetDir = isProductionReq
        ? resolveEffectiveProdReportsDir(explicitDir, resolvedPersonId)
        : explicitDir || readLocalConfigFile().config.reportsDir;

      const diskRecord = getStoredReportById(reportId, targetDir, layout);
      const effectiveRecord =
        diskRecord ?? (clientRecord && Array.isArray(clientRecord.turns) ? clientRecord : null);

      const diskReports = listStoredReports(targetDir, layout).reports;
      const siblingById = new Map<string, RatedThreadRecord>();
      for (const r of diskReports) {
        if (r?.id) siblingById.set(r.id, r);
      }
      if (Array.isArray(siblingRecords)) {
        for (const r of siblingRecords) {
          if (r?.id && !siblingById.has(r.id) && Array.isArray(r.turns)) {
            siblingById.set(r.id, r);
          }
        }
      }

      const storedApple = readLocalConfigFile().config.appleSync;
      const effectiveConfig = {
        mode: appleSync?.mode ?? storedApple?.mode ?? 'auto',
        appleId: (appleSync?.appleId ?? storedApple?.appleId ?? '').trim(),
        appPassword: appleSync?.clearAppPassword
          ? ''
          : (appleSync?.appPassword?.trim() || storedApple?.appPassword || ''),
        calendarName: (appleSync?.calendarName ?? storedApple?.calendarName ?? '').trim(),
        remindersListName: (
          appleSync?.remindersListName ??
          storedApple?.remindersListName ??
          ''
        ).trim(),
      };

      const result = await syncReportToApple({
        record: effectiveRecord,
        fallback,
        siblingReports: Array.from(siblingById.values()),
        config: effectiveConfig,
      });

      return res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      return res.status(502).json({
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Unable to sync report to Apple Calendar & Reminders.',
      });
    }
  });

  app.post('/api/reports/:id/unsync-apple', async (req, res) => {
    try {
      const reportId = decodeURIComponent(req.params.id || '');
      const {
        reportsDir,
        mode,
        personId,
        record: clientRecord,
        siblingRecords,
        fallback,
        appleSync,
      } = (req.body || {}) as {
        reportsDir?: string;
        mode?: string;
        personId?: string;
        record?: RatedThreadRecord;
        siblingRecords?: RatedThreadRecord[];
        fallback?: AppleSyncFallbackPayload;
        appleSync?: WorkbenchSettings['appleSync'];
      };
      const isProductionReq = req.query.mode === 'production' || mode === 'production';
      const layout: ReportFolderLayout = isProductionReq ? 'production' : 'dev';
      const explicitDir = typeof reportsDir === 'string' ? reportsDir.trim() : '';
      const rawPersonId =
        typeof personId === 'string'
          ? personId
          : typeof req.query.personId === 'string'
            ? req.query.personId
            : '';
      const resolvedPersonId = isProductionReq
        ? sanitizePersonFolderSegment(rawPersonId)
        : '';
      const targetDir = isProductionReq
        ? resolveEffectiveProdReportsDir(explicitDir, resolvedPersonId)
        : explicitDir || readLocalConfigFile().config.reportsDir;

      const diskRecord = getStoredReportById(reportId, targetDir, layout);
      const effectiveRecord =
        diskRecord ?? (clientRecord && Array.isArray(clientRecord.turns) ? clientRecord : null);

      const diskReports = listStoredReports(targetDir, layout).reports;
      const siblingById = new Map<string, RatedThreadRecord>();
      for (const r of diskReports) {
        if (r?.id) siblingById.set(r.id, r);
      }
      if (Array.isArray(siblingRecords)) {
        for (const r of siblingRecords) {
          if (r?.id && !siblingById.has(r.id) && Array.isArray(r.turns)) {
            siblingById.set(r.id, r);
          }
        }
      }

      const storedApple = readLocalConfigFile().config.appleSync;
      const effectiveConfig = {
        mode: appleSync?.mode ?? storedApple?.mode ?? 'auto',
        appleId: (appleSync?.appleId ?? storedApple?.appleId ?? '').trim(),
        appPassword: appleSync?.clearAppPassword
          ? ''
          : (appleSync?.appPassword?.trim() || storedApple?.appPassword || ''),
        calendarName: (appleSync?.calendarName ?? storedApple?.calendarName ?? '').trim(),
        remindersListName: (
          appleSync?.remindersListName ??
          storedApple?.remindersListName ??
          ''
        ).trim(),
      };

      const result = await unsyncReportFromApple({
        record: effectiveRecord,
        fallback,
        siblingReports: Array.from(siblingById.values()),
        config: effectiveConfig,
      });

      return res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      return res.status(502).json({
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Unable to unsync report from Apple Calendar & Reminders.',
      });
    }
  });

  app.patch('/api/reports/:id', (req, res) => {
    try {
      const reportId = decodeURIComponent(req.params.id || '');
      const { name, comment, moveTarget, itemFeedback, reportsDir, mode, personId } = req.body as {
        name?: string;
        comment?: string;
        moveTarget?: ReportMetadataUpdatePayload['moveTarget'];
        itemFeedback?: ReportMetadataUpdatePayload['itemFeedback'];
        reportsDir?: string;
        mode?: string;
        personId?: string;
      };
      const hasName = typeof name === 'string' && name.trim().length > 0;
      const hasComment = typeof comment === 'string';
      const hasMove = Boolean(
        moveTarget &&
          moveTarget.threadMonth &&
          Number.isFinite(Number(moveTarget.threadYear)) &&
          moveTarget.promptDomain &&
          moveTarget.adapterId,
      );
      const hasFeedback = Boolean(itemFeedback && typeof itemFeedback === 'object');
      if (!hasName && !hasComment && !hasMove && !hasFeedback) {
        return res
          .status(400)
          .json({ error: 'Provide a report name, comment, feedback, or move target.' });
      }
      const isProductionReq = req.query.mode === 'production' || mode === 'production';
      const layout: ReportFolderLayout = isProductionReq ? 'production' : 'dev';
      const explicitDir = typeof reportsDir === 'string' ? reportsDir.trim() : '';
      const rawPersonId =
        typeof personId === 'string'
          ? personId
          : typeof req.query.personId === 'string'
            ? req.query.personId
            : '';
      const resolvedPersonId = isProductionReq
        ? sanitizePersonFolderSegment(rawPersonId)
        : '';
      const targetDir = isProductionReq
        ? resolveEffectiveProdReportsDir(explicitDir, resolvedPersonId)
        : explicitDir || readLocalConfigFile().config.reportsDir;
      const result = updateStoredReportMetadata(
        reportId,
        {
          ...(hasName ? { name } : {}),
          ...(hasComment ? { comment } : {}),
          ...(hasMove ? { moveTarget } : {}),
          ...(hasFeedback ? { itemFeedback } : {}),
        },
        targetDir,
        layout,
      );
      if (!result) {
        return res.status(404).json({ error: 'Report not found on disk.' });
      }
      return res.json(result);
    } catch (err) {
      return res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to update report on local filesystem.',
      });
    }
  });

  app.get('/api/profile/windows', (_req, res) => {
    try {
      return res.json(detectWindowsAccountProfile());
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to detect OS account profile.',
      });
    }
  });

  app.get('/api/adapters', (_req, res) => {
    res.json({
      adapters: adapterRegistry.listSummaries(),
    });
  });

  app.post('/api/adapters/health', async (req, res) => {
    try {
      const { adapterId, options, apiKey } = req.body as {
        adapterId?: AnyAdapterId;
        options?: AdapterRuntimeOptions;
        apiKey?: string;
      };
      if (!adapterId) {
        return res.status(400).json({ error: 'adapterId is required.' });
      }
      const adapter = adapterRegistry.get(adapterId);
      const requestApiKey =
        (typeof apiKey === 'string' ? apiKey.trim() : '') || req.get('x-api-key')?.trim();
      const requestOptions =
        requestApiKey && adapter.scope === 'public'
          ? { ...options, apiKey: requestApiKey }
          : options;
      const result = await adapter.healthCheck(requestOptions);
      return res.json(result);
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to inspect adapter health.',
      });
    }
  });

  app.post('/api/ollama/models', async (req, res) => {
    try {
      const { baseUrl } = req.body as { baseUrl?: string };
      const models = await adapterRegistry.ollama.listModels({ ollamaBaseUrl: baseUrl });
      return res.json({ models });
    } catch (err) {
      return res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to query Windows Ollama /api/tags endpoint.',
      });
    }
  });

  app.post('/api/ollama/unload', async (req, res) => {
    try {
      const { baseUrl, model } = req.body as { baseUrl?: string; model?: string };
      const result = await adapterRegistry.ollama.unloadModels({
        ollamaBaseUrl: baseUrl,
        model,
      });
      return res.json(result);
    } catch (err) {
      return res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to unload Ollama model memory.',
      });
    }
  });

  app.post('/api/chat', async (req, res) => {
    req.setTimeout(0);
    res.setTimeout(0);
    try {
      const { scope, adapterId, message, history, options, apiKey } = req.body as {
        scope?: ConversationScope;
        adapterId?: AnyAdapterId;
        message?: string;
        history?: ChatHistoryItem[];
        options?: AdapterRuntimeOptions;
        apiKey?: string;
      };

      if (scope !== 'private' && scope !== 'public') {
        return res.status(400).json({ error: 'scope must be "private" or "public".' });
      }

      if (!message || !message.trim()) {
        return res.status(400).json({ error: 'message cannot be empty.' });
      }

      const adapter = adapterRegistry.resolve(scope, adapterId);
      const safeHistory: ChatHistoryItem[] = Array.isArray(history)
        ? history
            .filter(
              (item) =>
                item &&
                (item.role === 'user' || item.role === 'assistant') &&
                typeof item.content === 'string' &&
                item.content.trim().length > 0,
            )
            .slice(-24)
        : [];
      const requestApiKey =
        (typeof apiKey === 'string' ? apiKey.trim() : '') || req.get('x-api-key')?.trim();
      const requestOptions =
        requestApiKey && scope === 'public'
          ? { ...options, apiKey: requestApiKey }
          : options || {};

      let clientClosed = false;
      res.on('close', () => {
        if (!res.writableEnded) {
          clientClosed = true;
        }
      });

      const reply = await adapter.sendMessage({
        message: message.trim(),
        history: safeHistory,
        options: requestOptions,
      });

      if (clientClosed || res.writableEnded || res.headersSent) {
        return;
      }
      return res.json(reply);
    } catch (err) {
      if (res.closed || res.writableEnded || res.headersSent) {
        return;
      }
      const message = err instanceof Error ? err.message : 'Adapter request failed.';
      const status =
        message.includes('not configured') || message.includes('No Private Ollama model')
          ? 400
          : 502;
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/persons/fetch', async (req, res) => {
    try {
      const { apiConfig } = (req.body || {}) as {
        apiConfig?: Partial<WorkbenchSettings['referenceContextApi']>;
      };

      const saved = readLocalConfigFile().config.referenceContextApi;
      const rawHost = (apiConfig?.hostname ?? saved.hostname ?? 'localhost').trim();
      const rawPort = Number(apiConfig?.port ?? saved.port ?? 3000);

      if (!rawHost) {
        return res.status(400).json({
          error: 'API hostname is required in Settings.',
        });
      }

      const targetUrl = buildPersonsApiUrl({
        hostname: rawHost,
        port: Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535 ? Math.round(rawPort) : 3000,
      });

      let upstream: Response;
      try {
        upstream = await fetch(targetUrl, {
          method: 'GET',
          headers: {
            Accept: 'application/json, text/plain;q=0.8, */*;q=0.5',
          },
          signal: AbortSignal.timeout(8000),
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : 'Connection failed.';
        return res.status(502).json({
          error: `Persons endpoint is not available at ${targetUrl} (${detail}). Start your API server or verify Port in Settings.`,
          url: targetUrl,
        });
      }

      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      const rawBody = await upstream.text();

      if (isSpaHtmlShellResponse(contentType, rawBody)) {
        return res.status(502).json({
          error: `Persons endpoint is not available at ${targetUrl}. The server returned the web page instead of /api/persons JSON. Start your external API or check Port in Settings.`,
          url: targetUrl,
        });
      }

      if (!upstream.ok) {
        return res.status(502).json({
          error: `Persons endpoint at ${targetUrl} returned HTTP ${upstream.status}.`,
          url: targetUrl,
        });
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        return res.status(502).json({
          error: `Persons endpoint at ${targetUrl} did not return valid JSON.`,
          url: targetUrl,
        });
      }

      const persons = normalizePersonsPayload(parsed);
      return res.json({
        persons,
        url: targetUrl,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      return res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unexpected error calling Persons API.',
      });
    }
  });

  app.post('/api/reference-context/fetch', async (req, res) => {
    try {
      const { month, year, domain, personId, apiConfig } = req.body as {
        month?: number;
        year?: number;
        domain?: string;
        personId?: string;
        apiConfig?: Partial<WorkbenchSettings['referenceContextApi']>;
      };

      const monthNum = Number(month);
      const yearNum = Number(year);
      if (!Number.isInteger(monthNum) || monthNum < 1 || monthNum > 12) {
        return res.status(400).json({ error: 'Month must be between 1 and 12.' });
      }
      if (!Number.isInteger(yearNum) || yearNum < 1990 || yearNum > 2090) {
        return res.status(400).json({ error: 'Year must be between 1990 and 2090.' });
      }

      const normalizedDomain =
        typeof domain === 'string' ? domain.trim().toLowerCase() : '';
      const normalizedPersonId =
        typeof personId === 'string' ? personId.trim() : '';

      const saved = readLocalConfigFile().config.referenceContextApi;
      const rawHost = (apiConfig?.hostname ?? saved.hostname ?? 'localhost').trim();
      const rawPort = Number(apiConfig?.port ?? saved.port ?? 3000);
      const rawPath = (apiConfig?.path ?? saved.path ?? '/api/content').trim();
      const rawQuery = (
        apiConfig?.queryTemplate ??
        saved.queryTemplate ??
        'date={month}/{year}&variant=compact'
      ).trim();
      const variant =
        apiConfig?.variant === 'baseline' ||
        (!apiConfig?.variant && saved.variant === 'baseline')
          ? 'baseline'
          : 'compact';

      if (!rawHost) {
        return res.status(400).json({
          error: 'Reference Context API hostname is required in Settings.',
        });
      }

      const targetUrl = buildReferenceContextUrl(
        {
          hostname: rawHost,
          port:
            Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535
              ? Math.round(rawPort)
              : 3000,
          path: rawPath,
          queryTemplate: rawQuery,
          variant,
        },
        monthNum,
        yearNum,
        normalizedDomain,
        normalizedPersonId,
      );

      let upstream: Response;
      try {
        upstream = await fetch(targetUrl, {
          method: 'GET',
          headers: {
            Accept: 'text/plain, application/json;q=0.8, */*;q=0.5',
          },
          signal: AbortSignal.timeout(8000),
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : 'Connection failed.';
        return res.status(502).json({
          error: `Reference Context REST endpoint is not available at ${targetUrl} (${detail}). Start your Reference Context API server or verify Hostname & Port in Settings.`,
          url: targetUrl,
        });
      }

      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      const rawBody = await upstream.text();

      if (isSpaHtmlShellResponse(contentType, rawBody)) {
        return res.status(502).json({
          error: `Reference Context REST endpoint is not available at ${targetUrl}. The server returned the workbench web page instead of /api/content plain text. Please start your external Reference Context API or update Hostname & Port in Settings.`,
          url: targetUrl,
        });
      }

      if (!upstream.ok) {
        return res.status(502).json({
          error: `Reference Context REST endpoint at ${targetUrl} returned HTTP ${upstream.status}. Please verify the endpoint is running and reachable.`,
          url: targetUrl,
        });
      }

      const plainText = extractPlainTextResponse(contentType, rawBody);

      return res.json({
        text: plainText,
        url: targetUrl,
        fetchedAt: new Date().toISOString(),
        domain: normalizedDomain || undefined,
        personId: normalizedPersonId || undefined,
      });
    } catch (err) {
      return res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unexpected error calling Reference Context API.',
      });
    }
  });

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const httpServer = app.listen(port, '0.0.0.0', () => {
    console.log(
      `Fluent Personal Assistant Workbench (${isProd ? 'production' : 'dev'}) listening on http://0.0.0.0:${port}`,
    );
  });
  httpServer.timeout = 0;
  httpServer.keepAliveTimeout = 0;
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 0;
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
