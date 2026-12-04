import crypto from 'node:crypto';

export const ALLOWED_RECOVERY_ACTIONS = ['RESTART_CONTAINER', 'VERIFY_HEALTH'];

export function getSettings(overrides = {}) {
  return {
    appName: process.env.APP_NAME || 'AutoHealCloud',
    monitoringApiToken:
      overrides.monitoringApiToken !== undefined
        ? String(overrides.monitoringApiToken).trim()
        : (process.env.MONITORING_API_TOKEN || '').trim(),
    rateLimitPerMinute: Number(
      overrides.rateLimitPerMinute ?? process.env.MONITORING_RATE_LIMIT_PER_MINUTE ?? 120
    ),
    corsOrigins: (process.env.CORS_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    cpuWarning: Number(process.env.MONITORING_CPU_WARNING_PERCENT || 70),
    cpuCritical: Number(process.env.MONITORING_CPU_CRITICAL_PERCENT || 90),
    memWarning: Number(process.env.MONITORING_MEMORY_WARNING_PERCENT || 75),
    memCritical: Number(process.env.MONITORING_MEMORY_CRITICAL_PERCENT || 90),
    maxRecordsPerDeployment: Number(process.env.MONITORING_MAX_RECORDS_PER_DEPLOYMENT || 500),
    defaultEnabled: process.env.SELF_HEALING_DEFAULT_ENABLED !== 'false',
    defaultAutoRecovery: process.env.SELF_HEALING_DEFAULT_AUTO_RECOVERY !== 'false',
    defaultMaxRetries: Number(process.env.SELF_HEALING_DEFAULT_MAX_RETRIES || 3),
    defaultCooldownSeconds: Number(process.env.SELF_HEALING_DEFAULT_COOLDOWN_SECONDS || 60),
    defaultVerificationTimeoutSeconds: Number(
      process.env.SELF_HEALING_DEFAULT_VERIFICATION_TIMEOUT_SECONDS || 15
    ),
    deployPortMin: Number(process.env.DEPLOY_PORT_MIN || 18000),
    deployPortMax: Number(process.env.DEPLOY_PORT_MAX || 18999),
    aiAutofixModel: (process.env.AI_AUTOFIX_MODEL || 'gemini-4-hydrogen').trim(),
    geminiApiKey:
      overrides.geminiApiKey !== undefined
        ? String(overrides.geminiApiKey).trim()
        : (process.env.GEMINI_API_KEY || '').trim(),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GITHUB_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i;

export function nowIso() {
  return new Date().toISOString();
}

export function makeUuid() {
  return crypto.randomUUID();
}

export function makeSha256(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex');
}

export function validateUuid(raw, label = 'id') {
  if (!raw || !UUID_RE.test(String(raw).trim())) {
    const err = new Error(`Invalid ${label} format.`);
    err.status = 400;
    throw err;
  }
  return String(raw).trim().toLowerCase();
}

export function parseGithubUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 512) {
    const err = new Error('Repository URL must be between 1 and 512 characters.');
    err.status = 400;
    throw err;
  }
  const match = trimmed.match(GITHUB_URL_RE);
  if (!match) {
    const err = new Error('Only public https://github.com/<owner>/<repo> URLs are permitted.');
    err.status = 400;
    throw err;
  }
  const owner = match[1];
  const name = match[2];
  if (owner.includes('..') || name.includes('..')) {
    const err = new Error('Invalid repository path segments.');
    err.status = 400;
    throw err;
  }
  return {
    owner,
    name,
    canonicalUrl: `https://github.com/${owner}/${name}`,
  };
}

export function validateBranchName(branch) {
  if (branch === null || branch === undefined) return null;
  const cleaned = String(branch).trim();
  if (!cleaned) return null;
  if (cleaned.length > 255 || /[\s~^:?*[\]\\]/.test(cleaned) || cleaned.startsWith('-')) {
    const err = new Error('Invalid Git branch name.');
    err.status = 400;
    throw err;
  }
  return cleaned;
}

export function timingSafeTokenEqual(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided), 'utf8');
  const b = Buffer.from(String(expected), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export class SlidingWindowRateLimiter {
  constructor() {
    this.buckets = new Map();
  }

  check(key, limitPerMinute) {
    const now = Date.now();
    const cutoff = now - 60_000;
    const arr = (this.buckets.get(key) || []).filter((t) => t > cutoff);
    if (arr.length >= limitPerMinute) {
      const err = new Error('Monitoring rate limit exceeded. Try again shortly.');
      err.status = 429;
      throw err;
    }
    arr.push(now);
    this.buckets.set(key, arr);
  }

  reset() {
    this.buckets.clear();
  }
}

const ALLOWED_REPAIR_FILES = new Set([
  'Dockerfile',
  'package.json',
  'requirements.txt',
  'pyproject.toml',
  '.dockerignore',
  'index.js',
  'server.js',
  'app.py',
]);

export function validateRelativeRepairPath(rawPath) {
  const cleaned = String(rawPath || '').trim().replace(/\\/g, '/');
  if (
    !cleaned ||
    cleaned.startsWith('/') ||
    cleaned.includes('..') ||
    cleaned.includes('\0') ||
    cleaned.startsWith('.git')
  ) {
    const err = new Error(`Unsafe repair target path rejected: '${rawPath}'.`);
    err.status = 400;
    throw err;
  }
  if (!ALLOWED_REPAIR_FILES.has(cleaned)) {
    const err = new Error(
      `Repair target '${cleaned}' is outside the allowlisted build/configuration files.`
    );
    err.status = 400;
    throw err;
  }
  return cleaned;
}
