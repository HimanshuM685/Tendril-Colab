import { spawn, execFile } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { config } from "./config.js";
import { ensureBoreBinary } from "./bore.js";
const execFileP = promisify(execFile);
const activeSandboxes = new Map();
/** Find an available TCP port on localhost. */
async function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = createServer();
        srv.listen(0, "127.0.0.1", () => {
            const port = srv.address().port;
            srv.close(() => resolve(port));
        });
        srv.on("error", reject);
    });
}
/** Ensure OpenSSH server package and host keys are ready. */
async function ensureSshdReady() {
    const sshdBin = "/usr/sbin/sshd";
    if (!existsSync(sshdBin)) {
        try {
            const { stdout } = await execFileP("which", ["sshd"]);
            if (stdout.trim())
                return stdout.trim();
        }
        catch {
            /* fallback to apt install notice */
        }
        console.log("[sandbox] sshd not found. Installing openssh-server via apt...");
        await execFileP("apt-get", ["update"]);
        await execFileP("apt-get", ["install", "-y", "openssh-server"]);
    }
    // Create runtime sshd dir
    if (!existsSync("/var/run/sshd") && !existsSync("/run/sshd")) {
        mkdirSync("/var/run/sshd", { recursive: true });
    }
    // Generate host keys if missing
    try {
        await execFileP("ssh-keygen", ["-A"]);
    }
    catch {
        /* host keys already present or non-root warning */
    }
    return sshdBin;
}
const BORE_RE = /listening at ([a-zA-Z0-9.\-]+):(\d+)/i;
/** Start a native OpenSSH daemon and bore tunnel on Google Colab / Linux host. */
export async function startNativeSandbox(leaseId, limits, sshPassword, sshPubKey) {
    const gpus = limits.gpus || config.sandbox.gpus || "all";
    const sshdBin = await ensureSshdReady();
    const localPort = await getFreePort();
    const configDir = `/tmp/tendril-ssh-${leaseId}`;
    mkdirSync(configDir, { recursive: true });
    const customConfigPath = join(configDir, "sshd_config");
    const pidFile = join(configDir, "sshd.pid");
    const authKeysPath = join(configDir, "authorized_keys");
    // User auth setup
    let passwordAuth = "no";
    let pubkeyAuth = "no";
    if (sshPubKey) {
        writeFileSync(authKeysPath, `${sshPubKey}\n`, { mode: 0o600 });
        pubkeyAuth = "yes";
    }
    if (sshPassword) {
        passwordAuth = "yes";
        // Update root/current user password
        try {
            await execFileP("sh", ["-c", `echo "root:${sshPassword}" | chpasswd`]);
        }
        catch {
            /* handle non-root user fallback if needed */
        }
    }
    // Write dedicated sshd_config for this lease
    const sshdConfigContent = `
Port ${localPort}
ListenAddress 127.0.0.1
PidFile ${pidFile}
PermitRootLogin yes
PasswordAuthentication ${passwordAuth}
PubkeyAuthentication ${pubkeyAuth}
${pubkeyAuth === "yes" ? `AuthorizedKeysFile ${authKeysPath}` : ""}
SetEnv CUDA_VISIBLE_DEVICES=${gpus}
StrictModes no
UsePAM no
Subsystem sftp internal-sftp
`.trim();
    writeFileSync(customConfigPath, sshdConfigContent);
    // Spawn sshd in background for this lease
    console.log(`[sandbox] starting native sshd on 127.0.0.1:${localPort} for lease ${leaseId}...`);
    const sshdProc = spawn(sshdBin, ["-D", "-e", "-f", customConfigPath], {
        stdio: ["ignore", "pipe", "pipe"],
    });
    sshdProc.stderr?.on("data", (d) => console.log(`[sshd-${leaseId}] ${d.toString().trim()}`));
    if (config.tunnelMode === "local") {
        activeSandboxes.set(leaseId, { leaseId, localPort, sshdProc, boreProc: null, configDir });
        return { leaseId, host: "127.0.0.1", port: localPort };
    }
    // Bore tunnel mode
    const boreBin = await ensureBoreBinary();
    const boreServer = config.sandbox.boreServer || "bore.pub";
    const boreSecret = config.sandbox.boreSecret;
    const boreArgs = ["local", String(localPort), "--to", boreServer];
    if (boreSecret) {
        boreArgs.push("--secret", boreSecret);
    }
    console.log(`[sandbox] starting bore tunnel to ${boreServer} for local port ${localPort}...`);
    const boreProc = spawn(boreBin, boreArgs, { stdio: ["ignore", "pipe", "pipe"] });
    activeSandboxes.set(leaseId, { leaseId, localPort, sshdProc, boreProc, configDir });
    // Parse public endpoint from bore stdout/stderr
    const endpoint = await new Promise((resolve, reject) => {
        let settled = false;
        const timeout = setTimeout(() => {
            if (!settled) {
                settled = true;
                reject(new Error("bore tunnel endpoint not announced in time"));
            }
        }, 60_000);
        const checkData = (buf) => {
            const line = buf.toString();
            const m = line.match(BORE_RE);
            if (m && !settled) {
                settled = true;
                clearTimeout(timeout);
                const host = m[1];
                const port = Number(m[2]);
                resolve({ leaseId, host, port });
            }
        };
        boreProc.stdout?.on("data", checkData);
        boreProc.stderr?.on("data", checkData);
        boreProc.on("error", (err) => {
            if (!settled) {
                settled = true;
                clearTimeout(timeout);
                reject(err);
            }
        });
        boreProc.on("exit", (code) => {
            if (!settled) {
                settled = true;
                clearTimeout(timeout);
                reject(new Error(`bore process exited prematurely with code ${code}`));
            }
        });
    });
    return endpoint;
}
/** Execute Python code job natively on Google Colab / Linux host. */
export function runInNativeSandbox(_leaseId, payload, timeoutMs = 120_000) {
    return new Promise((resolve) => {
        // Uses the host's python3 executable
        const child = spawn("python3", ["-"], {
            stdio: ["pipe", "pipe", "pipe"],
        });
        let out = "";
        let err = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
        child.stdout.on("data", (d) => (out += d.toString()));
        child.stderr.on("data", (d) => (err += d.toString()));
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve({ ok: code === 0, output: code === 0 ? out : `${out}\n${err}`.trim() });
        });
        child.on("error", (e) => {
            clearTimeout(timer);
            resolve({ ok: false, output: String(e) });
        });
        child.stdin.write(payload);
        child.stdin.end();
    });
}
/** Forcibly stop the native sshd and bore tunnel processes for a lease. */
export async function stopNativeSandbox(leaseId) {
    const sb = activeSandboxes.get(leaseId);
    if (!sb)
        return;
    if (sb.boreProc) {
        try {
            sb.boreProc.kill("SIGKILL");
        }
        catch {
            /* process already gone */
        }
    }
    if (sb.sshdProc) {
        try {
            sb.sshdProc.kill("SIGKILL");
        }
        catch {
            /* process already gone */
        }
    }
    if (existsSync(sb.configDir)) {
        try {
            rmSync(sb.configDir, { recursive: true, force: true });
        }
        catch {
            /* cleanup best effort */
        }
    }
    activeSandboxes.delete(leaseId);
    console.log(`[sandbox] native sandbox for lease ${leaseId} stopped`);
}
