import type { NextConfig } from "next";
import path from "path";

const browserTestMode = process.env.WA_AKG_TEST_MODE === "true"
  && process.env.WA_AKG_BROWSER_TEST_MODE === "true"
  && process.env.HOSTNAME === "127.0.0.1";
const controlledLoopbackTestMode = process.env.WA_AKG_TEST_MODE === "true"
  && process.env.HOSTNAME === "127.0.0.1";
const browserTestActions = "./scripts/dashboard-browser/actions.ts";
const browserTestFonts = "./scripts/dashboard-browser/fonts.ts";
const browserTestActionsWebpack = path.resolve(__dirname, "scripts/dashboard-browser/actions.ts");
const browserTestFontsWebpack = path.resolve(__dirname, "scripts/dashboard-browser/fonts.ts");

const nextConfig: NextConfig = {
  skipProxyUrlNormalize: controlledLoopbackTestMode,
  serverExternalPackages: ["sharp", "bcryptjs"],
  turbopack: {
    root: path.resolve(__dirname),
    resolveAlias: browserTestMode
      ? {
          "@/app/dashboard/chat/actions": browserTestActions,
          "next/font/google": browserTestFonts,
        }
      : undefined,
  },
  webpack(config) {
    if (browserTestMode) {
      config.resolve.alias = {
        ...config.resolve.alias,
        "@/app/dashboard/chat/actions": browserTestActionsWebpack,
        "next/font/google": browserTestFontsWebpack,
      };
    }
    return config;
  },
};

export default nextConfig;
