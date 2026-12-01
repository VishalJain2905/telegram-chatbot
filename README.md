# telegram-chatbot (Backend)

AI Telegram chatbot API with RAG knowledge base.

Admin frontend is a **separate** repo:  
https://github.com/VishalJain2905/telegram-chatbot-admin

## Stack

- Node.js + Express
- MongoDB + Redis
- OpenAI embeddings (stored in MongoDB)
- Telegram Bot API (webhook / polling)
- Personal Telegram MTProto via GramJS (optional admin feature)
- Cloudinary optional for uploads

## Setup

```bash
cp .env.example .env
# fill TELEGRAM_*, OPENAI_*, MONGODB_URI, REDIS_URL, JWT_SECRET
npm install
npm run dev
```

Local Telegram bot without public URL:

```bash
npx tsx src/poll.ts
```

## Personal Telegram (MTProto)

Connect a **personal** Telegram account (not the bot) from the admin UI → **Personal Telegram**.

Credentials (create an app at [my.telegram.org](https://my.telegram.org/)):

- `api_id`
- `api_hash`
- phone number → OTP → optional 2FA cloud password

What it does:

1. Authenticates with GramJS and stores an **encrypted** session (`sessionEnc`) — never returned to the frontend
2. Lists dialogs (private / groups / channels you can access)
3. Imports selected historical messages (date range, pause/resume)
4. Sanitizes PII/secrets, then indexes approved chats through the **existing** `indexRawText` RAG pipeline (`sourceType: PERSONAL_TELEGRAM`)
5. Optional live sync for chats with Sync enabled (does **not** send messages as you)

API prefix: `/api/personal-telegram/*` (admin JWT required). Existing `/api/telegram` Bot API routes are unchanged.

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
