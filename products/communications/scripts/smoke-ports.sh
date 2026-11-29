#!/usr/bin/env bash
set -euo pipefail

free_port() {
  node -e "const net=require('node:net');const server=net.createServer();server.listen(0,'127.0.0.1',()=>{process.stdout.write(String(server.address().port));server.close()})"
}

allocate_distinct_ports() {
  local app_port postgres_port
  app_port="$(free_port)"
  postgres_port="$(free_port)"
  while [[ "$postgres_port" == "$app_port" ]]; do
    postgres_port="$(free_port)"
  done
  printf '%s %s\n' "$app_port" "$postgres_port"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  allocate_distinct_ports
fi
