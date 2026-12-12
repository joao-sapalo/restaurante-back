-- Isolamento multi-tenant com Row-Level Security.
-- A API define, em cada transacção:  SELECT set_config('app.tenant_id', '<uuid>', true);
-- Sem esse valor, current_setting(..., true) devolve NULL e nenhuma linha é visível.
-- FORCE faz com que até o dono das tabelas fique sujeito às políticas.

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['categories', 'dishes', 'dining_tables', 'orders', 'order_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
         WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;

-- Permissões do papel da API (criado fora das migrações, por ambiente).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mesaviva_app') THEN
    GRANT USAGE ON SCHEMA public TO mesaviva_app;
    GRANT SELECT ON tenants TO mesaviva_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON categories, dishes, dining_tables, orders, order_items TO mesaviva_app;
  ELSE
    RAISE NOTICE 'Papel mesaviva_app não existe: crie-o e repita os GRANT (ver infra/db/setup-local.sql).';
  END IF;
END $$;
