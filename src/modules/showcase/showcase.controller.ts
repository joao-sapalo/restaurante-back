import {
  BadRequestException, Body, Controller, Get, Inject, NotFoundException, Post, Put, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { LocalMediaStorage, MediaRejected } from '../../infrastructure/storage/media-storage';
import { assertManager } from '../catalog/presentation/products.controller';
import { CurrentStaff, StaffGuard } from '../identity/staff-auth';
import type { StaffClaims } from '../identity/token.service';
import { CurrentTenant } from '../tenancy/current-tenant.decorator';
import { TenantDirectory, tableUrl, type TenantContext } from '../tenancy/tenant-directory';
import { EMPTY_SHOWCASE, readShowcase, ShowcaseSchema, type Showcase } from './showcase-schema';

type UploadedBlob = { buffer: Buffer; size: number };

/** Todas as fotos que a montra usa. */
const photosOf = (s: Showcase | null) => new Set((s?.scenes ?? []).map((x) => x.imageUrl));

/** Montra pública: o que o visitante vê no endereço do restaurante. */
@Controller('showcase')
export class ShowcaseController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get()
  async get(@CurrentTenant() t: TenantContext) {
    const row = await this.prisma.tenant.findUniqueOrThrow({ where: { id: t.id }, select: { showcase: true, address: true } });
    const s = readShowcase(row.showcase);
    if (!s?.enabled) throw new NotFoundException('Este restaurante ainda não tem montra.');
    // O anel 3D mostra os pratos do menu que têm foto
    const dishes = await this.prisma.withTenant(t.id, (tx) =>
      tx.dish.findMany({
        where: { showInMenu: true, imageUrl: { not: null }, NOT: { imageUrl: '' } },
        orderBy: [{ category: { position: 'asc' } }, { position: 'asc' }], take: 12,
        select: { id: true, name: true, description: true, price: true, imageUrl: true, category: { select: { name: true } } },
      }),
    );
    return {
      name: t.name, logoUrl: t.logoUrl, address: row.address, brand: t.brand,
      theme: s.theme, whatsapp: s.whatsapp, scenes: s.scenes, events: s.events, hours: s.hours,
      dishes: dishes.map((d) => ({ id: d.id, name: d.name, description: d.description, price: d.price, imageUrl: d.imageUrl!, category: d.category.name })),
    };
  }
}

/** Editor da montra no POS. Só o dono e o gerente. */
@Controller('admin/settings/showcase')
@UseGuards(StaffGuard)
export class ShowcaseAdminController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TenantDirectory) private readonly directory: TenantDirectory,
    @Inject(LocalMediaStorage) private readonly storage: LocalMediaStorage,
  ) {}

  @Get()
  async get(@CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const r = await this.prisma.tenant.findUniqueOrThrow({ where: { id: t.id }, include: { brand: { select: { domain: true } } } });
    // Endereço público da montra: o mesmo do menu, sem a mesa
    const url = tableUrl(r, 'X').replace(/\/t\/X/, '/');
    return { showcase: readShowcase(r.showcase) ?? EMPTY_SHOWCASE, url, address: r.address };
  }

  @Put()
  async save(@Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const r = ShowcaseSchema.safeParse(body);
    if (!r.success) {
      const i = r.error.issues[0];
      throw new BadRequestException(i?.message ?? 'Dados inválidos.');
    }
    const next = r.data;
    const foreign = next.scenes.find((x) => !this.storage.owns(t.id, x.imageUrl));
    if (foreign) throw new BadRequestException(`A foto da cena "${foreign.label}" tem de ser carregada aqui.`);
    const before = await this.prisma.tenant.findUniqueOrThrow({ where: { id: t.id }, select: { showcase: true } });
    await this.prisma.tenant.update({ where: { id: t.id }, data: { showcase: next as unknown as Prisma.InputJsonValue } });
    // Fotos que deixaram de ser usadas
    const keep = photosOf(next);
    for (const url of photosOf(readShowcase(before.showcase))) if (!keep.has(url)) await this.storage.remove(t.id, url);
    this.directory.invalidate(t.slug);
    return { ok: true, enabled: next.enabled };
  }

  /** Carrega a foto de uma cena. Fica guardada quando a montra for gravada. */
  @Post('photo')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  async photo(@UploadedFile() file: UploadedBlob | undefined, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    if (!file) throw new BadRequestException('Falta o ficheiro (campo "file").');
    try {
      const stored = await this.storage.save(t.id, 'photo', file.buffer);
      return { imageUrl: stored.url };
    } catch (e) {
      if (e instanceof MediaRejected) throw new BadRequestException(e.message);
      throw e;
    }
  }
}
