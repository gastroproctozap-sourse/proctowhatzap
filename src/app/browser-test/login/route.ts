import { NextResponse, type NextRequest } from "next/server";
import { fixtureUsers, getFixtureUser } from "../../../../scripts/dashboard-browser/fixture-store";

function isBrowserFixtureEnabled(): boolean {
  return process.env.WA_AKG_TEST_MODE === "true"
    && process.env.WA_AKG_BROWSER_TEST_MODE === "true";
}

export async function GET(request: NextRequest) {
  if (!isBrowserFixtureEnabled()) return new NextResponse(null, { status: 404 });
  const user = getFixtureUser(request.nextUrl.searchParams.get("user"));
  if (!user || !Object.hasOwn(fixtureUsers, user.id)) {
    return new NextResponse("Unknown synthetic user", { status: 400 });
  }
  const response = NextResponse.redirect(
    new URL("/dashboard/chat", process.env.NEXTAUTH_URL ?? request.nextUrl.origin),
  );
  response.cookies.set("wa-akg-browser-user", user.id, {
    httpOnly: true,
    sameSite: "lax",
    secure: false,
    path: "/",
  });
  return response;
}
