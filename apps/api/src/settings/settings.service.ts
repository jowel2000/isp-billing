import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../auth/types/auth-user';
import { decryptString, encryptString } from '../common/crypto';
import { UpdateAutoRechargeDto } from './dto/update-auto-recharge.dto';
import { UpdateBkashSettingsDto } from './dto/update-bkash-settings.dto';
import { UpdateBrandingDto } from './dto/update-branding.dto';
import { UpdatePaymentDto } from './dto/update-payment.dto';
import { UpdateSmsDto } from './dto/update-sms.dto';
import { UpdateTaxDto } from './dto/update-tax.dto';

interface BkashCredentials {
  apiBaseUrl?: string;
  appKey?: string;
  appSecret?: string;
  username?: string;
  password?: string;
  environment?: 'sandbox' | 'live';
  apiEnabled?: boolean;
  webhookSecret?: string;
  webhookEnabled?: boolean;
}

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async getTax(tenantId: string) {
    const existing = await this.prisma.taxSetting.findUnique({ where: { tenantId } });
    if (existing) return existing;

    return this.prisma.taxSetting.create({
      data: { tenantId, enabled: false, rateBps: 500, inclusive: false, label: 'VAT' },
    });
  }

  async updateTax(actor: AuthUser, dto: UpdateTaxDto) {
    const updated = await this.prisma.taxSetting.upsert({
      where: { tenantId: actor.tenantId },
      update: {
        enabled: dto.enabled,
        rateBps: dto.rateBps,
        inclusive: dto.inclusive,
        label: dto.label ?? 'VAT',
      },
      create: {
        tenantId: actor.tenantId,
        enabled: dto.enabled,
        rateBps: dto.rateBps,
        inclusive: dto.inclusive,
        label: dto.label ?? 'VAT',
      },
    });

    await this.audit(actor, 'settings.tax.update', updated.id, dto);
    return updated;
  }

  async getPayment(tenantId: string) {
    const gateways = await this.prisma.paymentGateway.findMany({
      where: { tenantId },
      orderBy: { type: 'asc' },
    });
    return gateways.map((gateway) => this.toPaymentResponse(gateway));
  }

  async updatePayment(actor: AuthUser, dto: UpdatePaymentDto) {
    const type = dto.type ?? 'bkash';
    const existing = await this.prisma.paymentGateway.findFirst({
      where: { tenantId: actor.tenantId, type },
    });

    const data: any = {
      type,
      isActive: dto.isActive,
      merchantActive:
        dto.merchantActive ?? existing?.merchantActive ?? Boolean(existing?.merchantNumber),
      personalActive:
        dto.personalActive ?? existing?.personalActive ?? Boolean(existing?.personalNumber),
    };

    if (dto.merchantNumber !== undefined) {
      data.merchantNumber = dto.merchantNumber || null;
    }
    if (dto.merchantLabel !== undefined) {
      data.label = dto.merchantLabel;
    } else if (dto.label !== undefined) {
      data.label = dto.label;
    }
    if (dto.merchantInstructions !== undefined) {
      data.instructions = dto.merchantInstructions;
    } else if (dto.instructions !== undefined) {
      data.instructions = dto.instructions;
    }
    if (dto.personalNumber !== undefined) {
      data.personalNumber = dto.personalNumber || null;
    }
    if (dto.personalLabel !== undefined) {
      data.personalLabel = dto.personalLabel;
    }
    if (dto.personalInstructions !== undefined) {
      data.personalInstructions = dto.personalInstructions;
    }

    const gateway = existing
      ? await this.prisma.paymentGateway.update({ where: { id: existing.id }, data })
      : await this.prisma.paymentGateway.create({
          data: {
            id: `${actor.tenantId}-${type}`,
            tenantId: actor.tenantId,
            type,
            isActive: dto.isActive,
            merchantActive: dto.merchantActive ?? Boolean(dto.merchantNumber),
            personalActive: dto.personalActive ?? Boolean(dto.personalNumber),
            merchantNumber: dto.merchantNumber ?? null,
            label: dto.merchantLabel ?? dto.label ?? `${type} Merchant`,
            instructions:
              dto.merchantInstructions ??
              dto.instructions ??
              'Send Money and submit the reference.',
            personalNumber: dto.personalNumber ?? null,
            personalLabel: dto.personalLabel ?? `${type} Personal`,
            personalInstructions:
              dto.personalInstructions ??
              'Send Money to this number and submit the reference.',
          },
        });

    await this.audit(actor, 'settings.payment.update', gateway.id, {
      type,
      isActive: dto.isActive,
      merchantActive: gateway.merchantActive,
      personalActive: gateway.personalActive,
    });

    return this.toPaymentResponse(gateway);
  }

  private toPaymentResponse(gateway: {
    id: string;
    type: string;
    merchantNumber: string | null;
    label: string | null;
    instructions: string | null;
    merchantActive: boolean;
    personalNumber: string | null;
    personalLabel: string | null;
    personalInstructions: string | null;
    personalActive: boolean;
    isActive: boolean;
    updatedAt: Date;
  }) {
    return {
      id: gateway.id,
      type: gateway.type,
      merchantNumber: gateway.merchantNumber,
      label: gateway.label,
      instructions: gateway.instructions,
      merchantActive: gateway.merchantActive,
      personalNumber: gateway.personalNumber,
      personalLabel: gateway.personalLabel,
      personalInstructions: gateway.personalInstructions,
      personalActive: gateway.personalActive,
      isActive: gateway.isActive,
      updatedAt: gateway.updatedAt,
    };
  }

  /** bKash-only API + webhook settings. Secrets are never returned. */
  async getBkash(tenantId: string) {
    const gateway = await this.prisma.paymentGateway.findFirst({
      where: { tenantId, type: 'bkash' },
      select: { id: true, credentialsEnc: true, isActive: true, updatedAt: true },
    });
    const credentials = this.readBkashCredentials(gateway?.credentialsEnc);

    return {
      id: gateway?.id ?? null,
      apiBaseUrl: credentials.apiBaseUrl ?? '',
      environment: credentials.environment ?? 'sandbox',
      enabled: Boolean(credentials.apiEnabled),
      hasAppKey: Boolean(credentials.appKey),
      hasAppSecret: Boolean(credentials.appSecret),
      hasUsername: Boolean(credentials.username),
      hasPassword: Boolean(credentials.password),
      webhookUrl: this.bkashWebhookUrl(tenantId),
      hasWebhookSecret: Boolean(credentials.webhookSecret),
      webhookSecretHint: credentials.webhookSecret
        ? `••••${credentials.webhookSecret.slice(-4)}`
        : null,
      webhookEnabled: Boolean(credentials.webhookEnabled),
      webhookStatus:
        credentials.webhookEnabled && credentials.webhookSecret
          ? 'configured'
          : 'not_configured',
      updatedAt: gateway?.updatedAt ?? null,
    };
  }

  async updateBkash(actor: AuthUser, dto: UpdateBkashSettingsDto) {
    const existing = await this.prisma.paymentGateway.findFirst({
      where: { tenantId: actor.tenantId, type: 'bkash' },
    });
    const current = this.readBkashCredentials(existing?.credentialsEnc);

    const credentials: BkashCredentials = {
      apiBaseUrl: dto.apiBaseUrl?.trim() || current.apiBaseUrl || '',
      appKey: dto.appKey?.trim() || current.appKey || '',
      appSecret: dto.appSecret || current.appSecret || '',
      username: dto.username?.trim() || current.username || '',
      password: dto.password || current.password || '',
      environment: dto.environment ?? current.environment ?? 'sandbox',
      apiEnabled: dto.enabled ?? current.apiEnabled ?? false,
      webhookSecret: dto.webhookSecret || current.webhookSecret || '',
      webhookEnabled: dto.webhookEnabled ?? current.webhookEnabled ?? false,
    };
    const enabled = Boolean(credentials.apiEnabled);

    const missing: string[] = [];
    if (enabled) {
      if (!credentials.apiBaseUrl) missing.push('API Base URL');
      if (!credentials.appKey) missing.push('App Key');
      if (!credentials.appSecret) missing.push('App Secret');
      if (!credentials.username) missing.push('Username');
      if (!credentials.password) missing.push('Password');
    }
    if (credentials.webhookEnabled && !credentials.webhookSecret) {
      missing.push('Webhook Secret');
    }
    if (missing.length) {
      throw new BadRequestException(
        `bKash চালু করতে প্রয়োজন: ${missing.join(', ')}`,
      );
    }

    if (
      credentials.apiBaseUrl &&
      !/^https?:\/\//i.test(credentials.apiBaseUrl)
    ) {
      throw new BadRequestException(
        'API Base URL অবশ্যই http:// বা https:// দিয়ে শুরু হতে হবে',
      );
    }

    const data = {
      type: 'bkash',
      credentialsEnc: encryptString(JSON.stringify(credentials)),
      label: existing?.label ?? 'bKash Merchant',
      instructions:
        existing?.instructions ??
        'bKash Merchant-এ Send Money / Payment করে reference submit করুন।',
      merchantNumber: existing?.merchantNumber ?? null,
      merchantActive: existing?.merchantActive ?? false,
      personalNumber: existing?.personalNumber ?? null,
      personalLabel: existing?.personalLabel ?? 'bKash Personal',
      personalInstructions:
        existing?.personalInstructions ??
        'bKash Personal-এ Send Money করে reference submit করুন।',
      personalActive: existing?.personalActive ?? false,
    };

    const gateway = existing
      ? await this.prisma.paymentGateway.update({
          where: { id: existing.id },
          data,
        })
      : await this.prisma.paymentGateway.create({
          data: {
            id: `${actor.tenantId}-bkash`,
            tenantId: actor.tenantId,
            ...data,
          },
        });

    await this.audit(actor, 'settings.bkash.update', gateway.id, {
      enabled,
      environment: credentials.environment,
      hasAppKey: Boolean(credentials.appKey),
      hasAppSecret: Boolean(credentials.appSecret),
      hasUsername: Boolean(credentials.username),
      hasPassword: Boolean(credentials.password),
      hasWebhookSecret: Boolean(credentials.webhookSecret),
      webhookEnabled: credentials.webhookEnabled,
    });

    return this.getBkash(actor.tenantId);
  }

  /** Public bKash webhook: verifies the shared secret and logs a safe summary. */
  async handleBkashWebhook(
    tenantId: string,
    secret: string | null | undefined,
    payload: unknown,
  ) {
    const gateway = await this.prisma.paymentGateway.findFirst({
      where: { tenantId, type: 'bkash' },
      select: { id: true, credentialsEnc: true },
    });
    if (!gateway) {
      throw new UnauthorizedException('bKash webhook is not configured');
    }
    const credentials = this.readBkashCredentials(gateway.credentialsEnc);
    if (
      !credentials.webhookEnabled ||
      !credentials.webhookSecret ||
      !secret ||
      !this.secureEqual(secret, credentials.webhookSecret)
    ) {
      throw new UnauthorizedException('Invalid bKash webhook secret');
    }

    const body =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {};
    const pick = (value: unknown) =>
      typeof value === 'string' || typeof value === 'number'
        ? String(value).slice(0, 200)
        : null;

    await this.prisma.auditLog
      .create({
        data: {
          tenantId,
          action: 'bkash.webhook.received',
          entityType: 'payment_gateway',
          entityId: gateway.id,
          after: JSON.stringify({
            keys: Object.keys(body).slice(0, 20),
            trxID: pick(body.trxID ?? body.trxId),
            paymentID: pick(body.paymentID ?? body.paymentId),
            amount: pick(body.amount),
            status: pick(body.status ?? body.transactionStatus),
            reference: pick(body.reference ?? body.merchantInvoiceNumber),
          }),
        },
      })
      .catch(() => undefined);

    return { received: true };
  }

  private readBkashCredentials(
    encrypted: string | null | undefined,
  ): BkashCredentials {
    if (!encrypted) return {};
    try {
      const parsed = JSON.parse(decryptString(encrypted));
      return parsed && typeof parsed === 'object'
        ? (parsed as BkashCredentials)
        : {};
    } catch {
      return {};
    }
  }

  private bkashWebhookUrl(tenantId: string) {
    const configured =
      this.config.get<string>('PUBLIC_API_URL') ||
      this.config.get<string>('CORS_ORIGIN') ||
      `http://localhost:${this.config.get<string>('PORT') || 3001}`;
    const base = configured.replace(/\/+$/, '');
    const apiBase = base.endsWith('/api/v1') ? base : `${base}/api/v1`;
    return `${apiBase}/webhooks/bkash/${tenantId}`;
  }

  private secureEqual(left: string, right: string) {
    const a = createHash('sha256').update(left).digest();
    const b = createHash('sha256').update(right).digest();
    return timingSafeEqual(a, b);
  }

  async getSms(tenantId: string) {
    const gateways = await this.prisma.smsGateway.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'asc' },
    });

    return gateways.map((gateway) => ({
      id: gateway.id,
      provider: gateway.provider,
      apiEndpoint: gateway.apiEndpoint,
      senderId: gateway.senderId,
      isActive: gateway.isActive,
      hasApiKey: Boolean(gateway.credentialsEnc),
      updatedAt: gateway.updatedAt,
    }));
  }

  async updateSms(actor: AuthUser, dto: UpdateSmsDto) {
    const existing = await this.prisma.smsGateway.findFirst({
      where: { tenantId: actor.tenantId, provider: dto.provider },
    });

    const data = {
      apiEndpoint: dto.apiEndpoint ?? null,
      senderId: dto.senderId ?? null,
      isActive: dto.isActive,
      credentialsEnc: dto.apiKey ? encryptString(dto.apiKey) : existing?.credentialsEnc,
    };

    const gateway = existing
      ? await this.prisma.smsGateway.update({ where: { id: existing.id }, data })
      : await this.prisma.smsGateway.create({
          data: { tenantId: actor.tenantId, provider: dto.provider, ...data },
        });

    await this.audit(actor, 'settings.sms.update', gateway.id, {
      provider: dto.provider,
      isActive: dto.isActive,
      hasApiKey: Boolean(dto.apiKey) || Boolean(existing?.credentialsEnc),
    });

    return {
      id: gateway.id,
      provider: gateway.provider,
      apiEndpoint: gateway.apiEndpoint,
      senderId: gateway.senderId,
      isActive: gateway.isActive,
      hasApiKey: Boolean(gateway.credentialsEnc),
      updatedAt: gateway.updatedAt,
    };
  }

  async getAutoRecharge(tenantId: string) {
    const [enabled, threshold, smsAuto] = await this.prisma.$transaction([
      this.prisma.setting.findUnique({
        where: { tenantId_key: { tenantId, key: 'auto_recharge_enabled' } },
      }),
      this.prisma.setting.findUnique({
        where: {
          tenantId_key: { tenantId, key: 'auto_recharge_approval_threshold_paisa' },
        },
      }),
      this.prisma.setting.findUnique({
        where: { tenantId_key: { tenantId, key: 'sms_auto_recharge_enabled' } },
      }),
    ]);

    return {
      enabled: enabled?.value === 'true',
      approvalThresholdPaisa: Number(threshold?.value ?? 0),
      // Default ON for reference-matched bKash/Nagad/Rocket SMS.
      smsAutoRechargeEnabled: smsAuto?.value !== 'false',
    };
  }

  async updateAutoRecharge(actor: AuthUser, dto: UpdateAutoRechargeDto) {
    const writes: any[] = [
      this.prisma.setting.upsert({
        where: {
          tenantId_key: { tenantId: actor.tenantId, key: 'auto_recharge_enabled' },
        },
        update: { value: dto.enabled ? 'true' : 'false' },
        create: {
          tenantId: actor.tenantId,
          key: 'auto_recharge_enabled',
          value: dto.enabled ? 'true' : 'false',
        },
      }),
      this.prisma.setting.upsert({
        where: {
          tenantId_key: {
            tenantId: actor.tenantId,
            key: 'auto_recharge_approval_threshold_paisa',
          },
        },
        update: { value: String(dto.approvalThresholdPaisa ?? 0) },
        create: {
          tenantId: actor.tenantId,
          key: 'auto_recharge_approval_threshold_paisa',
          value: String(dto.approvalThresholdPaisa ?? 0),
        },
      }),
    ];

    if (dto.smsAutoRechargeEnabled !== undefined) {
      writes.push(
        this.prisma.setting.upsert({
          where: {
            tenantId_key: {
              tenantId: actor.tenantId,
              key: 'sms_auto_recharge_enabled',
            },
          },
          update: { value: dto.smsAutoRechargeEnabled ? 'true' : 'false' },
          create: {
            tenantId: actor.tenantId,
            key: 'sms_auto_recharge_enabled',
            value: dto.smsAutoRechargeEnabled ? 'true' : 'false',
          },
        }),
      );
    }

    await this.prisma.$transaction(writes);

    await this.audit(actor, 'settings.auto_recharge.update', actor.tenantId, dto);
    return this.getAutoRecharge(actor.tenantId);
  }

  async getBranding(tenantId: string) {
    const rows = await this.prisma.setting.findMany({
      where: {
        tenantId,
        key: { in: ['brand_name', 'brand_logo'] },
      },
    });

    const name = rows.find((row) => row.key === 'brand_name')?.value;
    const logo = rows.find((row) => row.key === 'brand_logo')?.value;

    return {
      name: name || 'JR COMMUNICATION',
      logoDataUrl: logo || null,
    };
  }

  async getPublicBranding() {
    const tenant = await this.prisma.tenant.findFirst({
      orderBy: { createdAt: 'asc' },
    });

    if (!tenant) {
      return { name: 'JR COMMUNICATION', logoDataUrl: null };
    }

    const branding = await this.getBranding(tenant.id);
    return {
      name: branding.name || tenant.name || 'JR COMMUNICATION',
      logoDataUrl: branding.logoDataUrl,
    };
  }

  async updateBranding(actor: AuthUser, dto: UpdateBrandingDto) {
    const name = dto.name.trim();
    const logo = dto.logoDataUrl?.trim() ?? '';

    if (logo) {
      if (!/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,/i.test(logo)) {
        throw new BadRequestException('Logo must be a PNG, JPG, WebP or SVG image');
      }
      if (logo.length > 250_000) {
        throw new BadRequestException('Logo is too large; it will be resized automatically');
      }
    }

    await this.prisma.$transaction([
      this.prisma.setting.upsert({
        where: { tenantId_key: { tenantId: actor.tenantId, key: 'brand_name' } },
        update: { value: name },
        create: { tenantId: actor.tenantId, key: 'brand_name', value: name },
      }),
      this.prisma.setting.upsert({
        where: { tenantId_key: { tenantId: actor.tenantId, key: 'brand_logo' } },
        update: { value: logo },
        create: { tenantId: actor.tenantId, key: 'brand_logo', value: logo },
      }),
    ]);

    await this.audit(actor, 'settings.branding.update', actor.tenantId, {
      name,
      hasLogo: Boolean(logo),
    });

    return this.getBranding(actor.tenantId);
  }

  private async audit(actor: AuthUser, action: string, entityId: string, after: unknown) {
    await this.prisma.auditLog
      .create({
        data: {
          tenantId: actor.tenantId,
          actorId: actor.id,
          action,
          entityType: 'settings',
          entityId,
          after: JSON.stringify(after),
        },
      })
      .catch(() => undefined);
  }
}
