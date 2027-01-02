#!/usr/bin/env node
import { performance } from 'node:perf_hooks';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_TARGET = 'https://rank-room-production.up.railway.app';

const DEFAULT_PATHS = [
  { path: '/', weight: 4 },
  { path: '/style.css?v=4', weight: 2 },
  { path: '/js/core.js?v=4', weight: 2 },
  { path: '/js/auth.js?v=4', weight: 1 },
  { path: '/js/landing.js?v=4', weight: 1 },
  { path: '/favicon.svg', weight: 1 },
  { path: '/api/health', weight: 2 },
];

const PROFILES = {
  smoke: {
    concurrency: 3,
    rampSeconds: 2,
    steadySeconds: 15,
    maxRps: 12,
    timeoutMs: 15000,
  },
  baseline: {
    concurrency: 10,
    rampSeconds: 10,
    steadySeconds: 60,
    maxRps: 40,
    timeoutMs: 15000,
  },
  stress: {
    concurrency: 25,
    rampSeconds: 20,
    steadySeconds: 60,
    maxRps: 100,
    timeoutMs: 20000,
  },
};

// Guardrails for this single-machine script. For larger distributed tests,
// use k6/Artillery with a written test plan and separate load infrastructure.
const LIMITS = {
  maxConcurrency: 50,
  maxRampSeconds: 60,
  maxSteadySeconds: 180,
  maxRps: 200,
  maxTimeoutMs: 60000,
};

// Optional short-lived session token for authenticated GET probes such as
// /api/auth/me. Read from the environment so it is not saved in reports.
const SESSION_TOKEN = process.env.RANK_ROOM_SESSION_TOKEN || '';

let stopRequested = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function printHelp() {
  console.log(`Rank Room authorized read-only load test

Usage:
  node load-test.mjs --confirm-authorized [options]

Options:
  --profile smoke|baseline|stress   Load profile (default: smoke)
  --target URL                      Target origin (default: ${DEFAULT_TARGET})
  --concurrency N                   Virtual users, 1-${LIMITS.maxConcurrency}
  --ramp-seconds N                  Ramp-up period, 0-${LIMITS.maxRampSeconds}
  --steady-seconds N                Full-load period, 1-${LIMITS.maxSteadySeconds}
  --max-rps N                       Global request start cap, 1-${LIMITS.maxRps}
  --timeout-ms N                    Per-request timeout, 1000-${LIMITS.maxTimeoutMs}
  --paths /,/api/health,...         Comma-separated same-origin GET paths
  --no-cache                        Send Cache-Control: no-cache
  --help                            Show this help

Environment:
  CONFIRM_AUTHORIZED=YES            Alternative to --confirm-authorized
  RANK_ROOM_SESSION_TOKEN=...       Optional x-session-token for GET API probes

Safety:
  Only test a website you own or have explicit written permission to test.
  This script sends GET requests only. It does not log in, submit forms,
  reset passwords, or create/modify/delete application data.

Rate limits:
  /api/* (except /api/health and /api/ready) is limited per IP (default 120 req/min).
  The default path mix is static assets + /api/health, so it is safe against production.
  For authenticated API probes add paths such as /api/auth/me with RANK_ROOM_SESSION_TOKEN
  and keep --max-rps low, or run the test against a local QA server with raised limits.
  A 429 response is a valid rate-limiter outcome, not a script failure.

Examples:
  node loadtest/load-test.mjs --profile smoke --confirm-authorized
  node loadtest/load-test.mjs --profile baseline --target http://127.0.0.1:3011 --confirm-authorized
  RANK_ROOM_SESSION_TOKEN=... node loadtest/load-test.mjs --profile smoke --confirm-authorized \\
    --paths /,/api/health,/api/auth/me --max-rps 3

JSON reports are written to loadtest/reports/ (ignored by git).
`);
}

function parseArgs(argv) {
  const args = {};
  const booleanFlags = new Set(['help', 'confirm-authorized', 'no-cache']);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;

    const body = token.slice(2);
    const equalsIndex = body.indexOf('=');

    if (equalsIndex !== -1) {
      args[body.slice(0, equalsIndex)] = body.slice(equalsIndex + 1);
      continue;
    }

    if (booleanFlags.has(body)) {
      args[body] = true;
      continue;
    }

    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[body] = true;
    } else {
      args[body] = next;
      i += 1;
    }
  }

  return args;
}

function integerSetting(cliValue, envValue, fallback, name, min, max) {
  const raw = cliValue ?? envValue ?? fallback;
  const value = Number.parseInt(String(raw), 10);

  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }

  return value;
}

function normalizeTarget(rawTarget) {
  let url;
  try {
    url = new URL(rawTarget);
  } catch {
    throw new Error(`Invalid --target URL: ${rawTarget}`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Target must use http:// or https://.');
  }

  return url.origin;
}

function parsePaths(pathsValue, target) {
  let entries;

  if (pathsValue) {
    entries = String(pathsValue)
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
      .map((path) => ({ path, weight: 1 }));
  } else {
    entries = DEFAULT_PATHS.map((entry) => ({ ...entry }));
  }

  if (entries.length === 0) {
    throw new Error('At least one path is required.');
  }

  for (const entry of entries) {
    if (!entry.path.startsWith('/') || entry.path.startsWith('//')) {
      throw new Error(`Path must be a same-origin absolute path: ${entry.path}`);
    }

    const url = new URL(entry.path, target);
    if (url.origin !== target) {
      throw new Error(`Path must stay on target origin: ${entry.path}`);
    }

    entry.url = url.href;
  }

  return entries;
}

function buildConfig(args) {
  const profileName = String(args.profile || process.env.PROFILE || 'smoke').toLowerCase();
  const profile = PROFILES[profileName];

  if (!profile) {
    throw new Error(`Unknown profile "${profileName}". Use smoke, baseline, or stress.`);
  }

  const target = normalizeTarget(args.target || process.env.TARGET_URL || DEFAULT_TARGET);
  const entries = parsePaths(args.paths || process.env.PATHS, target);

  return {
    target,
    profile: profileName,
    concurrency: integerSetting(
      args.concurrency,
      process.env.CONCURRENCY,
      profile.concurrency,
      'concurrency',
      1,
      LIMITS.maxConcurrency,
    ),
    rampSeconds: integerSetting(
      args.rampSeconds ?? args['ramp-seconds'],
      process.env.RAMP_SECONDS,
      profile.rampSeconds,
      'ramp-seconds',
      0,
      LIMITS.maxRampSeconds,
    ),
    steadySeconds: integerSetting(
      args.steadySeconds ?? args['steady-seconds'],
      process.env.STEADY_SECONDS,
      profile.steadySeconds,
      'steady-seconds',
      1,
      LIMITS.maxSteadySeconds,
    ),
    maxRps: integerSetting(
      args.maxRps ?? args['max-rps'],
      process.env.MAX_RPS,
      profile.maxRps,
      'max-rps',
      1,
      LIMITS.maxRps,
    ),
    timeoutMs: integerSetting(
      args.timeoutMs ?? args['timeout-ms'],
      process.env.TIMEOUT_MS,
      profile.timeoutMs,
      'timeout-ms',
      1000,
      LIMITS.maxTimeoutMs,
    ),
    noCache: args['no-cache'] === true || process.env.NO_CACHE === 'true',
    entries,
    hasSessionToken: Boolean(SESSION_TOKEN),
  };
}

class RateLimiter {
  constructor(maxRps) {
    this.minIntervalMs = 1000 / maxRps;
    this.nextStartMs = 0;
  }

  async acquire() {
    if (!this.minIntervalMs) return;

    const now = Date.now();
    const scheduledAt = Math.max(now, this.nextStartMs);
    this.nextStartMs = scheduledAt + this.minIntervalMs;

    const waitMs = scheduledAt - now;
    if (waitMs > 0) await sleep(waitMs);
  }
}

function percentile(sortedValues, percentileValue) {
  if (sortedValues.length === 0) return 0;
  const index = Math.min(
    sortedValues.length - 1,
    Math.ceil((percentileValue / 100) * sortedValues.length) - 1,
  );
  return sortedValues[Math.max(0, index)];
}

class Stats {
  constructor(entries) {
    this.startedAt = performance.now();
    this.requests = 0;
    this.successful = 0;
    this.httpErrors = 0;
    this.networkErrors = 0;
    this.timeouts = 0;
    this.bytesReceived = 0;
    this.latencies = [];
    this.statusCounts = {};
    this.networkErrorCounts = {};
    this.pathStats = new Map(
      entries.map((entry) => [
        entry.path,
        {
          path: entry.path,
          requests: 0,
          successful: 0,
          httpErrors: 0,
          networkErrors: 0,
          timeouts: 0,
          bytes: 0,
          totalMs: 0,
          minMs: null,
          maxMs: 0,
          latencies: [],
        },
      ]),
    );
  }

  record(result) {
    this.requests += 1;
    this.latencies.push(result.ms);
    this.bytesReceived += result.bytes || 0;

    const pathStat = this.pathStats.get(result.path);
    if (pathStat) {
      pathStat.requests += 1;
      pathStat.totalMs += result.ms;
      pathStat.maxMs = Math.max(pathStat.maxMs, result.ms);
      pathStat.minMs = pathStat.minMs === null ? result.ms : Math.min(pathStat.minMs, result.ms);
      pathStat.latencies.push(result.ms);
      pathStat.bytes += result.bytes || 0;
    }

    if (result.timedOut) {
      this.timeouts += 1;
      if (pathStat) pathStat.timeouts += 1;
    }

    if (result.error) {
      this.networkErrors += 1;
      if (pathStat) pathStat.networkErrors += 1;

      const key = result.error?.name
        ? `${result.error.name}: ${result.error.message}`
        : String(result.error || 'unknown error');
      this.networkErrorCounts[key] = (this.networkErrorCounts[key] || 0) + 1;
      return;
    }

    this.statusCounts[result.status] = (this.statusCounts[result.status] || 0) + 1;

    if (result.ok) {
      this.successful += 1;
      if (pathStat) pathStat.successful += 1;
    } else {
      this.httpErrors += 1;
      if (pathStat) pathStat.httpErrors += 1;
    }
  }

  summary(endAt) {
    const durationMs = Math.max(1, endAt - this.startedAt);
    const sorted = this.latencies.slice().sort((a, b) => a - b);
    const mean = this.latencies.length
      ? this.latencies.reduce((sum, value) => sum + value, 0) / this.latencies.length
      : 0;

    const pathStats = [...this.pathStats.values()].map((pathStat) => {
      const sortedPath = pathStat.latencies.slice().sort((a, b) => a - b);
      const { latencies, ...publicStat } = pathStat;
      return {
        ...publicStat,
        avgMs: pathStat.requests ? pathStat.totalMs / pathStat.requests : 0,
        p95Ms: percentile(sortedPath, 95),
      };
    });

    return {
      durationSeconds: durationMs / 1000,
      requests: this.requests,
      successful: this.successful,
      httpErrors: this.httpErrors,
      networkErrors: this.networkErrors,
      timeouts: this.timeouts,
      failureRate: this.requests
        ? (this.httpErrors + this.networkErrors) / this.requests
        : 0,
      requestsPerSecond: this.requests / (durationMs / 1000),
      bytesReceived: this.bytesReceived,
      latencyMs: {
        min: sorted[0] || 0,
        mean,
        p50: percentile(sorted, 50),
        p90: percentile(sorted, 90),
        p95: percentile(sorted, 95),
        p99: percentile(sorted, 99),
        max: sorted[sorted.length - 1] || 0,
      },
      statusCounts: this.statusCounts,
      networkErrorCounts: this.networkErrorCounts,
      pathStats,
    };
  }
}

function chooseEntry(entries) {
  const totalWeight = entries.reduce((sum, entry) => sum + entry.weight, 0);
  let randomWeight = Math.random() * totalWeight;

  for (const entry of entries) {
    randomWeight -= entry.weight;
    if (randomWeight <= 0) return entry;
  }

  return entries[entries.length - 1];
}

async function runRequest(entry, config, stats, rateLimiter) {
  await rateLimiter.acquire();

  if (stopRequested || performance.now() >= config.deadline) {
    return;
  }

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), config.timeoutMs);
  const startedAt = performance.now();

  let status = 0;
  let bytes = 0;
  let error = null;
  let timedOut = false;

  try {
    const headers = {
      'user-agent': `RankRoom-Authorized-LoadTest/1.0 (+owner-authorized; profile=${config.profile})`,
      accept:
        'text/html,application/xhtml+xml,application/json,text/css,application/javascript,image/svg+xml,image/*;q=0.8,*/*;q=0.5',
    };

    if (config.noCache) {
      headers['cache-control'] = 'no-cache';
      headers.pragma = 'no-cache';
    }

    if (SESSION_TOKEN) {
      headers['x-session-token'] = SESSION_TOKEN;
    }

    const response = await fetch(entry.url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: controller.signal,
    });

    status = response.status;
    const body = await response.arrayBuffer();
    bytes = body.byteLength;
  } catch (caughtError) {
    error = caughtError;
    timedOut = caughtError?.name === 'AbortError';
  } finally {
    clearTimeout(timeoutHandle);
  }

  const durationMs = performance.now() - startedAt;
  const ok = !error && ((status >= 200 && status < 300) || status === 304);

  stats.record({
    path: entry.path,
    status,
    ok,
    ms: durationMs,
    bytes,
    error,
    timedOut,
  });
}

async function worker(workerId, config, stats, rateLimiter) {
  const rampDelayMs =
    config.concurrency > 1
      ? Math.round((workerId / config.concurrency) * config.rampSeconds * 1000)
      : 0;

  if (rampDelayMs > 0) {
    await sleep(rampDelayMs);
  }

  while (!stopRequested && performance.now() < config.deadline) {
    const entry = chooseEntry(config.entries);
    await runRequest(entry, config, stats, rateLimiter);
  }
}

function printConfiguration(config) {
  console.log('Rank Room authorized read-only load test');
  console.log(`Target: ${config.target}`);
  console.log(
    `Profile: ${config.profile} | VUs: ${config.concurrency} | ramp: ${config.rampSeconds}s | steady: ${config.steadySeconds}s`,
  );
  console.log(
    `Request cap: ${config.maxRps} RPS | timeout: ${config.timeoutMs}ms | no-cache: ${config.noCache} | session token: ${config.hasSessionToken ? 'provided' : 'not provided'}`,
  );
  console.log(`Paths: ${config.entries.map((entry) => entry.path).join(', ')}`);

  if (config.target.includes('.railway.app')) {
    console.log(
      'Railway note: watch service CPU/memory, restarts, logs, 429/5xx responses, real-user latency, and usage/billing.',
    );
    console.log(
      'Railway Free note: one replica only; keep production smoke runs short and low-RPS to stay inside the monthly credit.',
    );
  }

  console.log('Press Ctrl+C to stop early.\n');
}

function printProgress(stats) {
  const elapsedSeconds = Math.max(0.001, (performance.now() - stats.startedAt) / 1000);
  const rps = stats.requests / elapsedSeconds;

  console.log(
    `[${elapsedSeconds.toFixed(0).padStart(3)}s] requests=${String(stats.requests).padStart(5)} ` +
      `success=${String(stats.successful).padStart(5)} httpErrors=${String(stats.httpErrors).padStart(3)} ` +
      `networkErrors=${String(stats.networkErrors).padStart(3)} timeouts=${String(stats.timeouts).padStart(3)} ` +
      `approxRps=${rps.toFixed(1)}`,
  );
}

function formatSummary(config, summary) {
  const lines = [];
  lines.push('\n=== Load test summary ===');
  lines.push(`Target: ${config.target}`);
  lines.push(
    `Profile: ${config.profile} | VUs: ${config.concurrency} | ramp: ${config.rampSeconds}s | steady: ${config.steadySeconds}s | cap: ${config.maxRps} RPS`,
  );
  lines.push(
    `Duration: ${summary.durationSeconds.toFixed(1)}s | Requests: ${summary.requests} | Throughput: ${summary.requestsPerSecond.toFixed(2)} RPS`,
  );
  lines.push(
    `Success: ${summary.successful} | HTTP errors: ${summary.httpErrors} | Network errors: ${summary.networkErrors} | Timeouts: ${summary.timeouts} | Failure rate: ${(summary.failureRate * 100).toFixed(2)}%`,
  );
  lines.push(
    `Latency ms: min=${summary.latencyMs.min.toFixed(1)} mean=${summary.latencyMs.mean.toFixed(1)} p50=${summary.latencyMs.p50.toFixed(1)} p90=${summary.latencyMs.p90.toFixed(1)} p95=${summary.latencyMs.p95.toFixed(1)} p99=${summary.latencyMs.p99.toFixed(1)} max=${summary.latencyMs.max.toFixed(1)}`,
  );
  lines.push(`Bytes received: ${(summary.bytesReceived / 1024 / 1024).toFixed(2)} MiB`);

  const statusText =
    Object.entries(summary.statusCounts)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([status, count]) => `${status}:${count}`)
      .join(' ') || 'none';
  lines.push(`Status counts: ${statusText}`);

  const errorText =
    Object.entries(summary.networkErrorCounts)
      .map(([error, count]) => `${error} x${count}`)
      .join(' | ') || 'none';
  lines.push(`Network errors: ${errorText}`);

  lines.push('\nBy path:');
  for (const pathStat of summary.pathStats) {
    const totalErrors = pathStat.httpErrors + pathStat.networkErrors;
    lines.push(
      `  ${pathStat.path.padEnd(24)} req=${String(pathStat.requests).padStart(5)} ` +
        `ok=${String(pathStat.successful).padStart(5)} err=${String(totalErrors).padStart(3)} ` +
        `avg=${pathStat.avgMs.toFixed(0).padStart(5)}ms p95=${pathStat.p95Ms.toFixed(0).padStart(5)}ms ` +
        `min=${pathStat.minMs === null ? '-' : pathStat.minMs.toFixed(0)}ms max=${pathStat.maxMs.toFixed(0)}ms`,
    );
  }

  return lines.join('\n');
}

async function writeReport(config, summary) {
  const scriptDirectory = dirname(fileURLToPath(import.meta.url));
  const reportsDirectory = join(scriptDirectory, 'reports');
  await mkdir(reportsDirectory, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = join(reportsDirectory, `load-test-${timestamp}.json`);

  await writeFile(
    reportPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        config: {
          target: config.target,
          profile: config.profile,
          concurrency: config.concurrency,
          rampSeconds: config.rampSeconds,
          steadySeconds: config.steadySeconds,
          maxRps: config.maxRps,
          timeoutMs: config.timeoutMs,
          noCache: config.noCache,
          hasSessionToken: config.hasSessionToken,
          entries: config.entries.map((entry) => ({
            path: entry.path,
            weight: entry.weight,
            url: entry.url,
          })),
        },
        summary,
      },
      null,
      2,
    ),
    'utf8',
  );

  return reportPath;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    printHelp();
    return;
  }

  const authorized =
    args['confirm-authorized'] === true || process.env.CONFIRM_AUTHORIZED === 'YES';

  if (!authorized) {
    console.error('Refusing to start: authorization confirmation is required.');
    console.error(
      'If you own this site or have explicit permission, rerun with --confirm-authorized.',
    );
    console.error('Use --help for options and safety limits.');
    process.exitCode = 2;
    return;
  }

  const config = buildConfig(args);
  printConfiguration(config);

  const stats = new Stats(config.entries);
  const rateLimiter = new RateLimiter(config.maxRps);
  const startedAt = performance.now();
  config.deadline = startedAt + (config.rampSeconds + config.steadySeconds) * 1000;

  const handleSignal = () => {
    stopRequested = true;
    console.log('\nStop requested; finishing in-flight requests...');
  };

  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  const progressTimer = setInterval(() => printProgress(stats), 5000);
  const workers = Array.from({ length: config.concurrency }, (_, index) =>
    worker(index, config, stats, rateLimiter),
  );

  await Promise.all(workers);
  clearInterval(progressTimer);

  const summary = stats.summary(performance.now());
  console.log(formatSummary(config, summary));

  const reportPath = await writeReport(config, summary);
  console.log(`\nJSON report saved to: ${reportPath}`);
}

main().catch((error) => {
  console.error('\nLoad test failed:', error);
  process.exitCode = 1;
});
