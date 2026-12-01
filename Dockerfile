# Node 22 (LTS): better-sqlite3 lo requiere, y Node 20 ya no tiene soporte.
FROM node:22-alpine

WORKDIR /app

COPY package*.json ./

# better-sqlite3 es un módulo nativo: normalmente baja un binario ya
# compilado para Alpine, pero si esa descarga falla lo compila, y para eso
# necesita python/make/g++. Se instalan solo para este paso y se borran
# después, así no quedan en la imagen final.
RUN apk add --no-cache --virtual .build-deps python3 make g++ \
    && npm ci --omit=dev \
    && apk del .build-deps

COPY . .

ENV PORT=8080

EXPOSE 8080

# lib/storage.js crea /data/latienda.db (y sus tablas) en el primer arranque
CMD ["node", "server.js"]
