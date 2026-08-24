#!/usr/bin/env python3
"""
Tendril Contributor Agent for Google Colab & Containerless Linux (Python Native)
No Docker or container runtime required.
"""

import argparse
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.request
import tarfile
from pathlib import Path

# Ensure socketio is installed
try:
    import socketio
except ImportError:
    print("[setup] Installing python-socketio & websocket-client...")
    subprocess.check_call([sys.executable, "-m", "pip", "install", "python-socketio[client]", "websocket-client"])
    import socketio

DEFAULT_REGISTRY_URL = "https://tendrilregister.007575.xyz"
BORE_RE = re.compile(r"listening at ([a-zA-Z0-9.\-]+):(\d+)", re.IGNORECASE)

class ColabContributor:
    def __init__(self, api_key: str, registry_url: str, label: str, price_per_hour: float, tunnel_mode: str, gpu: str = "", gpus: str = "all"):
        self.api_key = api_key
        self.registry_url = registry_url.rstrip("/")
        if not self.registry_url.startswith(("http://", "https://")):
            self.registry_url = f"https://{self.registry_url}"
        
        self.label = label
        self.price_per_hour = price_per_hour
        self.tunnel_mode = tunnel_mode
        self.gpu = gpu
        self.gpus = gpus
        self.node_id = None
        self.bore_server = "bore.pub"
        self.bore_secret = ""
        self.active_sandboxes = {}  # lease_id -> dict of info
        self.sio = socketio.Client()

    def get_specs(self):
        cpu_cores = os.cpu_count() or 2
        ram_mb = 4096
        try:
            import psutil
            ram_mb = int(psutil.virtual_memory().total / (1024 * 1024))
        except Exception:
            pass

        gpu_name = self.gpu or None
        if not gpu_name:
            try:
                res = subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
                                     capture_output=True, text=True, check=True)
                gpu_name = res.stdout.strip().split("\n")[0]
            except Exception:
                pass

        return {
            "label": self.label,
            "cpuCores": cpu_cores,
            "ramMb": ram_mb,
            "gpu": gpu_name,
            "pricePerHourUsd": self.price_per_hour
        }

    def ensure_sshd(self):
        sshd_bin = shutil.which("sshd") or "/usr/sbin/sshd"
        if not os.path.exists(sshd_bin):
            print("[sshd] Installing openssh-server via apt...")
            subprocess.run(["apt-get", "update"], check=True)
            subprocess.run(["apt-get", "install", "-y", "openssh-server"], check=True)

        os.makedirs("/var/run/sshd", exist_ok=True)
        try:
            subprocess.run(["ssh-keygen", "-A"], check=False)
        except Exception:
            pass
        return sshd_bin

    def ensure_bore(self):
        bore_path = shutil.which("bore")
        if bore_path:
            return bore_path
        
        bin_dir = Path(__file__).parent / "bin"
        local_bore = bin_dir / "bore"
        if local_bore.exists():
            return str(local_bore)

        print("[bore] Downloading bore CLI binary...")
        bin_dir.mkdir(exist_ok=True, parents=True)
        tar_path = bin_dir / "bore.tar.gz"
        url = "https://github.com/ekzhang/bore/releases/download/v0.5.0/bore-v0.5.0-x86_64-unknown-linux-musl.tar.gz"
        
        urllib.request.urlretrieve(url, tar_path)
        with tarfile.open(tar_path, "r:gz") as tar:
            tar.extractall(path=bin_dir)
        
        if tar_path.exists():
            tar_path.unlink()
        
        os.chmod(local_bore, 0o755)
        print(f"[bore] Installed bore binary at {local_bore}")
        return str(local_bore)

    def get_free_port(self):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(('127.0.0.1', 0))
            return s.getsockname()[1]

    def start_sandbox(self, msg):
        lease_id = msg["leaseId"]
        ssh_password = msg.get("sshPassword")
        ssh_pubkey = msg.get("sshPubKey")

        sshd_bin = self.ensure_sshd()
        local_port = self.get_free_port()
        config_dir = Path(f"/tmp/tendril-ssh-{lease_id}")
        config_dir.mkdir(parents=True, exist_ok=True)

        custom_config = config_dir / "sshd_config"
        auth_keys = config_dir / "authorized_keys"

        password_auth = "no"
        pubkey_auth = "no"

        if ssh_pubkey:
            auth_keys.write_text(f"{ssh_pubkey}\n")
            os.chmod(auth_keys, 0o600)
            pubkey_auth = "yes"

        if ssh_password:
            password_auth = "yes"
            try:
                subprocess.run(f'echo "root:{ssh_password}" | chpasswd', shell=True, check=False)
            except Exception:
                pass

        gpus = msg.get("limits", {}).get("gpus") or self.gpus or "all"
        sshd_config_str = f"""
Port {local_port}
ListenAddress 127.0.0.1
PermitRootLogin yes
PasswordAuthentication {password_auth}
PubkeyAuthentication {pubkey_auth}
{"AuthorizedKeysFile " + str(auth_keys) if pubkey_auth == "yes" else ""}
SetEnv CUDA_VISIBLE_DEVICES={gpus}
StrictModes no
UsePAM no
Subsystem sftp internal-sftp
"""
        custom_config.write_text(sshd_config_str.strip())

        print(f"[sandbox] Starting native sshd on 127.0.0.1:{local_port} for lease {lease_id}...")
        sshd_proc = subprocess.Popen([sshd_bin, "-D", "-e", "-f", str(custom_config)],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

        if self.tunnel_mode == "local":
            self.active_sandboxes[lease_id] = {
                "sshd_proc": sshd_proc, "bore_proc": None, "config_dir": config_dir
            }
            return "127.0.0.1", local_port

        bore_bin = self.ensure_bore()
        bore_cmd = [bore_bin, "local", str(local_port), "--to", self.bore_server]
        if self.bore_secret:
            bore_cmd.extend(["--secret", self.bore_secret])

        print(f"[sandbox] Starting bore tunnel to {self.bore_server}...")
        bore_proc = subprocess.Popen(bore_cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

        self.active_sandboxes[lease_id] = {
            "sshd_proc": sshd_proc, "bore_proc": bore_proc, "config_dir": config_dir
        }

        # Wait for endpoint in output
        deadline = time.time() + 60
        host, port = None, None
        while time.time() < deadline:
            line = bore_proc.stdout.readline()
            if not line and bore_proc.poll() is not None:
                break
            m = BORE_RE.search(line)
            if m:
                host = m.group(1)
                port = int(m.group(2))
                break

        if not host or not port:
            raise RuntimeError("Failed to obtain bore tunnel endpoint")

        return host, port

    def stop_sandbox(self, lease_id: str):
        sb = self.active_sandboxes.pop(lease_id, None)
        if not sb:
            return
        
        for proc_key in ["bore_proc", "sshd_proc"]:
            proc = sb.get(proc_key)
            if proc:
                try:
                    proc.kill()
                except Exception:
                    pass

        config_dir = sb.get("config_dir")
        if config_dir and config_dir.exists():
            shutil.rmtree(config_dir, ignore_errors=True)

        print(f"[sandbox] Lease {lease_id} stopped.")

    def run_job(self, payload: str):
        try:
            res = subprocess.run([sys.executable, "-c", payload],
                                 capture_output=True, text=True, timeout=120)
            ok = (res.returncode == 0)
            output = res.stdout if ok else f"{res.stdout}\n{res.stderr}".strip()
            return ok, output
        except Exception as e:
            return False, str(e)

    def start(self):
        print("==================================================")
        print("  🌱 Tendril Contributor Node (Google Colab Python)")
        print("==================================================")
        specs = self.get_specs()
        print(f"[agent] Registry: {self.registry_url}")
        print(f"[agent] Specs: {specs['cpuCores']} CPU, {specs['ramMb']} MB RAM, GPU={specs['gpu'] or 'none'}")
        print(f"[agent] Price: ${specs['pricePerHourUsd']}/hr")

        @self.sio.event
        def connect():
            print("[agent] Connected to registry! Sending hello...")
            self.sio.emit("hello", {
                "apiKey": self.api_key,
                "spec": specs
            })

        @self.sio.on("hello-ack")
        def on_hello_ack(ack):
            self.node_id = ack["nodeId"]
            self.bore_server = ack.get("bore", {}).get("server", "bore.pub")
            self.bore_secret = ack.get("bore", {}).get("secret", "")
            print(f"\n✅ Registered as Node: {self.node_id}")
            print(f"💰 Earnings Wallet: {ack.get('ownerAddr')}")
            print(f"🌐 Tunnel Server: {self.bore_server}\n")

        @self.sio.on("start-container")
        def on_start_container(msg):
            lease_id = msg["leaseId"]
            try:
                host, port = self.start_sandbox(msg)
                self.sio.emit("container-ready", {
                    "leaseId": lease_id,
                    "host": host,
                    "port": port
                })
                print(f"🚀 Lease {lease_id} ready! SSH: ssh root@{host} -p {port}")
            except Exception as err:
                self.stop_sandbox(lease_id)
                self.sio.emit("container-failed", {
                    "leaseId": lease_id,
                    "error": str(err)
                })
                print(f"❌ Lease {lease_id} start failed: {err}")

        @self.sio.on("destroy-container")
        def on_destroy_container(msg):
            self.stop_sandbox(msg["leaseId"])

        @self.sio.on("run-job")
        def on_run_job(msg):
            job_id = msg["jobId"]
            ok, output = self.run_job(msg["payload"])
            self.sio.emit("job-result", {
                "jobId": job_id,
                "ok": ok,
                "result": output
            })
            print(f"[agent] Job {job_id} executed (ok={ok})")

        @self.sio.event
        def disconnect():
            print("[agent] Disconnected from registry.")

        self.sio.connect(self.registry_url, transports=["websocket"])

        try:
            while True:
                if self.node_id:
                    self.sio.emit("heartbeat", {"nodeId": self.node_id})
                time.sleep(10)
        except KeyboardInterrupt:
            print("\n[agent] Shutting down...")
            for lease_id in list(self.active_sandboxes.keys()):
                self.stop_sandbox(lease_id)
            self.sio.disconnect()

def main():
    parser = argparse.ArgumentParser(description="Tendril Colab Contributor Agent")
    parser.add_argument("--api-key", default=os.getenv("TENDRIL_API_KEY", ""), help="Tendril Contributor API Key (tnd_...)")
    parser.add_argument("--registry", default=os.getenv("REGISTRY_URL", DEFAULT_REGISTRY_URL), help="Tendril Registry URL")
    parser.add_argument("--label", default=os.getenv("NODE_LABEL", "colab-gpu-node"), help="Node label")
    parser.add_argument("--price", type=float, default=float(os.getenv("PRICE_PER_HOUR_USD", 1.0)), help="Price per hour USD")
    parser.add_argument("--gpu", default=os.getenv("GPU_NAME", os.getenv("GPU", "")), help="Override GPU name (e.g. 'NVIDIA T4')")
    parser.add_argument("--gpus", default=os.getenv("SANDBOX_GPUS", "all"), help="GPU devices allocation (default: 'all')")
    parser.add_argument("--tunnel-mode", default=os.getenv("TUNNEL_MODE", "bore"), choices=["bore", "local"], help="Tunnel mode")

    args = parser.parse_args()

    if not args.api_key:
        print("\n❌ Error: TENDRIL_API_KEY is required.\nProvide via --api-key tnd_... or TENDRIL_API_KEY environment variable.\n")
        sys.exit(1)

    agent = ColabContributor(
        api_key=args.api_key,
        registry_url=args.registry,
        label=args.label,
        price_per_hour=args.price,
        tunnel_mode=args.tunnel_mode,
        gpu=args.gpu,
        gpus=args.gpus
    )
    agent.start()

if __name__ == "__main__":
    main()
