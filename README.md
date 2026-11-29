# telegram-chatbot (Backend)

AI Telegram chatbot API with RAG knowledge base.

Admin frontend is a **separate** repo:  
https://github.com/VishalJain2905/telegram-chatbot-admin

## Stack

- Node.js + Express
- MongoDB + Redis
- OpenAI embeddings (stored in MongoDB)
- Telegram Bot API (webhook / polling)
- Cloudinary optional for uploads

## Setup

```bash
cp .env.example .env
# fill TELEGRAM_*, OPENAI_*, MONGODB_URI, REDIS_URL, JWT_SECRET
npm install
npm run dev
```

Local Telegram without public URL:

```bash
npx tsx src/poll.ts
```

## Deploy on Render

1. New → Web Service → this repo
2. Root Directory: `/` (repo root)
3. Build: `npm install && npm run build`
4. Start: `npm start`
5. Add env vars from `.env.example`
6. Set `APP_URL` to your Render URL
7. Set `RUN_WORKERS=true`
8. Set `FRONTEND_URL` to your Vercel admin URL

Health check: `/health`
