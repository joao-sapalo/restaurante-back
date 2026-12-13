-- AlterTable
ALTER TABLE "dining_tables" ADD COLUMN     "active" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "staff_users" ADD COLUMN     "last_login_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "address" TEXT,
ADD COLUMN     "default_payment" "PaymentMethod" NOT NULL DEFAULT 'CARD_TPA',
ADD COLUMN     "logo_url" TEXT,
ADD COLUMN     "opening_hours" JSONB,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "receipt_footer" TEXT;

