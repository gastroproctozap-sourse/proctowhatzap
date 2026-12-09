import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd(), true);
import { encode } from "next-auth/jwt";
import { prisma } from "../../src/lib/prisma";

async function main() {
  const user = await prisma.user.findFirst({ where: { role: "SUPERADMIN" }, select: { id: true, email: true, name: true, role: true } });
  if (!user) throw new Error("no superadmin");
  const token = await encode({
    token: { sub: user.id, id: user.id, role: user.role, email: user.email, name: user.name },
    secret: process.env.AUTH_SECRET as string,
    salt: "authjs.session-token",
  });
  console.log("USER", user.id, user.role);
  console.log("TOKEN", token);
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
