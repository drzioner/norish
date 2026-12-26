# syntax=docker/dockerfile:1.26@sha256:ecfaec9ed6d810b56388c508f4121597bfbba70d41a6dfeee4d8cad5f295fc32

# The runtime takes the node binary of this image onto an Alpine root of the same release, so the
# pair moves together. The digest wins over the tag: change both at once.
ARG NODE_IMAGE=node:26.13.1-alpine3.24@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5
ARG ALPINE_IMAGE=alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf

##############################
# Base image for the build stages
##############################
FROM ${NODE_IMAGE} AS base

# Security: upgrade all packages to latest versions to fix CVEs
RUN apk upgrade --no-cache && \
  apk add --no-cache ca-certificates libc6-compat

WORKDIR /app

ENV NEXT_TELEMETRY_DISABLED=1

##############################
# Builder base with pnpm (only for build stages)
##############################
FROM base AS builder-base

RUN --mount=type=bind,source=package.json,target=/tmp/package.json \
  npm install -g "$(node -p "require('/tmp/package.json').packageManager")"

# The store lives on a cache mount, so pnpm cannot hard link from it into /app.
# Named explicitly, pnpm copies from it instead of starting a second store
# inside node_modules.
ENV PNPM_CONFIG_STORE_DIR=/root/.local/share/pnpm/store

COPY --from=ghcr.io/astral-sh/uv:0.13.9@sha256:d3b601f0c7b118bc1753febf7c41cc80981df678445e0254284eecf84db79a7d /uv /uvx /bin/

ENV UV_LINK_MODE=copy \
  UV_PYTHON_DOWNLOADS=0 \
  UV_PYTHON_INSTALL_DIR=/app/.uv/python

##############################
# All Dependencies (for build)
##############################
FROM builder-base AS deps

# Every workspace manifest, wherever it sits: a new workspace needs no line here.
COPY --parents package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json patches \
  apps/*/package.json packages/*/package.json tooling/*/package.json \
  tooling/tailwind/heroui-theme.css tooling/tailwind/heroui-theme.js \
  tooling/tailwind/postcss-config.js ./

# ffmpeg-static's install script downloads a binary only development uses;
# the image runs Alpine's ffmpeg.
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
  SKIP_PARSER_API_INSTALL=1 pnpm install --frozen-lockfile --allow-build '!ffmpeg-static'

##############################
# Build stage
##############################
FROM builder-base AS build

ARG NEXT_PUBLIC_BASE_PATH=""
ENV NEXT_PUBLIC_BASE_PATH=${NEXT_PUBLIC_BASE_PATH}

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules

COPY . .

RUN --mount=type=cache,target=/root/.local/share/uv/python \
  UV_PYTHON_DOWNLOADS=1 uv python install

# Only the root node_modules comes over from the deps stage, and the repo copy
# leaves out every other node_modules: this install recreates the nested ones
# under packages/* and apps/* from the store.
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile --ignore-scripts --child-concurrency=1

# The yt-dlp group is the release the image runs as /app/bin/yt-dlp, on this same Python.
RUN --mount=type=cache,target=/root/.cache/uv \
  --mount=type=cache,target=/root/.local/share/uv/python \
  UV_PYTHON_DOWNLOADS=0 uv sync --project /app/apps/parser-api --locked --group yt-dlp && \
  # The test suites the parser's packages ship load at no point (Cryptodome's is SelfTest).
  find /app/apps/parser-api/.venv/lib -type d \( -path '*/site-packages/*/tests' \
  -o -path '*/site-packages/Cryptodome/SelfTest' \) -prune -exec rm -rf {} + && \
  # lxml's Cython sources and C headers serve only extensions built against it.
  rm -rf /app/apps/parser-api/.venv/lib/python3.*/site-packages/lxml/includes && \
  find /app/apps/parser-api/.venv/lib/python3.*/site-packages/lxml \( -name '*.pyx' -o -name '*.pxi' \
  -o -name '*.pxd' -o -name '*.h' \) -delete && \
  # yt-dlp's and mutagen's man pages and shell completions.
  rm -rf /app/apps/parser-api/.venv/share && \
  # Wheels ship their native libraries with debug info (curl_cffi's is 39 MB, 6 MB without).
  apk add --no-cache binutils && \
  find /app/apps/parser-api/.venv/lib -type f \( -name '*.so' -o -name '*.so.*' \) \
  -exec strip --strip-unneeded {} + && \
  # The runtime has no shell, so the entry point yt-dlp is started through must name the venv's
  # Python itself (uv writes a /bin/sh trampoline for some paths).
  head -n 1 /app/apps/parser-api/.venv/bin/yt-dlp | grep -q '^#!/app/apps/parser-api/.venv/bin/python'

# What the parser and yt-dlp never load from their static Python: libpython, Tk, IDLE, pip, headers,
# build config, the REPL, pydoc topics, unittest, profilers, turtle; binaries lose symbol tables.
RUN cd /app/.uv/python/cpython-* && \
  rm -rf lib/libpython3*.so* include share lib/tcl* lib/tk* lib/itcl* lib/thread* lib/libtcl* \
  lib/pkgconfig lib/python3.*/tkinter lib/python3.*/idlelib lib/python3.*/turtledemo \
  lib/python3.*/turtle.py lib/python3.*/ensurepip lib/python3.*/site-packages/pip* \
  lib/python3.*/lib-dynload/_tkinter* lib/python3.*/config-3.* lib/python3.*/_pyrepl \
  lib/python3.*/pydoc_data lib/python3.*/unittest lib/python3.*/profiling \
  bin/idle3* bin/pip* bin/pydoc3* bin/python3*-config && \
  strip --strip-unneeded bin/python3.* lib/python3.*/lib-dynload/*.so

# NODE_ENV matches what CI exports around the same `pnpm run build` (and turbo
# passes it through to every package build), so the image build can never
# silently diverge from the build the gates tested. `next build` forces
# production internally either way; this pins the rest of the task graph.
ENV NODE_ENV=production \
  DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy" \
  SKIP_ENV_VALIDATION=1 \
  TURBO_CONCURRENCY=10

# The image takes .next as it is, less what only the build and the tracer
# read: the caches, the type output, source maps and the trace files.
RUN pnpm run build && \
  rm -rf apps/web/.next/cache apps/web/.next/trace \
  apps/web/.next/dev apps/web/.next/diagnostics apps/web/.next/types && \
  find apps/web/.next -type f \( -name '*.map' -o -name '*.nft.json' \) -delete

# Create the production deployment with pnpm deploy, isolated like every
# other install: node_modules/.pnpm is the store, and every package, the
# @norish/* workspace copies included, loads its own dependencies from it. It
# installs the versions pnpm-lock.yaml records.
RUN pnpm deploy --filter @norish/web --prod /app/deploy && \
  cd /app/deploy/node_modules/.pnpm && \
  # Build-time packages that reach the production closure through required
  # peers: TypeScript as tRPC's, and Babel, type declarations and Tailwind with
  # them.
  rm -rf typescript@* @babel+* @types+* tailwindcss@* @tailwindcss+* \
  # SWC compiles only during next build.
  @next+swc-* && \
  # Next's ESM build, its docs and its development runtimes: the production
  # server loads the CommonJS build alone.
  rm -rf next@*/node_modules/next/dist/esm next@*/node_modules/next/dist/docs && \
  find next@*/node_modules/next -name '*.runtime.dev.js' -delete && \
  # The production runtimes (compiled/next-server) carry React inside them and the server loads
  # the react package, so Next's own React copies never load. Fails if config asks experimental React.
  node -e "if (require('/app/apps/web/node_modules/next/dist/lib/needs-experimental-react') \
  .needsExperimentalReact(require('/app/apps/web/.next/required-server-files.json').config)) \
  throw new Error('next.config selects experimental React: keep its builds')" && \
  N=$(echo next@*/node_modules/next/dist) && \
  rm -rf $N/compiled/react $N/compiled/react-dom $N/compiled/react-server-dom-* $N/compiled/scheduler \
  $N/compiled/*-experimental $N/compiled/next-server/*experimental* \
  # Build-time parts: Babel, next/font's loaders, the file tracer, Terser, the CSS minifiers and
  # the bundle analyzer's UI. @vercel/og loads only for an ImageResponse, which no route draws.
  $N/compiled/babel $N/compiled/babel-packages $N/compiled/@next/font $N/compiled/@vercel/nft \
  $N/compiled/terser $N/compiled/postcss-preset-env $N/compiled/cssnano-simple $N/bundle-analyzer \
  $N/compiled/@vercel/og && \
  # pdfjs-dist draws PDFs in the browser; the server render bundles build/pdf.mjs into .next.
  rm -rf pdfjs-dist@*/node_modules/pdfjs-dist/legacy pdfjs-dist@*/node_modules/pdfjs-dist/web \
  pdfjs-dist@*/node_modules/pdfjs-dist/types pdfjs-dist@*/node_modules/pdfjs-dist/image_decoders \
  # openai runs from its compiled .mjs files; src/ is the TypeScript they came from.
  openai@*/node_modules/openai/src \
  # heic-decode loads libheif-js/wasm-bundle, the one build that embeds its WebAssembly.
  libheif-js@*/node_modules/libheif-js/libheif libheif-js@*/node_modules/libheif-js/libheif-wasm/libheif.* \
  libheif-js@*/node_modules/libheif-js/libheif-wasm/libheif-bundle.mjs \
  # The server imports date-fns per function and passes no locale, so only en-US loads.
  date-fns@*/node_modules/date-fns/fp && \
  find date-fns@*/node_modules/date-fns/locale -mindepth 1 -maxdepth 1 ! -name _lib ! -name 'en-US*' \
  -exec rm -rf {} + && \
  # Source maps, type declarations and documentation load at no point, nor do
  # the test suites and test helpers packages ship (`ai/test` among them).
  find /app/deploy/node_modules -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' \
  -o -name '*.d.cts' -o -name '*.md' \) -delete && \
  find /app/deploy/node_modules/.pnpm -type d \( -name test -o -name tests -o -name __tests__ \) \
  -prune -exec rm -rf {} +

# Then every store folder nothing reaches any more. The walk starts at the
# deploy's top-level links and follows each package's dependencies, optional
# dependencies and required peers, never an optional peer: pnpm fills one
# whenever the workspace has it (drizzle-kit for Better Auth, Playwright and
# the React Compiler for Next), but the package runs without it. A folder
# removed above counts as absent, so what only it needed goes too.
RUN node --input-type=module <<'EOF'
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join, sep } from "node:path";

const root = "/app/deploy/node_modules";
const store = join(root, ".pnpm");
const reached = new Set();
const visit = (link) => {
  if (!existsSync(link)) return;
  const dir = realpathSync(link);
  if (dir.startsWith(store + sep)) reached.add(dir);
};

for (const entry of readdirSync(root).filter((name) => !name.startsWith("."))) {
  const scoped = entry.startsWith("@") ? readdirSync(join(root, entry)) : null;
  for (const name of scoped ? scoped.map((n) => `${entry}/${n}`) : [entry]) visit(join(root, name));
}

// A Set iterates what is added while it iterates, so this walks to the end.
for (const dir of reached) {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const optionalPeer = (name) => manifest.peerDependenciesMeta?.[name]?.optional;
  // A package's dependencies are linked beside it in its store folder.
  const siblings = dir.slice(0, dir.lastIndexOf(`${sep}node_modules${sep}`) + "/node_modules".length);
  for (const name of [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}).filter((name) => !optionalPeer(name)),
  ])
    visit(join(siblings, name));
}

const kept = new Set([...reached].map((dir) => dir.slice(store.length + 1).split(sep)[0]));
const removed = readdirSync(store).filter(
  (folder) => folder !== "node_modules" && folder !== "lock.yaml" && !kept.has(folder)
);
for (const folder of removed) rmSync(join(store, folder), { recursive: true, force: true });
console.log(`removed ${removed.length} unreached store folders: ${removed.join(" ")}`);
EOF

# The deployed @norish/* copies are the only copy of the workspace code: their
# build configs and type output (dist holds declarations only) go, and
# /app/packages/<dir> keeps just package.json and a src link into the copy, so
# the data read from packages/<dir>/src (prompts, migrations, the icon set)
# resolves from /app as before. The links resolve once the deploy sits at
# /app/node_modules.
RUN for copy in /app/deploy/node_modules/.pnpm/*/node_modules/@norish/*; do \
  rm -rf "$copy/dist" && \
  find "$copy" -type f \( -name 'vitest.config.*' -o -name 'tsconfig*.json' -o -name 'eslint.config.*' \
  -o -name 'turbo.json' \) -delete && \
  # Drizzle's migrator reads meta/_journal.json and the .sql files; the snapshots are drizzle-kit's.
  rm -f "$copy"/src/migrations/meta/*_snapshot.json; \
  done && \
  for dir in /app/packages/*/; do \
  name=$(node -p "require('${dir}package.json').name") && \
  copy=$(cd /app/deploy && ls -d node_modules/.pnpm/$(echo $name | tr / +)@*/node_modules/$name 2>/dev/null | head -1) && \
  if [ -n "$copy" ]; then \
  mkdir -p "/app/runtime-packages/$(basename $dir)" && \
  cp "${dir}package.json" "/app/runtime-packages/$(basename $dir)/" && \
  ln -s "../../$copy/src" "/app/runtime-packages/$(basename $dir)/src"; \
  fi; \
  done

# The server runs as JavaScript, without tsx: the deployed copies' TypeScript and the custom
# server's compile in place with esbuild, the transform tsx applied at every start, and the
# copies' exports name the .js. docker/compiled-workspace-hooks.mjs resolves them at runtime.
RUN cd apps/web && node /app/docker/compile-workspace.mjs \
  /app/deploy/node_modules/.pnpm/*/node_modules/@norish/* /app/apps/web/server

##############################
# Runtime root filesystem, without shell or package manager
##############################
# Alpine installs the runtime libraries into an empty directory, so nothing of this stage's own
# system reaches the image. The node binary comes over alone, without npm or headers.
FROM ${ALPINE_IMAGE} AS rootfs

ARG UID=1000
ARG GID=1000

# Node links libstdc++, libgcc and libatomic. ffmpeg depends on fontconfig, whose install script
# needs /bin/sh, so apk brings busybox into the new root; the next step takes it out again.
RUN apk add --root /rootfs --initdb --no-cache \
  --keys-dir /etc/apk/keys --repositories-file /etc/apk/repositories \
  musl alpine-baselayout-data alpine-release ca-certificates-bundle gcompat \
  libstdc++ libgcc libatomic ffmpeg

COPY --from=base /usr/local/bin/node /rootfs/usr/local/bin/node

# Remove busybox: its files, the applet links its install script made, and its records. The rest
# of the package database stays, so scanners keep seeing every library; the install scripts and
# triggers beside it are shell scripts nothing can run.
RUN set -eu; \
  db=$(find /rootfs -type f -path '*/apk/db/installed'); \
  awk '/^P:/ { drop = ($0 == "P:busybox" || $0 == "P:busybox-binsh") } \
  /^F:/ { directory = substr($0, 3) } \
  drop && /^R:/ { print "/rootfs/" directory "/" substr($0, 3) }' "$db" \
  | while IFS= read -r file; do rm -f "$file"; done; \
  find /rootfs -type l | while IFS= read -r link; do \
  case "$(readlink "$link")" in busybox | */busybox) rm "$link" ;; esac; \
  done; \
  awk 'BEGIN { RS = ""; ORS = "\n\n" } !/\nP:busybox(-binsh)?\n/' "$db" > "$db.kept"; \
  mv "$db.kept" "$db"; \
  rm -rf "${db%/*}"/scripts.tar* "${db%/*}/triggers" /rootfs/var/cache/apk/* /rootfs/dev/* /rootfs/tmp/*

# The user the server runs as, its home, the uploads folder a new volume copies its owner from,
# and /app/bin/yt-dlp, the parser venv's entry point (its yt-dlp group).
RUN set -eu; \
  echo "node:x:${UID}:${GID}:node:/home/node:/sbin/nologin" >> /rootfs/etc/passwd; \
  echo "node:x:${GID}:" >> /rootfs/etc/group; \
  mkdir -p /rootfs/home/node /rootfs/app/uploads /rootfs/app/bin /rootfs/tmp; \
  chmod 1777 /rootfs/tmp; \
  ln -s /app/apps/parser-api/.venv/bin/yt-dlp /rootfs/app/bin/yt-dlp

# The build fails if a shell or a package manager is left, or a binary misses a library.
RUN set -eu; \
  left=$(find /rootfs ! -type d \( -name sh -o -name ash -o -name bash -o -name dash \
  -o -name zsh -o -name busybox -o -name apk -o -name su-exec \)); \
  if [ -n "$left" ]; then echo "shell or package manager left: $left" >&2; exit 1; fi; \
  chroot /rootfs /usr/local/bin/node --version; \
  chroot /rootfs /usr/bin/ffmpeg -hide_banner -version; \
  chroot /rootfs /usr/bin/ffprobe -hide_banner -version

##############################
# Runtime stage (no shell, no package manager)
##############################
FROM scratch AS runtime

LABEL org.opencontainers.image.source="https://github.com/norish-recipes/norish"

ARG UID=1000
ARG GID=1000

COPY --from=rootfs /rootfs/ /

WORKDIR /app

ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  NODE_ENV=production \
  NEXT_TELEMETRY_DISABLED=1 \
  SKIP_ENV_VALIDATION=0 \
  PORT=3000 \
  HOST="0.0.0.0"

ARG NEXT_PUBLIC_BASE_PATH=""
ENV NEXT_PUBLIC_BASE_PATH=${NEXT_PUBLIC_BASE_PATH}

# --- Minimal Next.js runtime files for the custom server ---
# The custom server runs from source, so only the built `.next` output comes
# over: it reads Next's config from .next/required-server-files.json.
COPY --from=build --chown=${UID}:${GID} /app/apps/web/.next/ ./apps/web/.next/

# --- Production node_modules from pnpm deploy (complete runtime deps) ---
# It stays at /app/node_modules: Next's links in .next/node_modules (pg, pino,
# sharp) point at ../../../../node_modules/.pnpm/…, which resolves only from here.
COPY --from=build --chown=${UID}:${GID} /app/deploy/node_modules/ ./node_modules/

# --- Public assets and the parser ---
COPY --from=build --chown=${UID}:${GID} /app/apps/web/public/ ./apps/web/public/
COPY --from=build --chown=${UID}:${GID} /app/apps/parser-api/ ./apps/parser-api/
COPY --from=build --chown=${UID}:${GID} /app/.uv/python/ /app/.uv/python/

# --- Custom server, compiled to JavaScript ---
# Its package.json says "type": "module". The hooks resolve the compiled workspace's
# extensionless imports in the server's own thread.
COPY --from=build --chown=${UID}:${GID} /app/apps/web/server/ ./apps/web/server/
COPY --from=build --chown=${UID}:${GID} /app/apps/web/package.json ./apps/web/package.json
COPY --chown=${UID}:${GID} docker/compiled-workspace-hooks.mjs ./compiled-workspace-hooks.mjs

# --- Workspace packages: package.json and a src link into the deployed copy ---
# The code runs from node_modules; the links serve the data files read from
# packages/<dir>/src (AI prompts, migrations, the icon set).
COPY --from=build --chown=${UID}:${GID} /app/runtime-packages/ ./packages/

# The folders the server writes to belong to its user. Uploads' subdirectories (recipes/,
# avatars/, video-temp/) are created on demand.
COPY --from=rootfs --chown=${UID}:${GID} /rootfs/home/node/ /home/node/
COPY --from=rootfs --chown=${UID}:${GID} /rootfs/app/uploads/ /app/uploads/
COPY --from=rootfs --chown=${UID}:${GID} /rootfs/app/bin/ /app/bin/

# Nothing runs as root: a bind-mounted uploads folder must already belong to this user.
USER ${UID}:${GID}

EXPOSE 3000

VOLUME ["/app/uploads"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["/usr/local/bin/node", "-e", "require('http').get('http://localhost:3000' + (process.env.NEXT_PUBLIC_BASE_PATH || '') + '/api/v1/health/live', r => process.exit(r.statusCode===200?0:1))"]

# Run directly with node; the custom server starts the embedded parser API when needed.
# A small young generation: loading the server's modules grows it, and its RSS is never given back.
# optimize-for-size trades a slower start for ~30 MB less resident code and heap.
CMD ["node", "--max-semi-space-size=4", "--optimize-for-size", "--import", "/app/compiled-workspace-hooks.mjs", "/app/apps/web/server/index.js"]
