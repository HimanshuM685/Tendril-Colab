import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

export interface SystemSpecs {
  cpuCores: number;
  ramMb: number;
  gpu: string | null;
}

export async function detectSpecs(gpuOverride?: string | null): Promise<SystemSpecs> {
  const cpuCores = os.cpus().length;
  const ramMb = Math.round(os.totalmem() / (1024 * 1024));
  const gpu = (gpuOverride && gpuOverride.trim()) ? gpuOverride.trim() : await detectGpu();
  return { cpuCores, ramMb, gpu };
}

async function detectGpu(): Promise<string | null> {
  try {
    const { stdout } = await execFileP("nvidia-smi", [
      "--query-gpu=name",
      "--format=csv,noheader",
    ]);
    const name = stdout.split("\n")[0]?.trim();
    return name || null;
  } catch {
    return null;
  }
}
