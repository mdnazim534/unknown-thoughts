# UNKNOWN THOUGHTS

## Run locally
1. Install Node.js 18+ and MongoDB (or use a MongoDB Atlas URI).
2. `npm install`
3. `cp .env.example .env`
4. `npm run hash -- "YourStrongPassword"` and paste the result into ADMIN_PASSWORD_HASH.
5. Set JWT_SECRET to a long random string.
6. `npm start`, then open http://localhost:3000 (admin: /ut-control-panel-9x2).

Test chat with a normal window and a private window (two identities).

## Structure
server.js, routes.js, adminAuth.js, socket.js, identity.js, models.js,
badWordFilter.js, badwords.json, public/ (index.html, app.js, style.css), views/admin.html

## Before going live
- Use HTTPS and NODE_ENV=production.
- Extend badwords.json. A word list cannot catch every spelling and may block innocent words.
- A visitor who clears storage gets a new token, which can get around mutes, likes and report limits.
- "Anonymous" means to other users. Your host may still log IP addresses, so tell users this.
- Add admin review of comments and chat reporting; neither is included.
