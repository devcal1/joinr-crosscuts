FROM node:24-alpine AS base

# The manifests with the app's own version blanked, so a release that changes no dependency reuses the
# npm ci layer below (every release bumps the version). Fixed file times keep the output identical.
FROM base AS manifests
WORKDIR /manifests
COPY package.json package-lock.json ./
RUN node -e 'const fs = require("fs"); \
  for (const f of ["package.json", "package-lock.json"]) { \
    const j = JSON.parse(fs.readFileSync(f, "utf8")); \
    j.version = "0.0.0"; \
    if (j.packages) j.packages[""].version = "0.0.0"; \
    fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n"); \
    fs.utimesSync(f, 0, 0); \
  }'

FROM base

WORKDIR /app

# Backups (docs/plans/backup-contracts.md): rsync for the NAS copy, 7-Zip for the encrypted archives.
# The build fails if either doesn't run, or if a popt alias file could add flags to rsync unseen.
RUN apk add --no-cache rsync 7zip \
 && rsync --version > /dev/null \
 && { 7zz i > /dev/null 2>&1 || 7z i > /dev/null 2>&1; } \
 && test ! -e /etc/popt && test ! -e /etc/popt.d

# Invoice PDFs (0.2.13, lib/invoicepdf.js): the server prints the invoice page with headless Chromium
# (the distro package, so amd64 and arm64 both work) and Liberation fonts (Arial-compatible). The
# build fails if Chromium does not run.
RUN apk add --no-cache chromium font-liberation \
 && chromium --version

COPY --from=manifests /manifests/package.json /manifests/package-lock.json ./
RUN npm ci --omit=dev

# Whole-context copy (filtered by .dockerignore) instead of enumerating files —
# an enumerated COPY silently drops any new server-side file from the image.
COPY . .

# Data lives OUTSIDE /app: app/db/ is source code (migrations), so a volume
# mounted at /app/db would hide it. Host layout (data/db etc.) is unchanged.
ENV UPLOADS_DIR=/data/uploads
ENV DB_DIR=/data/db
ENV CONFIG_DIR=/data/config
ENV PORT=3000

EXPOSE 3000
CMD ["node", "server.js"]
