export const STATIC_SITE = process.env.NEXT_PUBLIC_STATIC_SITE === "1";
export const ASSET_BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
export const API_BASE = process.env.NEXT_PUBLIC_API_URL || (STATIC_SITE ? "" : "http://localhost:8000");
