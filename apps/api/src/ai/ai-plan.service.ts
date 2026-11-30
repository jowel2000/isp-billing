import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { UiElementRequest, UiValueRequest } from '@isp/adapter-triangle';
import type { AuthUser } from '../auth/types/auth-user';
import { decryptString, encryptString } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  LlmClient,
  LlmRequestError,
  type LlmCheckResult,
  type LlmCredentials,
  type LlmProvider,
  type LlmStatus,
} from './llm-client';

export type AiPlan = 'playwright' | 'llm';

export interface AiStatus {
  plan: AiPlan;
  hasKey: boolean;
  provider: LlmProvider;
  baseUrl: string;
  model: string;
  /** OpenCode Go session; not a secret. Ignored by OpenAI-compatible providers. */
  session: string;
  /** Masked key preview only; the full secret is never returned by the API. */
  apiKeyPreview: string | null;
  lastStatus: LlmStatus;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface FailoverInfo {
  jobId: string;
  step: string;
  error: string;
}

const SETTING_PLAN = 'ai_plan_mode';
const SETTING_KEY = 'llm_api_key_enc';
const SETTING_PROVIDER = 'llm_provider';
const SETTING_BASE_URL = 'llm_base_url';
const SETTING_MODEL = 'llm_model';
const SETTING_SESSION = 'llm_opencode_session';
const SETTING_STATUS = 'llm_last_status';
const SETTING_CHECKED_AT = 'llm_last_checked_at';
const SETTING_ERROR = 'llm_last_error';

const ALL_KEYS = [
  SETTING_PLAN,
  SETTING_KEY,
  SETTING_PROVIDER,
  SETTING_BASE_URL,
  SETTING_MODEL,
  SETTING_SESSION,
  SETTING_STATUS,
  SETTING_CHECKED_AT,
  SETTING_ERROR,
];

const PROVIDER_DEFAULTS: Record<
  LlmProvider,
  { baseUrl: string; model: string }
> = {
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  'opencode-go': {
    baseUrl: 'https://opencode.ai/inference/go',
    model: 'deepseek-v4.1-flash',
  },
  opencode: {
    baseUrl: 'https://opencode.ai/inference',
    model: 'deepseek-v4.1-flash',
  },
};

const DEFAULT_OPENCODE_SESSION = 'ses_isp_recharge';
const VALIDATION_TTL_MS = 10 * 60 * 1000;

const VALID_STATUSES: LlmStatus[] = [
  'ok',
  'missing',
  'invalid_key',
  'no_credit',
  'rate_limited',
  'unknown',
];

function normalizeProvider(value?: string | null): LlmProvider {
  const raw = (value ?? '').trim().toLowerCase();
  if (raw === 'opencode-go' || raw === 'opencode' || raw === 'openai') return raw;
  return 'openai';
}

function inferProvider(baseUrl?: string | null): LlmProvider {
  const lower = (baseUrl ?? '').toLowerCase();
  if (lower.includes('opencode.ai/inference/go')) return 'opencode-go';
  if (lower.includes('opencode.ai/inference')) return 'opencode';
  return 'openai';
}

function defaultFor(provider: LlmProvider) {
  return PROVIDER_DEFAULTS[provider];
}

function normalizeBaseUrl(raw: string | null | undefined, provider: LlmProvider): string {
  const value = (raw?.trim() || defaultFor(provider).baseUrl).replace(/\/+$/, '');

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestException('Invalid AI base URL');
  }

  if (url.protocol !== 'https:') {
    throw new BadRequestException('AI base URL must use https://');
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const blocked =
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);

  if (blocked) {
    throw new BadRequestException('AI base URL must be a public https endpoint');
  }

  return value;
}

/**
 * Single source of truth for the AI plan (Playwright vs LLM) and the LLM key.
 *
 * Safety:
 *  - One enum setting makes both plans ON at the same time impossible.
 *  - Every worker re-reads the plan immediately before acting.
 *  - The API key is encrypted with AES-256-GCM and never returned/logged.
 *  - Key/credit validation is cached for 10 minutes to avoid provider spam.
 */
@Injectable()
export class AiPlanService {
  private readonly logger = new Logger('AiPlan');

  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmClient,
  ) {}

  async getPlan(tenantId: string): Promise<AiPlan> {
    const row = await this.prisma.setting.findUnique({
      where: { tenantId_key: { tenantId, key: SETTING_PLAN } },
    });
    return row?.value === 'llm' ? 'llm' : 'playwright';
  }

  async getStatus(tenantId: string): Promise<AiStatus> {
    const map = await this.readSettings(tenantId);
    const encrypted = map.get(SETTING_KEY);
    const hasKey = Boolean(encrypted);
    let apiKeyPreview: string | null = null;
    if (encrypted) {
      try {
        const key = decryptString(encrypted);
        apiKeyPreview = key.length <= 4 ? '••••' : `••••••••${key.slice(-4)}`;
      } catch {
        apiKeyPreview = '•••• (unreadable)';
      }
    }

    const rawStatus = map.get(SETTING_STATUS);
    const lastStatus: LlmStatus = VALID_STATUSES.includes(rawStatus as LlmStatus)
      ? (rawStatus as LlmStatus)
      : hasKey
        ? 'unknown'
        : 'missing';

    const rawBaseUrl = map.get(SETTING_BASE_URL);
    const provider = map.get(SETTING_PROVIDER)
      ? normalizeProvider(map.get(SETTING_PROVIDER))
      : inferProvider(rawBaseUrl);
    const defaults = defaultFor(provider);

    return {
      plan: map.get(SETTING_PLAN) === 'llm' ? 'llm' : 'playwright',
      hasKey,
      provider,
      baseUrl: rawBaseUrl || defaults.baseUrl,
      model: map.get(SETTING_MODEL) || defaults.model,
      session: map.get(SETTING_SESSION) || DEFAULT_OPENCODE_SESSION,
      apiKeyPreview,
      lastStatus,
      lastCheckedAt: map.get(SETTING_CHECKED_AT) ?? null,
      lastError: map.get(SETTING_ERROR) ?? null,
    };
  }

  async setPlan(actor: AuthUser, plan: AiPlan) {
    if (plan !== 'playwright' && plan !== 'llm') {
      throw new BadRequestException('plan must be "playwright" or "llm"');
    }

    const previous = await this.getPlan(actor.tenantId);

    if (previous !== plan) {
      await this.prisma.$transaction([
        this.prisma.setting.upsert({
          where: { tenantId_key: { tenantId: actor.tenantId, key: SETTING_PLAN } },
          update: { value: plan },
          create: { tenantId: actor.tenantId, key: SETTING_PLAN, value: plan },
        }),
        this.prisma.auditLog.create({
          data: {
            tenantId: actor.tenantId,
            actorId: actor.id,
            action: 'ai.plan.switch',
            entityType: 'ai',
            entityId: SETTING_PLAN,
            before: JSON.stringify({ plan: previous }),
            after: JSON.stringify({ plan }),
          },
        }),
      ]);
      this.logger.log(`AI plan ${previous} -> ${plan} by ${actor.name}`);
    }

    const check = plan === 'llm' ? await this.validateKey(actor.tenantId, true) : null;
    return {
      plan,
      previous,
      check,
      status: await this.getStatus(actor.tenantId),
    };
  }

  /**
   * Auto-failover: the UI changed while Plan A was running.
   * Flips the persisted plan exactly once, audits the reason, validates the
   * key and reports whether LLM may continue the current job.
   */
  async failoverToLlm(tenantId: string, info: FailoverInfo) {
    const previous = await this.getPlan(tenantId);

    if (previous !== 'llm') {
      await this.prisma.$transaction([
        this.prisma.setting.upsert({
          where: { tenantId_key: { tenantId, key: SETTING_PLAN } },
          update: { value: 'llm' },
          create: { tenantId, key: SETTING_PLAN, value: 'llm' },
        }),
        this.prisma.auditLog.create({
          data: {
            tenantId,
            actorId: null,
            action: 'ai.plan.failover',
            entityType: 'ai',
            entityId: SETTING_PLAN,
            before: JSON.stringify({ plan: previous }),
            after: JSON.stringify({
              plan: 'llm',
              jobId: info.jobId,
              step: info.step,
              error: info.error.slice(0, 300),
            }),
          },
        }),
      ]);
      this.logger.warn(
        `AI plan auto-failover ${previous} -> llm (job ${info.jobId}, step ${info.step})`,
      );
    }

    const check = await this.validateKey(tenantId, previous !== 'llm');
    return {
      plan: 'llm' as const,
      previous,
      status: check.status,
      httpStatus: check.httpStatus,
      message: check.message,
    };
  }

  async saveKey(
    actor: AuthUser,
    dto: {
      apiKey: string;
      provider?: string | null;
      baseUrl?: string | null;
      model?: string | null;
      session?: string | null;
    },
  ) {
    const apiKey = dto.apiKey.trim();
    if (!apiKey) throw new BadRequestException('API key is required');
    if (apiKey.length < 8 || apiKey.length > 500) {
      throw new BadRequestException('API key length looks invalid');
    }

    // Backward compatibility: if an old client sends only baseUrl, infer the
    // provider from the endpoint instead of silently using the wrong path.
    const provider = dto.provider
      ? normalizeProvider(dto.provider)
      : inferProvider(dto.baseUrl);
    const defaults = defaultFor(provider);
    const baseUrl = normalizeBaseUrl(dto.baseUrl, provider);
    const model = (dto.model?.trim() || defaults.model).slice(0, 120);
    const session = (dto.session?.trim() || DEFAULT_OPENCODE_SESSION).slice(0, 120);
    const encrypted = encryptString(apiKey);

    const writes = [
      [SETTING_KEY, encrypted],
      [SETTING_PROVIDER, provider],
      [SETTING_BASE_URL, baseUrl],
      [SETTING_MODEL, model],
      [SETTING_SESSION, session],
      [SETTING_STATUS, 'unknown'],
      [SETTING_CHECKED_AT, new Date().toISOString()],
      [SETTING_ERROR, ''],
    ] as const;

    await this.prisma.$transaction([
      ...writes.map(([key, value]) =>
        this.prisma.setting.upsert({
          where: { tenantId_key: { tenantId: actor.tenantId, key } },
          update: { value },
          create: { tenantId: actor.tenantId, key, value },
        }),
      ),
      this.prisma.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          actorId: actor.id,
          action: 'ai.llm_key.update',
          entityType: 'ai',
          entityId: SETTING_KEY,
          before: null,
          after: JSON.stringify({
            provider,
            baseUrl,
            model,
            session,
            hasKey: true,
          }),
        },
      }),
    ]);

    const check = await this.validateKey(actor.tenantId, true);
    return { check, status: await this.getStatus(actor.tenantId) };
  }

  async removeKey(actor: AuthUser) {
    await this.prisma.$transaction([
      this.prisma.setting.deleteMany({
        where: { tenantId: actor.tenantId, key: SETTING_KEY },
      }),
      this.prisma.setting.upsert({
        where: { tenantId_key: { tenantId: actor.tenantId, key: SETTING_STATUS } },
        update: { value: 'missing' },
        create: { tenantId: actor.tenantId, key: SETTING_STATUS, value: 'missing' },
      }),
      this.prisma.setting.upsert({
        where: { tenantId_key: { tenantId: actor.tenantId, key: SETTING_CHECKED_AT } },
        update: { value: new Date().toISOString() },
        create: {
          tenantId: actor.tenantId,
          key: SETTING_CHECKED_AT,
          value: new Date().toISOString(),
        },
      }),
      this.prisma.setting.upsert({
        where: { tenantId_key: { tenantId: actor.tenantId, key: SETTING_ERROR } },
        update: { value: '' },
        create: { tenantId: actor.tenantId, key: SETTING_ERROR, value: '' },
      }),
      this.prisma.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          actorId: actor.id,
          action: 'ai.llm_key.remove',
          entityType: 'ai',
          entityId: SETTING_KEY,
          after: JSON.stringify({ hasKey: false }),
        },
      }),
    ]);

    return this.getStatus(actor.tenantId);
  }

  async validateKey(tenantId: string, force = false): Promise<LlmCheckResult> {
    const map = await this.readSettings(tenantId);
    const encrypted = map.get(SETTING_KEY);

    if (!encrypted) {
      await this.writeStatus(tenantId, 'missing', null, 'No API key configured');
      return { status: 'missing', httpStatus: null, message: 'No API key configured' };
    }

    const previousStatus = map.get(SETTING_STATUS) as LlmStatus | undefined;
    const checkedAt = map.get(SETTING_CHECKED_AT);

    if (!force && checkedAt && previousStatus) {
      const age = Date.now() - new Date(checkedAt).getTime();
      if (Number.isFinite(age) && age >= 0 && age < VALIDATION_TTL_MS) {
        return {
          status: previousStatus,
          httpStatus: null,
          message: map.get(SETTING_ERROR) || 'Cached validation',
        };
      }
    }

    let apiKey: string;
    try {
      apiKey = decryptString(encrypted);
    } catch {
      await this.writeStatus(
        tenantId,
        'unknown',
        null,
        'Stored API key cannot be decrypted; save it again',
      );
      return {
        status: 'unknown',
        httpStatus: null,
        message: 'Stored API key cannot be decrypted',
      };
    }

    const rawBaseUrl = map.get(SETTING_BASE_URL);
    const provider = map.get(SETTING_PROVIDER)
      ? normalizeProvider(map.get(SETTING_PROVIDER))
      : inferProvider(rawBaseUrl);
    const defaults = defaultFor(provider);

    const result = await this.llm.checkKey({
      apiKey,
      provider,
      baseUrl: rawBaseUrl || defaults.baseUrl,
      model: map.get(SETTING_MODEL) || defaults.model,
      session: map.get(SETTING_SESSION) || DEFAULT_OPENCODE_SESSION,
    });

    await this.writeStatus(tenantId, result.status, result.httpStatus, result.message);

    if (previousStatus !== result.status) {
      await this.prisma.auditLog
        .create({
          data: {
            tenantId,
            actorId: null,
            action: 'ai.llm_key.validate',
            entityType: 'ai',
            entityId: SETTING_KEY,
            before: previousStatus ? JSON.stringify({ status: previousStatus }) : null,
            after: JSON.stringify({
              status: result.status,
              httpStatus: result.httpStatus,
              message: result.message,
            }),
          },
        })
        .catch(() => undefined);
    }

    return result;
  }

  /** LLM element resolver used only after an audited failover. */
  async resolveElement(
    tenantId: string,
    request: UiElementRequest,
  ): Promise<number | null> {
    if ((await this.getPlan(tenantId)) !== 'llm') {
      throw new ConflictException('AI plan is not LLM; fallback is disabled');
    }

    const credentials = await this.credentials(tenantId);
    try {
      return await this.llm.findElement(credentials, request);
    } catch (error) {
      await this.recordRequestFailure(tenantId, error);
      return null;
    }
  }

  /** LLM value extractor used only after an audited failover. */
  async extractValue(
    tenantId: string,
    request: UiValueRequest,
  ): Promise<string | null> {
    if ((await this.getPlan(tenantId)) !== 'llm') {
      throw new ConflictException('AI plan is not LLM; fallback is disabled');
    }

    const credentials = await this.credentials(tenantId);
    try {
      return await this.llm.extractValue(credentials, request);
    } catch (error) {
      await this.recordRequestFailure(tenantId, error);
      return null;
    }
  }

  private async credentials(tenantId: string): Promise<LlmCredentials> {
    const map = await this.readSettings(tenantId);
    const encrypted = map.get(SETTING_KEY);
    if (!encrypted) {
      throw new ConflictException('LLM API key is not configured');
    }
    const rawBaseUrl = map.get(SETTING_BASE_URL);
    const provider = map.get(SETTING_PROVIDER)
      ? normalizeProvider(map.get(SETTING_PROVIDER))
      : inferProvider(rawBaseUrl);
    const defaults = defaultFor(provider);

    return {
      apiKey: decryptString(encrypted),
      provider,
      baseUrl: rawBaseUrl || defaults.baseUrl,
      model: map.get(SETTING_MODEL) || defaults.model,
      session: map.get(SETTING_SESSION) || DEFAULT_OPENCODE_SESSION,
    };
  }

  private async recordRequestFailure(tenantId: string, error: unknown) {
    if (!(error instanceof LlmRequestError)) {
      this.logger.warn(`LLM request failed: ${(error as Error).message}`);
      return;
    }
    await this.writeStatus(
      tenantId,
      error.llmStatus,
      error.httpStatus,
      error.message,
    );
    this.logger.warn(
      `LLM request failed (${error.llmStatus}, HTTP ${error.httpStatus ?? 'n/a'}): ${error.message}`,
    );
  }

  private async readSettings(tenantId: string): Promise<Map<string, string>> {
    const rows = await this.prisma.setting.findMany({
      where: { tenantId, key: { in: ALL_KEYS } },
      select: { key: true, value: true },
    });
    return new Map(rows.map((row) => [row.key, row.value]));
  }

  private async writeStatus(
    tenantId: string,
    status: LlmStatus,
    httpStatus: number | null,
    message: string,
  ) {
    const checkedAt = new Date().toISOString();
    const error =
      status === 'ok' ? '' : message.replace(/\s+/g, ' ').slice(0, 300);

    await this.prisma.$transaction([
      this.prisma.setting.upsert({
        where: { tenantId_key: { tenantId, key: SETTING_STATUS } },
        update: { value: status },
        create: { tenantId, key: SETTING_STATUS, value: status },
      }),
      this.prisma.setting.upsert({
        where: { tenantId_key: { tenantId, key: SETTING_CHECKED_AT } },
        update: { value: checkedAt },
        create: { tenantId, key: SETTING_CHECKED_AT, value: checkedAt },
      }),
      this.prisma.setting.upsert({
        where: { tenantId_key: { tenantId, key: SETTING_ERROR } },
        update: { value: error },
        create: { tenantId, key: SETTING_ERROR, value: error },
      }),
    ]);
  }
}
