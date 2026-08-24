import { io } from "socket.io-client";
import { config } from "./config.js";
import { detectSpecs } from "./specs.js";
import { runInNativeSandbox, startNativeSandbox, stopNativeSandbox, } from "./native-sandbox.js";
// Socket event constants matching @tendril/shared
const WS = {
    hello: "hello",
    helloAck: "hello-ack",
    heartbeat: "heartbeat",
    startContainer: "start-container",
    containerReady: "container-ready",
    containerFailed: "container-failed",
    destroyContainer: "destroy-container",
    runJob: "run-job",
    jobResult: "job-result",
};
if (!config.apiKey) {
    console.error("\n❌ TENDRIL_API_KEY is required.\nSign in at the Tendril web app, mint an API key under Contribute, and set TENDRIL_API_KEY=tnd_...\n");
    process.exit(1);
}
const activeLeases = new Set();
let nodeId;
async function main() {
    console.log("==================================================");
    console.log("  🌱 Tendril Contributor Node (Google Colab / Native Linux)");
    console.log("==================================================");
    const specs = await detectSpecs(config.gpu);
    console.log(`[agent] Registry URL: ${config.registryUrl}`);
    console.log(`[agent] Specs: ${specs.cpuCores} CPU, ${specs.ramMb} MB RAM, GPU=${specs.gpu ?? "none"}`);
    console.log(`[agent] Advertised Rate: $${config.pricePerHourUsd}/hr`);
    const socket = io(config.registryUrl, { transports: ["websocket"] });
    socket.on("connect", () => {
        console.log("[agent] Connected to registry websocket. Sending hello...");
        socket.emit(WS.hello, {
            apiKey: config.apiKey,
            spec: {
                label: config.label,
                cpuCores: specs.cpuCores,
                ramMb: specs.ramMb,
                gpu: specs.gpu,
                pricePerHourUsd: config.pricePerHourUsd,
            },
        });
    });
    socket.on(WS.helloAck, (ack) => {
        nodeId = ack.nodeId;
        config.sandbox.boreServer = ack.bore.server;
        config.sandbox.boreSecret = ack.bore.secret;
        console.log(`\n✅ Registered node: ${nodeId}`);
        console.log(`💰 Earnings Address: ${ack.ownerAddr}`);
        console.log(`🌐 Bore Tunnel Server: ${ack.bore.server}\n`);
        setInterval(() => {
            if (nodeId) {
                socket.emit(WS.heartbeat, { nodeId });
            }
        }, config.heartbeatIntervalMs);
    });
    socket.on("error-message", (msg) => console.error(`[agent] Registry error: ${msg}`));
    socket.on(WS.startContainer, (msg) => handleStart(socket, msg));
    socket.on(WS.destroyContainer, (msg) => handleDestroy(msg.leaseId));
    socket.on(WS.runJob, (msg) => handleRun(socket, msg));
    socket.on("disconnect", () => console.log("[agent] Disconnected from registry"));
    process.on("SIGINT", async () => {
        console.log("\n[agent] Shutting down, cleaning up native sandboxes...");
        await shutdown();
        process.exit(0);
    });
}
async function handleStart(socket, msg) {
    try {
        activeLeases.add(msg.leaseId);
        console.log(`[agent] Starting sandbox for lease ${msg.leaseId}...`);
        const { host, port } = await startNativeSandbox(msg.leaseId, msg.limits, msg.sshPassword, msg.sshPubKey);
        socket.emit(WS.containerReady, { leaseId: msg.leaseId, host, port });
        console.log(`🚀 Lease ${msg.leaseId} ready! Connect via: ssh root@${host} -p ${port}`);
    }
    catch (err) {
        await handleDestroy(msg.leaseId);
        socket.emit(WS.containerFailed, { leaseId: msg.leaseId, error: err.message });
        console.error(`❌ Lease ${msg.leaseId} failed to start: ${err.message}`);
    }
}
async function handleDestroy(leaseId) {
    activeLeases.delete(leaseId);
    await stopNativeSandbox(leaseId);
    console.log(`🧹 Lease ${leaseId} cleaned up`);
}
async function handleRun(socket, msg) {
    console.log(`[agent] Executing Python job ${msg.jobId} for lease ${msg.leaseId}...`);
    const { ok, output } = await runInNativeSandbox(msg.leaseId, msg.payload);
    socket.emit(WS.jobResult, { jobId: msg.jobId, ok, result: output });
    console.log(`[agent] Job ${msg.jobId} finished with status ok=${ok}`);
}
async function shutdown() {
    await Promise.all([...activeLeases].map((leaseId) => handleDestroy(leaseId)));
}
main().catch((err) => {
    console.error("❌ Fatal error in agent:", err);
    process.exit(1);
});
