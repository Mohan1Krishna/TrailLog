import { DEFAULT_API_URL } from "./config";
import { RAILWAY_API_URL, TOXIPROXY_API_URL } from "../toxiproxy";

export function apiUrlForRoute(useToxiproxy: boolean) {
  return useToxiproxy ? TOXIPROXY_API_URL : DEFAULT_API_URL || RAILWAY_API_URL;
}
