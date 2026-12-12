#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
node taskVerify/run.mjs
