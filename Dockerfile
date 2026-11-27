# syntax=docker/dockerfile:1
# Builds the webmail and admin console and ships only the static files, so
# the server image can copy them in with `COPY --from`.
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY . .
RUN npm ci && npm run build \
    && mkdir -p /out \
    && cp -r apps/webmail/dist /out/webmail \
    && if [ -d apps/admin/dist ]; then cp -r apps/admin/dist /out/admin; else mkdir -p /out/admin; fi

FROM scratch
COPY --from=build /out /
