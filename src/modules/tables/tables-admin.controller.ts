import { Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { tableToken } from '../identity/secrets';
import { tableUrl } from '../tenancy/tenant-directory';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { CurrentStaff, StaffGuard } from '../identity/staff-auth';
import type { StaffClaims } from '../identity/token.service';
import { CurrentTenant } from '../tenancy/current-tenant.decorator';
import type { TenantContext } from '../tenancy/tenant.middleware';
import { assertManager } from '../catalog/presentation/products.controller';

/** Token do QR: 128 bits aleatórios. Impossível de adivinhar, por isso só quem está na mesa o tem. */
export const newTableToken = tableToken;

/**
 * QR das mesas, para o dono e o gerente.
 * O link do QR é `{endereço do menu}/t/{token}`. Se um QR for fotografado e usado de fora,
 * renova-se o token: o QR antigo deixa de funcionar e imprime-se o novo.
 */
@Controller('admin/tables')
@UseGuards(StaffGuard)
export class TablesAdminController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get()
  async list(@CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const row = await this.prisma.tenant.findUniqueOrThrow({ where: { id: t.id }, select: { slug: true, domain: true, brand: { select: { domain: true } } } });
    const tables = await this.prisma.withTenant(t.id, (tx) =>
      tx.diningTable.findMany({
        orderBy: [{ zone: 'asc' }, { number: 'asc' }],
        select: { id: true, number: true, label: true, zone: true, seats: true, token: true },
      }),
    );
    // url: o link que vai no QR (domínio do restaurante ou da marca; ?r= em desenvolvimento)
    return tables.map((m) => ({ ...m, url: tableUrl(row, m.token) }));
  }

  @Post(':id/rotate-qr')
  async rotate(@Param('id', ParseUUIDPipe) id: string, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const token = newTableToken();
    const r = await this.prisma.withTenant(t.id, (tx) => tx.diningTable.updateMany({ where: { id }, data: { token } }));
    if (r.count !== 1) throw new NotFoundException('Mesa não encontrada.');
    return { id, token };
  }
}
