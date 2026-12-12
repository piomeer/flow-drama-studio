#!/bin/bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "$0")" && pwd)"
exec "$HOME/.venvs/cosyvoice2/bin/python" "$script_dir/whisper_analyze.py" "$@"
