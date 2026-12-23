#!/bin/sh
# Builds the whole package in order.
set -e
cd "$(dirname "$0")"
python3 build_design.py
python3 build_data.py
python3 export_design.py
python3 build_manifest.py
