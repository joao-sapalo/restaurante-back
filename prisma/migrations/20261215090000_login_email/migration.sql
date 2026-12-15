-- Entrada com e-mail e palavra-passe (em vez de PIN) e entrada do administrador da plataforma nos restaurantes.

-- AlterTable
ALTER TABLE "staff_users" ADD COLUMN     "email" TEXT,
ADD COLUMN     "password_hash" TEXT,
ADD COLUMN     "platform_user_id" UUID,
ALTER COLUMN "pin_hash" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "staff_users_email_key" ON "staff_users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "staff_users_tenant_id_platform_user_id_key" ON "staff_users"("tenant_id", "platform_user_id");

-- AddForeignKey
ALTER TABLE "staff_users" ADD CONSTRAINT "staff_users_platform_user_id_fkey" FOREIGN KEY ("platform_user_id") REFERENCES "platform_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- O login não sabe ainda o restaurante: só para LER, deixa ver a linha cujo e-mail é exactamente
-- o que a transacção indicou em app.login_email (nunca as outras). As políticas permissivas somam-se,
-- por isso o isolamento por restaurante continua igual para tudo o resto.
CREATE POLICY staff_login ON "staff_users" FOR SELECT
  USING (email IS NOT NULL AND email = NULLIF(current_setting('app.login_email', true), ''));
