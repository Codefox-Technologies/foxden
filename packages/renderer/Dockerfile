# The suite's PDF renderer: Node's own HTTP server driving a
# pinned chrome-headless-shell over a pipe. No npm package at all: the server is three files of plain
# JavaScript, so there is no lockfile to keep and nothing from the registry runs beside the browser.
#
# Built from a materialized context (`rsync -aL packages/renderer/`, or a product's `renderer` symlink
# to it), so `fonts` is the real directory its symlink names (packages/brand/scripts/fonts): the brand's
# three print faces, installed so no page has to carry them.
#
# The browser is Chrome for Testing's headless shell at one version, its zip checked against the
# SHA-256 recorded here when the version was chosen. Moving it is changing both ARGs together:
#   curl -fsSLO https://storage.googleapis.com/chrome-for-testing-public/<v>/linux64/chrome-headless-shell-linux64.zip
#   sha256sum chrome-headless-shell-linux64.zip
ARG NODE_IMAGE=node:22-bookworm-slim@sha256:2f0e17f8955e766e776ae16d3ac47519ca3edf47c07e5c1423527926fdd5d568

FROM ${NODE_IMAGE} AS browser
ARG CHROME_VERSION=156.0.8078.80
ARG CHROME_SHA256=547dcd374e02961bf998f6046a267644f8502225c36bb78ca307dab32a0b3eb4
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip && rm -rf /var/lib/apt/lists/*
RUN curl -fsSLo /tmp/chs.zip "https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}/linux64/chrome-headless-shell-linux64.zip" \
    && echo "${CHROME_SHA256}  /tmp/chs.zip" | sha256sum -c - \
    && unzip -q /tmp/chs.zip -d /opt \
    && mv /opt/chrome-headless-shell-linux64 /opt/chromium \
    && rm /tmp/chs.zip

FROM ${NODE_IMAGE}
# What the headless shell links against, and fontconfig. DejaVu and Liberation stand in for the faces a
# page names but nobody installed (Arial, Helvetica, Times), so text keeps its shape.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libdbus-1-3 libexpat1 libgbm1 libglib2.0-0 \
      libnspr4 libnss3 libudev1 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 \
      libxkbcommon0 libxrandr2 fontconfig fonts-dejavu-core fonts-liberation2 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=browser /opt/chromium /opt/chromium
RUN missing=$(ldd /opt/chromium/chrome-headless-shell | grep 'not found' || true); \
    [ -z "$missing" ] || { echo "the browser is missing: $missing"; exit 1; }
COPY fonts/Sora.ttf fonts/SourceSans3.ttf fonts/FragmentMono.ttf /usr/share/fonts/truetype/library/
RUN fc-cache -f >/dev/null
# A uid no other image on the box has; its home is the tmpfs, the one place it may write.
RUN groupadd -g 10482 renderer && useradd -u 10482 -g renderer -M -d /tmp -s /usr/sbin/nologin renderer
WORKDIR /srv/renderer
COPY package.json server.mjs render.mjs cdp.mjs ./
ARG GIT_SHA=""
ENV NODE_ENV=production GIT_SHA=$GIT_SHA RENDERER_CHROMIUM=/opt/chromium/chrome-headless-shell
USER renderer
EXPOSE 3482
CMD ["node", "server.mjs"]
