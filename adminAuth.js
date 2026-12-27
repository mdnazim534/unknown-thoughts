const router = require('express').Router();
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { isValidObjectId } = require('mongoose');
const { Post, Comment, MessageRequest, Warning, Ban } = require('./models');
const verifyAdmin = (req, res, next) => {
  try { jwt.verify(req.cookies.ut_admin, process.env.JWT_SECRET, { algorithms: ['HS256'] }); next(); }
  catch { res.status(401).json({ error: 'Sign in required.' }); }
};
router.post('/login', rateLimit({ windowMs: 9e5, limit: 5 }), async (req, res) => {
  if (!await bcrypt.compare(String(req.body?.password ?? ''), process.env.ADMIN_PASSWORD_HASH)) return res.status(401).json({ error: 'Wrong password.' });
  res.cookie('ut_admin', jwt.sign({ admin: true }, process.env.JWT_SECRET, { expiresIn: '2h' }),
    { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', maxAge: 72e5 }).json({ ok: true });
});
router.use(verifyAdmin);
router.get('/posts', async (req, res) => {
  const q = ['active', 'hidden', 'flagged_for_review'].includes(req.query.filter) ? { status: req.query.filter }
    : req.query.filter === 'reported' ? { reportCount: { $gt: 0 } } : {};
  res.json(await Post.find(q).sort(req.query.sort === 'new' ? { createdAt: -1 } : { reportCount: -1, createdAt: -1 })
    .limit(200).select('content status reportCount createdAt').lean());
});
router.post('/posts/:id/delete', async (req, res) => {
  const p = isValidObjectId(req.params.id) && await Post.findByIdAndDelete(req.params.id);
  if (!p) return res.status(404).json({ error: 'Post not found.' });
  await Promise.all([Comment.deleteMany({ postId: p._id }), MessageRequest.deleteMany({ postId: p._id, status: 'pending' })]);
  const message = String(req.body?.warning ?? '').trim(), hours = Number(req.body?.banHours);
  if (message) await Warning.create({ targetToken: p.authorToken, message });
  if ([24, 168].includes(hours)) await Ban.create({ targetToken: p.authorToken, bannedUntil: new Date(Date.now() + hours * 36e5), reason: message });
  res.json({ ok: true });
});
module.exports = { router, verifyAdmin };
