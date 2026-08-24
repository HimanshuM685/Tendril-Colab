import { config as loadEnv } from "dotenv";
loadEnv();
const DEFAULT_REGISTRY_URL = "https://tendrilregister.007575.xyz";
function normalizeRegistryUrl(raw) {
    let url = raw.trim();
    if (!/^https?:\/\//i.test(url))
        url = `http://${url}`;
    url = url.replace(/\/+$/, "");
    try {
        new URL(url);
    }
    catch {
        throw new Error(`invalid REGISTRY_URL: ${JSON.stringify(raw)} (expected e.g. https://tendrilregister.007575.xyz)`);
    }
    return url;
}
export const config = {
    registryUrl: normalizeRegistryUrl(process.env.REGISTRY_URL ?? DEFAULT_REGISTRY_URL),
    apiKey: process.env.TENDRIL_API_KEY ?? "",
    label: process.env.NODE_LABEL ?? "colab-gpu-node",
    pricePerHourUsd: Number(process.env.PRICE_PER_HOUR_USD ?? 1.0),
    gpu: process.env.GPU_NAME ?? process.env.GPU ?? "",
    sshBasePort: Number(process.env.SSH_BASE_PORT ?? 2222),
    tunnelMode: (process.env.TUNNEL_MODE ?? "bore"),
    heartbeatIntervalMs: Number(process.env.HEARTBEAT_INTERVAL_MS ?? 10_000),
    sandbox: {
        gpus: process.env.SANDBOX_GPUS ?? "all",
        boreServer: "bore.pub",
        boreSecret: "",
    },
};
