-- Os tokens dos QR eram previsíveis ("mesa-7"): qualquer pessoa podia pedir para outra mesa
-- sem estar no restaurante. Passam a ser aleatórios (128 bits, 32 caracteres hexadecimais).
-- As tabelas têm FORCE ROW LEVEL SECURITY, por isso a actualização corre restaurante a restaurante.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', t.id::text, true);
    UPDATE dining_tables
       SET token = replace(gen_random_uuid()::text, '-', '')
     WHERE token !~ '^[0-9a-f]{32}$';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
