import { NativeModules } from "react-native";

export const RAILWAY_API_URL = "https://traillog-server-production.up.railway.app";
export const TOXIPROXY_API_URL = "https://traillog-server-production.up.railway.app:18444";
export const TOXIPROXY_CONNECT = "10.0.2.2:18444";
export const TOXIPROXY_API = "http://10.0.2.2:8474";

export function setToxiproxyEnabled(enabled: boolean) {
  NativeModules.ToxiproxyRoute?.setEnabled(enabled);
}

type ProxyInfo = {
  name: string;
  listen: string;
};

async function toxiproxyFetch(path: string, init?: RequestInit) {
  const response = await fetch(`${TOXIPROXY_API}${path}`, init);
  if (!response.ok) {
    const body = await response.text();
    throw new Error(body || `Toxiproxy API ${response.status}`);
  }
  return response;
}

async function proxyNameForListenPort(port: string) {
  const response = await toxiproxyFetch("/proxies");
  const proxies = (await response.json()) as Record<string, ProxyInfo>;
  const match = Object.values(proxies).find((proxy) => proxy.listen.endsWith(`:${port}`));
  if (!match) {
    throw new Error(`No Toxiproxy proxy listens on port ${port}`);
  }
  return match.name;
}

async function removeToxic(proxy: string, name: string) {
  const response = await fetch(`${TOXIPROXY_API}/proxies/${proxy}/toxics/${name}`, {
    method: "DELETE",
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`Could not clear ${name}`);
  }
}

async function putBandwidth(proxy: string, name: string, stream: "upstream" | "downstream", rate: number) {
  await removeToxic(proxy, name);
  await toxiproxyFetch(`/proxies/${proxy}/toxics`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      type: "bandwidth",
      stream,
      toxicity: 1,
      attributes: { rate },
    }),
  });
}

export async function setToxiproxySpeed(rateKbps: number) {
  const proxy = await proxyNameForListenPort("18444");
  if (rateKbps <= 0) {
    await removeToxic(proxy, "bandwidth_up");
    await removeToxic(proxy, "bandwidth_down");
    return;
  }
  await putBandwidth(proxy, "bandwidth_up", "upstream", rateKbps);
  await putBandwidth(proxy, "bandwidth_down", "downstream", rateKbps);
}
