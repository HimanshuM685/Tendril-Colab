#!/bin/bash
# Tendril Colab Contributor One-Line Setup Script for Google Colab / Linux host
set -e

echo "=================================================="
echo "  🌱 Setting up Tendril Contributor for Colab"
echo "=================================================="

# 1. Update apt and install OpenSSH server if missing
if ! command -v sshd >/dev/null 2>&1; then
    echo "[setup] Installing OpenSSH server..."
    apt-get update -qq
    apt-get install -y -qq openssh-server >/dev/null
fi

mkdir -p /var/run/sshd
ssh-keygen -A >/dev/null 2>&1 || true

# 2. Download pre-built bore binary if missing
if ! command -v bore >/dev/null 2>&1 && [ ! -f "./bin/bore" ]; then
    echo "[setup] Downloading bore reverse tunnel binary..."
    mkdir -p bin
    curl -sSL https://github.com/ekzhang/bore/releases/download/v0.5.0/bore-v0.5.0-x86_64-unknown-linux-musl.tar.gz | tar -xz -C bin
    chmod +x bin/bore
fi

# 3. Install Python dependencies for socketio client
echo "[setup] Installing Python socket.io dependencies..."
python3 -m pip install -q "python-socketio[client]" websocket-client psutil

echo "=================================================="
echo "  ✅ Setup complete! Run your contributor node using:"
echo "     python3 tendril_colab.py --api-key tnd_YOUR_KEY"
echo "=================================================="
