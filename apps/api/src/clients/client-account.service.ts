import { BadRequestException, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../auth/types/auth-user';

export interface ClientAccountInput {
  id: string;
  name: string;
  mobile: string;
  publicId: string;
  paymentCode: string | null;
}

/**
 * Creates/reuses the User row behind a Client's portal login.
 *
 * Clients are not separate auth entities in this schema; the portal logs in
 * as a User with role "client". A client may have no mobile or its mobile may
 * already belong to a staff/admin user, so the login ID (4-digit payment code)
 * is the stable key and a synthetic unique mobile is used when needed.
 */
@Injectable()
export class ClientAccountService {
  constructor(private readonly prisma: PrismaService) {}

  async ensureClientUser(
    tenantId: string,
    client: ClientAccountInput,
    actor?: AuthUser | null,
  ): Promise<{ user: any; created: boolean }> {
    const role = await this.prisma.role.findUnique({
      where: { tenantId_name: { tenantId, name: 'client' } },
    });
    if (!role) throw new BadRequestException('Client role is not configured');

    const loginCandidates = this.loginCandidates(client);
    for (const loginId of loginCandidates) {
      const existing = await this.prisma.user.findFirst({
        where: { tenantId, loginId },
        include: { role: true },
      });
      if (existing?.role.name === 'client') {
        this.assertUsable(existing);
        return { user: existing, created: false };
      }
    }

    if (/^01\d{9}$/.test(client.mobile)) {
      const byMobile = await this.prisma.user.findFirst({
        where: { tenantId, mobile: client.mobile },
        include: { role: true },
      });
      if (byMobile?.role.name === 'client') {
        this.assertUsable(byMobile);
        return { user: byMobile, created: false };
      }
    }

    const loginId = await this.uniqueLoginId(tenantId, loginCandidates);
    const mobile = await this.uniqueMobile(tenantId, client.mobile);
    const passwordHash = await bcrypt.hash(randomBytes(24).toString('hex'), 12);

    const user = await this.prisma.user.create({
      data: {
        tenantId,
        name: client.name,
        mobile,
        loginId,
        passwordHash,
        roleId: role.id,
        status: 'active',
      },
      include: { role: true },
    });

    await this.audit(tenantId, actor, 'client.portal_user.create', user.id, {
      clientId: client.id,
      publicId: client.publicId,
      loginId,
      realMobile: client.mobile,
      syntheticMobile: mobile !== client.mobile,
    });

    return { user, created: true };
  }

  async resetPassword(
    tenantId: string,
    client: ClientAccountInput,
    password: string,
    actor: AuthUser,
  ) {
    if (!password || password.length < 8) {
      throw new BadRequestException('Password must be at least 8 characters');
    }

    const { user, created } = await this.ensureClientUser(tenantId, client, actor);
    const passwordHash = await bcrypt.hash(password, 12);

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash, status: 'active' },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    await this.audit(tenantId, actor, 'client.portal_password.reset', user.id, {
      clientId: client.id,
      loginId: user.loginId,
      createdAccount: created,
    });

    return {
      success: true,
      loginId: user.loginId,
      mobile: user.mobile,
      createdAccount: created,
    };
  }

  /** Resolves the Client ID for a client-role User (mobile or login ID). */
  async findClientIdForUser(user: {
    tenantId: string;
    mobile: string;
    loginId: string | null;
  }): Promise<string | null> {
    const or: Array<Record<string, string>> = [{ mobile: user.mobile }];
    if (user.loginId) {
      or.push({ paymentCode: user.loginId });
      or.push({ publicId: user.loginId.replace(/^c-/, '') });

      // uniqueLoginId may append a numeric suffix when both the payment code
      // and c-publicId are taken; strip it before resolving the client.
      const baseLogin = user.loginId.replace(/-\d+$/, '');
      if (baseLogin !== user.loginId) {
        or.push({ paymentCode: baseLogin });
        or.push({ publicId: baseLogin.replace(/^c-/, '') });
      }
    }

    const client = await this.prisma.client.findFirst({
      where: {
        tenantId: user.tenantId,
        OR: or,
      },
      select: { id: true },
    });

    return client?.id ?? null;
  }

  private assertUsable(user: { status: string }) {
    if (user.status !== 'active') {
      throw new BadRequestException(
        'This client portal account is not active. Restore/activate it first.',
      );
    }
  }

  private loginCandidates(client: ClientAccountInput): string[] {
    const list = [
      client.paymentCode ? String(client.paymentCode).toLowerCase() : null,
      `c-${client.publicId}`.toLowerCase(),
    ].filter(Boolean) as string[];

    return [...new Set(list.map((value) => this.safeLoginId(value)))];
  }

  private safeLoginId(value: string): string {
    const cleaned = value.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 30);
    return cleaned || `c-${Date.now()}`;
  }

  private async uniqueLoginId(tenantId: string, candidates: string[]): Promise<string> {
    for (const base of candidates) {
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const suffix = attempt === 0 ? '' : String(attempt);
        const candidate = `${base.slice(0, 30 - suffix.length)}${suffix}`;
        const exists = await this.prisma.user.findUnique({
          where: { tenantId_loginId: { tenantId, loginId: candidate } },
          select: { id: true },
        });
        if (!exists) return candidate;
      }
    }

    for (let attempt = 0; attempt < 50; attempt += 1) {
      const candidate = `c${Date.now().toString().slice(-8)}${attempt}`;
      const exists = await this.prisma.user.findUnique({
        where: { tenantId_loginId: { tenantId, loginId: candidate } },
        select: { id: true },
      });
      if (!exists) return candidate;
    }

    throw new BadRequestException('Could not allocate a client login ID');
  }

  private async uniqueMobile(tenantId: string, realMobile: string): Promise<string> {
    if (/^01\d{9}$/.test(realMobile)) {
      const exists = await this.prisma.user.findUnique({
        where: { tenantId_mobile: { tenantId, mobile: realMobile } },
        select: { id: true },
      });
      if (!exists) return realMobile;
    }

    for (let attempt = 0; attempt < 60; attempt += 1) {
      const candidate = `019${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
      if (!/^01\d{9}$/.test(candidate)) continue;
      const exists = await this.prisma.user.findUnique({
        where: { tenantId_mobile: { tenantId, mobile: candidate } },
        select: { id: true },
      });
      if (!exists) return candidate;
    }

    throw new BadRequestException('Could not allocate a unique client mobile');
  }

  private async audit(
    tenantId: string,
    actor: AuthUser | null | undefined,
    action: string,
    entityId: string,
    after: unknown,
  ) {
    await this.prisma.auditLog
      .create({
        data: {
          tenantId,
          actorId: actor?.id ?? null,
          action,
          entityType: 'user',
          entityId,
          after: JSON.stringify(after),
        },
      })
      .catch(() => undefined);
  }
}
