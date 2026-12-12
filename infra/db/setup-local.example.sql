-- Modelo do script de arranque da base LOCAL.
-- Copie para infra/db/setup-local.sql (fora do git), troque as passwords e corra UMA vez
-- como superutilizador do Postgres:  psql -U postgres -f infra/db/setup-local.sql
--
-- Cria dois papéis:
--   mesaviva_owner: dono da base, corre as migrações e o seed
--   mesaviva_app:   usado pela API; NÃO é superuser nem tem BYPASSRLS, por isso o RLS aplica-se
CREATE ROLE mesaviva_owner LOGIN PASSWORD 'TROQUE_ESTA_PASSWORD_OWNER' CREATEDB;
CREATE ROLE mesaviva_app   LOGIN PASSWORD 'TROQUE_ESTA_PASSWORD_APP' NOSUPERUSER NOBYPASSRLS;
CREATE DATABASE mesaviva OWNER mesaviva_owner;
CREATE DATABASE mesaviva_shadow OWNER mesaviva_owner;
\connect mesaviva
GRANT ALL ON SCHEMA public TO mesaviva_owner;
