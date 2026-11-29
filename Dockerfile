FROM node:22.22.0-bookworm-slim
WORKDIR /opt/bolt-monitor
# flock prevents a redeploy and a scheduled invocation from sharing a writer.
RUN command -v flock >/dev/null || (apt-get update && apt-get install -y --no-install-recommends util-linux && rm -rf /var/lib/apt/lists/*)
COPY deployment/check-availability.mjs deployment/notify-availability.mjs deployment/demo-alert-monitor.mjs ./
ENV NODE_ENV=production
CMD ["node", "demo-alert-monitor.mjs"]
