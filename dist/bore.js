import { existsSync, mkdirSync, createWriteStream, unlink, unlinkSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import https from "node:https";
import http from "node:http";
const execFileP = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const BIN_DIR = join(__dirname, "../bin");
/** Find or download the bore reverse-tunnel CLI binary. */
export async function ensureBoreBinary() {
    // 1. Check PATH
    try {
        const { stdout } = await execFileP("which", ["bore"]);
        const p = stdout.trim();
        if (p)
            return p;
    }
    catch {
        /* not on PATH */
    }
    // 2. Check local bin directory
    const localBore = join(BIN_DIR, "bore");
    if (existsSync(localBore)) {
        return localBore;
    }
    // 3. Download prebuilt binary for Linux x86_64
    console.log("[bore] bore CLI not found. Downloading prebuilt binary for Linux x86_64...");
    if (!existsSync(BIN_DIR)) {
        mkdirSync(BIN_DIR, { recursive: true });
    }
    const tarPath = join(BIN_DIR, "bore.tar.gz");
    const downloadUrl = "https://github.com/ekzhang/bore/releases/download/v0.5.0/bore-v0.5.0-x86_64-unknown-linux-musl.tar.gz";
    await downloadFile(downloadUrl, tarPath);
    await execFileP("tar", ["-xzf", tarPath, "-C", BIN_DIR]);
    if (existsSync(tarPath)) {
        unlinkSync(tarPath);
    }
    chmodSync(localBore, 0o755);
    console.log(`[bore] bore binary installed at ${localBore}`);
    return localBore;
}
function downloadFile(url, dest) {
    return new Promise((resolve, reject) => {
        const file = createWriteStream(dest);
        const get = url.startsWith("https") ? https.get : http.get;
        const request = (targetUrl) => {
            get(targetUrl, (res) => {
                if (res.statusCode === 301 || res.statusCode === 302) {
                    if (res.headers.location) {
                        return request(res.headers.location);
                    }
                }
                if (res.statusCode !== 200) {
                    return reject(new Error(`Failed to download bore binary: HTTP status ${res.statusCode}`));
                }
                res.pipe(file);
                file.on("finish", () => {
                    file.close();
                    resolve();
                });
            }).on("error", (err) => {
                unlink(dest, () => reject(err));
            });
        };
        request(url);
    });
}
