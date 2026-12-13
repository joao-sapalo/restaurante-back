import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put,
  UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { LocalMediaStorage, MediaRejected } from '../../infrastructure/storage/media-storage';
import { assertManager } from '../catalog/presentation/products.controller';
import { hashPin, verifyPin } from '../identity/pin-hasher';
import { newPin } from '../identity/secrets';
import { CurrentStaff, forgetStaff, StaffGuard } from '../identity/staff-auth';
import type { StaffClaims } from '../identity/token.service';
import { CurrentTenant } from '../tenancy/current-tenant.decorator';
import { TenantDirectory, tableUrl, type TenantContext } from '../tenancy/tenant-directory';
import { isOpenAt, OpeningHoursSchema, readHours } from './opening-hours';

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new BadRequestException(first ? `${first.path.join('.') || 'pedido'}: ${first.message}` : 'Dados inválidos.');
  }
  return r.data;
}

const optText = (max: number) => z.string().trim().max(max).transform((v) => v || null).nullable();

const RestaurantBody = z.object({
  name: z.string().trim().min(2).max(80),
  nif: z.string().trim().regex(/^[0-9A-Z]{9,14}$/, 'NIF com 9 a 14 caracteres (números e letras maiúsculas)').or(z.literal('')).transform((v) => v || null).nullable(),
  phone: optText(30),
  address: optText(160),
  receiptFooter: optText(80),
  openingHours: OpeningHoursSchema.nullable(),
  defaultPayment: z.enum(['CASH', 'MULTICAIXA_EXPRESS', 'CARD_TPA', 'TRANSFER']),
  /** Taxa de serviço proposta ao cliente, em % (0 = sem taxa) */
  serviceRate: z.number().int().min(0).max(20),
});

const ASSIGNABLE = ['MANAGER', 'CASHIER', 'WAITER', 'KITCHEN'] as const;
const NewStaffBody = z.object({ name: z.string().trim().min(2).max(60), role: z.enum(ASSIGNABLE) });
const StaffPatch = z.object({ name: z.string().trim().min(2).max(60).optional(), role: z.enum(ASSIGNABLE).optional(), active: z.boolean().optional() });

type UploadedBlob = { buffer: Buffer; size: number };

/**
 * Definições do restaurante: dados, horário, talão e equipa.
 * Só o dono e o gerente. O gerente não mexe no dono (nem no PIN dele).
 * Os PIN nunca são guardados nem devolvidos depois: mostram-se uma vez, quando são gerados.
 */
@Controller('admin/settings')
@UseGuards(StaffGuard)
export class SettingsController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TenantDirectory) private readonly directory: TenantDirectory,
    @Inject(LocalMediaStorage) private readonly storage: LocalMediaStorage,
  ) {}

  // ---------- restaurante ----------
  @Get('restaurant')
  async restaurant(@CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const r = await this.prisma.tenant.findUniqueOrThrow({ where: { id: t.id }, include: { brand: { select: { domain: true } } } });
    const menuUrl = tableUrl(r, 'TOKEN').replace(/\/t\/TOKEN.*$/, '');
    return {
      name: r.name, nif: r.nif, phone: r.phone, address: r.address, logoUrl: r.logoUrl, receiptFooter: r.receiptFooter,
      openingHours: readHours(r.openingHours), defaultPayment: r.defaultPayment, serviceRate: r.serviceRate, plan: r.plan,
      menuUrl, openNow: isOpenAt(r.openingHours),
    };
  }

  @Put('restaurant')
  async saveRestaurant(@Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(RestaurantBody, body);
    await this.prisma.tenant.update({
      where: { id: t.id },
      data: { ...d, openingHours: d.openingHours ?? (null as unknown as Prisma.InputJsonValue) },
    });
    this.directory.invalidate(t.slug);
    return { ok: true, openNow: isOpenAt(d.openingHours) };
  }

  @Post('restaurant/logo')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  async uploadLogo(@UploadedFile() file: UploadedBlob | undefined, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    if (!file) throw new BadRequestException('Falta o ficheiro (campo "file").');
    let stored;
    try {
      stored = await this.storage.save(t.id, 'photo', file.buffer);
    } catch (e) {
      if (e instanceof MediaRejected) throw new BadRequestException(e.message);
      throw e;
    }
    const before = await this.prisma.tenant.findUniqueOrThrow({ where: { id: t.id }, select: { logoUrl: true } });
    await this.prisma.tenant.update({ where: { id: t.id }, data: { logoUrl: stored.url } });
    await this.storage.remove(t.id, before.logoUrl);
    this.directory.invalidate(t.slug);
    return { logoUrl: stored.url };
  }

  @Delete('restaurant/logo')
  async removeLogo(@CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const before = await this.prisma.tenant.findUniqueOrThrow({ where: { id: t.id }, select: { logoUrl: true } });
    await this.prisma.tenant.update({ where: { id: t.id }, data: { logoUrl: null } });
    await this.storage.remove(t.id, before.logoUrl);
    this.directory.invalidate(t.slug);
    return { ok: true };
  }

  // ---------- equipa ----------
  @Get('staff')
  async staff(@CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const rows = await this.prisma.withTenant(t.id, (tx) =>
      tx.staffUser.findMany({ orderBy: [{ active: 'desc' }, { createdAt: 'asc' }], select: { id: true, name: true, role: true, active: true, createdAt: true, lastLoginAt: true } }),
    );
    return rows.map((r) => ({ ...r, isMe: r.id === s.sub }));
  }

  @Post('staff')
  async createStaff(@Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(NewStaffBody, body);
    return this.prisma.withTenant(t.id, async (tx) => {
      const pin = await this.uniquePin(tx, null);
      const row = await tx.staffUser.create({ data: { tenantId: t.id, name: d.name, role: d.role, pinHash: await hashPin(pin) }, select: { id: true, name: true, role: true } });
      return { staff: row, pin };
    });
  }

  @Patch('staff/:id')
  async patchStaff(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(StaffPatch, body);
    return this.prisma.withTenant(t.id, async (tx) => {
      const target = await tx.staffUser.findUnique({ where: { id } });
      if (!target) throw new NotFoundException('Pessoa não encontrada.');
      if (target.role === 'OWNER') {
        if (s.role !== 'OWNER') throw new ForbiddenException('Só o dono pode alterar os dados do dono.');
        if (d.role !== undefined || d.active === false) throw new BadRequestException('O dono não pode mudar de função nem ser bloqueado.');
      }
      if (id === s.sub && d.active === false) throw new BadRequestException('Não pode bloquear a sua própria entrada.');
      if (id === s.sub && d.role !== undefined && d.role !== target.role) throw new BadRequestException('Não pode mudar a sua própria função.');
      // Ao reactivar gera-se sempre um PIN novo: o antigo pode ter sido dado entretanto a outra pessoa
      // (os PIN guardam-se com sal, por isso não se consegue comparar sem os conhecer).
      const pin = d.active === true && !target.active ? await this.uniquePin(tx, id) : null;
      const row = await tx.staffUser.update({
        where: { id },
        data: { ...d, ...(pin ? { pinHash: await hashPin(pin) } : {}) },
        select: { id: true, name: true, role: true, active: true },
      });
      forgetStaff(id);
      return { staff: row, pin };
    });
  }

  /** Novo PIN para alguém da equipa (o antigo deixa logo de funcionar). */
  @Post('staff/:id/pin')
  async resetPin(@Param('id', ParseUUIDPipe) id: string, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    return this.prisma.withTenant(t.id, async (tx) => {
      const target = await tx.staffUser.findUnique({ where: { id } });
      if (!target) throw new NotFoundException('Pessoa não encontrada.');
      if (target.role === 'OWNER' && s.role !== 'OWNER') throw new ForbiddenException('Só o dono pode mudar o PIN do dono.');
      const pin = await this.uniquePin(tx, id);
      await tx.staffUser.update({ where: { id }, data: { pinHash: await hashPin(pin) } });
      forgetStaff(id);
      return { pin };
    });
  }

  /** PIN de 6 dígitos que ninguém mais da equipa tem (a entrada procura a pessoa pelo PIN). */
  private async uniquePin(tx: Prisma.TransactionClient, exceptId: string | null): Promise<string> {
    const others = await tx.staffUser.findMany({ where: exceptId ? { id: { not: exceptId } } : {}, select: { pinHash: true } });
    for (let i = 0; i < 20; i++) {
      const pin = newPin(6);
      if (!(await Promise.all(others.map((o) => verifyPin(pin, o.pinHash)))).some(Boolean)) return pin;
    }
    throw new Error('Não foi possível gerar um PIN único.');
  }

}
