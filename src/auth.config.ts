import type { NextAuthConfig } from "next-auth";

function getUserRole(value: unknown): string | undefined {
    if (typeof value !== "object" || value === null || !("role" in value)) return undefined;
    return typeof value.role === "string" ? value.role : undefined;
}

export function getCanonicalOrigin(fallback: string): string {
    const configuredUrl = process.env.AUTH_URL?.trim() || process.env.NEXTAUTH_URL?.trim();
    return configuredUrl ? new URL(configuredUrl).origin : new URL(fallback).origin;
}

export function createCanonicalLoginUrl(callbackUrl: string, fallbackOrigin: string): URL {
    const loginUrl = new URL("/auth/login", getCanonicalOrigin(fallbackOrigin));
    loginUrl.searchParams.set("callbackUrl", callbackUrl);
    return loginUrl;
}

export const authConfig = {
    pages: {
        signIn: '/auth/login',
    },
    callbacks: {
        async redirect({ url, baseUrl }) {
            const canonicalOrigin = getCanonicalOrigin(baseUrl);
            if (url.startsWith("/")) {
                const redirectUrl = new URL(url, canonicalOrigin);
                return redirectUrl.origin === canonicalOrigin
                    ? redirectUrl.toString()
                    : canonicalOrigin;
            }

            let redirectUrl: URL;
            try {
                redirectUrl = new URL(url);
            } catch {
                return canonicalOrigin;
            }

            const baseOrigin = new URL(baseUrl).origin;
            if (redirectUrl.origin === baseOrigin || redirectUrl.origin === canonicalOrigin) {
                return new URL(
                    `${redirectUrl.pathname}${redirectUrl.search}${redirectUrl.hash}`,
                    canonicalOrigin,
                ).toString();
            }
            return canonicalOrigin;
        },
        authorized({ auth, request }) {
            const isLoggedIn = !!auth?.user;
            const { nextUrl } = request;
            const canonicalOrigin = getCanonicalOrigin(nextUrl.origin);
            const isOnDashboard = nextUrl.pathname.startsWith('/dashboard');
            const browserFixtureEnabled = process.env.WA_AKG_TEST_MODE === "true"
                && process.env.WA_AKG_BROWSER_TEST_MODE === "true"
                && /(?:^|;\s*)wa-akg-browser-user=(owner|handler-a|handler-b|reader)(?:;|$)/
                    .test(request.headers.get("cookie") || "");
            
            if (isOnDashboard) {
                if (browserFixtureEnabled) return true;
                if (isLoggedIn) return true;
                return Response.redirect(createCanonicalLoginUrl(
                    `${nextUrl.pathname}${nextUrl.search}`,
                    canonicalOrigin,
                ));
            } else if (isLoggedIn && nextUrl.pathname === '/auth/login') {
                return Response.redirect(new URL('/dashboard', canonicalOrigin));
            }
            return true;
        },
        async jwt({ token, user }) {
            if (user) {
                const role = getUserRole(user);
                if (!role) throw new Error("Authenticated user has no role.");
                token.id = user.id;
                token.role = role;
            }
            return token;
        },
        async session({ session, token }) {
            if (token && session.user) {
                session.user.id = token.id as string;
                Object.assign(session.user, { role: token.role });
            }
            return session;
        }
    },
    providers: [], // Configured in auth.ts
    session: {
        strategy: 'jwt'
    },
    trustHost: true,
} satisfies NextAuthConfig;
