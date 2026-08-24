# 🌱 Tendril Contributor for Google Colab (No Docker)

A native **Tendril Contributor Node** designed specifically for **Google Colab** and containerless Linux VM environments. It connects to the [Tendril Market](https://tendrilregister.007575.xyz) registry and allows users to lease out their Google Colab GPU/CPU compute for USDC micro-payments on Algorand.

---

## ⚡ Why No Docker?

Google Colab runs inside an unprivileged virtual machine container where running Docker daemon is restricted or unavailable. 

This repository replaces containerized sandboxing with **native host process sandboxing**:
- **SSH Sandbox**: Dynamically configures OpenSSH server (`sshd`) processes bound to dedicated local ports per lease.
- **Public Exposure**: Uses the pre-built `bore` reverse-tunnel CLI to map the local SSH port to a public endpoint (`bore.pub:<port>`).
- **Autonomous Job Execution**: Runs Python code jobs (`run-job`) natively against the host Python environment (PyTorch, CUDA, etc.).

---

## 🚀 Quick Start on Google Colab

### Method 1: Python Script (1-Click)

Open a new notebook in Google Colab and run:

```bash
!git clone https://github.com/HimanshuM685/Tendril-Colab.git /content/Tendril-Colab
%cd /content/Tendril-Colab
!bash setup.sh
!python3 tendril_colab.py --api-key "tnd_YOUR_API_KEY_HERE" --label "colab-gpu" --price 1.0 --gpu "NVIDIA T4" --gpus "all"
```

### Method 2: Node.js / TypeScript

```bash
!git clone https://github.com/HimanshuM685/Tendril-Colab.git /content/Tendril-Colab
%cd /content/Tendril-Colab
!npm install
!export TENDRIL_API_KEY="tnd_YOUR_API_KEY_HERE" GPU_NAME="NVIDIA T4" SANDBOX_GPUS="all" && npm start
```

### Method 3: Jupyter Notebook

Upload `Tendril_Contributor_Colab.ipynb` to Google Colab, enter your `TENDRIL_API_KEY`, and execute the cells.

---

## ⚙️ Configuration Options

Configuration can be passed via command-line options or environment variables:

| Parameter | Env Variable | Default | Description |
|---|---|---|---|
| `--api-key` | `TENDRIL_API_KEY` | *(required)* | Contributor API Key (`tnd_...`) minted in Tendril Web UI |
| `--registry` | `REGISTRY_URL` | `https://tendrilregister.007575.xyz` | Tendril Registry WebSocket URL |
| `--label` | `NODE_LABEL` | `colab-gpu-node` | Display label for your node in the registry |
| `--price` | `PRICE_PER_HOUR_USD` | `1.00` | Advertised price in USD per hour |
| `--gpu` | `GPU_NAME` / `GPU` | *(auto-detected)* | Override GPU name string (e.g. `"NVIDIA T4"`, `"NVIDIA L4"`, `"NVIDIA A100-SXM4-40GB"`) |
| `--gpus` | `SANDBOX_GPUS` | `"all"` | GPU device allocation (`"all"` passes all NVIDIA GPUs to SSH session via CUDA) |
| `--tunnel-mode` | `TUNNEL_MODE` | `bore` | `bore` (public reverse tunnel) or `local` (loopback) |

---

## 🏗️ Architecture

```
                               ┌──────────────────────────────────┐
                               │     Tendril Market Registry      │
                               │ (tendrilregister.007575.xyz)     │
                               └────────────────┬─────────────────┘
                                                │ Socket.io WS
                                                ▼
  ┌─────────────────────────────────────────────────────────────────────────────┐
  │ Google Colab VM / Linux Host                                               │
  │                                                                             │
  │  ┌───────────────────────┐   start-container   ┌──────────────────────────┐ │
  │  │  Colab Contributor    ├────────────────────►│ Native OpenSSH Daemon    │ │
  │  │ (Python / TypeScript) │                     │ (sshd -p 2222)           │ │
  │  └───────────┬───────────┘                     └────────────┬─────────────┘ │
  │              │                                              │               │
  │              │ run-job (python payload)                     │ reverse       │
  │              ▼                                              ▼ tunnel        │
  │   ┌─────────────────────┐                      ┌──────────────────────────┐ │
  │   │ Host Python 3       │                      │ Bore Reverse Tunnel CLI  │ │
  │   │ (PyTorch, CUDA, etc)│                      │ (bore local 2222)        │ │
  │   └─────────────────────┘                      └────────────┬─────────────┘ │
  └─────────────────────────────────────────────────────────────│───────────────┘
                                                                │
                                                                ▼
                                                       ┌──────────────────┐
                                                       │ bore.pub:port    │
                                                       │ (Renter SSH)     │
                                                       └──────────────────┘
```

---

## 📄 License

MIT