import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put,
  UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { LocalMediaStorage, MediaRejected } from '../../infrastructure/storage/media-storage';
import { assertManager } from '../catalog/presentation/products.controller';
import { hashPin } from '../identity/pin-hasher';
import { kitchenCode, sha256, tempPassword } from '../identity/secrets';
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
const Email = z.string().trim().toLowerCase().email('E-mail inválido').max(120);
const NewStaffBody = z.object({ name: z.string().trim().min(2).max(60), email: Email, role: z.enum(ASSIGNABLE) });
const StaffPatch = z.object({ name: z.string().trim().min(2).max(60).optional(), email: Email.optional(), role: z.enum(ASSIGNABLE).optional(), active: z.boolean().optional() });

type UploadedBlob = { buffer: Buffer; size: number };

/**
 * Definições do restaurante: dados, horário, talão e equipa.
 * Só o dono e o gerente. O gerente não mexe no dono (nem na palavra-passe dele).
 * As palavras-passe temporárias nunca são guardadas em claro: mostram-se uma vez, quando são geradas.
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
      tx.staffUser.findMany({
        where: { platformUserId: null }, // a entrada do administrador da plataforma não é da equipa
        orderBy: [{ active: 'desc' }, { createdAt: 'asc' }],
        select: { id: true, name: true, email: true, role: true, active: true, createdAt: true, lastLoginAt: true },
      }),
    );
    return rows.map((r) => ({ ...r, isMe: r.id === s.sub }));
  }

  @Post('staff')
  async createStaff(@Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(NewStaffBody, body);
    await this.assertEmailFree(d.email);
    const password = tempPassword();
    const row = await this.prisma
      .withTenant(t.id, async (tx) =>
        tx.staffUser.create({ data: { tenantId: t.id, name: d.name, email: d.email, role: d.role, passwordHash: await hashPin(password) }, select: { id: true, name: true, email: true, role: true } }),
      )
      .catch(emailTaken);
    return { staff: row, password };
  }

  @Patch('staff/:id')
  async patchStaff(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(StaffPatch, body);
    if (d.email) await this.assertEmailFree(d.email);
    return this.prisma
      .withTenant(t.id, async (tx) => {
        const target = await tx.staffUser.findUnique({ where: { id } });
        if (!target || target.platformUserId) throw new NotFoundException('Pessoa não encontrada.');
        if (target.role === 'OWNER') {
          if (s.role !== 'OWNER') throw new ForbiddenException('Só o dono pode alterar os dados do dono.');
          if (d.role !== undefined || d.active === false) throw new BadRequestException('O dono não pode mudar de função nem ser bloqueado.');
        }
        if (id === s.sub && d.active === false) throw new BadRequestException('Não pode bloquear a sua própria entrada.');
        if (id === s.sub && d.role !== undefined && d.role !== target.role) throw new BadRequestException('Não pode mudar a sua própria função.');
        // Quem ainda não tinha e-mail (equipa do tempo dos PIN) recebe logo uma palavra-passe para poder entrar
        const password = d.email && !target.passwordHash ? tempPassword() : null;
        const row = await tx.staffUser.update({
          where: { id },
          data: { ...d, ...(password ? { passwordHash: await hashPin(password) } : {}) },
          select: { id: true, name: true, email: true, role: true, active: true },
        });
        forgetStaff(id);
        return { staff: row, password };
      })
      .catch(emailTaken);
  }

  /** Palavra-passe temporária nova para alguém da equipa (a antiga deixa logo de funcionar). */
  @Post('staff/:id/password')
  async resetPassword(@Param('id', ParseUUIDPipe) id: string, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    return this.prisma.withTenant(t.id, async (tx) => {
      const target = await tx.staffUser.findUnique({ where: { id } });
      if (!target || target.platformUserId) throw new NotFoundException('Pessoa não encontrada.');
      if (target.role === 'OWNER' && s.role !== 'OWNER') throw new ForbiddenException('Só o dono pode mudar a palavra-passe do dono.');
      if (!target.email) throw new BadRequestException('Indique primeiro o e-mail desta pessoa.');
      const password = tempPassword();
      await tx.staffUser.update({ where: { id }, data: { passwordHash: await hashPin(password) } });
      forgetStaff(id);
      return { password };
    });
  }

  /** Código novo para os ecrãs da cozinha: mostra-se uma vez e o anterior deixa logo de funcionar. Só o dono. */
  @Post('kitchen-code')
  async renewKitchenCode(@CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    if (s.role !== 'OWNER') throw new ForbiddenException('Só o dono pode renovar o código da cozinha.');
    const code = kitchenCode();
    await this.prisma.tenant.update({ where: { id: t.id }, data: { kitchenTokenHash: sha256(code.toUpperCase()) } });
    return { kitchenCode: code };
  }

  /** O e-mail do administrador geral não pode ser usado pela equipa (o login daria prioridade ao administrador). */
  private async assertEmailFree(email: string) {
    if (await this.prisma.platformUser.findUnique({ where: { email }, select: { id: true } })) {
      throw new ConflictException('Este e-mail já está a ser usado.');
    }
  }
}

/** O e-mail é único em toda a plataforma: outro restaurante pode já o ter (sem que este o consiga ver). */
function emailTaken(e: unknown): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Este e-mail já está a ser usado.');
  throw e;
}
