FROM postgres:17.11-bookworm@sha256:665dc7b37ac52a17e298511414c21d23ffa4e6a6ef6225b3e5d59c7afb35e994

LABEL org.opencontainers.image.source=https://github.com/EGA-BUILDS/gymtrack-ci-cd
ENV COREPACK_HOME=/opt/corepack \
    PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers \
    NEXT_TELEMETRY_DISABLED=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git jq openssh-client openssl python3-yaml xz-utils \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSLo /tmp/node.tar.xz https://nodejs.org/dist/v24.18.0/node-v24.18.0-linux-x64.tar.xz \
    && echo '55aa7153f9d88f28d765fcdad5ae6945b5c0f98a36881703817e4c450fa76742  /tmp/node.tar.xz' | sha256sum -c - \
    && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 \
    && rm /tmp/node.tar.xz \
    && corepack enable \
    && corepack install --global pnpm@11.15.0 \
    && npx --yes playwright@1.64.1 install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm \
    && chmod -R a+rX "$COREPACK_HOME" "$PLAYWRIGHT_BROWSERS_PATH"

ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
