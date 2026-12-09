import { spawn } from "node:child_process";
import path from "node:path";
if (typeof window !== "undefined") throw new Error("Clinic adapter is server-only");

export class ClinicError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

// Windows integrated authentication; fixed, isolated SQL Server demo database.
// A production adapter must map the clinic's actual schema and write workflow.
export function clinicQuery<T>(payload: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(process.cwd(), "scripts/clinic/query.ps1")], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    const timer = setTimeout(() => { child.kill(); reject(new ClinicError("O SQL Server demo demorou para responder.", 503)); }, 25000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", () => { /* Do not expose system paths or connection details. */ });
    child.stdin.on("error", () => {});
    child.on("error", () => { clearTimeout(timer); reject(new ClinicError("Adaptador SQL Server indisponível.", 503)); });
    child.on("close", code => {
      clearTimeout(timer);
      try {
        const result = JSON.parse(output.replace(/^\uFEFF/, ""));
        if (code !== 0 || result.error) reject(new ClinicError(result.error || "Falha no banco demo.", result.conflict ? 409 : 503));
        else resolve(result as T);
      } catch { reject(new ClinicError("Resposta inválida do SQL Server demo.", 503)); }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}
