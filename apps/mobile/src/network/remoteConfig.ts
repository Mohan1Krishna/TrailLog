import { DEFAULT_API_URL } from "./config";
import { RAILWAY_API_URL } from "../toxiproxy";

export type RemoteConfig = {
  toxiproxyToggle: boolean;
};

export async function fetchRemoteConfig(): Promise<RemoteConfig> {
  const base = (DEFAULT_API_URL || RAILWAY_API_URL).replace(/\/$/, "");
  try {
    const response = await fetch(`${base}/config`);
    if (!response.ok) {
      return { toxiproxyToggle: false };
    }
    const body = (await response.json()) as { toxiproxyToggle?: unknown };
    return { toxiproxyToggle: body.toxiproxyToggle === true };
  } catch {
    return { toxiproxyToggle: false };
  }
}
