FROM node:20-alpine AS base
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install
COPY . .

FROM base AS api
EXPOSE 4000
CMD ["npm", "run", "dev:api"]

FROM base AS worker
CMD ["npm", "run", "dev:worker"]

FROM base AS scheduler
CMD ["npm", "run", "dev:scheduler"]

FROM base AS frontend
EXPOSE 5173
CMD ["npm", "run", "dev:frontend"]
