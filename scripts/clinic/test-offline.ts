// Teste offline Etapa 3: simula SQL Server indisponível.
// Esperado: sync marca FAILED no sync_state, sem apagar nada do espelho.
import { runClinicSync } from "../../src/lib/clinic/sync-service";

runClinicSync({
  exportFn: () => Promise.reject(new Error("SQL Server indisponível (simulado)")),
})
  .then(summary => {
    console.log(JSON.stringify(summary, null, 2));
    process.exit(0);
  })
  .catch(error => {
    console.error("SYNC_FATAL", error instanceof Error ? error.message : error);
    process.exit(1);
  });
