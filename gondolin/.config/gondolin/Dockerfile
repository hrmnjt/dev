# syntax=docker/dockerfile:1
ARG NODE_IMAGE
ARG UV_IMAGE
FROM ${UV_IMAGE} AS uv
FROM ${NODE_IMAGE}
ARG TARGETARCH
ENV DEBIAN_FRONTEND=noninteractive PLAYWRIGHT_BROWSERS_PATH=/opt/playwright \
    DISABLE_AUTOUPDATER=1
# iproute2: Gondolin's init brings up loopback and eth0 with `ip`. Without
# it the VM boots with no network at all.
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates curl git gh ripgrep fd-find jq python3 python3-venv \
    unzip util-linux procps less openssh-client bindfs fuse3 sudo e2fsprogs \
    libnss3-tools iproute2 \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s /usr/bin/fdfind /usr/local/bin/fd
COPY --from=uv /uv /uvx /usr/local/bin/
COPY pins.json /opt/agent-pins.json
RUN node -e 'const p=require("/opt/agent-pins.json");require("node:child_process").execFileSync("npm",["install","-g","@anthropic-ai/claude-code@"+p.claude,"playwright@"+p.playwright],{stdio:"inherit"})'
RUN node -e 'const fs=require("node:fs"),crypto=require("node:crypto"),{execFileSync}=require("node:child_process");const p=JSON.parse(fs.readFileSync("/opt/agent-pins.json","utf8"));const arch=process.env.TARGETARCH;const assets={arm64:"linux-arm/cli_linux_arm64.tar.gz",amd64:"linux-x64/cli_linux_x64.tar.gz"};if(!assets[arch])throw new Error("Unsupported TARGETARCH: "+arch);const url=`https://storage.googleapis.com/antigravity-public/antigravity-cli/${p.agy}-${p.agyBuild}/${assets[arch]}`;execFileSync("curl",["-fsSL","-o","/tmp/agy.tar.gz",url],{stdio:"inherit"});const actual=crypto.createHash("sha512").update(fs.readFileSync("/tmp/agy.tar.gz")).digest("hex");if(actual!==p.agySha512[arch])throw new Error("agy sha512 mismatch: "+actual);execFileSync("tar",["-xzf","/tmp/agy.tar.gz","-C","/tmp","antigravity"],{stdio:"inherit"});fs.copyFileSync("/tmp/antigravity","/usr/local/bin/agy");fs.chmodSync("/usr/local/bin/agy",0o755);fs.rmSync("/tmp/agy.tar.gz",{force:true});fs.rmSync("/tmp/antigravity",{force:true});'
RUN playwright install --with-deps chromium && chmod -R a+rX /opt/playwright \
    && test "$(id -u node)" = 1000 \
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
COPY guest/clipboard.ts /usr/local/lib/agent-clipboard.ts
COPY guest/agent-enter /usr/local/bin/agent-enter
COPY guest/check-clis.ts /usr/local/lib/agent-check-clis.ts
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
