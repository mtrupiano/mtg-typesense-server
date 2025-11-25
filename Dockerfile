FROM node:latest

RUN mkdir -p /app
WORKDIR /app

COPY ./package*.json .

RUN npm i --omit=dev && npm cache clean --force

COPY . .

EXPOSE 3000
CMD ["node", "/app/index.js"]