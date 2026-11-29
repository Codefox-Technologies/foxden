---
title: Server sizes
type: reference
generated: tools/foxden/manifests
order: 30
---

# Server sizes

This page is generated from the code. To change it, change the code it is read from.

The smallest server each app needs, per size the installer offers. Disk is the free space under `/opt`, where the apps and their data live. Apps installed together on one server add up, disk included, and Foxden Admin counts too: the installer adds it whenever you pick two or more apps. `foxden init` checks your server against these numbers before it installs anything, and refuses an app that would not fit.

| App | Size | vCPU | RAM (GB) | Disk free under /opt (GB) |
| --- | --- | --- | --- | --- |
| Fennec | baseline | 2 | 4 | 40 |
| Arctic | baseline | 2 | 4 | 40 |
| Arctic | personal | 4 | 8 | 60 |
| Arctic | fleet | 6 | 8 | 60 |
| Arctic | fleet-8 | 12 | 12 | 80 |
| Corsac | baseline | 2 | 4 | 40 |
| Pampas | baseline | 2 | 4 | 40 |
| Culpeo | baseline | 2 | 4 | 40 |
| Cape | baseline | 2 | 4 | 60 |
| Vulpes | baseline | 2 | 5 | 42 |
| Foxden Admin | baseline | 2 | 4 | 20 |
