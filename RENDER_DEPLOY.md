# Backend deploy (Render)

Frontend/admin is separate: https://github.com/VishalJain2905/telegram-chatbot-admin

## Required env (Render dashboard)

```text
TELEGRAM_BOT_TOKEN=
TELEGRAM_ADMIN_IDS=
OPENAI_API_KEY=
MONGODB_URI=
REDIS_URL=            # Upstash recommended
JWT_SECRET=
APP_URL=https://YOUR-SERVICE.onrender.com
FRONTEND_URL=https://YOUR-ADMIN.vercel.app
RUN_WORKERS=true
ADMIN_DEFAULT_PASSWORD=
```

Optional: `CLOUDINARY_*`

## Steps

1. Create Web Service from this repo
2. Build: `npm install && npm run build`
3. Start: `npm start`
4. After first deploy, set `APP_URL` to the Render URL and redeploy (Telegram webhook)
5. Deploy admin repo on Vercel with `VITE_API_URL` pointing to this API
