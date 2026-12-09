import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());
import { createClient } from "@supabase/supabase-js";
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const { data: conv } = await sb.from("ai_conversations").select("id,owner_id,metadata,created_at").eq("id","8769c757-0000-0000-0000-000000000000").maybeSingle();
console.log("conv:", JSON.stringify(conv));
