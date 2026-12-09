import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd(), true);
import { encode } from "next-auth/jwt";
import { prisma } from "../../src/lib/prisma";

async function main() {
  const user = await prisma.user.findFirst({ where: { role: "SUPERADMIN" }, select: { id: true, email: true, name: true, role: true } });
  if (!user) throw new Error("no superadmin");
  const secret = process.env.AUTH_SECRET as string;
  for (const salt of ["authjs.session-token", "__Secure-authjs.session-token"]) {
    const token = await encode({
      token: { sub: user.id, id: user.id, role: user.role, email: user.email, name: user.name },
      secret, salt,
    });
    console.log(salt, "=>", token);
  }
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
