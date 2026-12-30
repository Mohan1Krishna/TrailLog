import Constants from "expo-constants";

const extra = (Constants.expoConfig?.extra ?? {}) as { apiUrl?: string };

export const BAKED_API_URL = "https://traillog-server-production.up.railway.app";

export const DEFAULT_API_URL = (
  process.env.EXPO_PUBLIC_API_URL ||
  extra.apiUrl ||
  BAKED_API_URL
).replace(/\/$/, "");
