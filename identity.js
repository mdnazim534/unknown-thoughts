const { randomUUID } = require('crypto');
const { Ban } = require('./models');
const isProfane = require('./badWordFilter');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
exports.UUID = UUID;
exports.identify = (req, res, next) => {
  let t = [req.cookies.ut_token, req.get('x-author-token')].find(v => UUID.test(v || ''));
  if (!t) t = randomUUID();
  res.cookie('ut_token', t, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 31536e6 });
  req.token = t; next();
};
// returns an error string, or null if the text may be posted
exports.check = async (token, text, max) => {
  if (await Ban.exists({ targetToken: token, bannedUntil: { $gt: new Date() } })) return 'You are temporarily muted.';
  if (text === null) return null;
  if (!text || text.length > max) return `Write between 1 and ${max} characters.`;
  if (isProfane(text)) return 'Please keep your language respectful and try again.';
  return null;
};
