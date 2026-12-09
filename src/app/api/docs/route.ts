import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/api-auth";
import { getApiDocs } from "@/lib/swagger";

export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, {
      status: 401,
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  const spec = getApiDocs();
  return NextResponse.json(spec, { headers: { "Cache-Control": "private, no-store" } });
}
