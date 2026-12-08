FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json server.js dashboard.js dashboard.html ./
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
