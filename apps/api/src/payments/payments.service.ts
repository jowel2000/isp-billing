import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@isp/db';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../auth/types/auth-user';
import { InvoicesService } from '../billing/invoices.service';
import { ExecutionModeService } from '../upstream/execution-mode.service';
import { ReferenceRechargeDto } from './dto/reference-recharge.dto';
import {
  CreatePaymentDto,
  ListPaymentsDto,
  MatchPaymentDto,
  PortalPaymentDto,
} from './dto/payment.dto';

/**
 * Marker stored on a RechargeJob when the payment is verified but the client
 * has no monthly bill/package price yet. The job stays in `needs_manual` and
 * is picked up automatically once billing is configured.
 */
const MONTHLY_BILL_NOT_SET =
  'MONTHLY_BILL_NOT_SET: Monthly bill set করা নেই — bill set করার পর Refresh করুন';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly invoicesService: InvoicesService,
    private readonly executionMode: ExecutionModeService,
  ) {}

  async list(actor: AuthUser, query: ListPaymentsDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const where: Prisma.PaymentWhereInput = {
      tenantId: actor.tenantId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.method ? { method: query.method } : {}),
      ...(query.clientId ? { clientId: query.clientId } : {}),
      ...(query.search
        ? {
            OR: [
              { trxId: { contains: query.search, mode: 'insensitive' } },
              { senderNumber: { contains: query.search } },
              { referenceCode: { contains: query.search, mode: 'insensitive' } },
              { client: { name: { contains: query.search, mode: 'insensitive' } } },
              { client: { publicId: { contains: query.search, mode: 'insensitive' } } },
              { client: { paymentCode: { contains: query.search } } },
              { client: { mobile: { contains: query.search } } },
              { client: { pppoeUsername: { contains: query.search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.payment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          client: { select: { id: true, name: true, publicId: true, paymentCode: true, mobile: true } },
          invoice: { select: { id: true, number: true, total: true, dueAmount: true } },
        },
      }),
      this.prisma.payment.count({ where }),
    ]);

    return { data: rows, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async create(actor: AuthUser, dto: CreatePaymentDto) {
    const client = await this.prisma.client.findFirst({
      where: { id: dto.clientId, tenantId: actor.tenantId },
    });
    if (!client) throw new NotFoundException('Client not found');

    if (dto.invoiceId) {
      await this.assertInvoice(actor.tenantId, client.id, dto.invoiceId);
    }

    try {
      const payment = await this.prisma.payment.create({
        data: {
          tenantId: actor.tenantId,
          clientId: client.id,
          invoiceId: dto.invoiceId,
          method: dto.method,
          provider: dto.provider ?? (dto.method === 'cash' ? 'cash' : 'bkash'),
          accountType: dto.accountType ?? 'manual',
          channel: 'manual',
          amount: dto.amountPaisa,
          trxId: dto.trxId || null,
          senderNumber: dto.senderNumber,
          referenceCode: dto.referenceCode ?? client.paymentCode ?? client.publicId,
          paidAt: dto.paidAt ? new Date(dto.paidAt) : new Date(),
          status: 'pending',
        },
      });

      await this.audit(actor, 'payment.create', payment.id, {
        clientId: client.id,
        method: dto.method,
        amount: dto.amountPaisa,
      });
      return payment;
    } catch (error) {
      if (isUniqueError(error)) {
        throw new ConflictException('This Trx ID has already been submitted');
      }
      throw error;
    }
  }

  async verify(
    actor: AuthUser,
    id: string,
    options: { forceQueue?: boolean } = {},
  ) {
    const payment = await this.prisma.payment.findFirst({
      where: { id, tenantId: actor.tenantId },
      include: {
        client: {
          include: {
            billingProfile: true,
            subscriptions: {
              where: { status: 'active' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              include: { package: true },
            },
          },
        },
        invoice: true,
      },
    });
    if (!payment) throw new NotFoundException('Payment not found');

    // Idempotent retry: a webhook/UI retry must not double-post the ledger.
    if (payment.status === 'verified') {
      const existingJob = await this.prisma.rechargeJob.findUnique({
        where: { idempotencyKey: `recharge:${payment.id}` },
      });
      return {
        payment,
        invoice: payment.invoice,
        rechargeJob: existingJob,
        idempotent: true,
      };
    }

    if (!['pending', 'unmatched'].includes(payment.status)) {
      throw new BadRequestException(`Payment is already ${payment.status}`);
    }

    const verifiedAt = new Date();
    // Atomic compare-and-set: only one concurrent verifier wins.
    const claimed = await this.prisma.payment.updateMany({
      where: {
        id,
        tenantId: actor.tenantId,
        status: { in: ['pending', 'unmatched'] },
      },
      data: {
        status: 'verified',
        verifiedBy: actor.id,
        verifiedAt,
      },
    });

    if (claimed.count === 0) {
      const current = await this.prisma.payment.findFirst({
        where: { id, tenantId: actor.tenantId },
        include: { invoice: true },
      });
      if (!current) throw new NotFoundException('Payment not found');
      if (current.status === 'verified') {
        const existingJob = await this.prisma.rechargeJob.findUnique({
          where: { idempotencyKey: `recharge:${current.id}` },
        });
        return {
          payment: current,
          invoice: current.invoice,
          rechargeJob: existingJob,
          idempotent: true,
        };
      }
      throw new BadRequestException(`Payment is already ${current.status}`);
    }

    const updated = await this.prisma.payment.findUniqueOrThrow({
      where: { id },
    });

    let invoice: any = null;
    if (payment.invoiceId) {
      invoice = await this.invoicesService.applyPayment(
        payment.invoiceId,
        Number(payment.amount),
      );
    }

    await this.postLedger(
      actor.tenantId,
      payment.id,
      '1000',
      '4000',
      Number(payment.amount),
      'payment',
      payment.id,
      payment.clientId,
    );

    const packageInfo = payment.client.subscriptions[0]?.package;
    const monthlyBill = Number(
      payment.client.billingProfile?.monthlyAmountOverride ??
        packageInfo?.localPrice ??
        0,
    );
    const dailyRate = monthlyBill > 0 ? Math.ceil(monthlyBill / 30) : 0;
    const days =
      dailyRate > 0 ? Math.ceil(Number(payment.amount) / dailyRate) : null;
    const upstreamCost =
      packageInfo && days
        ? Math.ceil((Number(packageInfo.upstreamPrice) / 30) * days)
        : 0;

    let rechargeJob: any = null;
    const autoRecharge = await this.isAutoRechargeEnabled(actor.tenantId);
    // Explicit SMS reference / manual match queues the job itself; the
    // SMS-specific kill switch is checked by the webhook before setting
    // forceQueue. Other payments still follow the global + client flags.
    const shouldAuto =
      Boolean(options.forceQueue) ||
      (autoRecharge && Boolean(payment.client.billingProfile?.autoRecharge));

    // Always keep a job row. When the monthly bill is missing, the row is the
    // visible note in Recharge History (Manual tab) and is resumed later.
    rechargeJob = await this.prisma.rechargeJob.upsert({
      where: { idempotencyKey: `recharge:${payment.id}` },
      update: {},
      create: {
        tenantId: actor.tenantId,
        clientId: payment.clientId,
        invoiceId: payment.invoiceId,
        paymentId: payment.id,
        packageId: packageInfo?.id,
        amount: payment.amount,
        durationDays: days,
        upstreamCostPaisa: upstreamCost,
        status: days ? (shouldAuto ? 'queued' : 'needs_manual') : 'needs_manual',
        lastError: days ? null : MONTHLY_BILL_NOT_SET,
        idempotencyKey: `recharge:${payment.id}`,
      },
    });

    // A reference-matched or manually matched SMS is an explicit intent to
    // recharge. Promote a previously parked job once the global auto-recharge
    // switch is on.
    if (
      days &&
      rechargeJob &&
      options.forceQueue &&
      rechargeJob.status === 'needs_manual'
    ) {
      rechargeJob = await this.prisma.rechargeJob.update({
        where: { id: rechargeJob.id },
        data: { status: 'queued', lastError: null },
      });
    }

    // SMS/bKash payments usually have no monthly invoice. Create a paid
    // receipt invoice so the operator can print it immediately after the
    // recharge is queued. Failure here must not undo a verified payment.
    if (!payment.invoiceId && rechargeJob && payment.channel === 'sms' && days) {
      try {
        invoice = await this.invoicesService.createRechargeReceipt({
          actor,
          clientId: payment.clientId,
          amountPaisa: Number(payment.amount),
          durationDays: days,
          packageName: packageInfo?.name ?? null,
          provider: payment.provider || payment.method,
          trxId: payment.trxId,
          referenceCode: payment.referenceCode,
          paidAt: payment.paidAt ?? payment.createdAt,
          paymentId: payment.id,
          rechargeJobId: rechargeJob.id,
        });
        updated.invoiceId = invoice.id;
        rechargeJob = { ...rechargeJob, invoiceId: invoice.id };
      } catch (error) {
        this.logger.warn(
          `Could not create recharge receipt for payment ${payment.id}: ${
            (error as Error).message
          }`,
        );
      }
    }

    await this.audit(actor, 'payment.verify', id, {
      amount: Number(payment.amount),
      rechargeQueued: rechargeJob?.status === 'queued',
      rechargeDays: days,
      rechargePendingBilling: rechargeJob?.status === 'needs_manual' && !days,
    });

    return { payment: updated, invoice, rechargeJob };
  }

  /**
   * Re-checks verified payments and pending recharge jobs after billing is
   * configured. Safe to call repeatedly: the per-payment idempotency key
   * prevents duplicate jobs, and already queued jobs are left untouched.
   */
  async resumePendingRecharges(actor: AuthUser, clientId?: string) {
    const tenantId = actor.tenantId;
    const scope = clientId ? { clientId } : {};
    const result = { queued: 0, pending: 0, skipped: 0, backfilled: 0 };
    const recent = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    // Existing notes created when a payment was verified without billing.
    const pendingJobs = await this.prisma.rechargeJob.findMany({
      where: {
        tenantId,
        ...scope,
        status: 'needs_manual',
        durationDays: null,
        lastError: { startsWith: 'MONTHLY_BILL_NOT_SET' },
      },
      orderBy: { createdAt: 'asc' },
      take: 100,
      include: {
        payment: true,
        client: {
          include: {
            billingProfile: true,
            subscriptions: {
              where: { status: 'active' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              include: { package: true },
            },
          },
        },
      },
    });

    for (const job of pendingJobs) {
      if (!job.payment || job.payment.status !== 'verified') {
        result.skipped += 1;
        continue;
      }
      const plan = this.rechargePlan(job.client, job.amount);
      if (!plan.days) {
        result.pending += 1;
        continue;
      }
      const updated = await this.prisma.rechargeJob.update({
        where: { id: job.id },
        data: {
          durationDays: plan.days,
          upstreamCostPaisa: plan.upstreamCost,
          packageId: plan.packageInfo?.id ?? job.packageId,
          status: 'queued',
          lastError: null,
        },
      });
      result.queued += 1;
      await this.createReceiptForResumedJob(actor, job.payment, updated, plan);
    }

    // Older verified payments that never got a job row (for example, before
    // this feature existed). Limit the window so ancient payments are not
    // recharged unexpectedly.
    const payments = await this.prisma.payment.findMany({
      where: {
        tenantId,
        status: 'verified',
        createdAt: { gte: recent },
        ...scope,
        rechargeJobs: { none: {} },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        client: {
          include: {
            billingProfile: true,
            subscriptions: {
              where: { status: 'active' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              include: { package: true },
            },
          },
        },
      },
    });

    for (const payment of payments) {
      const plan = this.rechargePlan(payment.client, payment.amount);
      const job = await this.prisma.rechargeJob.upsert({
        where: { idempotencyKey: `recharge:${payment.id}` },
        update: {},
        create: {
          tenantId,
          clientId: payment.clientId,
          invoiceId: payment.invoiceId,
          paymentId: payment.id,
          packageId: plan.packageInfo?.id,
          amount: payment.amount,
          durationDays: plan.days,
          upstreamCostPaisa: plan.upstreamCost,
          status: plan.days ? 'queued' : 'needs_manual',
          lastError: plan.days ? null : MONTHLY_BILL_NOT_SET,
          idempotencyKey: `recharge:${payment.id}`,
        },
      });
      result.backfilled += 1;
      if (plan.days) {
        result.queued += 1;
        await this.createReceiptForResumedJob(actor, payment, job, plan);
      } else {
        result.pending += 1;
      }
    }

    if (result.queued > 0 || result.backfilled > 0) {
      await this.audit(actor, 'payment.recharge_resume', clientId ?? 'all', result);
    }

    return result;
  }

  private rechargePlan(client: any, amountPaisa: bigint | number) {
    const packageInfo = client?.subscriptions?.[0]?.package ?? null;
    const monthlyBill = Number(
      client?.billingProfile?.monthlyAmountOverride ??
        packageInfo?.localPrice ??
        0,
    );
    const dailyRate = monthlyBill > 0 ? Math.ceil(monthlyBill / 30) : 0;
    const days = dailyRate > 0 ? Math.ceil(Number(amountPaisa) / dailyRate) : null;
    const upstreamCost =
      packageInfo && days
        ? Math.ceil((Number(packageInfo.upstreamPrice) / 30) * days)
        : 0;
    return { packageInfo, monthlyBill, dailyRate, days, upstreamCost };
  }

  private async createReceiptForResumedJob(
    actor: AuthUser,
    payment: any,
    job: any,
    plan: { packageInfo: any; days: number | null },
  ) {
    if (payment.channel !== 'sms') return;
    if (payment.invoiceId || job.invoiceId || !plan.days) return;
    try {
      await this.invoicesService.createRechargeReceipt({
        actor,
        clientId: payment.clientId,
        amountPaisa: Number(payment.amount),
        durationDays: plan.days,
        packageName: plan.packageInfo?.name ?? null,
        provider: payment.provider || payment.method,
        trxId: payment.trxId,
        referenceCode: payment.referenceCode,
        paidAt: payment.paidAt ?? payment.createdAt,
        paymentId: payment.id,
        rechargeJobId: job.id,
      });
    } catch (error) {
      this.logger.warn(
        `Could not create recharge receipt for payment ${payment.id}: ${
          (error as Error).message
        }`,
      );
    }
  }

  async reject(actor: AuthUser, id: string, reason: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { id, tenantId: actor.tenantId },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.status !== 'pending') {
      throw new BadRequestException(`Payment is already ${payment.status}`);
    }

    const updated = await this.prisma.payment.update({
      where: { id },
      data: { status: 'rejected', rejectReason: reason, verifiedBy: actor.id },
    });

    await this.audit(actor, 'payment.reject', id, { reason });
    return updated;
  }

  async unmatched(actor: AuthUser, query: { page?: number; limit?: number } = {}) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));
    const where: Prisma.PaymentWhereInput = {
      tenantId: actor.tenantId,
      OR: [
        { status: 'unmatched' },
        { status: 'pending', invoiceId: null },
      ],
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.payment.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          client: { select: { id: true, name: true, publicId: true, paymentCode: true, mobile: true } },
        },
      }),
      this.prisma.payment.count({ where }),
    ]);
    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async match(actor: AuthUser, id: string, dto: MatchPaymentDto) {
    const payment = await this.prisma.payment.findFirst({
      where: { id, tenantId: actor.tenantId },
    });
    if (!payment) throw new NotFoundException('Payment not found');

    const clientId = dto.clientId ?? payment.clientId;
    if (dto.invoiceId) {
      await this.assertInvoice(actor.tenantId, clientId, dto.invoiceId);
    }

    const updated = await this.prisma.payment.update({
      where: { id },
      data: {
        clientId,
        invoiceId: dto.invoiceId ?? null,
      },
    });

    await this.audit(actor, 'payment.match', id, {
      clientId,
      invoiceId: dto.invoiceId ?? null,
    });
    return updated;
  }

  async refund(actor: AuthUser, id: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { id, tenantId: actor.tenantId },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.status !== 'verified') {
      throw new BadRequestException('Only verified payments can be refunded');
    }

    const updated = await this.prisma.payment.update({
      where: { id },
      data: { status: 'refunded', verifiedBy: actor.id },
    });

    await this.postLedger(
      actor.tenantId,
      `refund:${payment.id}`,
      '4000',
      '1000',
      Number(payment.amount),
      'refund',
      payment.id,
      payment.clientId,
    );

    if (payment.invoiceId) {
      const invoice = await this.prisma.invoice.findUnique({
        where: { id: payment.invoiceId },
      });
      if (invoice) {
        const paidAmount =
          invoice.paidAmount > payment.amount ? invoice.paidAmount - payment.amount : 0n;
        const dueAmount = invoice.total > paidAmount ? invoice.total - paidAmount : 0n;
        await this.prisma.invoice.update({
          where: { id: invoice.id },
          data: {
            paidAmount,
            dueAmount,
            status: dueAmount === 0n ? 'paid' : paidAmount > 0n ? 'partial' : 'due',
          },
        });
      }
    }

    await this.audit(actor, 'payment.refund', id, { amount: Number(payment.amount) });
    return updated;
  }

  async portalSubmit(actor: AuthUser, dto: PortalPaymentDto) {
    const client = await this.findPortalClient(actor);
    if (!client) throw new NotFoundException('No client profile linked to this account');

    let invoiceId = dto.invoiceId;
    let amountPaisa = dto.amountPaisa;

    if (invoiceId) {
      const invoice = await this.assertInvoice(actor.tenantId, client.id, invoiceId);
      amountPaisa = amountPaisa ?? Number(invoice.dueAmount);
      if (!amountPaisa || amountPaisa <= 0) {
        throw new BadRequestException('This invoice has no due amount');
      }
    }

    if (!amountPaisa || amountPaisa <= 0) {
      throw new BadRequestException('amountPaisa is required');
    }

    const provider = dto.provider ?? 'bkash';
    const accountType = dto.accountType ?? 'merchant';
    const gateway = await this.prisma.paymentGateway.findFirst({
      where: { tenantId: actor.tenantId, type: provider, isActive: true },
    });
    if (!gateway) {
      throw new BadRequestException(`${provider} payments are not enabled`);
    }

    const receiverNumber =
      accountType === 'merchant' ? gateway.merchantNumber : gateway.personalNumber;
    const accountActive =
      accountType === 'merchant' ? gateway.merchantActive : gateway.personalActive;
    if (!accountActive || !receiverNumber) {
      throw new BadRequestException(`${accountType} account is not active`);
    }

    const providedReference = dto.referenceCode?.trim() || client.paymentCode || '';
    const referenceMatches =
      !client.paymentCode || providedReference === client.paymentCode;

    const existingPending = await this.prisma.payment.findFirst({
      where: {
        tenantId: actor.tenantId,
        clientId: client.id,
        invoiceId: invoiceId ?? null,
        status: 'pending',
        channel: 'manual',
      },
    });
    if (existingPending) {
      throw new BadRequestException('এই invoice-এ একটি পেমেন্ট already review-এ আছে');
    }

    try {
      const payment = await this.prisma.payment.create({
        data: {
          tenantId: actor.tenantId,
          clientId: client.id,
          invoiceId,
          method: provider,
          provider,
          accountType,
          receiverNumber,
          channel: 'manual',
          amount: amountPaisa,
          trxId: dto.trxId || null,
          senderNumber: dto.senderNumber,
          referenceCode: providedReference,
          paidAt: dto.paidAt ? new Date(dto.paidAt) : new Date(),
          status: referenceMatches ? 'pending' : 'unmatched',
        },
      });

      await this.audit(actor, 'payment.submit', payment.id, {
        clientId: client.id,
        amount: amountPaisa,
      });
      return payment;
    } catch (error) {
      if (isUniqueError(error)) {
        throw new ConflictException('This Trx ID has already been submitted');
      }
      throw error;
    }
  }

  async portalSummary(actor: AuthUser) {
    const client = await this.findPortalClient(actor);
    if (!client) throw new NotFoundException('No client profile linked to this account');

    const [invoiceAgg, invoices, payments] = await this.prisma.$transaction([
      this.prisma.invoice.aggregate({
        where: { tenantId: actor.tenantId, clientId: client.id, dueAmount: { gt: 0 } },
        _sum: { dueAmount: true },
      }),
      this.prisma.invoice.findMany({
        where: { tenantId: actor.tenantId, clientId: client.id },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      this.prisma.payment.findMany({
        where: { tenantId: actor.tenantId, clientId: client.id },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
    ]);

    const { nidNumberEnc, pppoePasswordEnc, ...safeClient } = client as any;
    return {
      client: safeClient,
      totalDuePaisa: Number(invoiceAgg._sum.dueAmount ?? 0),
      recentInvoices: invoices,
      recentPayments: payments,
    };
  }

  async portalInvoices(actor: AuthUser) {
    const client = await this.findPortalClient(actor);
    if (!client) throw new NotFoundException('No client profile linked to this account');
    return this.prisma.invoice.findMany({
      where: { tenantId: actor.tenantId, clientId: client.id },
      orderBy: { createdAt: 'desc' },
      include: { items: true },
    });
  }

  async portalPayments(actor: AuthUser) {
    const client = await this.findPortalClient(actor);
    if (!client) throw new NotFoundException('No client profile linked to this account');
    return this.prisma.payment.findMany({
      where: { tenantId: actor.tenantId, clientId: client.id },
      orderBy: { createdAt: 'desc' },
    });
  }

  async portalPaymentMethods(tenantId: string) {
    const gateways = await this.prisma.paymentGateway.findMany({
      where: { tenantId, isActive: true },
      orderBy: { type: 'asc' },
    });

    const accounts = gateways.flatMap((gateway) => {
      const list: Array<{
        provider: string;
        accountType: 'merchant' | 'personal';
        number: string;
        label: string | null;
        instructions: string | null;
      }> = [];

      if (gateway.merchantActive && gateway.merchantNumber) {
        list.push({
          provider: gateway.type,
          accountType: 'merchant',
          number: gateway.merchantNumber,
          label: gateway.label,
          instructions: gateway.instructions,
        });
      }

      if (gateway.personalActive && gateway.personalNumber) {
        list.push({
          provider: gateway.type,
          accountType: 'personal',
          number: gateway.personalNumber,
          label: gateway.personalLabel,
          instructions: gateway.personalInstructions,
        });
      }

      return list;
    });

    const primary = accounts[0];
    return {
      available: accounts.length > 0,
      accounts,
      ...(primary
        ? {
            method: primary.provider,
            merchantNumber: primary.number,
            label: primary.label,
            instructions: primary.instructions,
          }
        : {}),
    };
  }

  private async findPortalClient(actor: AuthUser) {
    if (actor.clientId) {
      return this.prisma.client.findFirst({
        where: { id: actor.clientId, tenantId: actor.tenantId },
        include: { area: true, billingProfile: true },
      });
    }

    return this.prisma.client.findFirst({
      where: { tenantId: actor.tenantId, mobile: actor.mobile },
      include: { area: true, billingProfile: true },
    });
  }

  private async assertInvoice(tenantId: string, clientId: string, invoiceId: string) {
    const invoice = await this.prisma.invoice.findFirst({
      where: { id: invoiceId, tenantId, clientId },
    });
    if (!invoice) throw new NotFoundException('Invoice not found for this client');
    return invoice;
  }

  /**
   * Reference-based recharge:
   *   reference (4-digit payment code) → client → days → RechargeJob.
   *
   * Safety:
   *  - Unknown reference never recharges: it is parked in ReconciliationIssue.
   *  - TrxID idempotency prevents double recharge for the same payment.
   *  - Days use the same ceil(amount / dailyRate) rule as invoice verification.
   *  - Sub-one-day / missing billing profile goes to manual review.
   *  - The queued job is later executed by the API or AI worker, whichever
   *    mode is active at that moment (the workers re-check the mode).
   */
  async referenceRecharge(actor: AuthUser, dto: ReferenceRechargeDto) {
    const referenceCode = dto.referenceCode.trim();
    const mode = await this.executionMode.getMode(actor.tenantId);

    // 1) Idempotency by TrxID.
    if (dto.trxId) {
      const duplicate = await this.prisma.payment.findFirst({
        where: { tenantId: actor.tenantId, trxId: dto.trxId },
        select: { id: true, status: true },
      });
      if (duplicate) {
        return {
          status: 'duplicate',
          reason: 'TRX_ALREADY_USED',
          paymentId: duplicate.id,
          paymentStatus: duplicate.status,
        };
      }
    }

    // 2) Reference → client (never guess another account).
    const client = await this.prisma.client.findFirst({
      where: { tenantId: actor.tenantId, paymentCode: referenceCode },
      include: {
        billingProfile: true,
        subscriptions: {
          where: { status: 'active' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: { package: true },
        },
      },
    });

    const parkForReview = async (reason: string, extra: Record<string, unknown> = {}) => {
      await this.prisma.reconciliationIssue
        .create({
          data: {
            tenantId: actor.tenantId,
            type: reason,
            refType: 'reference',
            refId: referenceCode,
            status: 'open',
            details: JSON.stringify({
              amountPaisa: dto.amountPaisa,
              trxId: dto.trxId ?? null,
              note: dto.note ?? null,
              ...extra,
            }),
          },
        })
        .catch(() => undefined);
      await this.audit(actor, `payment.reference_recharge.${reason}`, referenceCode, {
        amountPaisa: dto.amountPaisa,
        trxId: dto.trxId ?? null,
      });
      return { status: 'pending_review' as const, reason, referenceCode };
    };

    if (!client) return parkForReview('REFERENCE_NOT_FOUND');

    // 3) Days from the software billing rules.
    const pkg = client.subscriptions[0]?.package;
    const monthly = Number(
      client.billingProfile?.monthlyAmountOverride ?? pkg?.localPrice ?? 0,
    );
    const dailyRate = monthly > 0 ? Math.ceil(monthly / 30) : 0;
    if (dailyRate <= 0) return parkForReview('NO_BILLING_PROFILE', { clientId: client.id });

    const days = Math.ceil(dto.amountPaisa / dailyRate);
    if (!Number.isFinite(days) || days < 1) {
      return parkForReview('BELOW_ONE_DAY', { clientId: client.id, dailyRate });
    }
    const MAX_DAYS = 365;
    if (days > MAX_DAYS) {
      return parkForReview('DAYS_OVER_LIMIT', { clientId: client.id, days });
    }

    const upstreamCost = pkg
      ? Math.ceil((Number(pkg.upstreamPrice) / 30) * days)
      : 0;

    const invoice = await this.prisma.invoice.findFirst({
      where: {
        tenantId: actor.tenantId,
        clientId: client.id,
        status: { in: ['unpaid', 'partial'] },
      },
      orderBy: { issueDate: 'desc' },
      select: { id: true },
    });

    // 4) Verified payment + queued recharge job (unique per payment).
    const payment = await this.prisma.payment.create({
      data: {
        tenantId: actor.tenantId,
        clientId: client.id,
        invoiceId: invoice?.id ?? null,
        method: 'manual',
        provider: 'manual',
        accountType: 'merchant',
        channel: 'reference',
        amount: BigInt(dto.amountPaisa),
        trxId: dto.trxId || null,
        referenceCode,
        status: 'verified',
        verifiedBy: actor.id,
        verifiedAt: new Date(),
        gatewayPayload: dto.note ? JSON.stringify({ note: dto.note }) : null,
      },
    });

    const rechargeJob = await this.prisma.rechargeJob.create({
      data: {
        tenantId: actor.tenantId,
        clientId: client.id,
        invoiceId: invoice?.id ?? null,
        paymentId: payment.id,
        packageId: pkg?.id,
        amount: BigInt(dto.amountPaisa),
        durationDays: days,
        upstreamCostPaisa: BigInt(upstreamCost),
        status: 'queued',
        idempotencyKey: `recharge:${payment.id}`,
      },
    });

    await this.audit(actor, 'payment.reference_recharge.queued', payment.id, {
      referenceCode,
      amountPaisa: dto.amountPaisa,
      days,
      mode,
    });

    return {
      status: 'queued' as const,
      mode,
      paymentId: payment.id,
      rechargeJobId: rechargeJob.id,
      clientId: client.id,
      username: client.pppoeUsername ?? client.name,
      days,
      amountPaisa: dto.amountPaisa,
    };
  }

  private async isAutoRechargeEnabled(tenantId: string) {
    const setting = await this.prisma.setting.findUnique({
      where: { tenantId_key: { tenantId, key: 'auto_recharge_enabled' } },
    });
    return setting?.value === 'true';
  }

  private async postLedger(
    tenantId: string,
    transactionId: string,
    debitCode: string,
    creditCode: string,
    amount: number,
    refType: string,
    refId: string,
    clientId?: string | null,
  ) {
    const alreadyPosted = await this.prisma.ledgerEntry.count({
      where: { tenantId, transactionId, refType, refId },
    });
    if (alreadyPosted > 0) return;

    const debit = await this.ensureAccount(tenantId, debitCode);
    const credit = await this.ensureAccount(tenantId, creditCode);

    await this.prisma.ledgerEntry.createMany({
      data: [
        {
          tenantId,
          accountId: debit.id,
          transactionId,
          clientId: clientId ?? null,
          debit: amount,
          credit: 0,
          refType,
          refId,
        },
        {
          tenantId,
          accountId: credit.id,
          transactionId,
          clientId: clientId ?? null,
          debit: 0,
          credit: amount,
          refType,
          refId,
        },
      ],
    });
  }

  private async ensureAccount(tenantId: string, code: string) {
    const names: Record<string, { name: string; type: string }> = {
      '1000': { name: 'Cash / Bank', type: 'asset' },
      '1100': { name: 'Client Wallet', type: 'liability' },
      '4000': { name: 'Service Revenue', type: 'revenue' },
      '5000': { name: 'Upstream Cost', type: 'expense' },
    };
    const meta = names[code] ?? { name: `Account ${code}`, type: 'asset' };

    return this.prisma.ledgerAccount.upsert({
      where: { tenantId_code: { tenantId, code } },
      update: {},
      create: { tenantId, code, ...meta },
    });
  }

  private async audit(
    actor: AuthUser,
    action: string,
    entityId: string,
    after: unknown,
  ) {
    await this.prisma.auditLog
      .create({
        data: {
          tenantId: actor.tenantId,
          actorId: actor.id,
          action,
          entityType: 'payment',
          entityId,
          after: JSON.stringify(after),
        },
      })
      .catch(() => undefined);
  }
}

function isUniqueError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
  );
}
