#!/bin/bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "$0")" && pwd)"
venv="$HOME/.venvs/cosyvoice2"
if [[ ! -x "$venv/bin/python" ]]; then
    printf 'CosyVoice 2 Python environment is missing at %s\n' "$venv" >&2
    exit 1
fi

shopt -s nullglob
cuda_libraries=("$venv"/lib/python3.10/site-packages/nvidia/*/lib)
if ((${#cuda_libraries[@]})); then
    IFS=:
    export LD_LIBRARY_PATH="${cuda_libraries[*]}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
    unset IFS
fi

export HF_HUB_OFFLINE=1
exec "$venv/bin/python" "$script_dir/synthesize.py" "$@"
