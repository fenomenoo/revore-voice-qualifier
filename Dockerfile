FROM node:22-alpine
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm install
COPY src ./src
COPY test ./test
RUN npm run build && npm prune --omit=dev
EXPOSE 8080
CMD ["npm","start"]
