const router = require('express').Router();
const { createHash } = require('crypto');
const { isValidObjectId } = require('mongoose');
const rateLimit = require('express-rate-limit');
const { Post, Comment, MessageRequest: Req, ChatRoom, Warning, AnalyticsEvent } = require('./models');
const { check } = require('./identity');
const limit = (n, min) => rateLimit({ windowMs: min * 6e4, limit: n, message: { error: 'Too many attempts. Please wait a few minutes.' } });
const posts = limit(5, 10), actions = limit(40, 10), reports = limit(10, 60), analyticsLimit = limit(120, 1);
const clean = v => String(v ?? '').trim();
const fail = (res, error, code = 400) => res.status(code).json({ error });
const hashDevice = token => createHash('sha256').update(String(token || '')).digest('hex').slice(0, 24);
const currentMonthKey = () => new Date().toISOString().slice(0, 7);
router.param('id', async (req, res, next, id) => {
  req.post = isValidObjectId(id) && await Post.findOne({ _id: id, status: 'active' });
  req.post ? next() : fail(res, 'This thought is no longer available.', 404);
});
router.get('/me', (req, res) => res.json({ token: req.token }));
router.get('/posts', async (req, res) => {
  const trending = req.query.sort === 'trending';
  const q = { status: 'active', ...(trending && { createdAt: { $gt: new Date(Date.now() - 3 * 864e5) } }) };
  const page = Math.max(0, parseInt(req.query.page) || 0);
  const list = await Post.find(q).sort(trending ? { likes: -1, createdAt: -1 } : { createdAt: -1 }).skip(page * 20).limit(20).lean();
  res.json(await Promise.all(list.map(async p => ({ id: p._id, content: p.content, createdAt: p.createdAt, likes: p.likes,
    liked: p.likedBy.includes(req.token), mine: p.authorToken === req.token, comments: await Comment.countDocuments({ postId: p._id }) }))));
});
router.post('/posts', posts, async (req, res) => {
  const content = clean(req.body?.content), err = await check(req.token, content, 1000);
  if (err) return fail(res, err);
  const created = await Post.create({ content, authorToken: req.token });
  const basePost = {
    id: String(created._id),
    content: created.content,
    createdAt: created.createdAt,
    likes: 0,
    liked: false,
    comments: 0
  };
  req.app.get('io').emit('new_post', { ...basePost, mine: false });
  res.status(201).json({ ok: true, post: { ...basePost, mine: true } });
});
router.post('/posts/:id/like', actions, async (req, res) => {
  const _id = req.post._id, t = req.token;
  const added = await Post.updateOne({ _id, likedBy: { $ne: t } }, { $addToSet: { likedBy: t }, $inc: { likes: 1 } });
  if (!added.modifiedCount) await Post.updateOne({ _id, likedBy: t }, { $pull: { likedBy: t }, $inc: { likes: -1 } });
  res.json({ liked: !!added.modifiedCount, likes: (await Post.findById(_id)).likes });
});
router.get('/posts/:id/comments', async (req, res) => {
  const list = await Comment.find({ postId: req.post._id }).sort({ createdAt: 1 }).limit(200).lean();
  res.json(list.map(c => ({ content: c.content, createdAt: c.createdAt, author: 'Unknown' })));
});
router.post('/posts/:id/comments', actions, async (req, res) => {
  const content = clean(req.body?.content), err = await check(req.token, content, 500);
  if (err) return fail(res, err);
  await Comment.create({ postId: req.post._id, content, authorToken: req.token });
  res.status(201).json({ ok: true });
});
router.post('/posts/:id/report', reports, async (req, res) => {
  const _id = req.post._id;
  await Post.updateOne({ _id, reportedBy: { $ne: req.token } }, { $addToSet: { reportedBy: req.token }, $inc: { reportCount: 1 } });
  await Post.updateOne({ _id, reportCount: { $gte: 3 } }, { status: 'hidden' });
  res.json({ ok: true });
});
router.post('/posts/:id/request', actions, async (req, res) => {
  const fromToken = req.token, toToken = req.post.authorToken;
  if (fromToken === toToken) return fail(res, 'This is your own thought.');
  const introMessage = clean(req.body?.introMessage ?? req.body?.initialMessage);
  const err = await check(fromToken, introMessage, 300);
  if (err) return fail(res, err);
  if (await ChatRoom.exists({ participants: { $all: [fromToken, toToken] }, isBlocked: true })) return fail(res, 'A request cannot be sent.');
  if (await Req.exists({ fromToken, postId: req.post._id })) return fail(res, 'You already sent a request for this thought.');
  await Req.create({ fromToken, toToken, postId: req.post._id, introMessage });
  req.app.get('io').to('u:' + toToken).emit('notify');
  res.status(201).json({ ok: true });
});
router.get('/inbox', async (req, res) => {
  const requests = await Req.find({ toToken: req.token, status: 'pending' }).populate({ path: 'postId', model: Post, select: 'content' }).sort({ createdAt: -1 }).lean();
  const chats = await ChatRoom.find({ participants: req.token, ended: false }).sort({ lastMessageAt: -1, createdAt: -1 }).lean();
  const sortedChats = chats
    .map(c => ({
      id: c._id,
      createdAt: c.createdAt,
      lastMessageAt: c.lastMessageAt || c.createdAt,
      lastMessagePreview: c.lastMessagePreview || '',
      unread: Array.isArray(c.unreadBy) && c.unreadBy.includes(req.token)
    }))
    .sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime());
  res.json({ requests: requests.map(r => ({
      id: r._id,
      excerpt: r.postId?.content.slice(0, 80) ?? 'Removed thought',
      introMessage: r.introMessage || '',
      createdAt: r.createdAt
    })),
    chats: sortedChats });
});
router.post('/chats/:roomId/read', async (req, res) => {
  if (!isValidObjectId(req.params.roomId)) return fail(res, 'Invalid chat id.');
  await ChatRoom.updateOne(
    { _id: req.params.roomId, participants: req.token },
    { $pull: { unreadBy: req.token } }
  );
  res.json({ ok: true });
});
router.post('/requests/:rid/:action', actions, async (req, res) => {
  const { rid, action } = req.params;
  if (!isValidObjectId(rid) || !['accept', 'delete'].includes(action)) return fail(res, 'Invalid request.');
  const r = await Req.findOneAndUpdate({ _id: rid, toToken: req.token, status: 'pending' }, { status: action === 'accept' ? 'accepted' : 'deleted' });
  if (!r) return fail(res, 'Request not found.', 404);
  if (action === 'delete') return res.json({ ok: true });
  const room = await ChatRoom.create({ participants: [r.fromToken, r.toToken] });
  req.app.get('io').to('u:' + r.fromToken).emit('notify');
  res.json({ roomId: room._id });
});
router.get('/check-warnings', async (req, res) => {
  const w = await Warning.findOne({ targetToken: req.token, isRead: false }).sort({ createdAt: 1 });
  res.json(w ? { id: w._id, message: w.message } : null);
});
router.post('/warnings/:wid/read', async (req, res) => {
  if (isValidObjectId(req.params.wid)) await Warning.updateOne({ _id: req.params.wid, targetToken: req.token }, { isRead: true });
  res.json({ ok: true });
});
router.post('/analytics/track', analyticsLimit, async (req, res) => {
  const type = clean(req.body?.type);
  const page = clean(req.body?.page);
  if (!['pageview', 'click', 'time_spent'].includes(type) || !['home', 'explore', 'chat'].includes(page)) {
    return fail(res, 'Invalid analytics event.');
  }
  const label = clean(req.body?.label).slice(0, 60);
  let durationSeconds = 0;
  if (type === 'time_spent') {
    const raw = Number(req.body?.durationSeconds);
    if (!Number.isFinite(raw) || raw < 1) return res.json({ ok: true, ignored: true });
    durationSeconds = Math.min(7200, Math.round(raw * 10) / 10);
  }
  await AnalyticsEvent.create({
    type,
    page,
    label,
    durationSeconds,
    deviceHash: hashDevice(req.token),
    monthKey: currentMonthKey()
  });
  res.status(201).json({ ok: true });
});
module.exports = router;
