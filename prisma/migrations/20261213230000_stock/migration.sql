-- CreateEnum
CREATE TYPE "StockUnit" AS ENUM ('KG', 'L', 'UN');

-- CreateEnum
CREATE TYPE "StockMoveKind" AS ENUM ('IN', 'SALE', 'LOSS', 'COUNT');

-- AlterTable
ALTER TABLE "dishes" ADD COLUMN     "stock_out" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "stock_deducted_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "stock_auto_off" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "stock_deduct" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "stock_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "unit" "StockUnit" NOT NULL,
    "qty" INTEGER NOT NULL DEFAULT 0,
    "min_qty" INTEGER NOT NULL DEFAULT 0,
    "avg_cost" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_moves" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "kind" "StockMoveKind" NOT NULL,
    "qty" INTEGER NOT NULL,
    "unit_cost" INTEGER NOT NULL,
    "paid" INTEGER,
    "supplier" TEXT,
    "reason" TEXT,
    "order_id" UUID,
    "staff_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_moves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recipe_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "dish_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" INTEGER NOT NULL,

    CONSTRAINT "recipe_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stock_items_tenant_id_category_idx" ON "stock_items"("tenant_id", "category");

-- CreateIndex
CREATE INDEX "stock_moves_tenant_id_created_at_idx" ON "stock_moves"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "stock_moves_tenant_id_item_id_created_at_idx" ON "stock_moves"("tenant_id", "item_id", "created_at");

-- CreateIndex
CREATE INDEX "recipe_lines_tenant_id_item_id_idx" ON "recipe_lines"("tenant_id", "item_id");

-- CreateIndex
CREATE UNIQUE INDEX "recipe_lines_dish_id_item_id_key" ON "recipe_lines"("dish_id", "item_id");

-- AddForeignKey
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_moves" ADD CONSTRAINT "stock_moves_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_moves" ADD CONSTRAINT "stock_moves_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "stock_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_dish_id_fkey" FOREIGN KEY ("dish_id") REFERENCES "dishes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "stock_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Quantidades razoáveis
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_min_qty_check" CHECK ("min_qty" >= 0);
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_avg_cost_check" CHECK ("avg_cost" >= 0);
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_qty_check" CHECK ("qty" > 0);
ALTER TABLE "stock_moves" ADD CONSTRAINT "stock_moves_qty_check" CHECK ("qty" <> 0);

-- Um nome de artigo por restaurante (ignorando maiúsculas)
CREATE UNIQUE INDEX "stock_items_tenant_name_key" ON "stock_items" ("tenant_id", lower("name"));

-- RLS nas tabelas novas
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_items', 'stock_moves', 'recipe_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
         WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;

-- Os movimentos só se acrescentam: a aplicação não os pode alterar nem apagar
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mesaviva_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON stock_items, recipe_lines TO mesaviva_app;
    GRANT SELECT, INSERT ON stock_moves TO mesaviva_app;
  END IF;
END $$;
