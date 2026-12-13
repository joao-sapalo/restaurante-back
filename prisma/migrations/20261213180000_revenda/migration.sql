-- CreateEnum
CREATE TYPE "TenantStatus" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "TenantPlan" AS ENUM ('ESSENCIAL', 'PROFISSIONAL', 'PREMIUM');

-- CreateEnum
CREATE TYPE "PlatformRole" AS ENUM ('ADMIN', 'RESELLER');

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "domain" TEXT;

-- AlterTable
ALTER TABLE "tenants" DROP COLUMN "theme_id",
ADD COLUMN     "contact_email" TEXT,
ADD COLUMN     "contact_name" TEXT,
ADD COLUMN     "contact_phone" TEXT,
ADD COLUMN     "domain" TEXT,
ADD COLUMN     "nif" TEXT,
ADD COLUMN     "plan" "TenantPlan" NOT NULL DEFAULT 'ESSENCIAL',
ADD COLUMN     "status" "TenantStatus" NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN     "suspend_reason" TEXT,
ADD COLUMN     "suspended_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "platform_users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "PlatformRole" NOT NULL,
    "brand_id" UUID,
    "password_hash" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_users_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "platform_users_email_key" ON "platform_users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "brands_domain_key" ON "brands"("domain");

-- CreateIndex
CREATE UNIQUE INDEX "tenants_domain_key" ON "tenants"("domain");

-- AddForeignKey
ALTER TABLE "platform_users" ADD CONSTRAINT "platform_users_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Um revendedor pertence sempre a uma marca
ALTER TABLE "platform_users" ADD CONSTRAINT "platform_users_reseller_brand" CHECK ("role" <> 'RESELLER' OR "brand_id" IS NOT NULL);

-- Portal: a API (mesaviva_app) cria restaurantes, gere contas do portal e o domínio das marcas.
-- Estas tabelas não têm RLS (não pertencem a um restaurante); o acesso é controlado pelas rotas /platform.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mesaviva_app') THEN
    GRANT SELECT, INSERT, UPDATE ON tenants TO mesaviva_app;
    GRANT SELECT, UPDATE ON brands TO mesaviva_app;
    GRANT SELECT, INSERT, UPDATE ON platform_users TO mesaviva_app;
  END IF;
END $$;
