FROM node:22.22.0-bookworm-slim
WORKDIR /opt/bolt-monitor
RUN command -v flock >/dev/null || (apt-get update && apt-get install -y --no-install-recommends util-linux && rm -rf /var/lib/apt/lists/*)
COPY deployment/check-availability.mjs deployment/notify-availability.mjs deployment/production-alert-monitor.mjs ./
RUN install -d -m 0700 -o node -g node /monitor-data
ENV NODE_ENV=production BOLT_MONITOR_STATE_DIR=/monitor-data
USER node
CMD ["node", "production-alert-monitor.mjs"]
