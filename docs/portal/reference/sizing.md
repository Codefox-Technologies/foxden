---
title: Server sizes
type: reference
generated: tools/foxden/manifests
order: 30
---

# Server sizes

This page is generated from the code. To change it, change the code it is read from.

The smallest server each app needs on its own, per size the installer offers. Disk is the free space under `/opt`, where the apps and their data live.

| App | Size | vCPU | RAM (GB) | Disk free under /opt (GB) |
| --- | --- | --- | --- | --- |
| Fennec | baseline | 2 | 4 | 30 |
| Arctic | baseline | 2 | 6 | 40 |
| Arctic | personal | 4 | 8 | 60 |
| Arctic | fleet | 6 | 12 | 60 |
| Arctic | fleet-8 | 12 | 20 | 80 |
| Corsac | baseline | 2 | 4 | 30 |
| Pampas | baseline | 2 | 4 | 30 |
| Culpeo | baseline | 2 | 4 | 30 |
| Cape | baseline | 2 | 4 | 60 |
| Vulpes | baseline | 2 | 5 | 32 |
| Swift | baseline | 2 | 3 | 21 |
| Sechura | baseline | 2 | 5 | 30 |
| Foxden Admin | baseline | 2 | 4 | 20 |

## Apps on one server

Apps installed together share part of the server: the operating system, Docker, one database server, one updater, the web entrance and some room to spare. A server carries that part once, 0.5 vCPU, 2 GB RAM and 10 GB of disk, and each app adds what the table below says. The server needs that total, and never less than the largest of the apps' own sizes above. Arctic adds one meeting's share whatever its size: each further meeting starts only when the server has the memory and CPU free at that moment. Foxden Admin counts too: the installer adds it whenever you pick two or more apps. `foxden init` checks your server against these numbers before it installs anything, and refuses an app that would not fit; `foxden cloud` rents the cheapest server that meets them.

| App | Size | vCPU it adds | RAM it adds (GB) | Disk it adds (GB) |
| --- | --- | --- | --- | --- |
| Fennec | baseline | 0.5 | 1 | 10 |
| Arctic | baseline | 1.45 | 3.9 | 15 |
| Arctic | personal | 2.7 | 5.7 | 20 |
| Arctic | fleet | 5.2 | 9.3 | 20 |
| Arctic | fleet-8 | 10.2 | 16.5 | 30 |
| Corsac | baseline | 0.25 | 0.5 | 6 |
| Pampas | baseline | 0.25 | 0.5 | 6 |
| Culpeo | baseline | 0.25 | 0.5 | 6 |
| Cape | baseline | 0.5 | 0.9 | 12 |
| Vulpes | baseline | 1 | 2.5 | 12 |
| Swift | baseline | 0.5 | 0.75 | 9 |
| Sechura | baseline | 1 | 2.5 | 12 |
| Foxden Admin | baseline | 0.25 | 0.5 | 8 |
