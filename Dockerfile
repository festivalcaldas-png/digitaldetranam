# Usa uma imagem oficial do Node.js
FROM node:22-slim

# Define o diretório de trabalho
WORKDIR /app

# Copia os arquivos de dependência
COPY package*.json ./

# Instala as dependências do projeto
RUN npm install --omit=dev

# Copia o restante do código
COPY . .

# Expõe a porta que o Render usa
EXPOSE 10000

# Comando para iniciar sua aplicação
CMD ["node", "server.js"]
