import { io, type Socket } from "socket.io-client";
import { config } from "./config.js";
import { detectSpecs } from "./specs.js";
import {
  runInNativeSandbox,
  startNativeSandbox,
  stopNativeSandbox,
  type SandboxLimits,
} from "./native-sandbox.js";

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
} as const;

if (!config.apiKey) {
  console.error(
    "\n❌ TENDRIL_API_KEY is required.\nSign in at the Tendril web app, mint an API key under Contribute, and set TENDRIL_API_KEY=tnd_...\n",
  );
  process.exit(1);
}

const activeLeases = new Set<string>();
let nodeId: string | undefined;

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

  socket.on(WS.helloAck, (ack: { nodeId: string; ownerAddr: string; bore: { server: string; secret: string } }) => {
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

  socket.on("error-message", (msg: string) => console.error(`[agent] Registry error: ${msg}`));

  socket.on(WS.startContainer, (msg: {
    leaseId: string;
    image: string;
    limits: SandboxLimits;
    sshPassword: string | null;
    sshPubKey: string | null;
  }) => handleStart(socket, msg));

  socket.on(WS.destroyContainer, (msg: { leaseId: string }) => handleDestroy(msg.leaseId));

  socket.on(WS.runJob, (msg: { jobId: string; leaseId: string; payload: string }) => handleRun(socket, msg));

  socket.on("disconnect", () => console.log("[agent] Disconnected from registry"));

  process.on("SIGINT", async () => {
    console.log("\n[agent] Shutting down, cleaning up native sandboxes...");
    await shutdown();
    process.exit(0);
  });
}

async function handleStart(
  socket: Socket,
  msg: {
    leaseId: string;
    image: string;
    limits: SandboxLimits;
    sshPassword: string | null;
    sshPubKey: string | null;
  },
) {
  try {
    activeLeases.add(msg.leaseId);
    console.log(`[agent] Starting sandbox for lease ${msg.leaseId}...`);
    const { host, port } = await startNativeSandbox(
      msg.leaseId,
      msg.limits,
      msg.sshPassword,
      msg.sshPubKey,
    );
    socket.emit(WS.containerReady, { leaseId: msg.leaseId, host, port });
    console.log(`🚀 Lease ${msg.leaseId} ready! Connect via: ssh root@${host} -p ${port}`);
  } catch (err) {
    await handleDestroy(msg.leaseId);
    socket.emit(WS.containerFailed, { leaseId: msg.leaseId, error: (err as Error).message });
    console.error(`❌ Lease ${msg.leaseId} failed to start: ${(err as Error).message}`);
  }
}

async function handleDestroy(leaseId: string) {
  activeLeases.delete(leaseId);
  await stopNativeSandbox(leaseId);
  console.log(`🧹 Lease ${leaseId} cleaned up`);
}

async function handleRun(socket: Socket, msg: { jobId: string; leaseId: string; payload: string }) {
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
