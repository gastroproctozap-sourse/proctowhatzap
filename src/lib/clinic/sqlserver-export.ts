import { spawn } from "node:child_process";
import path from "node:path";
import { StoreError } from "../supabase/store";

// ============================================================
// sqlserver-export.ts — leitura em lote do XClinic (xsql)
// Somente leitura; saída JSON única para a sincronização.
// ============================================================

export type SqlServerExport = {
  exportedAt: string;
  database?: string;
  specialties: Array<{ ESPECID: number; DESCRICAO: string; ativo: boolean; fixtureOnly: boolean }>;
  medicos: Array<{ MEDICOID: number; CRM: string; NOME: string; TIPO: string; ativo: boolean; fixtureOnly: boolean }>;
  medicoSpec: Array<{ MEDICOID: number; ESPECID: number; PADRAO: string; fixtureOnly: boolean }>;
  convenios: Array<{ CONVENIOID: number; CONVENIOCOD: string; DESCRICAO: string; ativo: boolean; fixtureOnly: boolean }>;
  convenioPlanos: Array<{ CONVENIOID: number; PLANOID: number; PLANODESCRICAO: string; ativo: boolean; fixtureOnly: boolean }>;
  procedimentos: Array<{ id: number; codigo: string; descricao: string; especialidadeId: number | null; tipo: string; ativo: boolean; fixtureOnly: boolean }>;
  // Agenda real XClinic (xsql): livros, vínculo livro↔médico,
  // intervalo da grade e slots materializados (HORARIOS).
  livros?: Array<{ LIVROID: number; DESCRICAO: string; UNIDADEID: number; PERIODOUTILIZACAO: number | null }>;
  livroMedicos?: Array<{ LIVROID: number; MEDICOID: number }>;
  livroIntervalos?: Array<{ LIVROID: number; CONTADOR: number; INTERVALO: number | null }>;
  horarios?: Array<{ LIVROID: number; DATA: string; HORA: number; CONTADOR: number; STATUS: string; HORREQID: number | null; MEDREAID?: number | null; MOTIVOBLOQUEIO?: string | null; observbloq?: string | null }>;
  // Agendamentos oficiais XClinic: HORARIOS com HORREQID →
  // HORARIOSREQUISICAO → PACIENTE (join já resolvido no export).
  appointments?: Array<{
    LIVROID: number; DATA: string; HORA: number; CONTADOR: number;
    STATUS: string; HORREQID: number;
    PACIENTEID: number | null; UNIDADEID: number | null; NOME: string | null;
    DOCUMENTO: string | null; DDD: string | null; TELEFONE: string | null; DATANASC: string | null;
  }>;
  patients: Array<{ id: number; name: string; document: string | null; phone: string | null; birthDate: string | null }>;
  appointmentRequests?: unknown[];
};

function exportOnce(): Promise<SqlServerExport> {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", path.join(process.cwd(), "scripts/clinic/sync-export.ps1"),
    ], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let stderr = "";
    const timer = setTimeout(() => { child.kill(); reject(new StoreError("Exportação SQL Server excedeu o tempo limite.", 503)); }, 90000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", () => { clearTimeout(timer); reject(new StoreError("SQL Server indisponível para exportação.", 503)); });
    child.on("close", code => {
      clearTimeout(timer);
      let result: SqlServerExport | null = null;
      try {
        result = JSON.parse(output.replace(/^﻿/, "")) as SqlServerExport;
      } catch { /* tratado abaixo */ }
      if (code !== 0 || !result || !Array.isArray(result.medicos)) {
        // stderr/output preservados no erro para diagnóstico — antes eram
        // descartados e a falha aparecia apenas como "resposta inválida".
        const detail = (stderr.trim() || output.trim()).replace(/\s+/g, " ").slice(0, 300);
        reject(new StoreError(`Exportação SQL Server retornou dados inválidos.${detail ? ` Detalhe: ${detail}` : ""}`, 503));
        return;
      }
      resolve(result);
    });
  });
}

export async function exportSqlServer(): Promise<SqlServerExport> {
  if (typeof window !== "undefined") throw new StoreError("Somente servidor.");
  try {
    return await exportOnce();
  } catch (e) {
    // Falhas transitórias (lock no SQL Server durante escrita na origem,
    // saída corrompida) — uma retentativa evita perder o ciclo inteiro.
    // Timeout e indisponibilidade não são retentados aqui: o próximo
    // ciclo agendado já cobre esses casos.
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof StoreError && !msg.includes("tempo limite") && !msg.includes("indisponível")) {
      await new Promise(r => setTimeout(r, 4000));
      return exportOnce();
    }
    throw e;
  }
}
