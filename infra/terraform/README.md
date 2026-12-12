# Infra-estrutura (Terraform)
- `modules/`: blocos reutilizáveis (rede, postgres, redis, serviço-api, cloudflare).
- `envs/staging`, `envs/prod`: ambiente partilhado multi-tenant (pool).
- `envs/dedicated-<cliente>`: **mesmo módulo, outras variáveis** (silo do plano Dedicado).
Nunca há código diferente por cliente, só configuração.
