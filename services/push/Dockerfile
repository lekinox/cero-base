FROM node:26-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends libatomic1 \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g blind-push-gateway-cli@1.0.0

RUN useradd -m app
USER app
WORKDIR /home/app
RUN mkdir -p .blind-push-gateway/storage

CMD ["blind-push-gateway", "run"]
