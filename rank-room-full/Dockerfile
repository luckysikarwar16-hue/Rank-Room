# Rank Room (EduPulse) - single container serving the API and the static frontend.
# Build from the repository root:  docker build -t rank-room .
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

# Install production dependencies first so Docker can cache this layer.
COPY backend/package.json backend/package-lock.json ./backend/
RUN cd backend && npm ci --omit=dev && npm cache clean --force

# Backend source and the static frontend (served from ../frontend by server.js).
COPY backend ./backend
COPY frontend ./frontend

# Writable directory for automatic backups (mount a persistent disk here in production).
RUN mkdir -p /app/backend/backups && chown -R node:node /app/backend/backups
USER node

ENV PORT=3000
EXPOSE 3000
CMD ["node", "backend/src/server.js"]
