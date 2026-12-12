import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put,
  UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { CurrentStaff, StaffGuard } from '../../identity/staff-auth';
import type { StaffClaims } from '../../identity/token.service';
import { CurrentTenant } from '../../tenancy/current-tenant.decorator';
import type { TenantContext } from '../../tenancy/tenant.middleware';
import { LocalMediaStorage, MediaRejected, type MediaKind, type StoredMedia } from '../../../infrastructure/storage/media-storage';
import { CategoryInputSchema, ProductInputSchema } from '../application/product-input';
import { ProductAdmin, ProductRuleError } from '../infrastructure/product-admin';

/** Só o dono e o gerente gerem o catálogo e vêem o painel. */
export function assertManager(staff: StaffClaims) {
  if (staff.role !== 'OWNER' && staff.role !== 'MANAGER') throw new ForbiddenException('Só o dono ou o gerente podem fazer isto.');
}

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new BadRequestException({ message: first ? `${first.path.join('.') || 'pedido'}: ${first.message}` : 'Dados inválidos.', issues: r.error.flatten() });
  }
  return r.data;
}

async function run<T>(fn: () => Promise<T | null>): Promise<T> {
  try {
    const r = await fn();
    if (r === null) throw new NotFoundException('Produto não encontrado.');
    return r;
  } catch (e) {
    if (e instanceof ProductRuleError || e instanceof MediaRejected) throw new BadRequestException(e.message);
    throw e;
  }
}

const KIND = z.enum(['photo', 'video', 'model']);
const SLOT_BY_KIND: Record<MediaKind, Array<StoredMedia['slot']>> = { photo: ['imageUrl'], video: ['videoUrl'], model: ['modelGlbUrl', 'modelUsdzUrl'] };
type UploadedBlob = { buffer: Buffer; size: number };

@Controller('admin')
@UseGuards(StaffGuard)
export class ProductsController {
  constructor(
    @Inject(ProductAdmin) private readonly products: ProductAdmin,
    @Inject(LocalMediaStorage) private readonly storage: LocalMediaStorage,
  ) {}

  @Get('products')
  list(@CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    return this.products.list(t.id);
  }

  @Get('products/:id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    return run(() => this.products.get(t.id, id));
  }

  @Post('products')
  create(@Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const input = parse(ProductInputSchema, body);
    return run(() => this.products.create(t.id, s.sub, input));
  }

  @Put('products/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const input = parse(ProductInputSchema, body);
    return run(() => this.products.update(t.id, s.sub, id, input));
  }

  @Patch('products/:id/availability')
  availability(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const { available } = parse(z.object({ available: z.boolean() }), body);
    return run(() => this.products.setAvailable(t.id, s.sub, id, available));
  }

  /** Carrega foto, vídeo ou modelo 3D. O tipo real é verificado pelos primeiros bytes do ficheiro. */
  @Post('products/:id/media/:kind')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 40 * 1024 * 1024, files: 1 } }))
  async upload(
    @Param('id', ParseUUIDPipe) id: string, @Param('kind') rawKind: string, @UploadedFile() file: UploadedBlob | undefined,
    @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims,
  ) {
    assertManager(s);
    const kind = parse(KIND, rawKind);
    if (!file) throw new BadRequestException('Falta o ficheiro (campo "file").');
    const stored = await run(() => this.storage.save(t.id, kind, file.buffer));
    const result = await this.products.setMedia(t.id, s.sub, id, stored);
    if (!result) {
      await this.storage.remove(t.id, stored.url);
      throw new NotFoundException('Produto não encontrado.');
    }
    await this.storage.remove(t.id, result.previous);
    return { slot: stored.slot, url: stored.url, size: stored.size };
  }

  @Delete('products/:id/media/:kind')
  async removeMedia(@Param('id', ParseUUIDPipe) id: string, @Param('kind') rawKind: string, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const kind = parse(KIND, rawKind);
    for (const slot of SLOT_BY_KIND[kind]) {
      const r = await run(() => this.products.setMedia(t.id, s.sub, id, { slot, url: null }));
      await this.storage.remove(t.id, r.previous);
    }
    return { ok: true };
  }

  @Post('categories')
  createCategory(@Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const { name } = parse(CategoryInputSchema, body);
    return run(() => this.products.createCategory(t.id, name));
  }
}
