# syntax=docker/dockerfile:1.28

# renovate: datasource=docker depName=ubuntu
ARG UBUNTU_IMAGE=ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b
# renovate: datasource=docker depName=golang
ARG GO_IMAGE=golang:1.27.4-bookworm@sha256:4fa7c968ba93f1635670522dbb01a2c78150443e1385746924566079f36570ea
# renovate: datasource=docker depName=node
ARG NODE_IMAGE=node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54

# --------------------------------------------------------------- web-build
# The panel UI. Its output is architecture independent, so it builds once on
# the build platform. Caches stay in /tmp, out of $HOME.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS web-build
ENV COREPACK_HOME=/tmp/corepack
WORKDIR /src/web
COPY web/package.json web/pnpm-lock.yaml web/pnpm-workspace.yaml ./
RUN corepack enable
RUN pnpm install --frozen-lockfile --store-dir /tmp/pnpm-store
COPY web/ ./
RUN pnpm build

# ---------------------------------------------------------------- go-build
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS go-build
ARG TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
COPY web/embed.go web/
COPY --from=web-build /src/web/dist web/dist
# Declared after the cached layers: a new commit must not invalidate them.
ARG BERTH_VERSION=dev
ARG BERTH_COMMIT=unknown
ARG BERTH_REPO=berth-ai/berth
RUN CGO_ENABLED=0 GOOS=linux GOARCH=${TARGETARCH} go build -trimpath \
      -ldflags "-s -w -X main.version=${BERTH_VERSION} -X main.commit=${BERTH_COMMIT} -X main.defaultRepo=${BERTH_REPO}" \
      -o /out/berth ./cmd/berth

# ------------------------------------------------------------------- tools
FROM ${UBUNTU_IMAGE} AS tools
ARG TARGETARCH
# renovate: datasource=github-releases depName=jdx/mise extractVersion=^v(?<version>.*)$
ARG MISE_VERSION=2026.11.13
ARG MISE_SHA256_AMD64=9c8cc9e10886fe1b1ae2ff625f34905f3bd94e47ee5c9b0d3d597e6629d43d20
ARG MISE_SHA256_ARM64=1d87e6bc2a069869d7f5fe4a6353429b83cd8cb9c12fea0782dae5f30b2a3683
SHELL ["/bin/bash", "-euo", "pipefail", "-c"]
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git xz-utils bzip2 unzip \
 && rm -rf /var/lib/apt/lists/*
RUN --mount=type=bind,source=build/fetch-artifact.sh,target=/usr/local/bin/fetch-artifact \
    case "${TARGETARCH}" in \
      amd64) arch=x64; sha=${MISE_SHA256_AMD64} ;; \
      arm64) arch=arm64; sha=${MISE_SHA256_ARM64} ;; \
      *) echo "unsupported architecture ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
 && fetch-artifact "https://github.com/jdx/mise/releases/download/v${MISE_VERSION}/mise-v${MISE_VERSION}-linux-${arch}" "${sha}" /usr/local/bin/mise \
 && chmod 0755 /usr/local/bin/mise
ENV MISE_DATA_DIR=/opt/mise \
    MISE_CACHE_DIR=/tmp/mise-cache \
    MISE_CONFIG_DIR=/tmp/mise-config \
    MISE_STATE_DIR=/tmp/mise-state \
    MISE_YES=1
WORKDIR /tmp/berth-tools
COPY tools/mise.toml ./mise.toml
RUN --mount=type=secret,id=github_token,required=false \
    --mount=type=bind,source=build/mise-wrappers.sh,target=/usr/local/bin/mise-wrappers \
    if [[ -s /run/secrets/github_token ]]; then GITHUB_TOKEN="$(cat /run/secrets/github_token)"; export GITHUB_TOKEN; fi \
 && mise trust ./mise.toml \
 && mise install \
 && mise bin-paths | xargs mise-wrappers /opt/mise/wrappers \
 && rm -rf /tmp/mise-cache /tmp/mise-state /tmp/mise-config

# ----------------------------------------------------------------- runtime
FROM ${UBUNTU_IMAGE} AS runtime
ARG UBUNTU_IMAGE
ARG TARGETARCH
# renovate: datasource=github-releases depName=tsl0922/ttyd
ARG TTYD_VERSION=1.7.7
ARG TTYD_SHA256_AMD64=8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55
ARG TTYD_SHA256_ARM64=b38acadd89d1d396a0f5649aa52c539edbad07f4bc7348b27b4f4b7219dd4165
# renovate: datasource=github-releases depName=coder/code-server extractVersion=^v(?<version>.*)$
ARG CODE_SERVER_VERSION=4.146.0
ARG CODE_SERVER_SHA256_AMD64=cf7e82ca5fe1df664d43a43d900c3c9710f8f3403a5e8d0e18f6a12d10d7401b
ARG CODE_SERVER_SHA256_ARM64=3df88f7f1feecce3583ab0109c5f6bf14f90ae3a44939b4257ccd9850ef37a6e
# renovate: datasource=github-tags depName=tmux-plugins/tmux-resurrect
ARG TMUX_RESURRECT_VERSION=v4.0.0
ARG TMUX_RESURRECT_SHA256=f8559d86d81be769054d63b28a268229a09bc6cc311f0623656c3090ec781b76
# renovate: datasource=github-tags depName=tmux-plugins/tmux-continuum
ARG TMUX_CONTINUUM_VERSION=v3.1.0
ARG TMUX_CONTINUUM_SHA256=311dddeebbf7b803cd19c339ab887784b715fd8ef206ec430028cabb8574de87
# The Gitea CLI ships from dl.gitea.com, which mise cannot list.
# renovate: datasource=gitea-releases depName=gitea/tea extractVersion=^v(?<version>.*)$
ARG TEA_VERSION=0.16.0
ARG TEA_SHA256_AMD64=9c142c8a0b31485eea2387031c1c404f12b7141075eb4ffbd7ced49441590636
ARG TEA_SHA256_ARM64=0e14a036322eeb1fc55e266acafeb8490e523ed99f9232034ae74861e2339879
# Orca is not in the image: these become /usr/share/berth/orca.json, and
# berth installs that release into /opt/agents/orca once Orca is switched on,
# so berth update can move Orca without a new image. The checksums are the
# sha256 of orca-ide_<version>_<arch>.deb.
# renovate: datasource=github-releases depName=stablyai/orca extractVersion=^v(?<version>.*)$
ARG ORCA_VERSION=1.4.272
ARG ORCA_SHA256_AMD64=1ad48841b67d25f754af2fa516351481709d2b4481c746086b334ca1ef069ce1
ARG ORCA_SHA256_ARM64=39e97588e6307c50c084a6d527d3e26a46dc03303de2c56aee3b4c757a95fa72

SHELL ["/bin/bash", "-euo", "pipefail", "-c"]
ENV DEBIAN_FRONTEND=noninteractive TZ=UTC

# Core packages. On a failed install, read the first E:/Err: line, not the exit code.
# libatomic1: standalone Node binaries such as @pnpm/exe link against it.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      passwd tini gosu ca-certificates curl git zsh tmux locales tzdata \
      openssh-client jq less procps xz-utils libatomic1 \
 && sed -i 's/^# *en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen && locale-gen \
 && rm -rf /var/lib/apt/lists/*

# Runtime libraries for Playwright's headless Chromium.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64 libcairo2 \
      libcups2t64 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0t64 libnspr4 libnss3 \
      libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 \
      libxkbcommon0 libxrandr2 fonts-liberation fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*

# Orca's system libraries: the Depends of its .deb, which berth unpacks
# into /opt/agents/orca without apt. They change far less often than Orca;
# when a release adds one, add it here.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libgtk-3-0t64 libnotify4 dbus-bin libglib2.0-bin libnss3 libxss1 libxtst6 xdg-utils libatspi2.0-0t64 libuuid1 \
      libsecret-1-0 libasound2t64 libgbm1 python3 python3-gi gir1.2-atspi-2.0 at-spi2-core \
      xdotool xclip xvfb \
 && rm -rf /var/lib/apt/lists/*

ENV LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8

# Frontends, tea and tmux plugins, verified by sha256.
RUN --mount=type=bind,source=build/fetch-artifact.sh,target=/usr/local/bin/fetch-artifact \
    case "${TARGETARCH}" in \
      amd64) ttyd_arch=x86_64; ttyd_sha=${TTYD_SHA256_AMD64}; cs_sha=${CODE_SERVER_SHA256_AMD64}; tea_sha=${TEA_SHA256_AMD64} ;; \
      arm64) ttyd_arch=aarch64; ttyd_sha=${TTYD_SHA256_ARM64}; cs_sha=${CODE_SERVER_SHA256_ARM64}; tea_sha=${TEA_SHA256_ARM64} ;; \
      *) echo "unsupported architecture ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
 && fetch-artifact "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.${ttyd_arch}" "${ttyd_sha}" /usr/local/bin/ttyd \
 && chmod 0755 /usr/local/bin/ttyd \
 && fetch-artifact "https://dl.gitea.com/tea/${TEA_VERSION}/tea-${TEA_VERSION}-linux-${TARGETARCH}" "${tea_sha}" /usr/local/bin/tea \
 && chmod 0755 /usr/local/bin/tea \
 && fetch-artifact "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server-${CODE_SERVER_VERSION}-linux-${TARGETARCH}.tar.gz" "${cs_sha}" /tmp/code-server.tgz \
 && mkdir -p /usr/lib/code-server \
 && tar -xzf /tmp/code-server.tgz -C /usr/lib/code-server --strip-components=1 \
 && rm /tmp/code-server.tgz \
 && printf '#!/bin/sh\nexec /usr/lib/code-server/bin/code-server "$@"\n' >/usr/local/bin/code-server \
 && chmod 0755 /usr/local/bin/code-server \
 && for plugin in "tmux-resurrect ${TMUX_RESURRECT_VERSION} ${TMUX_RESURRECT_SHA256}" \
                  "tmux-continuum ${TMUX_CONTINUUM_VERSION} ${TMUX_CONTINUUM_SHA256}"; do \
      read -r name version sha <<<"${plugin}"; \
      fetch-artifact "https://codeload.github.com/tmux-plugins/${name}/tar.gz/refs/tags/${version}" "${sha}" "/tmp/${name}.tgz"; \
      mkdir -p "/usr/share/berth/tmux-plugins/${name}"; \
      tar -xzf "/tmp/${name}.tgz" -C "/usr/share/berth/tmux-plugins/${name}" --strip-components=1; \
      rm "/tmp/${name}.tgz"; \
    done

COPY --from=tools /usr/local/bin/mise /usr/local/bin/mise
COPY --from=tools /opt/mise /opt/mise
COPY --from=go-build /out/berth /usr/local/bin/berth
COPY rootfs/ /
COPY agents/package.json agents/package-lock.json /usr/share/berth/agents/
COPY agents/registry/ /usr/share/berth/registry/
COPY tools/mise.toml /usr/share/berth/mise.toml
COPY tools/presets/ /usr/share/berth/presets/
RUN jq -n --arg version "${ORCA_VERSION}" --arg amd64 "${ORCA_SHA256_AMD64}" --arg arm64 "${ORCA_SHA256_ARM64}" \
      '{version: $version, sha256: {amd64: $amd64, arm64: $arm64}}' >/usr/share/berth/orca.json

# The agent user replaces Ubuntu's default uid-1000 user. berth-panel runs the
# web panel and alone shares the broker socket's group. /workspaces is created
# here and never chowned at runtime.
RUN userdel --remove ubuntu 2>/dev/null || true \
 && groupadd --gid 1000 agent \
 && useradd --uid 1000 --gid 1000 --create-home --home-dir /home/agent --shell /usr/bin/zsh agent \
 && groupadd --system berth-panel \
 && useradd --system --gid berth-panel --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin berth-panel \
 && install -d -o 1000 -g 1000 /workspaces \
 && install -d -m 0755 /opt/agents /run/berth \
 && install -d -m 0755 /var/lib/berth \
 && printf '\n# Berth\nsource /etc/berth/zshenv\n' >>/etc/zsh/zshenv \
 && printf '\n# Berth\nsource /etc/berth/zshrc\n' >>/etc/zsh/zshrc

# Per-commit values, declared late so a new commit reuses every layer above.
ARG BERTH_VERSION=dev
ARG BERTH_COMMIT=unknown
ARG BERTH_REPO=berth-ai/berth
RUN --mount=type=bind,source=build/write-build-info.sh,target=/usr/local/bin/write-build-info \
    write-build-info /usr/share/berth/build-info.json "${BERTH_VERSION}" "${BERTH_COMMIT}" \
      "${TARGETARCH}" "${UBUNTU_IMAGE#*@}" "${TTYD_VERSION}" "${CODE_SERVER_VERSION}" \
      /usr/share/berth/agents/package-lock.json "${ORCA_VERSION}"

ENV BERTH_REPO=${BERTH_REPO} \
    DISABLE_AUTOUPDATER=1 \
    ORCA_TELEMETRY_DISABLED=1 \
    EDITOR=nvim \
    VISUAL=nvim \
    XDG_CONFIG_DIRS=/etc/berth/defaults/xdg:/etc/xdg \
    PATH=/var/lib/berth/bin:/opt/agents/tools/current/wrappers:/opt/mise/wrappers:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

EXPOSE 7690 6768
HEALTHCHECK --interval=30s --timeout=10s --start-period=600s --start-interval=2s --retries=3 \
  CMD ["berth-healthcheck"]
ENTRYPOINT ["tini", "--", "berth-entrypoint"]
CMD ["serve"]
