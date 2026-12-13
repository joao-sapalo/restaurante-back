import {
  BadRequestException, Body, Controller, Delete, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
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

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new BadRequestException(first ? `${first.path.join('.') || 'pedido'}: ${first.message}` : 'Dados inválidos.');
  }
  return r.data;
}

/** Limites da planta (px da planta, não do ecrã: o POS escala-a para caber). */
const COORD = z.number().int().min(0).max(4000);
const SIZE = z.number().int().min(60).max(600);
const TableFields = z.object({
  number: z.number().int().min(0).max(9999),
  label: z.string().trim().min(1).max(40),
  zone: z.string().trim().min(1).max(40),
  seats: z.number().int().min(1).max(40),
  shape: z.enum(['RECT', 'ROUND']),
  x: COORD, y: COORD, w: SIZE, h: SIZE,
});
const NewTable = TableFields.partial().extend({ zone: z.string().trim().min(1).max(40) });
const Layout = z.object({ tables: z.array(z.object({ id: z.string().uuid(), x: COORD, y: COORD })).min(1).max(500) });

const SELECT = { id: true, number: true, label: true, zone: true, seats: true, shape: true, posX: true, posY: true, width: true, height: true, token: true } as const;
type Row = { id: string; number: number; label: string; zone: string; seats: number; shape: string; posX: number; posY: number; width: number; height: number; token: string };

/**
 * Mesas, planta e QR, para o dono e o gerente.
 * O link do QR é `{endereço do menu}/t/{token}`. Se um QR for fotografado e usado de fora,
 * renova-se o token: o QR antigo deixa de funcionar e imprime-se o novo.
 * Tirar uma mesa da sala não a apaga (as contas antigas apontam para ela): fica inactiva e o QR morre.
 */
@Controller('admin/tables')
@UseGuards(StaffGuard)
export class TablesAdminController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async urlBase(tenantId: string) {
    return this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { slug: true, domain: true, brand: { select: { domain: true } } } });
  }

  private view(m: Row, base: Awaited<ReturnType<TablesAdminController['urlBase']>>, openTabs: Set<string>) {
    return {
      id: m.id, number: m.number, label: m.label, zone: m.zone, seats: m.seats, shape: m.shape,
      x: m.posX, y: m.posY, w: m.width, h: m.height, token: m.token, url: tableUrl(base, m.token), hasOpenTab: openTabs.has(m.id),
    };
  }

  @Get()
  async list(@CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const base = await this.urlBase(t.id);
    const [tables, open] = await this.prisma.withTenant(t.id, (tx) =>
      Promise.all([
        tx.diningTable.findMany({ where: { active: true }, orderBy: [{ zone: 'asc' }, { number: 'asc' }], select: SELECT }),
        tx.tab.findMany({ where: { status: 'OPEN' }, select: { tableId: true } }),
      ]),
    );
    const openTabs = new Set(open.map((o) => o.tableId));
    // url: o link que vai no QR (domínio do restaurante ou da marca; ?r= em desenvolvimento)
    return tables.map((m) => this.view(m, base, openTabs));
  }

  @Post()
  async create(@Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(NewTable, body);
    const base = await this.urlBase(t.id);
    const row = await this.prisma.withTenant(t.id, async (tx) => {
      const agg = await tx.diningTable.aggregate({ where: { active: true }, _max: { number: true } });
      const number = d.number ?? (agg._max.number ?? 0) + 1;
      // Sem posição: põe-se à direita da última mesa da zona
      let x = d.x, y = d.y;
      if (x === undefined || y === undefined) {
        const inZone = await tx.diningTable.findMany({ where: { active: true, zone: d.zone }, select: { posX: true, posY: true, width: true } });
        const right = inZone.reduce((m, z) => Math.max(m, z.posX + z.width), 0);
        x = inZone.length ? Math.min(right + 48, 1600) : 40;
        y = inZone.length ? Math.min(...inZone.map((z) => z.posY)) : 40;
      }
      return tx.diningTable.create({
        data: {
          tenantId: t.id, number, label: d.label ?? `Mesa ${number}`, zone: d.zone, seats: d.seats ?? 4, shape: d.shape ?? 'RECT',
          posX: x, posY: y, width: d.w ?? 132, height: d.h ?? 132, token: newTableToken(),
        },
        select: SELECT,
      });
    });
    return this.view(row, base, new Set());
  }

  @Patch(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(TableFields.partial(), body);
    const r = await this.prisma.withTenant(t.id, (tx) =>
      tx.diningTable.updateMany({
        where: { id, active: true },
        data: { number: d.number, label: d.label, zone: d.zone, seats: d.seats, shape: d.shape, posX: d.x, posY: d.y, width: d.w, height: d.h },
      }),
    );
    if (r.count !== 1) throw new NotFoundException('Mesa não encontrada.');
    return { ok: true };
  }

  /** Guarda as posições depois de arrastar mesas na planta (tudo ou nada). */
  @Put('layout')
  async layout(@Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(Layout, body);
    await this.prisma.withTenant(t.id, async (tx) => {
      for (const m of d.tables) {
        const r = await tx.diningTable.updateMany({ where: { id: m.id, active: true }, data: { posX: m.x, posY: m.y } });
        if (r.count !== 1) throw new NotFoundException('Mesa não encontrada.');
      }
    });
    return { ok: true };
  }

  /** Tira a mesa da sala. Recusa se tiver conta aberta. O QR deixa logo de funcionar. */
  @Delete(':id')
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    await this.prisma.withTenant(t.id, async (tx) => {
      const open = await tx.tab.count({ where: { tableId: id, status: 'OPEN' } });
      if (open) throw new BadRequestException('Esta mesa tem uma conta aberta. Feche a conta antes de a tirar da sala.');
      const r = await tx.diningTable.updateMany({ where: { id, active: true }, data: { active: false, token: newTableToken(), waiterCalledAt: null } });
      if (r.count !== 1) throw new NotFoundException('Mesa não encontrada.');
    });
    return { ok: true };
  }

  @Post(':id/rotate-qr')
  async rotate(@Param('id', ParseUUIDPipe) id: string, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const token = newTableToken();
    const r = await this.prisma.withTenant(t.id, (tx) => tx.diningTable.updateMany({ where: { id, active: true }, data: { token } }));
    if (r.count !== 1) throw new NotFoundException('Mesa não encontrada.');
    const base = await this.urlBase(t.id);
    return { id, token, url: tableUrl(base, token) };
  }
}
