import { redirect } from "next/navigation";
import { getAuthenticatedUser } from "@/lib/api-auth";
import SwaggerClient from "./swagger-client";

export default async function ApiDocsPage() {
    const user = await getAuthenticatedUser();
    if (!user) redirect("/auth/login?callbackUrl=%2Fswagger");

    return <SwaggerClient />;
}
