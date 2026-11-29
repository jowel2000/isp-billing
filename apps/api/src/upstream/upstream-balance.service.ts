import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TriangleClient } from '@isp/adapter-triangle';
import { decryptString } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../auth/types/auth-user';

export interface UpstreamBalanceState {
  amountPaisa: number | null;
  currency: 'BDT';
  capturedAt: string | null;
  lastCheckedAt: string | null;
  source: string | null;
  status:
    | 'ok'
    | 'cached'
    | 'not_connected'
    | 'session_expired'
    | 'unparsed'
    | 'error';
  message?: string;
  balanceKey?: string | null;
}

interface BalanceEnvelope {
  cookies: Record<string, string>;
  challengeToken: string | null;
  browserToken: string | null;
  accessToken: string | null;
  refreshToken: string | null;
}

const KEY_BALANCE = 'upstream_balance_json';
const KEY_CHECKED = 'upstream_balance_checked_at';
const KEY_ERROR = 'upstream_balance_error';

function parseAmount(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 && value < 1_000_000_000
      ? value
      : null;
  }
  if (typeof value !== 'string') return null;

  const cleaned = value
    .replace(/(?:BDT|Tk\.?|Taka|৳)/gi, '')
    .replace(/,/g, '')
    .trim();
  const match = cleaned.match(/-?\d+(?:\.\d{1,2})?/);
  if (!match) return null;
  const number = Number(match[0]);
  return Number.isFinite(number) && number >= 0 && number < 1_000_000_000
    ? number
    : null;
}

function balanceKeyScore(key: string): number {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  let score = 0;

  if (
    [
      'availablebalance',
      'currentbalance',
      'walletbalance',
      'mainbalance',
      'balance',
      'creditbalance',
      'availablecredit',
    ].includes(normalized)
  ) {
    score = 100;
  } else if (normalized.includes('balance') || normalized.includes('wallet')) {
    score = 50;
  } else if (normalized.includes('credit')) {
    score = 20;
  }

  if (
    /total|history|recharge|due|payable|cost|price|limit|minimum|maximum|used|bonus/.test(
      normalized,
    )
  ) {
    score -= 200;
  }

  return score;
}

/**
 * Extracts a wallet balance from the upstream dashboard without depending on
 * one exact schema. The panel has changed its response shape before, so the
 * parser prefers balance-like keys and falls back to a formatted-string scan.
 */
export function extractUpstreamBalance(payload: unknown): {
  amountPaisa: number;
  balanceKey: string;
} | null {
  const candidates: Array<{
    amount: number;
    score: number;
    key: string;
    depth: number;
  }> = [];

  const walk = (node: unknown, key: string, depth: number) => {
    if (depth > 8 || candidates.length > 500) return;

    if (node && typeof node === 'object' && !Array.isArray(node)) {
      for (const [childKey, childValue] of Object.entries(
        node as Record<string, unknown>,
      )) {
        walk(childValue, childKey, depth + 1);
      }
      return;
    }

    if (Array.isArray(node)) {
      if (node.length > 0 && node.length <= 20) {
        walk(node[0], key, depth + 1);
      }
      return;
    }

    const score = balanceKeyScore(key);
    if (score <= 0) return;

    const amount = parseAmount(node);
    if (amount === null) return;

    candidates.push({ amount, score, key, depth });
  };

  walk(payload, '', 0);

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score || a.depth - b.depth);
    const best = candidates[0];
    return {
      amountPaisa: Math.round(best.amount * 100),
      balanceKey: best.key,
    };
  }

  // Last resort: a formatted string anywhere in the dashboard payload.
  if (typeof payload === 'string') {
    const match = payload.match(
      /(?:available\s*balance|current\s*balance|wallet\s*balance|balance)\s*[:=]?\s*(?:BDT|Tk\.?|৳)?\s*([0-9,]+(?:\.\d{1,2})?)/i,
    );
    if (match?.[1]) {
      const amount = parseAmount(match[1]);
      if (amount !== null) {
        return {
          amountPaisa: Math.round(amount * 100),
          balanceKey: 'formatted_balance',
        };
      }
    }
  }

  return null;
}

@Injectable()
export class UpstreamBalanceService {
  private readonly logger = new Logger('UpstreamBalance');

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async getCached(tenantId: string): Promise<UpstreamBalanceState> {
    const rows = await this.prisma.setting.findMany({
      where: {
        tenantId,
        key: { in: [KEY_BALANCE, KEY_CHECKED, KEY_ERROR] },
      },
      select: { key: true, value: true },
    });
    const map = new Map(rows.map((row) => [row.key, row.value]));

    let amountPaisa: number | null = null;
    let capturedAt: string | null = null;
    let source: string | null = null;
    let balanceKey: string | null = null;

    const raw = map.get(KEY_BALANCE);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        amountPaisa =
          typeof parsed.amountPaisa === 'number' ? parsed.amountPaisa : null;
        capturedAt = typeof parsed.capturedAt === 'string' ? parsed.capturedAt : null;
        source = typeof parsed.source === 'string' ? parsed.source : null;
        balanceKey = typeof parsed.balanceKey === 'string' ? parsed.balanceKey : null;
      } catch {
        // Ignore a corrupt cache; the next refresh replaces it.
      }
    }

    const error = map.get(KEY_ERROR) || null;
    const lastCheckedAt = map.get(KEY_CHECKED) ?? null;

    return {
      amountPaisa,
      currency: 'BDT',
      capturedAt,
      lastCheckedAt,
      source,
      status: amountPaisa !== null ? 'cached' : error ? 'error' : 'not_connected',
      ...(error ? { message: error } : {}),
      balanceKey,
    };
  }

  /** Stores a balance discovered during a normal upstream sync. */
  async captureFromDashboard(tenantId: string, payload: unknown) {
    const extracted = extractUpstreamBalance(payload);
    if (!extracted) {
      await this.writeCheckState(tenantId, 'Balance key not found in dashboard');
      return null;
    }

    const capturedAt = new Date().toISOString();
    await this.prisma.setting.upsert({
      where: { tenantId_key: { tenantId, key: KEY_BALANCE } },
      update: {
        value: JSON.stringify({
          amountPaisa: extracted.amountPaisa,
          currency: 'BDT',
          capturedAt,
          source: 'upstream_dashboard',
          balanceKey: extracted.balanceKey,
        }),
      },
      create: {
        tenantId,
        key: KEY_BALANCE,
        value: JSON.stringify({
          amountPaisa: extracted.amountPaisa,
          currency: 'BDT',
          capturedAt,
          source: 'upstream_dashboard',
          balanceKey: extracted.balanceKey,
        }),
      },
    });

    await this.writeCheckState(tenantId, '');
    return { amountPaisa: extracted.amountPaisa, capturedAt, balanceKey: extracted.balanceKey };
  }

  /**
   * Manual refresh for the dashboard widget. Reuses the stored session and
   * never starts an OTP login; an expired session is reported so the admin can
   * use the normal top-bar Refresh flow.
   */
  async refresh(actor: AuthUser): Promise<UpstreamBalanceState> {
    const cached = await this.getCached(actor.tenantId);

    const session = await this.prisma.upstreamSession.findFirst({
      where: { tenantId: actor.tenantId, status: 'active' },
      orderBy: { createdAt: 'desc' },
    });

    if (!session?.cookieEnc) {
      await this.writeCheckState(
        actor.tenantId,
        'No active upstream session. Use the top Refresh button.',
      );
      return {
        ...cached,
        status: 'not_connected',
        lastCheckedAt: new Date().toISOString(),
        message: 'No active upstream session',
      };
    }

    const envelope = this.parseEnvelope(session.cookieEnc);
    const baseUrl = (
      this.config.get<string>('TRIANGLE_BASE_URL') || 'https://lisp.triangle.com.bd'
    ).replace(/\/+$/, '');

    const client = new TriangleClient({
      baseUrl,
      requestsPerMinute: 5,
      timeoutMs: 15_000,
    });
    client.restoreSession(envelope.cookies);
    client.restoreOtpChallenge(envelope.challengeToken, envelope.browserToken);
    client.restoreAuthTokens(envelope.accessToken, envelope.refreshToken);

    try {
      const dashboard = await client.getDashboard();
      const extracted = extractUpstreamBalance(dashboard);

      if (!extracted) {
        const message =
          'Upstream dashboard replied, but no balance value was found';
        await this.writeCheckState(actor.tenantId, message);
        this.logger.warn(message);
        await this.audit(actor, 'upstream.balance.refresh', {
          status: 'unparsed',
          amountPaisa: cached.amountPaisa,
        });
        return {
          ...cached,
          status: 'unparsed',
          lastCheckedAt: new Date().toISOString(),
          message,
        };
      }

      const capturedAt = new Date().toISOString();
      await this.prisma.setting.upsert({
        where: {
          tenantId_key: { tenantId: actor.tenantId, key: KEY_BALANCE },
        },
        update: {
          value: JSON.stringify({
            amountPaisa: extracted.amountPaisa,
            currency: 'BDT',
            capturedAt,
            source: 'upstream_dashboard',
            balanceKey: extracted.balanceKey,
          }),
        },
        create: {
          tenantId: actor.tenantId,
          key: KEY_BALANCE,
          value: JSON.stringify({
            amountPaisa: extracted.amountPaisa,
            currency: 'BDT',
            capturedAt,
            source: 'upstream_dashboard',
            balanceKey: extracted.balanceKey,
          }),
        },
      });
      await this.writeCheckState(actor.tenantId, '');

      await this.prisma.upstreamSession
        .update({
          where: { id: session.id },
          data: { lastVerifiedAt: new Date() },
        })
        .catch(() => undefined);

      await this.audit(actor, 'upstream.balance.refresh', {
        status: 'ok',
        amountPaisa: extracted.amountPaisa,
        balanceKey: extracted.balanceKey,
      });

      return {
        amountPaisa: extracted.amountPaisa,
        currency: 'BDT',
        capturedAt,
        lastCheckedAt: capturedAt,
        source: 'upstream_dashboard',
        status: 'ok',
        balanceKey: extracted.balanceKey,
      };
    } catch (error) {
      const message = (error as Error).message || 'Balance refresh failed';
      const sessionExpired = /401|unauthorized|session|expired|login/i.test(message);
      await this.writeCheckState(actor.tenantId, message.slice(0, 300));
      this.logger.warn(`Balance refresh failed: ${message}`);

      await this.audit(actor, 'upstream.balance.refresh', {
        status: sessionExpired ? 'session_expired' : 'error',
        message: message.slice(0, 300),
      });

      return {
        ...cached,
        status: sessionExpired ? 'session_expired' : 'error',
        lastCheckedAt: new Date().toISOString(),
        message: sessionExpired
          ? 'Upstream session expired. Use the top Refresh button to log in again.'
          : message.slice(0, 300),
      };
    }
  }

  private parseEnvelope(cookieEnc: string): BalanceEnvelope {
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

  private async writeCheckState(tenantId: string, error: string) {
    const checkedAt = new Date().toISOString();
    await this.prisma.$transaction([
      this.prisma.setting.upsert({
        where: { tenantId_key: { tenantId, key: KEY_CHECKED } },
        update: { value: checkedAt },
        create: { tenantId, key: KEY_CHECKED, value: checkedAt },
      }),
      this.prisma.setting.upsert({
        where: { tenantId_key: { tenantId, key: KEY_ERROR } },
        update: { value: error.slice(0, 300) },
        create: { tenantId, key: KEY_ERROR, value: error.slice(0, 300) },
      }),
    ]);
  }

  private async audit(actor: AuthUser, action: string, after: unknown) {
    await this.prisma.auditLog
      .create({
        data: {
          tenantId: actor.tenantId,
          actorId: actor.id,
          action,
          entityType: 'upstream',
          entityId: 'balance',
          after: JSON.stringify(after),
        },
      })
      .catch(() => undefined);
  }
}
