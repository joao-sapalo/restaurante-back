-- AlterTable
ALTER TABLE "tabs" ADD COLUMN     "service_rate" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "service_rate" INTEGER NOT NULL DEFAULT 0;


-- Taxa de serviço entre 0% e 20%
ALTER TABLE "tabs" ADD CONSTRAINT "tabs_service_rate_check" CHECK ("service_rate" BETWEEN 0 AND 20);
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_service_rate_check" CHECK ("service_rate" BETWEEN 0 AND 20);
