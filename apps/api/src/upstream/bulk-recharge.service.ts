import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { AuthUser } from '../auth/types/auth-user';
import { InvoicesService } from '../billing/invoices.service';
import { PrismaService } from '../prisma/prisma.service';
import { UpstreamSyncService } from './upstream-sync.service';
import { BulkRechargeDto } from './dto/bulk-recharge.dto';

interface BulkClient {
  id: string;
  name: string;
  publicId: string;
  paymentCode: string | null;
  pppoeUsername: string | null;
  upstreamUuid: string | null;
  billingProfile: { monthlyAmountOverride: bigint | null } | null;
  subscriptions: Array<{
    packageId: string;
    package: {
      id: string;
      name: string;
      localPrice: bigint;
      upstreamPrice: bigint;
    } | null;
  }>;
}

interface BulkJobPayload {
  input: BulkRechargeDto;
  actorId: string;
  result?: BulkRechargeResult;
}

export interface BulkRechargeCreated {
  clientId: string;
  clientName: string;
  invoiceId: string;
  invoiceNumber: string;
  jobId: string;
  amountPaisa: number;
}

export interface BulkRechargeError {
  clientId: string;
  clientName: string;
  message: string;
}

export interface BulkRechargeResult {
  success: boolean;
  message: string;
  total: number;
  dueAddedPaisa: number;
  created: BulkRechargeCreated[];
  errors: BulkRechargeError[];
}

export interface BulkRechargeJobView {
  jobId: string;
  status: string;
  message: string;
  result: BulkRechargeResult | null;
  error: string | null;
  attempts: number;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

@Injectable()
export class BulkRechargeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BulkRechargeService.name);
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: UpstreamSyncService,
    private readonly invoices: InvoicesService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      void this.processPending();
    }, 5000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async submit(actor: AuthUser, dto: BulkRechargeDto) {
    // Preflight validation stays synchronous so the operator gets an immediate
    // error for missing monthly bills / UUIDs. The actual upstream call is a
    // durable background job because OTP login can take several minutes.
    await this.prepare(actor.tenantId, dto);

    const idempotencyKey = `bulk:${dto.requestId}`;
    const existing = await this.prisma.automationJob.findUnique({
      where: { idempotencyKey },
      select: { id: true, status: true },
    });
    if (existing) {
      return this.jobView(existing.id, existing.status);
    }

    let job;
    try {
      job = await this.prisma.automationJob.create({
        data: {
          tenantId: actor.tenantId,
          type: 'bulk_recharge',
          idempotencyKey,
          payload: JSON.stringify({ input: dto, actorId: actor.id }),
          status: 'pending',
          lastError: 'Queued — upstream session check pending',
        },
      });
    } catch (error) {
      // A double-click race: the other request already created the same job.
      const duplicate = await this.prisma.automationJob.findUnique({
        where: { idempotencyKey },
        select: { id: true, status: true },
      });
      if (duplicate) return this.jobView(duplicate.id, duplicate.status);
      throw error;
    }

    void this.processPending();
    return this.jobView(job.id, job.status);
  }

  async getJob(actor: AuthUser, jobId: string): Promise<BulkRechargeJobView> {
    const job = await this.prisma.automationJob.findFirst({
      where: {
        id: jobId,
        tenantId: actor.tenantId,
        type: 'bulk_recharge',
      },
    });
    if (!job) throw new NotFoundException('Bulk recharge job not found');

    let payload: BulkJobPayload | null = null;
    try {
      payload = job.payload ? JSON.parse(job.payload) : null;
    } catch {
      payload = null;
    }

    const result = payload?.result ?? null;
    const message =
      job.status === 'completed'
        ? 'Bulk recharge completed'
        : job.status === 'failed'
          ? job.lastError ?? 'Bulk recharge failed'
          : job.lastError ?? 'Bulk recharge queued';

    return {
      jobId: job.id,
      status: job.status,
      message,
      result,
      error: job.status === 'failed' ? job.lastError : null,
      attempts: job.attempts,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
    };
  }

  private async jobView(jobId: string, status: string) {
    return {
      jobId,
      status,
      message:
        status === 'completed'
          ? 'Bulk recharge completed'
          : status === 'failed'
            ? 'Bulk recharge failed'
            : 'Bulk recharge queued — upstream session check/OTP pending',
    };
  }

  private async processPending() {
    if (this.busy) return;
    this.busy = true;
    try {
      const staleBefore = new Date(Date.now() - 10 * 60 * 1000);

      // A crash during the irreversible upstream call must not be retried
      // blindly: the panel may already have applied the recharge.
      await this.prisma.automationJob
        .updateMany({
          where: {
            type: 'bulk_recharge',
            status: 'submitting',
            startedAt: { lt: staleBefore },
          },
          data: {
            status: 'failed',
            finishedAt: new Date(),
            lastError:
              'Server restarted during upstream submit — verify the panel before retrying',
          },
        })
        .catch(() => undefined);

      const job = await this.prisma.automationJob.findFirst({
        where: {
          type: 'bulk_recharge',
          OR: [
            { status: 'pending' },
            { status: 'running', startedAt: { lt: staleBefore } },
          ],
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (job) await this.processJob(job.id);
    } catch (error) {
      this.logger.warn(`Bulk recharge poller: ${(error as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  private async processJob(jobId: string) {
    const job = await this.prisma.automationJob.findFirst({
      where: { id: jobId, type: 'bulk_recharge' },
    });
    if (!job) return;

    const staleBefore = new Date(Date.now() - 10 * 60 * 1000);
    const claim =
      job.status === 'running'
        ? {
            id: jobId,
            type: 'bulk_recharge',
            status: 'running',
            startedAt: { lt: staleBefore },
          }
        : { id: jobId, type: 'bulk_recharge', status: 'pending' };

    const claimed = await this.prisma.automationJob.updateMany({
      where: claim,
      data: {
        status: 'running',
        startedAt: new Date(),
        attempts: { increment: 1 },
        lastError: 'Upstream session check/OTP pending',
      },
    });
    if (!claimed.count) return;

    let payload: BulkJobPayload;
    try {
      payload = JSON.parse(job.payload ?? '{}') as BulkJobPayload;
    } catch {
      await this.fail(jobId, 'Invalid bulk recharge payload');
      return;
    }

    const input = payload.input;
    if (!input?.clientIds?.length || !payload.actorId) {
      await this.fail(jobId, 'Bulk recharge payload is incomplete');
      return;
    }

    try {
      const user = await this.prisma.user.findUnique({
        where: { id: payload.actorId },
        select: {
          id: true,
          tenantId: true,
          name: true,
          mobile: true,
          email: true,
          role: { select: { name: true } },
        },
      });
      if (!user || user.tenantId !== job.tenantId) {
        throw new BadRequestException('Bulk recharge actor is no longer valid');
      }
      const actor: AuthUser = {
        id: user.id,
        tenantId: user.tenantId,
        name: user.name,
        mobile: user.mobile,
        email: user.email,
        role: user.role.name,
        roleLevel: 1,
        permissions: ['clients.recharge'],
        areaIds: [],
        clientId: null,
      };

      const { clients, items } = await this.prepare(job.tenantId, input);

      // If a previous attempt already created due records, do not call the
      // panel again. The operator must reconcile the partial batch manually.
      const existingJobs = await this.prisma.rechargeJob.count({
        where: {
          tenantId: job.tenantId,
          idempotencyKey: { startsWith: `bulk:${input.requestId}:` },
        },
      });
      if (existingJobs > 0) {
        throw new BadRequestException(
          'Bulk recharge partially completed before restart — verify the panel and due invoices before retrying',
        );
      }

      await this.setProgress(jobId, 'Upstream session check/OTP pending');
      await this.prisma.automationJob.update({
        where: { id: jobId },
        data: { status: 'submitting' },
      });

      const panelResult = await this.sync.bulkRecharge(
        job.tenantId,
        items,
        async (message) => {
          await this.setProgress(jobId, message);
        },
      );

      const result = await this.createDueRecords(
        actor,
        clients,
        input,
        panelResult,
      );

      await this.prisma.automationJob.update({
        where: { id: jobId },
        data: {
          status: 'completed',
          finishedAt: new Date(),
          lastError: null,
          payload: JSON.stringify({
            input,
            actorId: payload.actorId,
            result,
          }),
        },
      });

      await this.prisma.auditLog
        .create({
          data: {
            tenantId: job.tenantId,
            actorId: actor.id,
            action: 'clients.bulk_recharge',
            entityType: 'bulk_recharge',
            entityId: input.requestId,
            after: JSON.stringify({
              days: input.days,
              status: input.status ?? 'all',
              areaIds: input.areaIds ?? [],
              requested: clients.length,
              created: result.created.length,
              errors: result.errors.length,
              dueAddedPaisa: result.dueAddedPaisa,
              panelMessage: panelResult.message,
            }),
          },
        })
        .catch(() => undefined);
    } catch (error) {
      await this.fail(jobId, (error as Error).message);
    }
  }

  private async createDueRecords(
    actor: AuthUser,
    clients: BulkClient[],
    input: BulkRechargeDto,
    panelResult: { success: boolean; message: string },
  ): Promise<BulkRechargeResult> {
    const created: BulkRechargeCreated[] = [];
    const errors: BulkRechargeError[] = [];
    let dueAddedPaisa = 0;

    for (const client of clients) {
      const amountPaisa = this.amountFor(client, input.days);
      const packageInfo = client.subscriptions[0]?.package ?? null;
      const upstreamCostPaisa = packageInfo
        ? Math.ceil((Number(packageInfo.upstreamPrice) / 30) * input.days)
        : 0;

      try {
        const invoice = await this.invoices.create(actor, {
          clientId: client.id,
          items: [
            {
              description: `Bulk recharge — ${input.days} day${
                input.days === 1 ? '' : 's'
              }`,
              quantity: 1,
              unitPricePaisa: amountPaisa,
            },
          ],
          notes: `Bulk recharge · ${input.days} day(s) · ${panelResult.message}`.slice(
            0,
            500,
          ),
        });

        const job = await this.prisma.rechargeJob.create({
          data: {
            tenantId: actor.tenantId,
            clientId: client.id,
            invoiceId: invoice.id,
            packageId: packageInfo?.id,
            amount: BigInt(amountPaisa),
            durationDays: input.days,
            upstreamCostPaisa: BigInt(upstreamCostPaisa),
            status: 'completed',
            attempts: 1,
            upstreamRef: panelResult.message.slice(0, 500),
            idempotencyKey: this.idempotencyKey(input.requestId, client.id),
          },
        });

        dueAddedPaisa += Number(invoice.dueAmount);
        created.push({
          clientId: client.id,
          clientName: client.name,
          invoiceId: invoice.id,
          invoiceNumber: invoice.number,
          jobId: job.id,
          amountPaisa,
        });
      } catch (error) {
        const message = (error as Error).message;
        this.logger.error(
          `Bulk recharge due record failed for client ${client.id}: ${message}`,
        );
        await this.prisma.reconciliationIssue
          .create({
            data: {
              tenantId: actor.tenantId,
              type: 'bulk_recharge_due_missing',
              refType: 'client',
              refId: client.id,
              status: 'open',
              details: JSON.stringify({
                requestId: input.requestId,
                days: input.days,
                amountPaisa,
                panelMessage: panelResult.message,
                error: message,
              }),
            },
          })
          .catch(() => undefined);
        errors.push({
          clientId: client.id,
          clientName: client.name,
          message,
        });
      }
    }

    return {
      success: true,
      message: panelResult.message,
      total: clients.length,
      dueAddedPaisa,
      created,
      errors,
    };
  }

  private async prepare(tenantId: string, dto: BulkRechargeDto) {
    const uniqueIds = [...new Set(dto.clientIds)];

    const clients = (await this.prisma.client.findMany({
      where: {
        tenantId,
        id: { in: uniqueIds },
        status: { notIn: ['removed', 'archived'] },
      },
      include: {
        area: { select: { id: true, name: true, upstreamId: true } },
        billingProfile: true,
        subscriptions: {
          where: { status: 'active' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: { package: true },
        },
      },
    })) as unknown as BulkClient[];

    if (!clients.length) {
      throw new BadRequestException('No matching clients found');
    }
    if (clients.length !== uniqueIds.length) {
      throw new BadRequestException(
        `${uniqueIds.length - clients.length} selected client(s) are no longer available`,
      );
    }

    const missingUuid = clients.filter((client) => !client.upstreamUuid);
    if (missingUuid.length) {
      throw new BadRequestException(
        `Upstream UUID missing for ${missingUuid
          .map((client) => client.publicId)
          .join(', ')}. Run an upstream sync first.`,
      );
    }

    const uniqueUuids = new Set(clients.map((client) => client.upstreamUuid));
    if (uniqueUuids.size !== clients.length) {
      throw new BadRequestException(
        'একই Upstream UUID একাধিক client-এ আছে। আগে upstream sync ঠিক করুন।',
      );
    }

    const missingBilling = clients.filter(
      (client) => this.monthlyBill(client) <= 0,
    );
    if (missingBilling.length) {
      throw new BadRequestException(
        `Monthly bill set নেই: ${missingBilling
          .map((client) => `${client.name} (${client.paymentCode ?? client.publicId})`)
          .join(', ')}. Bulk recharge-এর আগে monthly bill সেট করুন।`,
      );
    }

    const items = clients.map((client) => ({
      uuid: client.upstreamUuid as string,
      days: dto.days,
    }));

    return { clients, items };
  }

  private async setProgress(jobId: string, message: string) {
    await this.prisma.automationJob
      .update({
        where: { id: jobId },
        data: { lastError: message.slice(0, 500) },
      })
      .catch(() => undefined);
  }

  private async fail(jobId: string, message: string) {
    await this.prisma.automationJob
      .update({
        where: { id: jobId },
        data: {
          status: 'failed',
          finishedAt: new Date(),
          lastError: message.slice(0, 1000),
        },
      })
      .catch(() => undefined);
  }

  private idempotencyKey(requestId: string, clientId: string) {
    return `bulk:${requestId}:${clientId}`;
  }

  private monthlyBill(client: BulkClient) {
    return Number(
      client.billingProfile?.monthlyAmountOverride ??
        client.subscriptions[0]?.package?.localPrice ??
        0,
    );
  }

  private amountFor(client: BulkClient, days: number) {
    const monthly = this.monthlyBill(client);
    if (monthly <= 0) return 0;
    return Math.ceil(monthly / 30) * days;
  }
}
