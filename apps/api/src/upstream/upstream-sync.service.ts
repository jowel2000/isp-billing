import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PanelLockedError,
  SessionExpiredError,
  TriangleApiError,
  TriangleClient,
  UpstreamBusinessError,
  UpstreamUiChangedError,
  browserLogin,
  browserRecharge,
  type BrowserSessionState,
} from '@isp/adapter-triangle';
import { AiPlanService } from '../ai/ai-plan.service';
import type { AuthUser } from '../auth/types/auth-user';
import { ErrorLogsService } from '../error-logs/error-logs.service';
import { decryptString, encryptString } from '../common/crypto';
import { extractOtpCode } from '../webhooks/sms-parser.service';
import { PrismaService } from '../prisma/prisma.service';
import { SyncStatusService } from '../sync/sync-status.service';
import { ExecutionModeService } from './execution-mode.service';
import { OtpWindowService } from './otp-window.service';
import {
  FIRST_RECHARGE_WINDOW_DAYS,
  dhakaDateString,
  isWithinFirstRechargeWindow,
} from './recharge-window';
import { UpstreamBalanceService } from './upstream-balance.service';

interface SyncReport {
  status: 'completed' | 'otp_required' | 'failed' | 'busy' | 'locked' | 'cooldown';
  lastUpdatedAt: string | null;
  packages: { fetched: number; created: number; updated: number };
  areas: { fetched: number; created: number; updated: number };
  clients: {
    fetched: number;
    created: number;
    updated: number;
    archived?: number;
  };
  loginHistory: { fetched: number; created: number };
  errors: string[];
  note?: string;
  retryAfterSeconds?: number;
}

const PENDING_OTP_TTL_MS = 5 * 60 * 1000;
const DEFAULT_LOGIN_COOLDOWN_MINUTES = 5;
const DEFAULT_SESSION_TTL_MINUTES = 15;
const DEFAULT_SESSION_MAX_AGE_MINUTES = 12 * 60;
const MAX_SESSION_MAX_AGE_MINUTES = 7 * 24 * 60;

interface SessionEnvelope {
  cookies: Record<string, string>;
  challengeToken: string | null;
  browserToken: string | null;
  accessToken: string | null;
  refreshToken: string | null;
}

interface StoredSession {
  id: string;
  cookieEnc: string | null;
  status: string;
  expiresAt: Date | null;
  lastVerifiedAt: Date | null;
  createdAt: Date;
}

function asList(payload: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(payload)) return payload as Array<Record<string, unknown>>;
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    for (const key of ['data', 'items', 'results', 'payload']) {
      const value = record[key];
      if (Array.isArray(value)) return value as Array<Record<string, unknown>>;
      if (value && typeof value === 'object') {
        const inner = (value as Record<string, unknown>)['data'] ?? (value as Record<string, unknown>)['items'];
        if (Array.isArray(inner)) return inner as Array<Record<string, unknown>>;
      }
    }
  }
  return [];
}

function str(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim();
}

/**
 * Extracts rows + pagination from the upstream response shapes:
 *   { payload: { data: [...] } }
 *   { payload: { data: { data: [...], total, last_page } } }
 */
function extractList(payload: unknown): {
  rows: Array<Record<string, unknown>>;
  lastPage: number;
} {
  const root = (payload ?? {}) as Record<string, any>;
  const candidates = [
    root?.payload?.data?.data,
    root?.payload?.data,
    root?.data?.data,
    root?.data,
    root?.payload?.items,
    root?.items,
  ];

  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      const innerMeta = root?.payload?.data;
      const meta =
        innerMeta &&
        typeof innerMeta === 'object' &&
        !Array.isArray(innerMeta) &&
        (innerMeta.total !== undefined || innerMeta.last_page !== undefined)
          ? innerMeta
          : (root?.payload ?? root?.data ?? root ?? {});
      const total = Number(meta?.total ?? 0) || 0;
      const perPage = Number(meta?.per_page ?? 0) || 100;
      const lastPage =
        Number(meta?.last_page ?? 0) ||
        (total > 0 ? Math.ceil(total / perPage) : 1) ||
        1;
      return { rows: candidate as Array<Record<string, unknown>>, lastPage };
    }
  }

  return { rows: [], lastPage: 1 };
}

function toPaisa(value: unknown): bigint | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return BigInt(Math.round(number * 100));
}

@Injectable()
export class UpstreamSyncService implements OnModuleInit {
  private readonly logger = new Logger('UpstreamSync');
  private autoTimer: NodeJS.Timeout | null = null;
  private scheduledTimer: NodeJS.Timeout | null = null;
  private readonly scheduledRunDates = new Map<string, string>();
  private readonly busy = new Set<string>();
  private readonly sessionQueues = new Map<string, Promise<void>>();

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly syncStatus: SyncStatusService,
    private readonly otpWindows: OtpWindowService,
    private readonly executionMode: ExecutionModeService,
    private readonly aiPlan: AiPlanService,
    private readonly upstreamBalance: UpstreamBalanceService,
    private readonly errorLogs: ErrorLogsService,
  ) {}

  onModuleInit() {
    this.startAutoSyncIfEnabled();
    this.startScheduledTimesSync();
    this.startAiRechargeWorker();
  }

  /**
   * Polls queued recharge jobs every 2 minutes and runs ONLY the worker that
   * matches the persisted mode. The workers re-check the mode themselves too.
   */
  private startAiRechargeWorker() {
    const timer = setInterval(async () => {
      try {
        const tenants = await this.prisma.tenant.findMany({
          where: { status: 'active' },
          select: { id: true },
        });
        for (const tenant of tenants) {
          const mode = await this.executionMode.getMode(tenant.id);
          if (mode === 'api') {
            const res = await this.processRechargeJobs(tenant.id).catch((error) => {
              this.logger.warn(`API recharge failed: ${(error as Error).message}`);
              return null;
            });
            if (res && res.processed > 0) {
              this.logger.log(
                `API recharge ${tenant.id}: ${res.succeeded}/${res.processed} succeeded`,
              );
            }
          } else {
            const res = await this.processAiRechargeJobs(tenant.id);
            if (res.processed > 0) {
              this.logger.log(
                `AI recharge ${tenant.id}: ${res.succeeded}/${res.processed} succeeded`,
              );
            }
          }
        }
      } catch (error) {
        this.logger.warn(`Recharge worker tick failed: ${(error as Error).message}`);
        void this.errorLogs.logServerError({
          source: 'backend',
          severity: 'error',
          errorTitle: 'Recharge worker tick failed',
          message: (error as Error).message,
          stackTrace: (error as Error).stack ?? null,
          routeOrEndpoint: 'worker:recharge',
          httpMethod: 'BACKGROUND',
        });
      }
    }, 2 * 60 * 1000);
    timer.unref();
  }

  private get credentials() {
    return {
      baseUrl: (this.config.get<string>('TRIANGLE_BASE_URL') || 'https://lisp.triangle.com.bd').replace(/\/+$/, ''),
      username: this.config.get<string>('TRIANGLE_USERNAME') || '',
      password: this.config.get<string>('TRIANGLE_PASSWORD') || '',
    };
  }

  private newClient(): TriangleClient {
    return new TriangleClient({
      baseUrl: this.credentials.baseUrl,
      requestsPerMinute: 15,
      timeoutMs: 25_000,
    });
  }

  private async rememberLoginAttempt(tenantId: string) {
    await this.prisma.setting.upsert({
      where: { tenantId_key: { tenantId, key: 'upstream_last_login_attempt' } },
      update: { value: String(Date.now()) },
      create: { tenantId, key: 'upstream_last_login_attempt', value: String(Date.now()) },
    });
  }

  private async lastLoginAttemptAt(tenantId: string): Promise<number> {
    const row = await this.prisma.setting.findUnique({
      where: { tenantId_key: { tenantId, key: 'upstream_last_login_attempt' } },
    });
    return row?.value ? Number(row.value) : 0;
  }

  private loginCooldownMs(): number {
    const raw = Number(
      this.config.get<string>('UPSTREAM_LOGIN_COOLDOWN_MINUTES'),
    );
    const minutes =
      Number.isFinite(raw) && raw >= 1
        ? Math.min(raw, 60)
        : DEFAULT_LOGIN_COOLDOWN_MINUTES;
    return minutes * 60 * 1000;
  }

  private async loginCooldownRemaining(tenantId: string): Promise<number> {
    const lastAttempt = await this.lastLoginAttemptAt(tenantId);
    if (!lastAttempt) return 0;
    return Math.max(0, lastAttempt + this.loginCooldownMs() - Date.now());
  }

  /** Fixed 15-minute (configurable) login session, measured from login time. */
  private sessionTtlMs(): number {
    const raw = Number(this.config.get<string>('UPSTREAM_SESSION_TTL_MINUTES'));
    const minutes =
      Number.isFinite(raw) && raw >= 1
        ? Math.min(raw, 24 * 60)
        : DEFAULT_SESSION_TTL_MINUTES;
    return minutes * 60 * 1000;
  }

  private nextSessionExpiry(from = new Date()): Date {
    return new Date(from.getTime() + this.sessionTtlMs());
  }

  /**
   * Absolute reuse window measured from the original login. The panel issues a
   * refresh token, so a session can stay usable after its access token expires
   * without sending another OTP. 0 disables refresh-based reuse.
   */
  private sessionMaxAgeMs(): number {
    const configured = this.config.get<string>(
      'UPSTREAM_SESSION_MAX_AGE_MINUTES',
    );
    const raw =
      configured === undefined || configured === '' ? NaN : Number(configured);
    if (raw === 0) return 0;
    const minutes =
      Number.isFinite(raw) && raw >= 1
        ? Math.min(raw, MAX_SESSION_MAX_AGE_MINUTES)
        : DEFAULT_SESSION_MAX_AGE_MINUTES;
    return minutes * 60 * 1000;
  }

  private sessionReuseExpiry(createdAt: Date, now = new Date()): Date {
    const sliding = now.getTime() + this.sessionTtlMs();
    const maxAge = this.sessionMaxAgeMs();
    if (!maxAge) return new Date(sliding);
    const absolute = createdAt.getTime() + maxAge;
    return new Date(Math.max(now.getTime(), Math.min(sliding, absolute)));
  }

  private sessionExpiryMs(session: {
    expiresAt: Date | null;
    lastVerifiedAt: Date | null;
    createdAt: Date;
  }): number {
    if (session.expiresAt) return session.expiresAt.getTime();
    // Backward compatibility for sessions created before expiresAt was set.
    const anchor = session.lastVerifiedAt ?? session.createdAt;
    return anchor.getTime() + this.sessionTtlMs();
  }

  private isSessionFresh(session: {
    status: string;
    expiresAt: Date | null;
    lastVerifiedAt: Date | null;
    createdAt: Date;
  }): boolean {
    return session.status === 'active' && this.sessionExpiryMs(session) > Date.now();
  }

  private async markSessionExpired(id: string) {
    await this.prisma.upstreamSession
      .updateMany({
        where: { id, status: 'active' },
        data: { status: 'expired' },
      })
      .catch(() => undefined);
  }

  private async latestActiveSession(tenantId: string) {
    return this.prisma.upstreamSession.findFirst({
      where: { tenantId, status: 'active' },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        cookieEnc: true,
        status: true,
        expiresAt: true,
        lastVerifiedAt: true,
        createdAt: true,
      },
    });
  }

  /**
   * Returns a stored session that may still work. Inside the fixed TTL any
   * active session is a candidate; after that a refresh token allows reuse
   * until the absolute max-age window ends.
   */
  private async findReusableSession(
    tenantId: string,
  ): Promise<{ session: StoredSession; envelope: SessionEnvelope } | null> {
    const active = await this.latestActiveSession(tenantId);
    if (!active?.cookieEnc) return null;

    const envelope = this.parseSessionEnvelope(active.cookieEnc);
    const withinTtl = this.isSessionFresh(active);
    const maxAge = this.sessionMaxAgeMs();
    const withinMaxAge =
      maxAge > 0 && Date.now() < active.createdAt.getTime() + maxAge;
    const hasAuth = Boolean(
      envelope.accessToken ||
        envelope.refreshToken ||
        Object.keys(envelope.cookies).length,
    );

    if (!hasAuth || (!withinTtl && !(withinMaxAge && envelope.refreshToken))) {
      await this.markSessionExpired(active.id);
      return null;
    }

    return { session: active, envelope };
  }

  /**
   * Restores a stored session into the HTTP client, verifies it with a
   * read-only dashboard call, and persists any rotated tokens/cookies. The
   * client automatically refreshes an expired access token when possible.
   */
  private async activateStoredSession(
    tenantId: string,
    candidate: { session: StoredSession; envelope: SessionEnvelope },
    client: TriangleClient,
  ): Promise<{
    accessToken: string;
    refreshToken: string | null;
    trustedBrowserTokens: string | null;
    cookies: Record<string, string>;
  } | null> {
    const { session, envelope } = candidate;
    client.restoreSession(envelope.cookies);
    client.restoreOtpChallenge(envelope.challengeToken, envelope.browserToken);
    client.restoreAuthTokens(envelope.accessToken, envelope.refreshToken);

    try {
      const dashboard = await client.getDashboard();
      await this.upstreamBalance
        .captureFromDashboard(tenantId, dashboard)
        .catch(() => undefined);
    } catch {
      await this.markSessionExpired(session.id);
      return null;
    }

    const accessToken = client.getAccessToken() ?? envelope.accessToken;
    if (!accessToken) {
      await this.markSessionExpired(session.id);
      return null;
    }

    const refreshToken = client.getRefreshToken() ?? envelope.refreshToken;
    const trustedBrowserTokens =
      client.getBrowserToken() ?? envelope.browserToken;
    const cookies = client.sessionCookies();
    const now = new Date();

    // Refresh tokens rotate. Persist the new pair immediately so a later
    // recharge does not try the already-consumed token and fall back to OTP.
    await this.prisma.upstreamSession
      .update({
        where: { id: session.id },
        data: {
          cookieEnc: this.sessionEnvelope(client),
          lastVerifiedAt: now,
          expiresAt: this.sessionReuseExpiry(session.createdAt, now),
        },
      })
      .catch((error: Error) => {
        this.logger.warn(
          `Could not persist refreshed upstream session: ${error.message}`,
        );
      });

    return { accessToken, refreshToken, trustedBrowserTokens, cookies };
  }

  /**
   * Serializes session activation per tenant. Refresh tokens rotate, so two
   * concurrent recharges must not race and invalidate each other's token.
   */
  private async withSessionLock<T>(
    tenantId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const previous = this.sessionQueues.get(tenantId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => gate);
    this.sessionQueues.set(tenantId, tail);

    await previous.catch(() => undefined);
    try {
      return await work();
    } finally {
      release();
      if (this.sessionQueues.get(tenantId) === tail) {
        this.sessionQueues.delete(tenantId);
      }
    }
  }

  /** Finds and verifies the latest stored session under the tenant lock. */
  private async activateLatestSession(
    tenantId: string,
    client: TriangleClient,
  ): Promise<{
    session: StoredSession;
    accessToken: string;
    refreshToken: string | null;
    trustedBrowserTokens: string | null;
    cookies: Record<string, string>;
  } | null> {
    return this.withSessionLock(tenantId, async () => {
      const candidate = await this.findReusableSession(tenantId);
      if (!candidate) return null;
      const activated = await this.activateStoredSession(
        tenantId,
        candidate,
        client,
      );
      if (!activated) return null;
      return { session: candidate.session, ...activated };
    });
  }

  /** True when Refresh can reuse a fresh active session or a pending login. */
  private async hasReusableSession(tenantId: string): Promise<boolean> {
    const candidate = await this.findReusableSession(tenantId);
    if (candidate) return true;

    const pending = await this.prisma.upstreamSession.findFirst({
      where: { tenantId, status: 'pending_otp' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    return Boolean(
      pending && Date.now() - pending.createdAt.getTime() < PENDING_OTP_TTL_MS,
    );
  }

  /**
   * Session payload envelope: cookies + the OTP challenge/browser tokens.
   * Older rows stored plain cookies JSON — both shapes are accepted.
   */
  private parseSessionEnvelope(cookieEnc: string): SessionEnvelope {
    try {
      const parsed = JSON.parse(decryptString(cookieEnc));
      if (parsed && typeof parsed === 'object' && 'cookies' in parsed) {
        return {
          cookies: (parsed.cookies ?? {}) as Record<string, string>,
          challengeToken: (parsed.challengeToken ?? null) as string | null,
          browserToken: (parsed.browserToken ?? null) as string | null,
          accessToken: (parsed.accessToken ?? null) as string | null,
          refreshToken: (parsed.refreshToken ?? null) as string | null,
        };
      }
      return {
        cookies: (parsed ?? {}) as Record<string, string>,
        challengeToken: null,
        browserToken: null,
        accessToken: null,
        refreshToken: null,
      };
    } catch {
      return {
        cookies: {},
        challengeToken: null,
        browserToken: null,
        accessToken: null,
        refreshToken: null,
      };
    }
  }

  private sessionEnvelope(client: TriangleClient): string {
    return encryptString(
      JSON.stringify({
        cookies: client.sessionCookies(),
        challengeToken: client.getChallengeToken(),
        browserToken: client.getBrowserToken(),
        accessToken: client.getAccessToken(),
        refreshToken: client.getRefreshToken(),
      }),
    );
  }

  /** Session envelope built from browser-captured tokens. */
  private sessionEnvelopeFromTokens(
    accessToken: string,
    refreshToken: string | null,
    browserTokens: string | null,
    cookies: Record<string, string> = {},
  ): string {
    return encryptString(
      JSON.stringify({
        cookies,
        challengeToken: null,
        browserToken: browserTokens,
        accessToken,
        refreshToken,
      }),
    );
  }

  /** http (default) | browser | auto */
  private loginMode(): 'http' | 'browser' | 'auto' {
    const raw = (this.config.get<string>('TRIANGLE_LOGIN_MODE') || 'http').toLowerCase();
    return raw === 'browser' || raw === 'auto' ? raw : 'http';
  }

  /**
   * Playwright-based login. Used when the plain HTTP login/verify is rejected
   * (the panel binds the OTP challenge to a real browser context).
   *
   * Flow:
   *  1. reuse an active stored session if it still works
   *  2. start an OTP window (so the SMS webhook accepts the OTP)
   *  3. open a real Chromium, submit credentials
   *  4. poll the DB for the forwarded OTP and type it in the browser
   *  5. capture access_token + refreshToken from localStorage
   */
  private async ensureBrowserSession(
    tenantId: string,
    client: TriangleClient,
    runId: string | null,
    meta: { trigger: 'manual' | 'auto'; userId?: string },
  ): Promise<'ok' | 'otp_required' | 'failed'> {
    // 1. Reuse an active session when possible. A valid refresh token lets the
    //    HTTP client renew an expired access token without another OTP.
    const activated = await this.activateLatestSession(tenantId, client);
    if (activated) return 'ok';

    // 2. Open an OTP window so the SMS webhook stores the forwarded code.
    const window = await this.otpWindows.start(tenantId, {
      trigger: meta.trigger,
      userId: meta.userId,
    });
    const startedAt = new Date();
    await this.rememberLoginAttempt(tenantId);

    if (runId) {
      await this.syncStatus.step(runId, 'browser_login', 'Launching headless browser...', 12);
    }

    let result;
    try {
      result = await browserLogin({
        baseUrl: this.credentials.baseUrl,
        username: this.credentials.username,
        password: this.credentials.password,
        headless: this.config.get<string>('PLAYWRIGHT_HEADLESS') !== 'false',
        timeoutMs: 180_000,
        getOtp: () => this.waitForOtpFromDb(tenantId, startedAt),
        onProgress: async (step, message) => {
          if (!runId) return;
          const mapped =
            step === 'waiting_otp'
              ? 'waiting_otp'
              : step === 'verifying_otp'
                ? 'verifying_otp'
                : step === 'capturing_session'
                  ? 'login_success'
                  : 'browser_login';
          await this.syncStatus.step(runId, mapped, message, 25).catch(() => undefined);
        },
      });
    } catch (error) {
      const message = (error as Error)?.message ?? String(error);
      await this.otpWindows.fail(window.id, message).catch(() => undefined);
      this.logger.warn(`Browser login failed: ${message}`);

      // A genuine OTP timeout is already handled by the sync-status watcher.
      if (message.includes('OTP_NOT_RECEIVED')) {
        return 'otp_required';
      }

      // Any other failure (missing browser, navigation error, bad credentials)
      // must surface immediately instead of masquerading as a 5-minute OTP
      // timeout.
      const missingBrowser = /Executable doesn't exist|browserType\.launch/i.test(
        message,
      );
      await this.syncStatus
        .fail(runId, tenantId, {
          step: 'browser_login',
          code: missingBrowser ? 'BROWSER_MISSING' : 'BROWSER_LOGIN_FAILED',
          message: missingBrowser
            ? 'Headless browser is not installed on the server'
            : 'Browser login failed before the OTP step',
          detail: message,
        })
        .catch(() => undefined);
      return 'failed';
    }

    await this.otpWindows.supersede(tenantId, 'session_reused').catch(() => undefined);
    await this.prisma.upstreamSession.create({
      data: {
        tenantId,
        cookieEnc: this.sessionEnvelopeFromTokens(
          result.accessToken,
          result.refreshToken,
          result.trustedBrowserTokens,
          result.cookies,
        ),
        status: 'active',
        lastVerifiedAt: new Date(),
        expiresAt: this.nextSessionExpiry(),
      },
    });
    client.restoreAuthTokens(result.accessToken, result.refreshToken);
    return 'ok';
  }

  /** Polls SmsInbound for a forwarded OTP that arrived after `since`. */
  private async waitForOtpFromDb(tenantId: string, since: Date): Promise<string | null> {
    const deadline = Date.now() + 5 * 60 * 1000;
    while (Date.now() < deadline) {
      const sms = await this.prisma.smsInbound.findFirst({
        where: {
          tenantId,
          kind: 'otp',
          createdAt: { gte: since },
        },
        orderBy: { createdAt: 'desc' },
        select: { body: true, otpCode: true },
      });
      if (sms) {
        if (sms.otpCode) return sms.otpCode;
        const extracted = extractOtpCode(sms.body ?? '');
        if (extracted.code) return extracted.code;
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    return null;
  }

  private async saveActiveSession(tenantId: string, client: TriangleClient) {
    await this.prisma.upstreamSession.create({
      data: {
        tenantId,
        cookieEnc: this.sessionEnvelope(client),
        status: 'active',
        lastVerifiedAt: new Date(),
        expiresAt: this.nextSessionExpiry(),
      },
    });
  }

  /**
   * Returns 'ok' when a working session is ready, or 'otp_required' when the
   * login needs an SMS OTP (without spamming new logins).
   */
  private async ensureSession(
    tenantId: string,
    client: TriangleClient,
    runId?: string | null,
    meta: { trigger: 'manual' | 'auto'; userId?: string } = { trigger: 'manual' },
  ): Promise<'ok' | 'otp_required' | 'cooldown'> {
    // Expire stale pending sessions (older than 7 days) so they do not pile up.
    await this.prisma.upstreamSession
      .updateMany({
        where: {
          tenantId,
          status: 'pending_otp',
          createdAt: { lt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
        },
        data: { status: 'expired' },
      })
      .catch(() => undefined);

    // 1. Reuse the last active session. A valid refresh token keeps it usable
    //    after the access token expires, so regular recharges do not ask for
    //    a new OTP every 15 minutes.
    const activated = await this.activateLatestSession(tenantId, client);
    if (activated) return 'ok';

    // 2. An OTP was already requested and is still fresh: wait for the SMS
    //    instead of requesting another one.
    const pending = await this.prisma.upstreamSession.findFirst({
      where: { tenantId, status: 'pending_otp' },
      orderBy: { createdAt: 'desc' },
    });
    if (pending && Date.now() - pending.createdAt.getTime() < PENDING_OTP_TTL_MS) {
      // A pending session from before the OTP-window feature has no window.
      // Reconstruct it from the original request time so a forwarded OTP is
      // not rejected with OTP_NO_WINDOW.
      await this.otpWindows.recoverStale(tenantId);
      const activeWindow = await this.prisma.otpWindow.findFirst({
        where: { tenantId, status: 'pending' },
        orderBy: { requestedAt: 'desc' },
      });
      if (!activeWindow) {
        await this.otpWindows.start(
          tenantId,
          { trigger: meta.trigger, userId: meta.userId },
          pending.createdAt,
        );
      }

      if (runId) {
        await this.syncStatus.step(
          runId,
          'waiting_otp',
          'Waiting for OTP SMS — forward it from your phone',
          15,
        );
      }
      return 'otp_required';
    }

    // 3. Cooldown: never attempt a fresh login more often than the
    // configurable interval (default 5 minutes).
    const cooldownRemaining = await this.loginCooldownRemaining(tenantId);
    if (cooldownRemaining > 0) {
      if (runId) {
        await this.syncStatus.step(
          runId,
          'waiting_otp',
          `Login cooldown active — retry in ${Math.ceil(cooldownRemaining / 1000)}s`,
          15,
        );
      }
      return 'otp_required';
    }

    // 4. Fresh login attempt (this triggers ONE OTP SMS from Triangle).
    if (runId) {
      await this.syncStatus.step(runId, 'sending_otp', 'Sending OTP...', 10);
    }

    // Record the exact OTP request time BEFORE the upstream call so the
    // acceptance window starts at the moment the OTP is requested. A newer
    // Refresh/auto-send supersedes this window.
    const window = await this.otpWindows.start(tenantId, {
      trigger: meta.trigger,
      userId: meta.userId,
    });

    const { username, password } = this.credentials;
    let login;
    try {
      login = await client.login(username, password);
    } catch (error) {
      await this.otpWindows.fail(window.id, (error as Error).message);
      throw error;
    }
    await this.rememberLoginAttempt(tenantId);

    if (login.otpRequired) {
      await this.prisma.upstreamSession.create({
        data: {
          tenantId,
          cookieEnc: this.sessionEnvelope(client),
          status: 'pending_otp',
        },
      });
      return 'otp_required';
    }

    // Login succeeded without an OTP (upstream session was still valid).
    await this.otpWindows.supersede(tenantId, 'session_reused');
    await this.saveActiveSession(tenantId, client);
    return 'ok';
  }

  /**
   * Manual/auto sync entry point. Fast: when an OTP is required it returns
   * immediately — the forwarded SMS completes the flow via
   * `completeLoginAndSync`.
   */
  async sync(
    tenantId: string,
    scope: { clients?: boolean; packages?: boolean; areas?: boolean; loginHistory?: boolean } = {},
    meta: { trigger?: 'manual' | 'auto'; userId?: string } = {},
  ): Promise<SyncReport> {
    const empty = (): SyncReport => ({
      status: 'completed',
      lastUpdatedAt: null,
      packages: { fetched: 0, created: 0, updated: 0 },
      areas: { fetched: 0, created: 0, updated: 0 },
      clients: { fetched: 0, created: 0, updated: 0, archived: 0 },
      loginHistory: { fetched: 0, created: 0 },
      errors: [],
    });

    const lockUntil = await this.syncStatus.lockedUntil(tenantId);
    if (lockUntil) {
      return {
        ...empty(),
        status: 'locked',
        note: `Upstream panel is locked until ${lockUntil}. Contact Triangle support.`,
        errors: [`UPSTREAM_LOCKED until ${lockUntil}`],
      };
    }

    // A refresh during cooldown must not create a 5-minute waiting run with no
    // active OTP window. Reusing an active/fresh session is still allowed.
    const cooldownRemaining = await this.loginCooldownRemaining(tenantId);
    if (cooldownRemaining > 0 && !(await this.hasReusableSession(tenantId))) {
      const seconds = Math.ceil(cooldownRemaining / 1000);
      return {
        ...empty(),
        status: 'cooldown',
        retryAfterSeconds: seconds,
        note: `Login cooldown active — retry in ${seconds}s`,
      };
    }

    const { run, busy } = await this.syncStatus.start(
      tenantId,
      meta.trigger ?? 'manual',
      meta.userId,
    );
    if (busy) {
      return {
        ...empty(),
        status: 'busy',
        note: 'Another sync is already running for this panel.',
      };
    }

    try {
      const { username, password } = this.credentials;
      if (!username || !password) {
        const input = {
          step: 'queued',
          code: 'CONFIG_MISSING',
          message: 'TRIANGLE_USERNAME / TRIANGLE_PASSWORD are not configured',
        };
        await this.syncStatus.fail(run.id, tenantId, input);
        return { ...empty(), status: 'failed', note: input.code, errors: [input.message] };
      }

      const client = this.newClient();
      const mode = this.loginMode();

      let state: 'ok' | 'otp_required' | 'failed' | 'cooldown';
      if (mode === 'browser') {
        state = await this.ensureBrowserSession(tenantId, client, run.id, {
          trigger: meta.trigger ?? 'manual',
          userId: meta.userId,
        });
      } else {
        await this.syncStatus.step(run.id, 'sending_otp', 'Sending OTP...', 10);
        state = await this.ensureSession(tenantId, client, run.id, {
          trigger: meta.trigger ?? 'manual',
          userId: meta.userId,
        });
      }

      if (state === 'failed') {
        return { ...empty(), status: 'failed', note: 'BROWSER_LOGIN_FAILED' };
      }

      if (state !== 'ok') {
        await this.syncStatus.step(
          run.id,
          'waiting_otp',
          'Waiting for OTP SMS — forward it from your phone',
          15,
        );
        const report = empty();
        report.status = 'otp_required';
        report.note =
          'OTP requested — when the forwarded SMS arrives the sync completes automatically. New logins are rate-limited to avoid SMS spam.';
        return report;
      }

      await this.syncStatus.step(run.id, 'login_success', 'Login successful', 35);

      const doScope = {
        clients: scope.clients ?? true,
        packages: scope.packages ?? true,
        areas: scope.areas ?? true,
        loginHistory: scope.loginHistory ?? false,
      };

      const report = await this.scrapeAll(tenantId, client, doScope, run.id);
      await this.markUpdated(tenantId, report);
      await this.persistJob(tenantId, report);

      if (report.errors.length > 0) {
        await this.syncStatus.fail(run.id, tenantId, {
          step: 'uploading',
          code: 'SCRAPE_PARTIAL',
          message: 'Some data could not be synced',
          detail: report.errors,
        });
        report.status = 'failed';
        report.note = 'SCRAPE_PARTIAL';
        return report;
      }

      await this.syncStatus.finish(run.id, tenantId, report);
      return report;
    } catch (error) {
      const mapped = this.mapError(error, 'sync');
      if (mapped.code === 'UPSTREAM_LOCKED') {
        await this.syncStatus.lockPanel(tenantId, 24);
      }
      await this.syncStatus.fail(run.id, tenantId, mapped);
      return { ...empty(), status: 'failed', note: mapped.code, errors: [mapped.message] };
    }
  }

  /** Maps adapter errors to a code/step/detail for the error log. */
  private mapError(
    error: unknown,
    defaultStep: string,
  ): {
    step: string;
    code: string;
    message: string;
    detail: unknown;
    httpStatus: number | null;
  } {
    if (error instanceof TriangleApiError) {
      const body = error.body as
        | { message?: string; payload?: unknown; code?: string }
        | null
        | undefined;
      const text = JSON.stringify(body ?? '');
      const message = body?.message || error.message;

      if (error.status === 403 && /(lock|লক|administrative)/i.test(text)) {
        return {
          step: 'verifying_otp',
          code: 'UPSTREAM_LOCKED',
          message:
            body?.message ||
            'Upstream panel is administratively locked due to excessive requests',
          detail: body,
          httpStatus: 403,
        };
      }
      if (error.status === 422) {
        return {
          step: 'verifying_otp',
          code: 'OTP_422',
          message,
          detail: body,
          httpStatus: 422,
        };
      }
      if (error.status === 401) {
        return {
          step: defaultStep,
          code: 'AUTH_401',
          message,
          detail: body,
          httpStatus: 401,
        };
      }
      return {
        step: defaultStep,
        code: `HTTP_${error.status}`,
        message,
        detail: body,
        httpStatus: error.status,
      };
    }

    if (error instanceof PanelLockedError) {
      return {
        step: defaultStep,
        code: 'PANEL_LOCKED',
        message: error.message,
        detail: null,
        httpStatus: 429,
      };
    }

    if (error instanceof SessionExpiredError) {
      return {
        step: defaultStep,
        code: 'SESSION_EXPIRED',
        message: error.message,
        detail: null,
        httpStatus: 401,
      };
    }

    if (error instanceof UpstreamBusinessError) {
      return {
        step: defaultStep,
        code: 'UPSTREAM_BUSINESS_ERROR',
        message: error.message,
        detail: null,
        httpStatus: 511,
      };
    }

    if ((error as { name?: string })?.name === 'AbortError') {
      return {
        step: defaultStep,
        code: 'NETWORK_TIMEOUT',
        message: 'Upstream request timed out',
        detail: null,
        httpStatus: null,
      };
    }

    return {
      step: defaultStep,
      code: 'SYNC_FAILED',
      message: (error as Error)?.message || 'Unknown sync failure',
      detail: null,
      httpStatus: null,
    };
  }

  /**
   * Called when a forwarded SMS contains an OTP: verifies it with Triangle,
   * saves the session and immediately scrapes + updates all data.
   */
  async completeLoginAndSync(tenantId: string, windowId?: string) {
    if (this.busy.has(tenantId)) return { status: 'busy' as const };
    this.busy.add(tenantId);
    let runId: string | null = null;
    let activeWindow: { id: string; attempts: number } | null = null;

    try {
      await this.otpWindows.recoverStale(tenantId);

      const running = await this.syncStatus.findRunning(tenantId);
      const run = running ?? (await this.syncStatus.start(tenantId, 'otp')).run;
      runId = run.id;

      await this.syncStatus.step(
        runId,
        'verifying_otp',
        'Verifying OTP & Logging in...',
        25,
      );

      const pending = await this.prisma.upstreamSession.findFirst({
        where: { tenantId, status: 'pending_otp' },
        orderBy: { createdAt: 'desc' },
      });

      // Prefer the OTP attached to the claimed window. Fall back to the legacy
      // OtpRequest row ONLY for legacy callers that did not pass a windowId.
      let otpCode: string | null = null;
      let windowBlocked:
        | { code: string; status: 'expired' | 'superseded' }
        | null = null;

      if (windowId) {
        let window = await this.otpWindows.byId(tenantId, windowId);
        if (window?.status === 'pending') {
          const claimed = await this.otpWindows.claim(window.id);
          if (claimed) window = await this.otpWindows.byId(tenantId, window.id);
        }

        if (window && window.status === 'verifying') {
          activeWindow = { id: window.id, attempts: window.attempts };
          const sms = await this.prisma.smsInbound.findFirst({
            where: {
              tenantId,
              otpWindowId: window.id,
              kind: 'otp',
              status: 'otp',
              otpCode: { not: null },
            },
            orderBy: { createdAt: 'desc' },
            select: { otpCode: true },
          });
          otpCode = sms?.otpCode ?? null;
        } else {
          const code =
            window?.status === 'expired'
              ? 'OTP_EXPIRED'
              : window?.status === 'consumed'
                ? 'OTP_ALREADY_CONSUMED'
                : window?.status === 'failed'
                  ? 'OTP_WINDOW_FAILED'
                  : 'OTP_SUPERSEDED';
          windowBlocked = {
            code,
            status: code === 'OTP_EXPIRED' ? 'expired' : 'superseded',
          };
        }
      }

      let legacyOtpId: string | null = null;
      if (!otpCode && !windowId) {
        const otpRow = await this.prisma.otpRequest.findFirst({
          where: {
            tenantId,
            context: 'triangle_login',
            status: 'pending',
            expiresAt: { gt: new Date() },
          },
          orderBy: { requestedAt: 'desc' },
          select: { id: true, codeEnc: true },
        });
        if (otpRow?.codeEnc) {
          otpCode = decryptString(otpRow.codeEnc);
          legacyOtpId = otpRow.id;
        }
      }

      if (windowBlocked) {
        await this.syncStatus.fail(runId, tenantId, {
          step: 'verifying_otp',
          code: windowBlocked.code,
          message:
            windowBlocked.code === 'OTP_EXPIRED'
              ? 'OTP window expired before verification'
              : 'A newer OTP request superseded this one',
        });
        return { status: windowBlocked.status, error: windowBlocked.code };
      }

      if (!pending?.cookieEnc || !otpCode) {
        const input = {
          step: 'verifying_otp',
          code: 'OTP_MISSING',
          message: 'No pending OTP or pending login session found',
        };
        await this.syncStatus.fail(runId, tenantId, input);
        if (activeWindow) {
          await this.otpWindows.fail(activeWindow.id, input.message);
        }
        return { status: 'nothing_to_do' as const, error: input.code };
      }

      if (activeWindow) {
        const window = await this.otpWindows.byId(tenantId, activeWindow.id);
        if (!window || window.status !== 'verifying') {
          await this.syncStatus.fail(runId, tenantId, {
            step: 'verifying_otp',
            code: 'OTP_SUPERSEDED',
            message: 'A newer OTP request superseded this one',
          });
          return { status: 'superseded' as const, error: 'OTP_SUPERSEDED' };
        }
        if (window.expiresAt.getTime() <= Date.now()) {
          await this.otpWindows.fail(window.id, 'OTP window expired');
          await this.syncStatus.fail(runId, tenantId, {
            step: 'verifying_otp',
            code: 'OTP_EXPIRED',
            message: 'OTP window expired before verification',
          });
          return { status: 'expired' as const, error: 'OTP_EXPIRED' };
        }
      }

      const envelope = this.parseSessionEnvelope(pending.cookieEnc);
      const client = this.newClient();
      client.restoreSession(envelope.cookies);
      client.restoreOtpChallenge(envelope.challengeToken, envelope.browserToken);
      client.restoreAuthTokens(envelope.accessToken, envelope.refreshToken);
      // The verify payload requires the original credentials — without these
      // the upstream returns 422 "username/password required".
      client.restoreCredentials(this.credentials.username, this.credentials.password);

      // One transient retry (network/5xx). A 511 means the OTP is invalid and
      // must not be retried.
      let verified = false;
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await client.verifyOtp(otpCode);
          verified = true;
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          const status = (error as { status?: number })?.status;
          const transient = !status || status >= 500;
          if (!transient || attempt === 1) break;
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      if (!verified) throw lastError ?? new Error('OTP verification failed');

      await this.syncStatus.step(runId, 'login_success', 'Login successful', 35);

      // Atomically consume the window. If a newer Refresh superseded it while
      // the upstream call was in flight, abort without saving the session.
      if (activeWindow) {
        const consumed = await this.otpWindows.consume(activeWindow.id);
        if (!consumed) {
          await this.syncStatus.fail(runId, tenantId, {
            step: 'verifying_otp',
            code: 'OTP_SUPERSEDED',
            message: 'A newer OTP request superseded this one during verification',
          });
          return { status: 'superseded' as const, error: 'OTP_SUPERSEDED' };
        }

        await this.prisma.otpRequest.updateMany({
          where: {
            tenantId,
            otpWindowId: activeWindow.id,
            status: 'pending',
          },
          data: { status: 'responded', respondedAt: new Date() },
        });
      }

      if (legacyOtpId) {
        await this.prisma.otpRequest.update({
          where: { id: legacyOtpId },
          data: { status: 'responded', respondedAt: new Date() },
        });
      }

      await this.prisma.upstreamSession.update({
        where: { id: pending.id },
        data: {
          status: 'active',
          cookieEnc: this.sessionEnvelope(client),
          lastVerifiedAt: new Date(),
          expiresAt: this.nextSessionExpiry(),
        },
      });

      const report = await this.scrapeAll(
        tenantId,
        client,
        {
          clients: true,
          packages: true,
          areas: true,
          loginHistory: false,
        },
        runId,
      );
      await this.markUpdated(tenantId, report);
      await this.persistJob(tenantId, report);

      if (report.errors.length > 0) {
        await this.syncStatus.fail(runId, tenantId, {
          step: 'uploading',
          code: 'SCRAPE_PARTIAL',
          message: 'Some data could not be synced',
          detail: report.errors,
        });
      } else {
        await this.syncStatus.finish(runId, tenantId, report);
      }

      await this.prisma.automationJob
        .create({
          data: {
            tenantId,
            type: 'upstream_otp_login',
            status: report.errors.length ? 'failed' : 'completed',
            payload: JSON.stringify({ at: new Date().toISOString(), report }),
            finishedAt: new Date(),
          },
        })
        .catch(() => undefined);

      return { status: 'completed' as const, report };
    } catch (error) {
      const message = (error as Error).message;
      const status = (error as { status?: number })?.status ?? null;
      const upstreamBody = (error as { body?: unknown })?.body ?? null;
      const mapped = this.mapError(error, 'verifying_otp');

      if (mapped.code === 'UPSTREAM_LOCKED') {
        await this.syncStatus.lockPanel(tenantId, 24);
      }

      if (activeWindow) {
        if (
          mapped.code === 'HTTP_511' ||
          mapped.code === 'OTP_422' ||
          mapped.code === 'UPSTREAM_LOCKED'
        ) {
          await this.otpWindows.fail(activeWindow.id, mapped.message);
        } else {
          // Transient failure: return the window to pending so a retry (or a
          // second SMS) can still use it until the 5-minute window expires.
          const released = await this.otpWindows.release(activeWindow.id);
          if (!released) {
            await this.otpWindows.fail(activeWindow.id, mapped.message);
          }
        }
      }

      await this.syncStatus.fail(runId, tenantId, mapped);

      // Persist the failure — including the upstream validation body — so the
      // exact reason is visible without server logs.
      await this.prisma.automationJob
        .create({
          data: {
            tenantId,
            type: 'upstream_otp_login',
            status: 'failed',
            lastError: message,
            payload: JSON.stringify({
              at: new Date().toISOString(),
              error: message,
              status,
              body: upstreamBody,
              code: mapped.code,
            }),
            finishedAt: new Date(),
          },
        })
        .catch(() => undefined);

      this.logger.warn(`completeLoginAndSync failed: ${message}`);
      return { status: 'failed' as const, error: message, code: mapped.code };
    } finally {
      this.busy.delete(tenantId);
    }
  }

  /** Scrapes packages, areas, clients (+ optional login history). */
  private async scrapeAll(
    tenantId: string,
    client: TriangleClient,
    scope: { clients: boolean; packages: boolean; areas: boolean; loginHistory: boolean },
    runId?: string | null,
  ): Promise<SyncReport> {
    const report: SyncReport = {
      status: 'completed',
      lastUpdatedAt: null,
      packages: { fetched: 0, created: 0, updated: 0 },
      areas: { fetched: 0, created: 0, updated: 0 },
      clients: { fetched: 0, created: 0, updated: 0, archived: 0 },
      loginHistory: { fetched: 0, created: 0 },
      errors: [],
    };

    // Upstream reconciliation: only archive local clients when BOTH the area
    // list and the complete per-area client scan succeeded. This prevents a
    // partial/empty API response from archiving live clients.
    const seenClientIds = new Set<string>();
    const scannedAreaIds = new Set<string>();
    const fetchedByArea = new Map<string, number>();
    let areaScanOk = false;
    let clientScanOk = true;

    if (runId) {
      await this.syncStatus.step(
        runId,
        'scraping',
        'Scraping data from upstream...',
        40,
      );
    }

    if (scope.packages) {
      try {
        const { rows: list } = extractList(await client.getSetupPackages());
        report.packages.fetched = list.length;
        for (const item of list) {
          const name = str(item.package_name ?? item.name ?? item.title);
          if (!name) continue;
          const upstreamId = str(item.id ?? item.uid);
          const price = toPaisa(
            item.r_triangle_price ??
              item.package_base_price ??
              item.price ??
              item.monthly_price ??
              item.amount ??
              item.rate,
          );
          const speed =
            Number(item.bandwidth ?? item.speed ?? item.speed_mbps) || null;

          const existing = await this.prisma.package.findFirst({
            where: { tenantId, name },
            select: { id: true },
          });

          if (existing) {
            await this.prisma.package.update({
              where: { id: existing.id },
              data: {
                ...(upstreamId ? { upstreamId } : {}),
                ...(price !== null ? { upstreamPrice: price } : {}),
                ...(speed !== null ? { speedMbps: speed } : {}),
              },
            });
            report.packages.updated += 1;
          } else {
            await this.prisma.package.create({
              data: {
                tenantId,
                name,
                upstreamId: upstreamId || null,
                upstreamPrice: price ?? 0n,
                speedMbps: speed ?? undefined,
              },
            });
            report.packages.created += 1;
          }
        }
      } catch (error) {
        const message = (error as Error).message;
        report.errors.push(`packages: ${message}`);
        await this.syncStatus.recordError(tenantId, runId ?? null, {
          step: 'scraping',
          code: 'PACKAGES_SYNC',
          message,
        });
      }
    }

    if (scope.areas) {
      try {
        // Upstream "Network Overview": one row per area with all counters.
        const { rows } = extractList(await client.getAreaSummary());

        report.areas.fetched = rows.length;
        for (const item of rows) {
          const name = str(item.area_name ?? item.name ?? item.title);
          if (!name) continue;
          const upstreamId = str(item.area_id ?? item.id ?? item.uid);
          const district = str(item.district_name ?? item.district);
          const thana = str(item.upazila_name ?? item.thana_name ?? item.thana ?? item.thane);

          const existing = await this.prisma.area.findFirst({
            where: {
              tenantId,
              OR: [
                ...(upstreamId ? [{ upstreamId }] : []),
                { name },
              ],
            },
            select: { id: true },
          });

          const area = existing
            ? await this.prisma.area.update({
                where: { id: existing.id },
                data: {
                  name,
                  upstreamId: upstreamId || undefined,
                  district: district || undefined,
                  thana: thana || undefined,
                },
              })
            : await this.prisma.area.create({
                data: {
                  tenantId,
                  name,
                  upstreamId: upstreamId || null,
                  district: district || null,
                  thana: thana || null,
                },
              });

          if (existing) report.areas.updated += 1;
          else report.areas.created += 1;

          // Point-in-time Network Overview row for this area.
          await this.prisma.areaSnapshot.create({
            data: {
              tenantId,
              areaId: area.id,
              areaName: name,
              upstreamAreaId: upstreamId || null,
              total: Number(item.total_customers ?? 0) || 0,
              active: Number(item.active ?? 0) || 0,
              online: Number(item.online ?? 0) || 0,
              offline: Number(item.offline ?? 0) || 0,
              expired: Number(item.expired ?? 0) || 0,
              inactive: Number(item.inactive ?? 0) || 0,
            },
          });
        }
        areaScanOk = true;
      } catch (error) {
        const message = (error as Error).message;
        report.errors.push(`areas: ${message}`);
        await this.syncStatus.recordError(tenantId, runId ?? null, {
          step: 'scraping',
          code: 'AREAS_SYNC',
          message,
        });
      }
    }

    if (runId) {
      await this.syncStatus.step(
        runId,
        'uploading',
        'Uploading data to software...',
        70,
      );
    }

    if (scope.clients) {
      try {
        const areaRows = await this.prisma.area.findMany({
          where: { tenantId, upstreamId: { not: null } },
          select: { id: true, upstreamId: true, name: true },
        });
        let fetched = 0;

        // Fetch the client list per area (the upstream /clients endpoint only
        // returns area summaries, not individual clients).
        for (const areaRow of areaRows) {
          scannedAreaIds.add(areaRow.id);
          let areaFetched = 0;
          let page = 1;
          let lastPage = 1;

          do {
            const { rows: list, lastPage: lp } = extractList(
              await client.getClientsByArea(areaRow.upstreamId as string, page, 100),
            );
            lastPage = lp;
            fetched += list.length;
            areaFetched += list.length;

            for (const item of list) {
            const upstreamId = str(item.id ?? item.uid ?? item.client_id);
            // Panel UUID is required by the recharge API (POST /clients/recharge/{uuid}).
            const upstreamUuid = str(item.uuid) || null;
            const displayName = str(
              item.contact_name ??
                item.customer_name ??
                item.client_name ??
                item.full_name ??
                item.PPPOE_username ??
                item.pppoe_username ??
                item.name ??
                item.username,
            );
            const mobile = str(
              item.client_mobile ??
                item.customer_mobile ??
                item.mobile ??
                item.phone ??
                item.phone_number ??
                item.contact_number,
            );
            const pppoe = str(
              item.PPPOE_username ??
                item.pppoe_username ??
                item.username ??
                item.pppoe ??
                item.pppoe_user,
            );
            const ipAddress = str(item.ip ?? item.ip_address ?? item.client_ip);
            const areaName = str(item.area_name ?? item.area);
            const packageName = str(item.package_name ?? item.package ?? item.plan);

            // Some upstream area responses contain summary rows instead of
            // client rows. They have no client id, name, mobile or PPPoE user;
            // importing them creates unusable "Unknown" clients.
            if (
              (!upstreamId && !upstreamUuid) ||
              (!displayName && !mobile && !pppoe)
            ) {
              clientScanOk = false;
              report.errors.push(
                `clients: skipped a malformed row in area ${areaRow.name}`,
              );
              continue;
            }
            const name = displayName || pppoe || mobile;

            const rawStatus = Number(item.client_status ?? 0);
            const mappedStatus =
              rawStatus === 1
                ? 'active'
                : rawStatus === 2
                  ? 'inactive'
                  : rawStatus > 2
                    ? 'expired'
                    : null;

            const expireRaw = str(item.expire_date ?? item.expiry_date);
            const expireAt =
              expireRaw && !Number.isNaN(new Date(expireRaw).getTime())
                ? new Date(expireRaw)
                : null;

            const area = areaName
              ? await this.prisma.area.findFirst({
                  where: { tenantId, name: areaName },
                  select: { id: true },
                })
              : null;
            const pkg = packageName
              ? await this.prisma.package.findFirst({
                  where: { tenantId, name: packageName },
                  select: { id: true, name: true },
                })
              : null;

            // Prefer the stable upstream id. Multiple upstream clients can
            // share a mobile number, so a broad id-or-mobile lookup merges
            // distinct clients into one local record. Mobile is only a
            // fallback for legacy rows/clients that have no upstream id.
            const byUpstreamId = upstreamId
              ? await this.prisma.client.findFirst({
                  where: { tenantId, upstreamId },
                  select: { id: true, upstreamId: true, status: true },
                })
              : null;
            const existing =
              byUpstreamId ??
              (mobile
                ? await this.prisma.client.findFirst({
                    where: {
                      tenantId,
                      mobile,
                      OR: [{ upstreamId: null }, { upstreamId: '' }],
                    },
                    select: { id: true, upstreamId: true, status: true },
                  })
                : null);

            if (existing) {
              await this.prisma.client.update({
                where: { id: existing.id },
                data: {
                  name,
                  ...(mobile ? { mobile } : {}),
                  upstreamId: upstreamId || existing.upstreamId,
                  ...(upstreamUuid ? { upstreamUuid } : {}),
                  ...(pppoe ? { pppoeUsername: pppoe } : {}),
                  ...(ipAddress ? { ipAddress } : {}),
                  areaId: area?.id ?? areaRow.id,
                  ...(mappedStatus
                    ? { status: mappedStatus }
                    : existing.status === 'archived'
                      ? { status: 'active' }
                      : {}),
                  isOnline: Boolean(item.is_online),
                  ...(item.is_online ? { lastSeenAt: new Date() } : {}),
                },
              });

              if (pkg) {
                const subscription = await this.prisma.subscription.findFirst({
                  where: { clientId: existing.id, status: 'active' },
                  select: {
                    id: true,
                    packageId: true,
                    package: { select: { name: true } },
                  },
                });
                if (subscription) {
                  const packageChanged = subscription.packageId !== pkg.id;
                  await this.prisma.subscription.update({
                    where: { id: subscription.id },
                    data: {
                      ...(expireAt ? { expireAt } : {}),
                      ...(packageChanged
                        ? { packageId: pkg.id, upstreamSyncedAt: new Date() }
                        : {}),
                    },
                  });
                  if (packageChanged) {
                    await this.prisma.packageChangeEvent
                      .create({
                        data: {
                          tenantId,
                          clientId: existing.id,
                          eventType: 'sync_detected',
                          fromPackageName: subscription.package?.name ?? null,
                          toPackageName: pkg.name,
                          source: 'upstream_sync',
                          metadata: JSON.stringify({
                            upstreamPackageName: packageName,
                            localPackageId: pkg.id,
                          }),
                        },
                      })
                      .catch(() => undefined);
                  }
                } else {
                  await this.prisma.subscription.create({
                    data: {
                      clientId: existing.id,
                      packageId: pkg.id,
                      startAt: new Date(),
                      expireAt,
                      status: 'active',
                    },
                  });
                }
              }

              seenClientIds.add(existing.id);
              report.clients.updated += 1;
            } else {
              const paymentCode = await this.generatePaymentCode(tenantId);
              const created = await this.prisma.client.create({
                data: {
                  tenantId,
                  publicId: `TRG-SYNC-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
                  paymentCode,
                  upstreamId: upstreamId || null,
                  upstreamUuid,
                  name,
                  mobile: mobile || '',
                  areaId: area?.id ?? areaRow.id,
                  pppoeUsername: pppoe || null,
                  ipAddress: ipAddress || null,
                  status: mappedStatus ?? 'active',
                  isOnline: Boolean(item.is_online),
                  lastSeenAt: item.is_online ? new Date() : null,
                },
                select: { id: true },
              });

              await this.prisma.upstreamEntityMap.upsert({
                where: {
                  tenantId_entityType_upstreamId: {
                    tenantId,
                    entityType: 'client',
                    upstreamId: upstreamId || created.id,
                  },
                },
                update: { localId: created.id },
                create: {
                  tenantId,
                  entityType: 'client',
                  upstreamId: upstreamId || created.id,
                  localId: created.id,
                },
              });

              if (pkg) {
                await this.prisma.subscription.create({
                  data: {
                    clientId: created.id,
                    packageId: pkg.id,
                    startAt: new Date(),
                    expireAt,
                    status: 'active',
                  },
                });
              }

              seenClientIds.add(created.id);
              report.clients.created += 1;
            }

            if (scope.loginHistory && upstreamId) {
              try {
                const history = asList(await client.getLoginHistory(upstreamId));
                report.loginHistory.fetched += history.length;
                const local = await this.prisma.client.findFirst({
                  where: { tenantId, upstreamId },
                  select: { id: true },
                });
                if (local) {
                  for (const entry of history) {
                    const loginAt = new Date(
                      str(entry.login_at ?? entry.timestamp ?? entry.time) || Date.now(),
                    );
                    if (!Number.isNaN(loginAt.getTime())) {
                      await this.prisma.loginHistory
                        .create({
                          data: {
                            tenantId,
                            clientId: local.id,
                            upstreamId,
                            loginAt,
                            ip: str(entry.ip) || null,
                          },
                        })
                        .catch(() => undefined);
                      report.loginHistory.created += 1;
                    }
                  }
                }
              } catch {
                // Login history is optional; ignore per-client failures.
              }
            }
            }

            page += 1;
          } while (page <= Math.min(lastPage, 100));

          fetchedByArea.set(areaRow.id, areaFetched);
        }

        report.clients.fetched = fetched;
      } catch (error) {
        clientScanOk = false;
        const message = (error as Error).message;
        report.errors.push(`clients: ${message}`);
        await this.syncStatus.recordError(tenantId, runId ?? null, {
          step: 'uploading',
          code: 'CLIENTS_SYNC',
          message,
        });
      }
    }

    if (
      scope.areas &&
      areaScanOk &&
      clientScanOk &&
      scannedAreaIds.size > 0 &&
      seenClientIds.size > 0
    ) {
      try {
        await this.reconcileArchivedClients(
          tenantId,
          [...scannedAreaIds],
          [...seenClientIds],
          fetchedByArea,
          report,
        );
      } catch (error) {
        this.logger.warn(
          `Upstream client archiving skipped: ${(error as Error).message}`,
        );
      }
    }

    return report;
  }

  /**
   * Keeps the local database in step with upstream: clients that were not
   * returned by a complete upstream scan are moved to the Archive list instead
   * of being deleted. Archived rows (and their invoices/payments) are kept.
   */
  private async reconcileArchivedClients(
    tenantId: string,
    scannedAreaIds: string[],
    seenClientIds: string[],
    fetchedByArea: Map<string, number>,
    report: SyncReport,
  ) {
    const localClients = await this.prisma.client.findMany({
      where: {
        tenantId,
        areaId: { in: scannedAreaIds },
        upstreamId: { not: null },
        status: { notIn: ['removed', 'archived'] },
      },
      select: { id: true, areaId: true },
    });
    if (!localClients.length) return;

    const localByArea = new Map<string, number>();
    for (const client of localClients) {
      if (!client.areaId) continue;
      localByArea.set(client.areaId, (localByArea.get(client.areaId) ?? 0) + 1);
    }

    // A completely empty area response is far more likely to be an upstream
    // failure than a real bulk deletion, so keep everything untouched.
    for (const [areaId, count] of localByArea) {
      if (count > 0 && (fetchedByArea.get(areaId) ?? 0) === 0) {
        this.logger.warn(
          `Upstream archiving skipped: area ${areaId} returned zero clients`,
        );
        return;
      }
    }

    // Never archive a large share of the tenant from one scan.
    if (seenClientIds.length < Math.ceil(localClients.length * 0.8)) {
      this.logger.warn(
        `Upstream archiving skipped: only ${seenClientIds.length}/${localClients.length} clients returned`,
      );
      return;
    }

    const seen = new Set(seenClientIds);
    const missing = localClients.filter((client) => !seen.has(client.id));
    if (!missing.length) return;

    const archived = await this.prisma.client.updateMany({
      where: {
        tenantId,
        id: { in: missing.map((client) => client.id) },
        status: { notIn: ['removed', 'archived'] },
      },
      data: { status: 'archived', isOnline: false },
    });

    if (!archived.count) return;

    report.clients.archived = (report.clients.archived ?? 0) + archived.count;
    await this.prisma.auditLog
      .create({
        data: {
          tenantId,
          actorId: null,
          action: 'client.upstream_archive',
          entityType: 'client',
          entityId: 'upstream_sync',
          after: JSON.stringify({
            count: archived.count,
            returned: seenClientIds.length,
            local: localClients.length,
          }),
        },
      })
      .catch(() => undefined);
    this.logger.log(
      `Archived ${archived.count} client(s) missing from upstream`,
    );
  }

  /**
   * Processes queued recharge jobs by calling the verified panel endpoint:
   *   POST /api/v1/clients/recharge/{uuid}  body: { days, comment }
   * The panel calculates the amount itself — we only send the day count.
   */
  async processRechargeJobs(tenantId: string): Promise<{
    processed: number;
    succeeded: number;
    failed: number;
    errors: string[];
  }> {
    const busyKey = `api:${tenantId}`;
    if (this.busy.has(busyKey)) {
      return { processed: 0, succeeded: 0, failed: 0, errors: ['API_WORKER_BUSY'] };
    }
    this.busy.add(busyKey);
    try {
      return await this.processRechargeJobsUnlocked(tenantId);
    } finally {
      this.busy.delete(busyKey);
    }
  }

  private async processRechargeJobsUnlocked(tenantId: string): Promise<{
    processed: number;
    succeeded: number;
    failed: number;
    errors: string[];
  }> {
    const result = { processed: 0, succeeded: 0, failed: 0, errors: [] as string[] };

    // SAFETY GUARD: the API worker must never run while AI mode is active.
    const mode = await this.executionMode.getMode(tenantId);
    if (mode !== 'api') {
      result.errors.push(`MODE_NOT_API (current: ${mode})`);
      return result;
    }

    const { username, password } = this.credentials;
    if (!username || !password) {
      result.errors.push('TRIANGLE credentials not configured');
      return result;
    }

    const jobs = await this.prisma.rechargeJob.findMany({
      where: { tenantId, status: 'queued' },
      orderBy: { createdAt: 'asc' },
      take: 20,
      select: {
        id: true,
        clientId: true,
        durationDays: true,
        amount: true,
        idempotencyKey: true,
        client: { select: { upstreamUuid: true, upstreamId: true } },
      },
    });

    if (!jobs.length) return result;

    let client: TriangleClient | null = null;
    const activeClient = this.newClient();
    activeClient.restoreCredentials(username, password);
    if (await this.activateLatestSession(tenantId, activeClient)) {
      client = activeClient;
    }

    if (!client) {
      // Auto-login is safe here because a recharge is actually waiting. This
      // starts the OTP window once; subsequent ticks reuse the pending login
      // until the OTP arrives (or the login cooldown expires).
      const loginClient = this.newClient();
      try {
        const loginResult =
          this.loginMode() === 'browser'
            ? await this.ensureBrowserSession(tenantId, loginClient, null, {
                trigger: 'auto',
              })
            : await this.ensureSession(tenantId, loginClient, null, {
                trigger: 'auto',
              });
        if (loginResult !== 'ok') {
          result.errors.push(
            loginResult === 'otp_required'
              ? 'OTP_REQUIRED — auto login started; queued jobs will run after OTP'
              : loginResult === 'failed'
                ? 'AUTO_LOGIN_FAILED — browser login failed; see error logs for details'
                : 'LOGIN_COOLDOWN — waiting before the next auto login',
          );
          return result;
        }
        client = loginClient;
      } catch (error) {
        result.errors.push(`AUTO_LOGIN_FAILED: ${(error as Error).message}`);
        return result;
      }
    }

    if (!client) return result;
    const rechargeClient = client;

    for (const job of jobs) {
      // Re-check immediately before every recharge: a switch to AI must stop
      // the API worker even in the middle of a batch.
      if ((await this.executionMode.getMode(tenantId)) !== 'api') {
        result.errors.push('MODE_CHANGED_TO_AI');
        break;
      }

      result.processed += 1;
      const uuid = job.client?.upstreamUuid;
      const days = job.durationDays;
      if (!uuid || !days) {
        await this.prisma.rechargeJob.update({
          where: { id: job.id },
          data: { status: 'failed', attempts: { increment: 1 }, lastError: 'Missing uuid or durationDays' },
        });
        result.failed += 1;
        result.errors.push(`${job.id}: missing uuid/durationDays`);
        continue;
      }
      try {
        const response = (await rechargeClient.recharge(uuid, days, `job:${job.idempotencyKey}`)) as
          | { success?: boolean; message?: string }
          | string;
        const ok =
          typeof response === 'object' && response !== null
            ? response.success !== false
            : true;
        if (!ok) throw new Error((response as { message?: string })?.message ?? 'recharge rejected');

        await this.prisma.rechargeJob.update({
          where: { id: job.id },
          data: {
            status: 'completed',
            attempts: { increment: 1 },
            upstreamRef:
              typeof response === 'object' && response !== null
                ? String((response as { message?: string }).message ?? 'recharge completed')
                : 'recharge completed',
          },
        });
        result.succeeded += 1;
      } catch (error) {
        const message = (error as Error).message;
        const transient =
          error instanceof SessionExpiredError ||
          (error as { name?: string })?.name === 'AbortError' ||
          (!('status' in (error as object)) && !message.includes('insufficient'));
        await this.prisma.rechargeJob.update({
          where: { id: job.id },
          data: {
            status: transient ? 'queued' : 'failed',
            attempts: { increment: 1 },
            lastError: message,
          },
        });
        result.failed += 1;
        result.errors.push(`${job.id}: ${message}`);
      }
    }
    return result;
  }

  /**
   * Create/activate a client on the Triangle panel. Used right after a local
   * client is created so both systems stay in step.
   */
  async provisionClient(
    tenantId: string,
    input: {
      name: string;
      mobile: string;
      pppoeUsername: string;
      pppoePassword: string;
      areaUpstreamId: string;
      packageUpstreamId: string;
      monthlyBillPaisa: number;
    },
  ): Promise<{ upstreamUuid: string; upstreamId: string | null }> {
    const client = this.newClient();
    const activated = await this.activateLatestSession(tenantId, client);
    if (!activated) {
      throw new Error(
        'UPSTREAM_SESSION_REQUIRED: refresh/OTP the upstream session before provisioning',
      );
    }
    const { username, password } = this.credentials;
    client.restoreCredentials(username, password);

    const response = await client.createClientImmediate({
      client_id: input.pppoeUsername,
      client_password: input.pppoePassword,
      package_id: input.packageUpstreamId,
      package_base_price: Math.max(0, Math.round(input.monthlyBillPaisa / 100)),
      contact_name: input.name,
      client_mobile: input.mobile,
      area_id: input.areaUpstreamId,
    });

    const record =
      response && typeof response === 'object'
        ? (response as Record<string, unknown>)
        : {};
    if (record.success === false) {
      throw new Error(
        String(record.message ?? record.payload ?? 'Upstream client creation failed'),
      );
    }
    const payload =
      record.payload && typeof record.payload === 'object'
        ? (record.payload as Record<string, unknown>)
        : record;
    const data =
      payload.data && typeof payload.data === 'object'
        ? (payload.data as Record<string, unknown>)
        : payload;

    const upstreamUuid = str(data.uuid ?? data.client_uuid);
    if (!upstreamUuid) {
      throw new Error('UPSTREAM_CREATE_NO_UUID: panel did not return a client uuid');
    }

    return {
      upstreamUuid,
      upstreamId: str(data.id ?? data.client_id) || null,
    };
  }

  /**
   * Read-only upstream snapshot used by the package-change request modal and
   * verification worker. It never mutates the upstream panel.
   */
  async getUpstreamClientPackage(tenantId: string, clientId: string) {
    const local = await this.prisma.client.findFirst({
      where: { id: clientId, tenantId },
      select: {
        id: true,
        upstreamId: true,
        upstreamUuid: true,
        pppoeUsername: true,
        area: { select: { upstreamId: true } },
      },
    });
    if (!local?.area?.upstreamId) return null;

    const { username, password } = this.credentials;
    const client = this.newClient();
    const activated = await this.activateLatestSession(tenantId, client);
    if (!activated) return null;
    client.restoreCredentials(username, password);

    try {
      let page = 1;
      while (page <= 20) {
        const { rows, lastPage } = extractList(
          await client.getClientsByArea(local.area.upstreamId, page, 100),
        );
        for (const item of rows) {
          const uuid = str(item.uuid);
          const upstreamId = str(item.id ?? item.uid ?? item.client_id);
          const matches =
            (local.upstreamUuid && uuid === local.upstreamUuid) ||
            (local.upstreamId && upstreamId === local.upstreamId) ||
            (local.pppoeUsername &&
              str(item.PPPOE_username ?? item.pppoe_username ?? item.username) ===
                local.pppoeUsername);
          if (!matches) continue;

          return {
            packageName: str(
              item.package_name ?? item.package ?? item.plan ?? item.package_title,
            ) || null,
            upstreamPackageId: str(
              item.package_id ?? item.packageId ?? item.package_uuid,
            ) || null,
            expireDate: str(item.expire_date ?? item.expiry_date) || null,
            capturedAt: new Date().toISOString(),
          };
        }
        if (page >= lastPage) break;
        page += 1;
      }
    } catch (error) {
      this.logger.warn(
        `Package snapshot failed for client ${clientId}: ${(error as Error).message}`,
      );
    }
    return null;
  }

  /**
   * AI-mode recharge worker.
   *
   * SAFETY GUARD: refuses to run unless the persisted mode is exactly "ai"
   * (re-checked immediately before every single recharge).
   */
  async processAiRechargeJobs(tenantId: string): Promise<{
    processed: number;
    succeeded: number;
    failed: number;
    errors: string[];
  }> {
    const result = { processed: 0, succeeded: 0, failed: 0, errors: [] as string[] };

    if ((await this.executionMode.getMode(tenantId)) !== 'ai') {
      result.errors.push('MODE_NOT_AI');
      return result;
    }

    // SAFETY: LLM plan must never execute without an operational key. Jobs
    // stay queued (not failed) so they resume after the admin renews the plan.
    const startingPlan = await this.aiPlan.getPlan(tenantId);
    if (startingPlan === 'llm') {
      const check = await this.aiPlan.validateKey(tenantId);
      if (check.status !== 'ok') {
        result.errors.push(`LLM_UNAVAILABLE (${check.status})`);
        this.logger.warn(`AI recharge paused: LLM ${check.status} — ${check.message}`);
        return result;
      }
    }

    if (this.busy.has(`ai:${tenantId}`)) {
      result.errors.push('AI_WORKER_BUSY');
      return result;
    }
    this.busy.add(`ai:${tenantId}`);

    try {
      const jobs = await this.prisma.rechargeJob.findMany({
        where: { tenantId, status: 'queued' },
        orderBy: { createdAt: 'asc' },
        take: 5,
        select: {
          id: true,
          durationDays: true,
          idempotencyKey: true,
          createdAt: true,
          payment: { select: { paidAt: true } },
          client: {
            select: { upstreamUuid: true, pppoeUsername: true, name: true },
          },
        },
      });

      const { username, password } = this.credentials;

      for (const job of jobs) {
        // Re-check right before acting (mode may have changed meanwhile).
        if ((await this.executionMode.getMode(tenantId)) !== 'ai') {
          result.errors.push('MODE_CHANGED_TO_API');
          break;
        }

        // Re-read per job: an earlier job may have auto-failed over to LLM.
        let activePlan = await this.aiPlan.getPlan(tenantId);
        if (activePlan === 'llm') {
          const check = await this.aiPlan.validateKey(tenantId);
          if (check.status !== 'ok') {
            result.errors.push(`LLM_UNAVAILABLE (${check.status})`);
            break;
          }
        }

        result.processed += 1;

        const uuid = job.client?.upstreamUuid;
        const panelUsername = job.client?.pppoeUsername ?? job.client?.name;
        const days = job.durationDays;
        if (!uuid || !panelUsername || !days) {
          await this.prisma.rechargeJob.update({
            where: { id: job.id },
            data: {
              status: 'failed',
              attempts: { increment: 1 },
              lastError: 'Missing uuid / username / durationDays',
            },
          });
          result.failed += 1;
          continue;
        }

        // New upstream clients have no expire date yet. Allow the first
        // recharge to start from today, but only for recent payments; older
        // payments need an operator to verify them in the panel first.
        const referenceAt = job.payment?.paidAt ?? job.createdAt;
        const firstRechargeAllowed = isWithinFirstRechargeWindow(
          new Date(referenceAt),
        );
        const firstRechargeBlockedReason = firstRechargeAllowed
          ? undefined
          : `payment is older than ${FIRST_RECHARGE_WINDOW_DAYS} days; verify and recharge manually in the upstream panel`;

        let browserSession: BrowserSessionState | undefined;
        let activeSession: StoredSession | null = null;
        const probe = this.newClient();
        probe.restoreCredentials(username, password);
        const activated = await this.activateLatestSession(tenantId, probe);
        if (activated) {
          activeSession = activated.session;
          browserSession = {
            accessToken: activated.accessToken,
            refreshToken: activated.refreshToken,
            trustedBrowserTokens: activated.trustedBrowserTokens,
            cookies: activated.cookies,
          };
        }

        const window = await this.otpWindows.start(tenantId, { trigger: 'auto' });
        const startedAt = new Date();

        try {
          const { details, login } = await browserRecharge({
            baseUrl: this.credentials.baseUrl,
            username,
            password,
            uuid,
            panelUsername,
            days,
            firstRechargeStartAt: firstRechargeAllowed
              ? dhakaDateString()
              : undefined,
            firstRechargeBlockedReason,
            headless: this.config.get<string>('PLAYWRIGHT_HEADLESS') !== 'false',
            timeoutMs: 300_000,
            session: browserSession,
            getOtp: () => this.waitForOtpFromDb(tenantId, startedAt),
            onProgress: async (step, message) => {
              this.logger.log(`[AI recharge ${job.id}] ${step}: ${message}`);
            },
            fallback: {
              // Only this callback may switch the persisted plan. It happens
              // once, is audited, and the same browser session continues.
              onUiChanged: async ({ step, error }) => {
                if (activePlan === 'llm') return true;

                const outcome = await this.aiPlan.failoverToLlm(tenantId, {
                  jobId: job.id,
                  step,
                  error,
                });
                activePlan = 'llm';

                await this.prisma.rechargeJob
                  .update({
                    where: { id: job.id },
                    data: {
                      lastError: `UI_CHANGED@${step}: auto-switched to LLM fallback`,
                    },
                  })
                  .catch(() => undefined);

                if (outcome.status !== 'ok') {
                  this.logger.warn(
                    `[AI recharge ${job.id}] failover blocked: LLM ${outcome.status} — ${outcome.message}`,
                  );
                  return false;
                }

                this.logger.warn(
                  `[AI recharge ${job.id}] upstream UI changed at ${step}; continuing via LLM`,
                );
                return true;
              },
              resolveElement: (request) =>
                this.aiPlan.resolveElement(tenantId, request),
              resolveValue: (request) => this.aiPlan.extractValue(tenantId, request),
            },
            // Last-moment guard before the irreversible click: master mode and
            // the plan used by this job must still match.
            assertExecutionAllowed: async () => {
              if ((await this.executionMode.getMode(tenantId)) !== 'ai') return false;
              return (await this.aiPlan.getPlan(tenantId)) === activePlan;
            },
          });

          if (activeSession && browserSession && login.reused) {
            // The browser may have refreshed/rotated the token pair during the
            // recharge. Keep the stored session in sync so the next recharge
            // can skip the OTP step.
            await this.prisma.upstreamSession
              .update({
                where: { id: activeSession.id },
                data: {
                  cookieEnc: this.sessionEnvelopeFromTokens(
                    login.accessToken,
                    login.refreshToken,
                    login.trustedBrowserTokens ??
                      browserSession.trustedBrowserTokens,
                    Object.keys(login.cookies).length
                      ? login.cookies
                      : browserSession.cookies,
                  ),
                  lastVerifiedAt: new Date(),
                  expiresAt: this.sessionReuseExpiry(activeSession.createdAt),
                },
              })
              .catch((error: Error) => {
                this.logger.warn(
                  `Could not persist reused upstream session: ${error.message}`,
                );
              });
          } else {
            if (activeSession) {
              await this.markSessionExpired(activeSession.id);
            }
            await this.prisma.upstreamSession.create({
              data: {
                tenantId,
                cookieEnc: this.sessionEnvelopeFromTokens(
                  login.accessToken,
                  login.refreshToken,
                  login.trustedBrowserTokens,
                  login.cookies,
                ),
                status: 'active',
                lastVerifiedAt: new Date(),
                expiresAt: this.nextSessionExpiry(),
              },
            });
          }

          await this.otpWindows.supersede(tenantId, 'ai_recharge_completed').catch(() => undefined);
          await this.prisma.rechargeJob.update({
            where: { id: job.id },
            data: {
              status: 'completed',
              attempts: { increment: 1 },
              lastError: null,
              upstreamRef: JSON.stringify({ ...details, plan: activePlan }).slice(0, 500),
            },
          });
          result.succeeded += 1;
        } catch (error) {
          const message = (error as Error).message;
          const uiChanged =
            error instanceof UpstreamUiChangedError ||
            /UPSTREAM_UI_CHANGED/.test(message);
          const llmBlocked =
            /LLM_UNAVAILABLE|LLM fallback unavailable|failover blocked|invalid_key|no_credit|rate_limited/i.test(
              message,
            );
          const manual =
            /UPSTREAM_EXPIRY_MISSING|FIRST_RECHARGE_START_INVALID/.test(message);
          const transient =
            !uiChanged &&
            (/OTP_NOT_RECEIVED|TIMEOUT|NETWORK|NO_RESPONSE|MODE_CHANGED/i.test(message) ||
              /ECONN|ENOTFOUND|EAI_AGAIN/i.test(message));
          const nextStatus = manual
            ? 'needs_manual'
            : llmBlocked
              ? 'queued'
              : transient
                ? 'queued'
                : 'failed';

          await this.prisma.rechargeJob.update({
            where: { id: job.id },
            data: {
              status: nextStatus,
              attempts: { increment: 1 },
              lastError: message.slice(0, 500),
            },
          });
          await this.otpWindows.fail(window.id, message).catch(() => undefined);
          result.failed += 1;
          result.errors.push(`${job.id}: ${message}`);
        }
      }
    } finally {
      this.busy.delete(`ai:${tenantId}`);
    }

    return result;
  }

  /**
   * Executes the panel's own Bulk Recharge endpoint with exact custom days.
   * If the 15-minute session is missing/expired, it starts the upstream OTP
   * login flow and waits for the forwarded OTP before sending the bulk call.
   */
  async bulkRecharge(
    tenantId: string,
    items: Array<{ uuid: string; days: number }>,
    onProgress?: (message: string) => Promise<void> | void,
  ): Promise<{ success: boolean; message: string }> {
    const { username, password } = this.credentials;
    if (!username || !password) {
      throw new BadRequestException('TRIANGLE credentials not configured');
    }
    if (!items.length) throw new BadRequestException('No clients selected');

    const client = this.newClient();
    client.restoreCredentials(username, password);
    await onProgress?.('Upstream session check হচ্ছে…');

    let activated = await this.activateLatestSession(tenantId, client);
    let ready = Boolean(activated) || Boolean(client.getAccessToken());

    if (!ready) {
      await onProgress?.(
        'Active session নেই — upstream OTP login শুরু হচ্ছে। OTP SMS forward করুন।',
      );
      const mode = this.loginMode();
      const state =
        mode === 'browser'
          ? await this.ensureBrowserSession(tenantId, client, null, {
              trigger: 'manual',
            })
          : await this.ensureSession(tenantId, client, null, {
              trigger: 'manual',
            });

      if (state === 'failed') {
        throw new BadRequestException(
          'Upstream login failed. Check the error logs.',
        );
      }

      if (state === 'ok') {
        ready = Boolean(client.getAccessToken());
      }

      if (!ready && mode !== 'browser' && state === 'otp_required') {
        // HTTP login is completed asynchronously by the SMS webhook. Wait
        // until the stored session becomes usable, then continue the same
        // bulk recharge without asking the operator to click again.
        const deadline = Date.now() + 5 * 60 * 1000;
        while (!ready && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          activated = await this.activateLatestSession(tenantId, client);
          ready = Boolean(activated) || Boolean(client.getAccessToken());
        }
      }

      if (!ready) {
        throw new BadRequestException(
          'OTP login সম্পন্ন হয়নি। OTP forward করে আবার Bulk Recharge করুন।',
        );
      }
    }

    await onProgress?.('Session active — bulk recharge পাঠানো হচ্ছে…');
    const response = await client.bulkRecharge(items);
    const record =
      response && typeof response === 'object'
        ? (response as Record<string, any>)
        : null;
    const success = record?.success !== false;
    const message = String(
      record?.message ??
        record?.payload?.message ??
        (success ? 'Bulk recharge completed' : 'Bulk recharge failed'),
    );
    if (!success) throw new BadRequestException(message);
    return { success, message };
  }

  async retryRechargeJob(actor: AuthUser, jobId: string) {
    const job = await this.prisma.rechargeJob.findFirst({
      where: { id: jobId, tenantId: actor.tenantId },
      select: {
        id: true,
        clientId: true,
        status: true,
        attempts: true,
        durationDays: true,
        upstreamRef: true,
        lastError: true,
        client: {
          select: {
            id: true,
            name: true,
            upstreamUuid: true,
            pppoeUsername: true,
          },
        },
        payment: { select: { id: true, status: true } },
      },
    });

    if (!job) throw new NotFoundException('Recharge job not found');
    if (job.status !== 'failed') {
      throw new BadRequestException(
        `Only failed recharge jobs can be retried (current: ${job.status})`,
      );
    }
    if (!job.client?.upstreamUuid) {
      throw new BadRequestException(
        'Client has no upstream UUID. Run an upstream sync before retrying.',
      );
    }
    if (!job.durationDays || job.durationDays < 1) {
      throw new BadRequestException(
        'Recharge duration is missing. Set the client billing amount/package first.',
      );
    }
    if (job.upstreamRef) {
      throw new BadRequestException(
        'This job already has an upstream reference. Verify the upstream panel before retrying.',
      );
    }
    if (job.payment && job.payment.status !== 'verified') {
      throw new BadRequestException('The linked payment is not verified.');
    }

    const mode = await this.executionMode.getMode(actor.tenantId);
    if (mode === 'ai' && (await this.aiPlan.getPlan(actor.tenantId)) === 'llm') {
      const status = await this.aiPlan.getStatus(actor.tenantId);
      if (!status.hasKey) {
        throw new BadRequestException(
          'AI plan is LLM but no LLM API key is configured. Switch to API or Playwright, or save a valid LLM key before retrying.',
        );
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      // Conditional update prevents two operators from retrying the same job.
      const claimed = await tx.rechargeJob.updateMany({
        where: { id: jobId, tenantId: actor.tenantId, status: 'failed' },
        data: { status: 'queued', lastError: null },
      });
      if (claimed.count === 0) {
        throw new ConflictException(
          'Recharge job is no longer failed. Refresh and try again.',
        );
      }

      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          actorId: actor.id,
          action: 'recharge.retry',
          entityType: 'recharge_job',
          entityId: jobId,
          after: JSON.stringify({
            previousStatus: job.status,
            previousError: job.lastError,
            attempts: job.attempts,
            clientId: job.clientId,
          }),
        },
      });

      return tx.rechargeJob.findUniqueOrThrow({
        where: { id: jobId },
        select: {
          id: true,
          status: true,
          attempts: true,
          lastError: true,
          durationDays: true,
          createdAt: true,
        },
      });
    });

    return { success: true, job: updated };
  }

  /** Records the last successful sync time for status display. */
  private async markUpdated(tenantId: string, report: SyncReport) {
    const now = new Date().toISOString();
    report.lastUpdatedAt = now;
    await this.prisma.setting
      .upsert({
        where: { tenantId_key: { tenantId, key: 'upstream_last_sync_at' } },
        update: { value: now },
        create: { tenantId, key: 'upstream_last_sync_at', value: now },
      })
      .catch(() => undefined);
  }

  private async generatePaymentCode(tenantId: string): Promise<string> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const code = String(1000 + Math.floor(Math.random() * 9000));
      const existing = await this.prisma.client.findUnique({
        where: { tenantId_paymentCode: { tenantId, paymentCode: code } },
        select: { id: true },
      });
      if (!existing) return code;
    }
    throw new BadRequestException('Could not allocate a payment code');
  }

  private async persistJob(tenantId: string, report: SyncReport) {
    await this.prisma.automationJob
      .create({
        data: {
          tenantId,
          type: 'upstream_sync',
          status: report.errors.length ? 'failed' : 'completed',
          payload: JSON.stringify(report),
          finishedAt: new Date(),
        },
      })
      .catch((error) => this.logger.warn(`Failed to store sync job: ${error.message}`));
  }

  private async startAutoSyncIfEnabled() {
    const enabled = this.config.get<string>('UPSTREAM_AUTO_SYNC') === 'true';
    if (!enabled) return;
    if (this.autoTimer) return;

    const rawInterval = Number(this.config.get<string>('UPSTREAM_AUTO_SYNC_INTERVAL_MINUTES'));
    // Default: 4 times a day (every 6 hours). Override with the env var.
    const intervalMinutes = Number.isFinite(rawInterval) && rawInterval >= 1 ? rawInterval : 360;

    this.logger.log(`Upstream auto sync enabled — every ${intervalMinutes} minute(s)`);

    this.autoTimer = setInterval(async () => {
      const tenants = await this.prisma.tenant.findMany({
        where: { status: 'active' },
        select: { id: true },
      });
      for (const tenant of tenants) {
        try {
          const report = await this.sync(tenant.id, {}, { trigger: 'auto' });
          if (report.status === 'completed') {
            await this.processRechargeJobs(tenant.id).catch((error) =>
              this.logger.warn(`Auto recharge failed for ${tenant.id}: ${(error as Error).message}`),
            );
          }
        } catch (error) {
          this.logger.warn(`Auto sync failed for ${tenant.id}: ${(error as Error).message}`);
        }
      }
    }, intervalMinutes * 60 * 1000);

    this.autoTimer.unref();
  }

  /**
   * Runs upstream sync at fixed wall-clock times (e.g. 08:00 and 20:00).
   * Configure with UPSTREAM_SYNC_TIMES="08:00,20:00". Times are interpreted in
   * the process local timezone; if UPSTREAM_SYNC_TZ is set it is used for the
   * comparison via Intl. Each time slot runs at most once per calendar day.
   * This does not replace the interval-based scheduler above — both can run.
   */
  private startScheduledTimesSync() {
    const raw = this.config.get<string>('UPSTREAM_SYNC_TIMES') || '';
    const times = raw
      .split(',')
      .map((value) => value.trim())
      .filter((value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value));

    if (!times.length) return;
    if (this.scheduledTimer) return;

    const timeZone = this.config.get<string>('UPSTREAM_SYNC_TZ') || undefined;
    const pad = (value: number) => String(value).padStart(2, '0');
    const slotKey = (dateKey: string, time: string) => `${dateKey}@${time}`;

    this.logger.log(`Upstream scheduled sync enabled — ${times.join(', ')} (${timeZone ?? 'local time'})`);

    this.scheduledTimer = setInterval(async () => {
      try {
        const now = new Date();
        const parts = new Intl.DateTimeFormat('en-GB', {
          timeZone,
          hour: '2-digit',
          minute: '2-digit',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hourCycle: 'h23',
        }).formatToParts(now);
        const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
        const hhmm = `${part('hour')}:${part('minute')}`;
        const dateKey = `${part('year')}-${part('month')}-${part('day')}`;

        for (const time of times) {
          if (hhmm !== time) continue;
          const key = slotKey(dateKey, time);
          if (this.scheduledRunDates.get(time) === key) continue;
          this.scheduledRunDates.set(time, key);

          const tenants = await this.prisma.tenant.findMany({
            where: { status: 'active' },
            select: { id: true },
          });
          for (const tenant of tenants) {
            try {
              const report = await this.sync(tenant.id, {}, { trigger: 'auto' });
              this.logger.log(
                `Scheduled sync ${time} for ${tenant.id}: ${report.status} (clients ${report.clients.fetched} fetched)`,
              );
              // After a successful scrape, run any queued recharge jobs using
              // the session we just established (OTP already handled above).
              if (report.status === 'completed') {
                try {
                  const recharge = await this.processRechargeJobs(tenant.id);
                  this.logger.log(
                    `Scheduled recharge jobs for ${tenant.id}: ${recharge.succeeded}/${recharge.processed} succeeded`,
                  );
                } catch (error) {
                  this.logger.warn(
                    `Scheduled recharge failed for ${tenant.id}: ${(error as Error).message}`,
                  );
                }
              }
            } catch (error) {
              this.logger.warn(`Scheduled sync failed for ${tenant.id}: ${(error as Error).message}`);
            }
          }
        }
      } catch (error) {
        this.logger.warn(`Scheduled sync tick failed: ${(error as Error).message}`);
      }
    }, 60_000);

    this.scheduledTimer.unref();
  }
}
