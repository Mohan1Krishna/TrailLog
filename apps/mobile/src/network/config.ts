import Constants from "expo-constants";
import { RAILWAY_API_URL } from "../toxiproxy";

const extra = (Constants.expoConfig?.extra ?? {}) as { apiUrl?: string };

export const BAKED_API_URL = RAILWAY_API_URL;

export const DEFAULT_API_URL = (
  process.env.EXPO_PUBLIC_API_URL ||
  extra.apiUrl ||
  BAKED_API_URL
).replace(/\/$/, "");
