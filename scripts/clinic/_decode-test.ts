import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd(), true);
import { decode, encode } from "next-auth/jwt";

async function main() {
  const secret = process.env.AUTH_SECRET as string;
  console.log("secret len", secret.length, "first4", secret.slice(0, 4));
  const token = await encode({
    token: { sub: "u1", id: "u1", role: "SUPERADMIN" },
    secret,
    salt: "authjs.session-token",
  });
  const back = await decode({ token, secret, salt: "authjs.session-token" });
  console.log("decoded", JSON.stringify(back));
}
main().catch((e) => { console.error("ERR", e); process.exit(1); });
