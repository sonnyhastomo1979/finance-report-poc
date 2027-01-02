FROM node:24-alpine AS build
WORKDIR /srv
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY scripts/build.mjs ./scripts/
COPY public ./public
RUN node scripts/build.mjs

FROM node:24-alpine
WORKDIR /srv
COPY --from=build /srv/dist ./dist
COPY --from=build /srv/node_modules ./node_modules
COPY --from=build /srv/public/budget.mjs /srv/public/report.mjs ./public/
COPY server.mjs budget-api.mjs budget-store.mjs ./
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
CMD ["node", "server.mjs", "--dist"]
