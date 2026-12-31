# syntax=docker/dockerfile:1
# Each pinned tool has its own stage and its own build argument, so a bump
# repeats that tool's download and no other. pins.json enters last.
ARG NODE_IMAGE
ARG UV_IMAGE
FROM ${UV_IMAGE} AS uv

FROM ${NODE_IMAGE} AS base
ENV DEBIAN_FRONTEND=noninteractive PLAYWRIGHT_BROWSERS_PATH=/opt/playwright \
    DISABLE_AUTOUPDATER=1
# iproute2: Gondolin's init brings up loopback and eth0 with `ip`. Without
# it the VM boots with no network at all.
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates curl git gh ripgrep fd-find jq python3 python3-venv \
    unzip util-linux procps less openssh-client bindfs fuse3 sudo e2fsprogs \
    libnss3-tools iproute2 zsh stow luajit \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s /usr/bin/fdfind /usr/local/bin/fd
RUN test "$(id -u node)" = 1000 \
    && usermod --login agent --home /home/agent --move-home --shell /bin/bash node \
    && groupmod --new-name agent node \
    && mkdir -p /agent-state /etc/agent-config /home/agent/.claude /home/agent/.pi /home/agent/.gemini \
    && chmod 755 /agent-state
# Guest root is disposable and host protections are enforced host-side, so the
# agent may install guest packages without asking. Keep Gondolin's CA variables
# so sudo npm/pip/curl still trust its HTTPS interception.
RUN printf '%s\n' 'Defaults:agent env_keep += "SSL_CERT_FILE CURL_CA_BUNDLE REQUESTS_CA_BUNDLE NODE_EXTRA_CA_CERTS"' \
      'agent ALL=(ALL:ALL) NOPASSWD: ALL' > /etc/sudoers.d/agent \
    && chmod 0440 /etc/sudoers.d/agent && visudo -cf /etc/sudoers.d/agent

# Tool stages install under /out, laid out like /usr/local, and leave npm's
# download cache behind.
FROM base AS claude
ARG CLAUDE
RUN npm install -g --prefix /out "@anthropic-ai/claude-code@${CLAUDE}"

FROM base AS agy
ARG TARGETARCH
ARG AGY
ARG AGY_BUILD
ARG AGY_SHA512
RUN case "$TARGETARCH" in \
      arm64) asset=linux-arm/cli_linux_arm64.tar.gz ;; \
      amd64) asset=linux-x64/cli_linux_x64.tar.gz ;; \
      *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && curl -fsSL -o /tmp/agy.tar.gz "https://storage.googleapis.com/antigravity-public/antigravity-cli/${AGY}-${AGY_BUILD}/${asset}" \
    && echo "${AGY_SHA512}  /tmp/agy.tar.gz" | sha512sum -c - \
    && mkdir -p /out/bin && tar -xzf /tmp/agy.tar.gz -C /out/bin antigravity \
    && mv /out/bin/antigravity /out/bin/agy && chmod 755 /out/bin/agy

FROM base AS just
ARG TARGETARCH
ARG JUST
ARG JUST_SHA256
RUN case "$TARGETARCH" in \
      arm64) target=aarch64-unknown-linux-musl ;; \
      amd64) target=x86_64-unknown-linux-musl ;; \
      *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && curl -fsSL -o /tmp/just.tar.gz "https://github.com/casey/just/releases/download/${JUST}/just-${JUST}-${target}.tar.gz" \
    && echo "${JUST_SHA256}  /tmp/just.tar.gz" | sha256sum -c - \
    && mkdir -p /out/bin && tar -xzf /tmp/just.tar.gz -C /out/bin just \
    && chmod 755 /out/bin/just

FROM base
ARG PLAYWRIGHT
RUN npm install -g "playwright@${PLAYWRIGHT}" && npm cache clean --force \
    && playwright install --with-deps chromium && chmod -R a+rX /opt/playwright
COPY --from=uv /uv /uvx /usr/local/bin/
COPY --from=agy /out/ /usr/local/
COPY --from=claude /out/ /usr/local/
COPY --from=just /out/ /usr/local/
COPY guest/clipboard.ts /usr/local/lib/agent-clipboard.ts
COPY guest/agent-enter /usr/local/bin/agent-enter
COPY guest/check-clis.ts /usr/local/lib/agent-check-clis.ts
COPY pins.json /opt/agent-pins.json
RUN chmod 755 /usr/local/bin/agent-enter /usr/local/lib/agent-clipboard.ts \
    && ln -s /usr/local/lib/agent-clipboard.ts /usr/local/bin/xclip \
    && ln -s /usr/local/lib/agent-clipboard.ts /usr/local/bin/wl-paste \
    && node /usr/local/lib/agent-check-clis.ts
# Gondolin's macOS build extracts this image with non-root bsdtar, which drops
# setuid/setgid/sticky bits and applies the umask. Record those modes for the
# launcher to restore at boot; sudo must be among them.
RUN find / -xdev \( -path /home -o -path /etc/agent-config -o -path /agent-state \) -prune \
      -o \( -type f -o -type d \) -perm /7022 -printf '%m\t%p\n' > /etc/agent-image-modes \
    && awk -F '\t' '$1 == "4755" && $2 == "/usr/bin/sudo" {found = 1} END {exit !found}' /etc/agent-image-modes
COPY agent-image.json /etc/agent-image.json
ENV HOME=/home/agent PATH=/usr/local/bin:/usr/bin:/bin
WORKDIR /home/agent
