# Who else is here

The board header shows people viewing the board. A shared view has its name shown. A personal view stays unnamed. On a record, a writing indicator tells others that an update is being written. Draft text stays in the browser.

Under Settings, open Security and switch off **Show others when I’m here** to stop sharing your activity. This choice applies to every tab and device in the workspace. It does not hide edits from record history.

Presence works within one running Sechura app process. Each process keeps its own list of open streams in memory. Running multiple replicas splits that list, so people connected to different replicas cannot see each other. The browser sends the current activity every 20 seconds. Entries become stale after 45 seconds without a heartbeat. Closing the stream drops its activity. Presence frames have no event ID and cannot be replayed.

Each sender and viewer must have an active session and access to the board or record. Field rules apply to editing indicators. Guests see activity only where they have access. Portal and public sessions cannot join a stream or receive these frames.
