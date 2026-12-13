import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { assertManager } from '../catalog/presentation/products.controller';
import { CurrentStaff, StaffGuard } from '../identity/staff-auth';
import type { StaffClaims } from '../identity/token.service';
import { CurrentTenant } from '../tenancy/current-tenant.decorator';
import type { TenantContext } from '../tenancy/tenant-directory';
import { averageCost, doses, fromMilli, stockState, toBuy, toMilli, valueOf } from './stock-math';
import { StockService } from './stock.service';

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body);
  if (!r.success) throw new BadRequestException(r.error.issues[0]?.message ?? 'Dados inválidos.');
  return r.data;
}

/** Quantidade numa unidade inteira (kg, L, un), até 3 casas decimais. */
const Qty = z.number().finite().min(0.001, 'A quantidade tem de ser maior que zero.').max(1_000_000);
const Name = z.string().trim().min(2, 'Nome com pelo menos 2 letras.').max(60);
const Category = z.string().trim().min(2, 'Indique a categoria.').max(30);
const Unit = z.enum(['KG', 'L', 'UN']);

const NewItem = z.object({
  name: Name, category: Category, unit: Unit,
  minQty: z.number().finite().min(0).max(1_000_000),
  /** Stock inicial (opcional) e o custo por unidade inteira, em cêntimos */
  qty: z.number().finite().min(0).max(1_000_000).default(0),
  unitCost: z.number().int().min(0).max(1_000_000_000).default(0),
});
const EditItem = z.object({ name: Name, category: Category, minQty: z.number().finite().min(0).max(1_000_000), active: z.boolean() }).partial();
const Entry = z.object({
  qty: Qty,
  /** Pago no total, em cêntimos */
  paid: z.number().int().min(0).max(100_000_000_000),
  supplier: z.string().trim().max(60).optional().transform((v) => v || null),
});
const LOSS_REASONS = ['Estragou', 'Caiu ou partiu', 'Passou o prazo', 'Refeição da equipa', 'Outro'] as const;
const Loss = z.object({ qty: Qty, reason: z.enum(LOSS_REASONS), note: z.string().trim().max(120).optional() });
const Count = z.object({ lines: z.array(z.object({ itemId: z.string().uuid(), counted: z.number().finite().min(0).max(1_000_000) })).min(1).max(300) });
const Recipe = z.object({ lines: z.array(z.object({ itemId: z.string().uuid(), qty: Qty })).max(40) });
const Settings = z.object({ deduct: z.boolean(), autoOff: z.boolean() });
const KINDS = ['IN', 'SALE', 'LOSS', 'COUNT'] as const;

const DAY = 86_400_000;
/** Dias de vendas usados para o "dá para". */
const WINDOW_DAYS = 14;

@Controller('admin/stock')
@UseGuards(StaffGuard)
export class StockController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StockService) private readonly stock: StockService,
  ) {}

  /** Artigos, estado, "dá para", valor e os indicadores do topo. */
  @Get('items')
  items(@CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    return this.prisma.withTenant(t.id, async (tx) => {
      const [rows, tenant] = await Promise.all([
        tx.stockItem.findMany({ where: { active: true }, orderBy: [{ category: 'asc' }, { name: 'asc' }] }),
        tx.tenant.findUniqueOrThrow({ where: { id: t.id }, select: { stockDeduct: true, stockAutoOff: true } }),
      ]);
      const since = new Date(Date.now() - WINDOW_DAYS * DAY);
      const sales = await tx.stockMove.groupBy({ by: ['itemId'], where: { kind: 'SALE', createdAt: { gte: since } }, _sum: { qty: true } });
      const daily = new Map(sales.map((r) => [r.itemId, -(r._sum.qty ?? 0) / WINDOW_DAYS]));
      const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
      const losses = await tx.stockMove.findMany({ where: { kind: 'LOSS', createdAt: { gte: monthStart } }, select: { qty: true, unitCost: true } });

      const items = rows.map((i) => {
        const perDay = daily.get(i.id) ?? 0;
        return {
          id: i.id, name: i.name, category: i.category, unit: i.unit,
          qty: fromMilli(i.qty), minQty: fromMilli(i.minQty), avgCost: i.avgCost, value: valueOf(Math.max(i.qty, 0), i.avgCost),
          state: stockState(i.qty, i.minQty),
          /** Dias que o stock dura ao consumo médio (null = sem vendas no período) */
          days: perDay > 0 ? Math.max(0, i.qty) / perDay : null,
          toBuy: fromMilli(toBuy(i.qty, i.minQty)),
        };
      });
      const need = items.filter((i) => i.state !== 'OK');
      return {
        items,
        categories: [...new Set(items.map((i) => i.category))],
        kpis: {
          count: items.length, need: need.length, out: need.filter((i) => i.state === 'OUT').length, low: need.filter((i) => i.state === 'LOW').length,
          value: items.reduce((v, i) => v + i.value, 0),
          lossesMonth: losses.reduce((v, m) => v + valueOf(-m.qty, m.unitCost), 0), lossesCount: losses.length,
        },
        settings: { deduct: tenant.stockDeduct, autoOff: tenant.stockAutoOff },
      };
    });
  }

  /** Só o número de artigos que precisam de compra (para o aviso no menu lateral). */
  @Get('alerts')
  async alerts(@CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const [row] = await this.prisma.withTenant(t.id, (tx) =>
      tx.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM stock_items WHERE active AND (qty <= 0 OR qty < min_qty)`,
    );
    return { need: Number(row?.n ?? 0) };
  }

  @Post('items')
  async create(@Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(NewItem, body);
    try {
      return await this.prisma.withTenant(t.id, async (tx) => {
        const qty = toMilli(d.qty);
        const item = await tx.stockItem.create({ data: { tenantId: t.id, name: d.name, category: d.category, unit: d.unit, minQty: toMilli(d.minQty), qty, avgCost: d.unitCost } });
        if (qty > 0) {
          await tx.stockMove.create({ data: { tenantId: t.id, itemId: item.id, kind: 'IN', qty, unitCost: d.unitCost, paid: valueOf(qty, d.unitCost), reason: 'Stock inicial', staffId: s.sub } });
        }
        return { id: item.id };
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new BadRequestException('Já existe um artigo com esse nome.');
      throw e;
    }
  }

  /** Mudar nome, categoria, mínimo ou arquivar. A unidade não muda (as receitas e os movimentos dependem dela). */
  @Patch('items/:id')
  async edit(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(EditItem, body);
    try {
      return await this.prisma.withTenant(t.id, async (tx) => {
        const r = await tx.stockItem.updateMany({
          where: { id },
          data: { name: d.name, category: d.category, minQty: d.minQty === undefined ? undefined : toMilli(d.minQty), active: d.active },
        });
        if (r.count !== 1) throw new NotFoundException('Artigo não encontrado.');
        if (d.active !== undefined) await this.stock.refreshStockOut(tx, t.id);
        return { ok: true };
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new BadRequestException('Já existe um artigo com esse nome.');
      throw e;
    }
  }

  /** Entrada (compra): soma ao stock e recalcula o custo médio. */
  @Post('items/:id/entries')
  entry(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(Entry, body);
    const qty = toMilli(d.qty);
    return this.prisma.withTenant(t.id, async (tx) => {
      const item = await this.lock(tx, id);
      const avg = averageCost(item.qty, item.avg_cost, qty, d.paid);
      await tx.stockItem.update({ where: { id }, data: { qty: { increment: qty }, avgCost: avg } });
      await tx.stockMove.create({ data: { tenantId: t.id, itemId: id, kind: 'IN', qty, unitCost: qty ? Math.round((d.paid * 1000) / qty) : 0, paid: d.paid, supplier: d.supplier, staffId: s.sub } });
      await this.stock.refreshStockOut(tx, t.id);
      return { qty: fromMilli(item.qty + qty), avgCost: avg };
    });
  }

  /** Quebra: estragou, partiu, prazo… Não pode tirar mais do que há. */
  @Post('items/:id/losses')
  loss(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(Loss, body);
    const qty = toMilli(d.qty);
    return this.prisma.withTenant(t.id, async (tx) => {
      const item = await this.lock(tx, id);
      if (qty > item.qty) throw new BadRequestException(`Só há ${fromMilli(Math.max(item.qty, 0)).toLocaleString('pt-AO')} em stock. Se a contagem não bate certo, use a Contagem.`);
      await tx.stockItem.update({ where: { id }, data: { qty: { decrement: qty } } });
      await tx.stockMove.create({ data: { tenantId: t.id, itemId: id, kind: 'LOSS', qty: -qty, unitCost: item.avg_cost, reason: d.note ? `${d.reason} · ${d.note}` : d.reason, staffId: s.sub } });
      await this.stock.refreshStockOut(tx, t.id);
      return { qty: fromMilli(item.qty - qty), value: valueOf(qty, item.avg_cost) };
    });
  }

  /** Contagem física: o contado passa a ser o stock; cada diferença fica como movimento. */
  @Post('counts')
  count(@Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const { lines } = parse(Count, body);
    if (new Set(lines.map((l) => l.itemId)).size !== lines.length) throw new BadRequestException('O mesmo artigo aparece duas vezes.');
    return this.prisma.withTenant(t.id, async (tx) => {
      let changed = 0;
      let value = 0;
      for (const l of lines) {
        const item = await this.lock(tx, l.itemId);
        const counted = toMilli(l.counted);
        const diff = counted - item.qty;
        if (diff === 0) continue;
        await tx.stockItem.update({ where: { id: l.itemId }, data: { qty: counted } });
        await tx.stockMove.create({ data: { tenantId: t.id, itemId: l.itemId, kind: 'COUNT', qty: diff, unitCost: item.avg_cost, reason: `Contado ${fromMilli(counted)}, o sistema dizia ${fromMilli(item.qty)}`, staffId: s.sub } });
        changed++;
        value += valueOf(diff, item.avg_cost);
      }
      await this.stock.refreshStockOut(tx, t.id);
      return { changed, value };
    });
  }

  /** Histórico: entradas, vendas, quebras e contagens, com quem e porquê. */
  @Get('moves')
  moves(@Query('kind') kind: string | undefined, @Query('days') daysRaw: string | undefined, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const k = KINDS.find((x) => x === kind);
    const days = Math.min(Math.max(Number(daysRaw) || 7, 1), 90);
    return this.prisma.withTenant(t.id, async (tx) => {
      const since = new Date(Date.now() - days * DAY);
      const [rows, counts] = await Promise.all([
        tx.stockMove.findMany({
          where: { createdAt: { gte: since }, ...(k ? { kind: k } : {}) },
          orderBy: { createdAt: 'desc' }, take: 300,
          include: { item: { select: { name: true, unit: true } } },
        }),
        tx.stockMove.groupBy({ by: ['kind'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
      ]);
      const staffIds = [...new Set(rows.map((r) => r.staffId).filter((x): x is string => !!x))];
      const orderIds = [...new Set(rows.map((r) => r.orderId).filter((x): x is string => !!x))];
      const [staff, orders] = await Promise.all([
        tx.staffUser.findMany({ where: { id: { in: staffIds } }, select: { id: true, name: true } }),
        tx.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, table: { select: { label: true } }, items: { select: { name: true, quantity: true } } } }),
      ]);
      const who = new Map(staff.map((x) => [x.id, x.name]));
      const ord = new Map(orders.map((o) => [o.id, o]));
      return {
        days,
        counts: Object.fromEntries(counts.map((c) => [c.kind, c._count._all])),
        moves: rows.map((m) => {
          const o = m.orderId ? ord.get(m.orderId) : undefined;
          return {
            id: m.id, at: m.createdAt.toISOString(), kind: m.kind, item: m.item.name, unit: m.item.unit,
            qty: fromMilli(m.qty), value: valueOf(Math.abs(m.qty), m.unitCost),
            who: o ? `Pedido da ${o.table.label}` : m.staffId ? who.get(m.staffId) ?? '—' : '—',
            why: o ? o.items.map((i) => `${i.quantity}× ${i.name}`).join(', ') : [m.kind === 'IN' && !m.reason ? 'Compra' : m.reason, m.supplier].filter(Boolean).join(' · '),
            paid: m.paid, supplier: m.supplier,
          };
        }),
      };
    });
  }

  /** Pratos com a receita, o custo por dose, a margem e as doses que o stock dá. */
  @Get('recipes')
  recipes(@CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    return this.prisma.withTenant(t.id, async (tx) => {
      const [dishes, items, lines] = await Promise.all([
        tx.dish.findMany({ orderBy: [{ category: { position: 'asc' } }, { position: 'asc' }], select: { id: true, name: true, price: true, vatRate: true, stockOut: true, category: { select: { name: true } } } }),
        tx.stockItem.findMany({ where: { active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, unit: true, qty: true, avgCost: true, category: true } }),
        tx.recipeLine.findMany({ select: { dishId: true, itemId: true, qty: true } }),
      ]);
      const byId = new Map(items.map((i) => [i.id, i]));
      const stock = new Map(items.map((i) => [i.id, i.qty]));
      return {
        items: items.map((i) => ({ id: i.id, name: i.name, unit: i.unit, qty: fromMilli(i.qty), avgCost: i.avgCost, category: i.category })),
        dishes: dishes.map((d) => {
          const rec = lines.filter((l) => l.dishId === d.id && byId.has(l.itemId));
          const cost = rec.reduce((v, l) => v + valueOf(l.qty, byId.get(l.itemId)!.avgCost), 0);
          const short = rec.find((l) => (stock.get(l.itemId) ?? 0) < l.qty);
          return {
            id: d.id, name: d.name, category: d.category.name, price: d.price, vatRate: d.vatRate, stockOut: d.stockOut,
            lines: rec.map((l) => ({ itemId: l.itemId, qty: fromMilli(l.qty) })),
            cost, doses: doses(rec, stock), short: short ? byId.get(short.itemId)!.name : null,
          };
        }),
      };
    });
  }

  /** Grava a receita inteira de um prato (substitui a anterior). Lista vazia = sem receita. */
  @Put('recipes/:dishId')
  saveRecipe(@Param('dishId', ParseUUIDPipe) dishId: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const { lines } = parse(Recipe, body);
    if (new Set(lines.map((l) => l.itemId)).size !== lines.length) throw new BadRequestException('O mesmo ingrediente aparece duas vezes.');
    return this.prisma.withTenant(t.id, async (tx) => {
      const dish = await tx.dish.findUnique({ where: { id: dishId }, select: { id: true } });
      if (!dish) throw new NotFoundException('Prato não encontrado.');
      const found = await tx.stockItem.count({ where: { id: { in: lines.map((l) => l.itemId) }, active: true } });
      if (found !== lines.length) throw new BadRequestException('Um dos ingredientes não existe no stock.');
      await tx.recipeLine.deleteMany({ where: { dishId } });
      if (lines.length) await tx.recipeLine.createMany({ data: lines.map((l) => ({ tenantId: t.id, dishId, itemId: l.itemId, qty: toMilli(l.qty) })) });
      await this.stock.refreshStockOut(tx, t.id);
      return { ok: true, lines: lines.length };
    });
  }

  /** As duas regras: descontar ao ir para a cozinha; esgotado automático no menu. */
  @Put('settings')
  settings(@Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const d = parse(Settings, body);
    return this.prisma.withTenant(t.id, async (tx) => {
      await tx.tenant.update({ where: { id: t.id }, data: { stockDeduct: d.deduct, stockAutoOff: d.autoOff } });
      await this.stock.refreshStockOut(tx, t.id);
      return d;
    });
  }

  /** Bloqueia o artigo para a operação (duas entradas ao mesmo tempo não se perdem). */
  private async lock(tx: Prisma.TransactionClient, id: string) {
    const [item] = await tx.$queryRaw<Array<{ id: string; qty: number; avg_cost: number }>>`
      SELECT id, qty, avg_cost FROM stock_items WHERE id = ${id}::uuid AND active FOR UPDATE`;
    if (!item) throw new NotFoundException('Artigo não encontrado.');
    return item;
  }
}
