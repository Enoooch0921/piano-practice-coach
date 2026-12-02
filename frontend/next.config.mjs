import path from "path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const isStatic = process.env.NEXT_PUBLIC_STATIC_SITE === "1";
const fullCatalog = path.join(__dirname, "public/textbooks/manifest.json");
/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: false,
  ...(isStatic ? {
    output: "export",
    basePath: process.env.NEXT_PUBLIC_BASE_PATH || "",
    trailingSlash: true,
  } : {}),
  webpack: (config) => {
    config.resolve.alias["textbook-manifest$"] = !isStatic && existsSync(fullCatalog)
      ? fullCatalog
      : path.join(__dirname, "src/lib/publicTextbooks.json");
    config.resolve.alias["@"] = path.resolve(__dirname, "src");
    return config;
  },
};

export default nextConfig;
