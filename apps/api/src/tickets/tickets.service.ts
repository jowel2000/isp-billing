import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../auth/types/auth-user';
import { CreateTicketDto, TicketQueryDto, UpdateTicketDto } from './dto/ticket.dto';

const INCLUDE = {
  client: {
    select: {
      id: true,
      name: true,
      publicId: true,
      paymentCode: true,
      mobile: true,
      pppoeUsername: true,
    },
  },
  assignedStaff: { select: { id: true, name: true, loginId: true, userCode: true } },
  createdBy: { select: { id: true, name: true, role: { select: { name: true } } } },
  notes: {
    orderBy: { createdAt: 'desc' as const },
    take: 50,
    include: { author: { select: { id: true, name: true, role: { select: { name: true } } } } },
  },
} as const;

@Injectable()
export class TicketsService {
  constructor(private readonly prisma: PrismaService) {}

  private isAdmin(actor: AuthUser) {
    return actor.role === 'super_admin' || actor.role === 'admin';
  }

  async list(actor: AuthUser, query: TicketQueryDto) {
    this.assertTicketsAccess(actor);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));
    const search = query.search?.trim();

    const where: any = {
      tenantId: actor.tenantId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.priority ? { priority: query.priority } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.clientId ? { clientId: query.clientId } : {}),
      ...(query.assignedStaffId ? { assignedStaffId: query.assignedStaffId } : {}),
    };

    if (actor.role === 'staff') {
      where.assignedStaffId = actor.id;
    } else if (actor.role === 'client') {
      if (!actor.clientId) return { data: [], total: 0, page, limit, totalPages: 0 };
      where.clientId = actor.clientId;
    }

    if (search) {
      where.OR = [
        { ticketId: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
        { category: { contains: search, mode: 'insensitive' } },
        { client: { name: { contains: search, mode: 'insensitive' } } },
        { client: { publicId: { contains: search, mode: 'insensitive' } } },
        { client: { paymentCode: { contains: search, mode: 'insensitive' } } },
        { client: { mobile: { contains: search, mode: 'insensitive' } } },
        { client: { pppoeUsername: { contains: search, mode: 'insensitive' } } },
        { assignedStaff: { name: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const [data, total] = await this.prisma.$transaction([
      this.prisma.ticket.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: INCLUDE,
      }),
      this.prisma.ticket.count({ where }),
    ]);

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async stats(actor: AuthUser) {
    this.assertTicketsAccess(actor);
    const base: any = { tenantId: actor.tenantId };
    if (actor.role === 'staff') base.assignedStaffId = actor.id;
    if (actor.role === 'client') base.clientId = actor.clientId ?? '__none__';

    const [open, inProgress, closed, urgent] = await this.prisma.$transaction([
      this.prisma.ticket.count({ where: { ...base, status: 'open' } }),
      this.prisma.ticket.count({ where: { ...base, status: 'in_progress' } }),
      this.prisma.ticket.count({ where: { ...base, status: 'closed' } }),
      this.prisma.ticket.count({
        where: { ...base, priority: 'urgent', status: { not: 'closed' } },
      }),
    ]);
    return { open, in_progress: inProgress, closed, urgent };
  }

  async get(actor: AuthUser, id: string) {
    this.assertTicketsAccess(actor);
    const ticket = await this.prisma.ticket.findFirst({
      where: { id, tenantId: actor.tenantId },
      include: INCLUDE,
    });
    if (!ticket) throw new NotFoundException('Ticket not found');
    this.assertCanView(actor, ticket);
    return ticket;
  }

  async create(actor: AuthUser, dto: CreateTicketDto) {
    if (actor.role === 'staff') {
      throw new ForbiddenException('Staff cannot create tickets; only assigned tickets can be updated');
    }

    let clientId = dto.clientId;
    if (actor.role === 'client') {
      if (!actor.permissions.includes('tickets.client_create') || !actor.clientId) {
        throw new ForbiddenException('Ticket creation permission is not enabled');
      }
      clientId = actor.clientId;
    } else if (!this.isAdmin(actor)) {
      throw new ForbiddenException('Only Admin or Super Admin can create tickets');
    }

    const client = await this.prisma.client.findFirst({
      where: { id: clientId, tenantId: actor.tenantId, status: { not: 'removed' } },
      select: { id: true },
    });
    if (!client) throw new NotFoundException('Client not found');

    const assignedStaffId = await this.validateAssignee(
      actor,
      dto.assignedStaffId,
    );

    const ticketId = await this.nextTicketId(actor.tenantId);
    const ticket = await this.prisma.ticket.create({
      data: {
        tenantId: actor.tenantId,
        ticketId,
        clientId: client.id,
        category: dto.category.trim(),
        priority: dto.priority ?? 'medium',
        description: dto.description.trim(),
        assignedStaffId,
        createdById: actor.id,
        status: 'open',
      },
      include: INCLUDE,
    });

    await this.audit(actor, 'ticket.create', ticket.id, {
      ticketId,
      clientId: client.id,
      assignedStaffId,
    });
    return ticket;
  }

  async update(actor: AuthUser, id: string, dto: UpdateTicketDto) {
    const existing = await this.prisma.ticket.findFirst({
      where: { id, tenantId: actor.tenantId },
      include: INCLUDE,
    });
    if (!existing) throw new NotFoundException('Ticket not found');

    const isAdmin = this.isAdmin(actor);
    const isAssignedStaff =
      actor.role === 'staff' && existing.assignedStaffId === actor.id;

    if (!isAdmin && !isAssignedStaff) {
      throw new ForbiddenException('You can only update your assigned tickets');
    }
    if (actor.role === 'client') {
      throw new ForbiddenException('Clients can view tickets but cannot update them');
    }
    if (existing.status === 'closed' && !isAdmin) {
      throw new BadRequestException('Only Admin/Super Admin can reopen a closed ticket');
    }

    const data: any = {};
    if (isAdmin) {
      if (dto.category !== undefined) data.category = dto.category.trim();
      if (dto.priority !== undefined) data.priority = dto.priority;
      if (dto.assignedStaffId !== undefined) {
        data.assignedStaffId = await this.validateAssignee(actor, dto.assignedStaffId);
      }
    } else if (dto.assignedStaffId !== undefined || dto.priority !== undefined || dto.category !== undefined) {
      throw new ForbiddenException('Staff can update status, resolution note and notes only');
    }

    if (dto.status !== undefined) {
      data.status = dto.status;
      if (dto.status === 'closed') {
        data.closedAt = new Date();
        data.resolvedAt = existing.resolvedAt ?? new Date();
      } else {
        data.closedAt = null;
        data.resolvedAt = null;
      }
    }

    if (dto.resolutionNote !== undefined) {
      data.resolutionNote = dto.resolutionNote.trim() || null;
    }
    if (dto.status === 'closed') {
      const resolution = data.resolutionNote ?? existing.resolutionNote;
      if (!resolution?.trim()) {
        throw new BadRequestException('Resolution note is required before closing a ticket');
      }
    }

    const ticket = await this.prisma.ticket.update({
      where: { id },
      data,
      include: INCLUDE,
    });

    if (dto.note?.trim() || dto.status !== undefined) {
      await this.prisma.ticketNote.create({
        data: {
          ticketId: id,
          authorId: actor.id,
          kind: dto.status !== undefined ? 'status' : 'note',
          body:
            dto.note?.trim() ||
            `Status changed to ${dto.status?.replace('_', ' ')}`,
        },
      });
    }

    await this.audit(actor, 'ticket.update', id, {
      status: dto.status,
      resolutionNote: dto.resolutionNote,
      assignedStaffId: dto.assignedStaffId,
    });
    return this.get(actor, id);
  }

  async addNote(actor: AuthUser, id: string, body: string) {
    const ticket = await this.prisma.ticket.findFirst({
      where: { id, tenantId: actor.tenantId },
      select: { id: true, assignedStaffId: true, status: true },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');
    if (
      !this.isAdmin(actor) &&
      !(actor.role === 'staff' && ticket.assignedStaffId === actor.id)
    ) {
      throw new ForbiddenException('You can only add notes to your assigned tickets');
    }
    if (!body.trim()) throw new BadRequestException('Note cannot be empty');
    await this.prisma.ticketNote.create({
      data: { ticketId: id, authorId: actor.id, body: body.trim(), kind: 'note' },
    });
    return this.get(actor, id);
  }

  async assignableStaff(actor: AuthUser) {
    if (!this.isAdmin(actor)) {
      throw new ForbiddenException('Only Admin or Super Admin can assign tickets');
    }
    return this.prisma.user.findMany({
      where: {
        tenantId: actor.tenantId,
        status: 'active',
        role: { name: 'staff' },
      },
      select: { id: true, name: true, loginId: true, userCode: true },
      orderBy: { name: 'asc' },
    });
  }

  private assertTicketsAccess(actor: AuthUser) {
    if (this.isAdmin(actor)) return;
    if (actor.role === 'staff' && actor.permissions.includes('tickets.view')) return;
    if (
      actor.role === 'client' &&
      actor.clientId &&
      (actor.permissions.includes('tickets.client_create') ||
        actor.permissions.includes('tickets.view'))
    ) {
      return;
    }
    throw new ForbiddenException('Ticket access is not enabled for this account');
  }

  private assertCanView(
    actor: AuthUser,
    ticket: { clientId: string; assignedStaffId: string | null },
  ) {
    if (this.isAdmin(actor)) return;
    if (actor.role === 'staff' && ticket.assignedStaffId === actor.id) return;
    if (actor.role === 'client' && ticket.clientId === actor.clientId) return;
    throw new ForbiddenException('You do not have access to this ticket');
  }

  private async validateAssignee(actor: AuthUser, staffId?: string) {
    if (!staffId) return null;
    if (!this.isAdmin(actor)) {
      throw new ForbiddenException('Only Admin or Super Admin can assign tickets');
    }
    const staff = await this.prisma.user.findFirst({
      where: {
        id: staffId,
        tenantId: actor.tenantId,
        status: 'active',
        role: { name: 'staff' },
      },
      select: { id: true },
    });
    if (!staff) throw new BadRequestException('Assignee must be an active Staff user');
    return staff.id;
  }

  private async nextTicketId(tenantId: string) {
    const rows = await this.prisma.ticket.findMany({
      where: { tenantId },
      select: { ticketId: true },
    });
    let max = 1000;
    for (const row of rows) {
      const match = /^tk#(\d+)$/i.exec(row.ticketId);
      if (match) max = Math.max(max, Number(match[1]));
    }

    for (let attempt = 1; attempt <= 20; attempt += 1) {
      const candidate = `tk#${String(max + attempt).padStart(4, '0')}`;
      const exists = await this.prisma.ticket.findFirst({
        where: { tenantId, ticketId: candidate },
        select: { id: true },
      });
      if (!exists) return candidate;
    }
    throw new BadRequestException('Could not allocate a unique ticket ID');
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
          entityType: 'ticket',
          entityId,
          after: JSON.stringify(after),
        },
      })
      .catch(() => undefined);
  }
}
