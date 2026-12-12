-- AlterTable
ALTER TABLE "dishes" ADD COLUMN     "code" TEXT,
ADD COLUMN     "option_groups" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "prep_minutes" INTEGER,
ADD COLUMN     "show_in_menu" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "show_in_pos" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "updated_by_id" UUID,
ADD COLUMN     "vat_rate" INTEGER NOT NULL DEFAULT 14,
ADD COLUMN     "video_url" TEXT;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "ready_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "orders_tenant_id_created_at_idx" ON "orders"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "payments_tenant_id_created_at_idx" ON "payments"("tenant_id", "created_at");
