export class StoreError extends Error {
  constructor(message: string, public status = 503) { super(message); }
}
export function storeConfigured() {
  return Boolean(process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SECRET_KEY?.trim() && process.env.CLINIC_TENANT_ID?.trim());
}
export function clinicId() {
  if (!storeConfigured()) throw new StoreError("Configure o projeto Supabase no servidor para habilitar histórico e conhecimento.");
  return process.env.CLINIC_TENANT_ID!.trim();
}
export async function store<T>(path: string, options: RequestInit = {}, fetcher: typeof fetch = fetch): Promise<T> {
  clinicId();
  const url = new URL(process.env.SUPABASE_URL!);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".supabase.co") || url.username || url.password || url.port) throw new StoreError("SUPABASE_URL precisa ser a URL HTTPS oficial do projeto.");
  const key = process.env.SUPABASE_SECRET_KEY!;
  const headers = new Headers(options.headers);
  headers.set("apikey", key);
  // New sb_secret keys use apikey; legacy service_role JWTs also use Bearer.
  if (!key.startsWith("sb_secret_")) headers.set("Authorization", `Bearer ${key}`);
  headers.set("Content-Type", "application/json");
  if (!headers.has("Prefer")) headers.set("Prefer", "return=representation");
  let response;
  try { response = await fetcher(new URL(`/rest/v1/${path}`, url), { ...options, headers, cache: "no-store", signal: AbortSignal.timeout(20000) }); }
  catch { throw new StoreError("Não foi possível conectar ao Supabase."); }
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    if (response.status === 409 || detail.code === "40001") throw new StoreError("Os dados foram atualizados em outra janela. Recarregue antes de tentar novamente.", 409);
    if (detail.code === "P0002") throw new StoreError("Registro não encontrado.", 404);
    if (response.status === 404) throw new StoreError("Execute a migração de histórico e RAG no Supabase.");
    throw new StoreError("O Supabase recusou a operação. Confira a chave e a migração no servidor.");
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
export function rpc<T>(name: string, body: Record<string, unknown>) {
  return store<T>(`rpc/${name}`, { method: "POST", body: JSON.stringify(body) });
}
export function scope(extra: Record<string, string> = {}) {
  return new URLSearchParams({ clinic_id: `eq.${clinicId()}`, ...extra }).toString();
}
