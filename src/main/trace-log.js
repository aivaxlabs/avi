import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  createReadStream,
  createWriteStream,
  mkdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { profilePaths } from './profiles.js';

const traceDirectory = profilePaths().root;
const tracePath = join(traceDirectory, 'trace.log');
const requestLogDirectory = join(tmpdir(), '.avi', 'debug', 'request-logs');
const maxTraceSize = 64 * 1024 * 1024;
const allowedDetails = new Set([
  'abort_duration_ms',
  'attempt',
  'blocked_ms',
  'bot_id',
  'cache_ratio',
  'capture_path',
  'cached_input_tokens',
  'code',
  'compaction_ratio',
  'completion_event',
  'concurrent_runs',
  'consumed_credits',
  'cpu_percent',
  'cpu_system_ms',
  'cpu_user_ms',
  'context_limit',
  'context_tokens',
  'document_count',
  'documents_indexed',
  'documents_removed',
  'documents_skipped',
  'documents_updated',
  'duration_ms',
  'done_marker',
  'error',
  'external_mb',
  'fd_count',
  'folder_count',
  'heap_used_mb',
  'http_status',
  'input_tokens',
  'instruction_count',
  'interface',
  'io_other_bytes_per_second',
  'io_read_bytes_per_second',
  'io_read_ops',
  'io_write_bytes_per_second',
  'io_write_ops',
  'item_count',
  'lag_ms',
  'latency_ms',
  'limit_ms',
  'log_level',
  'message_count',
  'message_id',
  'major_page_faults',
  'model',
  'model_level',
  'model_role',
  'mcp_server',
  'operation',
  'output_tokens',
  'parent_thread_id',
  'phase',
  'plugin',
  'provider',
  'provider_id',
  'provider_latency_ms',
  'process_id',
  'queue_depth',
  'reasoning_tokens',
  'requested_model',
  'fallback_model',
  'retry_after_ms',
  'retry_count',
  'round',
  'rss_mb',
  'sample_interval_ms',
  'scope',
  'server_count',
  'side_chat',
  'skill_count',
  'stalls',
  'status',
  'sse_event_count',
  'stream_bytes',
  'stream_chunk_count',
  'subagent',
  'thread_id',
  'time_to_first_response_ms',
  'tokens_per_second',
  'tool',
  'tool_count',
  'tool_history_count',
  'tool_type',
  'total_tokens',
  'workflow_count',
]);
let traceLevel = 'minimal';

export async function rotateTraceLog() {
  try {
    if (statSync(tracePath).size < maxTraceSize) return;

    const timestamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
    const archiveDirectory = join(tmpdir(), '.avi', 'rotated-logs', timestamp);
    const archivePath = join(archiveDirectory, 'trace.log');
    mkdirSync(archiveDirectory, { recursive: true });
    await pipeline(
      createReadStream(tracePath),
      createGzip(),
      createWriteStream(archivePath),
    );
    rmSync(tracePath);
    appendFileSync(
      tracePath,
      `avi - [${new Date().toISOString()}] -- INFO -- trace_log_rotated: archive_path="${archivePath}" compressed=true\n`,
      'utf8',
    );
  } catch {
    // Logging must never interrupt application execution.
  }
}

export function setTraceLevel(level) {
  traceLevel = ['verbose', 'minimal', 'disabled', 'requests'].includes(level) ? level : 'minimal';
  return traceLevel;
}

export function traceFatal(event, details = {}) {
  writeTrace('FATAL', event, details);
}

export function traceError(event, details = {}) {
  if (traceLevel === 'disabled') return;
  writeTrace('ERROR', event, details);
}

export function traceInfo(event, details = {}) {
  if (traceLevel === 'disabled') return;
  writeTrace('INFO', event, details);
}

export function traceVerbose(event, details = {}) {
  if (traceLevel !== 'verbose' && traceLevel !== 'requests') return;
  writeTrace('INFO', event, details);
}

export function isRequestLoggingEnabled() {
  return traceLevel === 'requests';
}

export function logApiRequest({
  model,
  providerId,
  method,
  url,
  headers,
  body,
  response,
  error,
}) {
  if (traceLevel !== 'requests') return;
  try {
    const lines = [
      '# API request log',
      `# timestamp: ${new Date().toISOString()}`,
      `# model: ${redactSecrets(String(model ?? 'unknown')).replace(/[\r\n]/g, ' ')}`,
      `# provider: ${redactSecrets(String(providerId ?? 'unknown')).replace(/[\r\n]/g, ' ')}`,
      '',
      '## Request',
      `${method} ${redactSecrets(String(url ?? ''))} HTTP/1.1`,
      ...formatHeaderLines(headers),
      '',
      redactSecrets(String(body ?? '').slice(0, 8 * 1024 * 1024))
        + (String(body ?? '').length > 8 * 1024 * 1024 ? '\n[Request capture truncated at 8 MiB characters]' : ''),
      '',
      '## Response',
      response ? `${response.status} ${response.statusText ?? ''}`.trim() : '(no response)',
      ...(response ? formatHeaderLines(response.headers) : []),
      '',
      response ? redactSecrets(String(response.body ?? '')) : '',
      ...(error ? ['', '## Error', redactSecrets(String(error))] : []),
      '',
    ];
    mkdirSync(requestLogDirectory, { recursive: true });
    const capturePath = requestLogPath(model);
    appendFileSync(capturePath, lines.join('\n'), { encoding: 'utf8', mode: 0o600 });
    traceError('request.capture-written', {
      model,
      provider_id: providerId,
      http_status: response?.status,
      error: String(error ?? `HTTP ${response?.status ?? 'unknown'}`).split('\n')[0],
      capture_path: capturePath,
    });
    return capturePath;
  } catch (captureError) {
    traceError('request.capture-failed', { error: captureError.message });
  }
}

function requestLogPath(model) {
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const safeModel = String(model ?? 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'unknown';
  const randomId = randomUUID().replace(/-/g, '').slice(0, 8);
  return join(requestLogDirectory, `${date}-${safeModel}-${randomId}.log`);
}

function formatHeaderLines(headers) {
  return (Array.isArray(headers) ? headers : Object.entries(headers ?? {})).map(([name, value]) => (
    `${name}: ${/^(authorization|proxy-authorization|cookie|set-cookie|x-api-key)$/i.test(String(name)) ? '[REDACTED]' : redactSecrets(String(value))}`
  ));
}

function redactSecrets(text) {
  return text
    .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi, '$1 [REDACTED]')
    .replace(
      /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|client[_-]?secret|password|loginKey|id[_-]?token)["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi,
      '$1[REDACTED]',
    )
    .replace(
      /([?&](?:api[_-]?key|key|token|access[_-]?token|refresh[_-]?token|client[_-]?secret)=)[^&\s]+/gi,
      '$1[REDACTED]',
    )
    .replace(/\b(?:sk|rk|pk)-(?:proj-)?[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED]')
    .replace(/\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}\b/gi, '[REDACTED]')
    .replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED]')
    .replace(/\b[A-Za-z]:\\[^\r\n"']+/g, '[REDACTED_PATH]')
    .replace(/(?:file:\/\/\/|\/Users\/|\/home\/)[^\r\n"']+/g, '[REDACTED_PATH]');
}

const proactiveDetails = new Set(['round_id', 'eligible_count', 'selected_count', 'queued_count', 'queued', 'reason', 'stage']);

function writeTrace(level, event, details) {
  const safeDetails = {};
  for (const [key, rawValue] of Object.entries(details)) {
    if (rawValue === undefined || rawValue === null) continue;
    if (!allowedDetails.has(key) && !(event.startsWith('bots.proactive-') && proactiveDetails.has(key))) continue;
    if (!['string', 'number', 'boolean'].includes(typeof rawValue)) continue;

    if (key === 'capture_path') {
      if (typeof rawValue === 'string' && rawValue.startsWith(`${requestLogDirectory}${process.platform === 'win32' ? '\\' : '/'}`)) {
        safeDetails[key] = rawValue.replace(/[\r\n\t]/g, '');
      }
      continue;
    }
    safeDetails[key] = typeof rawValue === 'string'
      ? rawValue
          .slice(0, key === 'error' ? 4_000 : 300)
          .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi, '$1 [REDACTED]')
          .replace(
            /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|client[_-]?secret|password|loginKey|id[_-]?token)["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi,
            '$1[REDACTED]',
          )
          .replace(
            /([?&](?:api[_-]?key|key|token|access[_-]?token|refresh[_-]?token|client[_-]?secret)=)[^&\s]+/gi,
            '$1[REDACTED]',
          )
          .replace(/\b(?:sk|rk|pk)-(?:proj-)?[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED]')
          .replace(/\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}\b/gi, '[REDACTED]')
          .replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]')
          .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED]')
          .replace(/\b[A-Za-z]:\\[^\r\n"']+/g, '[REDACTED_PATH]')
          .replace(/(?:file:\/\/\/|\/Users\/|\/home\/)[^\r\n"']+/g, '[REDACTED_PATH]')
          .replace(/[\r\n\t]+/g, ' ')
      : rawValue;
  }

  try {
    mkdirSync(traceDirectory, { recursive: true });
    const message = Object.entries(safeDetails)
      .map(([key, value]) => (
        typeof value === 'string'
          ? `${key}="${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
          : `${key}=${value}`
      ))
      .join(' ');
    appendFileSync(
      tracePath,
      `avi - [${new Date().toISOString()}] -- ${level} -- ${String(event).slice(0, 120)}: ${message || '-'}\n`,
      'utf8',
    );
  } catch {
    // Logging must never interrupt application execution.
  }
}
