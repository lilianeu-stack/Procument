FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

# Public response links are opened by recipients outside the staff network.
# Serve the built application instead of the Vite dev server: the dev client
# (/@vite/client) can force a full page reload when the tunnel reconnects.
ARG VITE_API_URL=/api
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

EXPOSE 5173

CMD ["npm", "run", "preview"]
