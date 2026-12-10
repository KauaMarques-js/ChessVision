#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PAYLOAD_DIR="$ROOT_DIR/backend/payload/ChessVisionLab"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/ChessVisionLab"
VENV_DIR="$DATA_DIR/.venv"

if [ "${1:-}" = "--manager" ]; then
  cd "$ROOT_DIR"
  exec npm start
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "Erro: python3 não encontrado. Instale com: sudo apt update && sudo apt install -y python3 python3-tk python3-venv" >&2
  exit 1
fi

if ! python3 -c "import tkinter, venv, ensurepip" >/dev/null 2>&1; then
  echo "Erro: python3-tk ou python3-venv ausente. Instale com:" >&2
  echo "  sudo apt update && sudo apt install -y python3-tk python3-venv" >&2
  exit 1
fi

mkdir -p "$DATA_DIR"

if [ ! -x "$VENV_DIR/bin/python" ]; then
  echo "Criando ambiente virtual em $VENV_DIR..."
  python3 -m venv "$VENV_DIR"
  "$VENV_DIR/bin/pip" install --disable-pip-version-check -r "$PAYLOAD_DIR/requirements.txt"
elif ! "$VENV_DIR/bin/python" -c "import chess, PIL.ImageGrab, PIL.ImageTk, tkinter" >/dev/null 2>&1; then
  echo "Atualizando dependências Python em $VENV_DIR..."
  "$VENV_DIR/bin/pip" install --disable-pip-version-check -r "$PAYLOAD_DIR/requirements.txt"
fi

echo "Iniciando ChessVision Lab..."
cd "$PAYLOAD_DIR"
exec "$VENV_DIR/bin/python" app.py
