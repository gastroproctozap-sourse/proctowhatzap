// Execução manual da sincronização SQL Server → Supabase (Etapa 3).
// Uso: node --env-file=.env --import tsx scripts/clinic/run-sync.ts
import { runClinicSync } from "../../src/lib/clinic/sync-service";

runClinicSync()
  .then(summary => {
    console.log(JSON.stringify(summary, null, 2));
    process.exit(summary.ok ? 0 : 1);
  })
  .catch(error => {
    console.error("SYNC_FATAL", error instanceof Error ? error.message : error);
    process.exit(1);
  });
