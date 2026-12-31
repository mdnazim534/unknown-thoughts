const router = require('express').Router();
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { isValidObjectId } = require('mongoose');
const { Post, Comment, MessageRequest, ChatRoom, Message, Warning, Ban, AnalyticsEvent } = require('./models');
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const monthRange = m => {
  const [y, mo] = m.split('-').map(Number);
  return { $gte: new Date(Date.UTC(y, mo - 1, 1)), $lt: new Date(Date.UTC(y, mo, 1)) };
};
const groupByMonth = model => model.aggregate([
  { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } }, count: { $sum: 1 } } }
]);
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
router.get('/stats', async (req, res) => {
  const rawMonth = String(req.query.month || '').trim();
  const month = MONTH_RE.test(rawMonth) ? rawMonth : null;
  const dateFilter = month ? { createdAt: monthRange(month) } : {};
  const analyticsFilter = month ? { monthKey: month } : {};
  const currentMonth = new Date().toISOString().slice(0, 7);

  const [
    totalPosts,
    totalComments,
    totalChats,
    totalMessages,
    uniqueDeviceList,
    pageviewsAgg,
    timeAgg,
    clicksAgg,
    postsMonthly,
    commentsMonthly,
    chatsMonthly,
    messagesMonthly,
    analyticsMonthly
  ] = await Promise.all([
    Post.countDocuments(dateFilter),
    Comment.countDocuments(dateFilter),
    ChatRoom.countDocuments(dateFilter),
    Message.countDocuments(dateFilter),
    AnalyticsEvent.distinct('deviceHash', { ...analyticsFilter, deviceHash: { $ne: '' } }),
    AnalyticsEvent.aggregate([
      { $match: { ...analyticsFilter, type: 'pageview' } },
      { $group: { _id: '$page', count: { $sum: 1 } } }
    ]),
    AnalyticsEvent.aggregate([
      { $match: { ...analyticsFilter, type: 'time_spent', durationSeconds: { $gt: 0 } } },
      { $group: { _id: '$page', avg: { $avg: '$durationSeconds' }, samples: { $sum: 1 }, total: { $sum: '$durationSeconds' } } }
    ]),
    AnalyticsEvent.aggregate([
      { $match: { ...analyticsFilter, type: 'click', label: { $ne: '' } } },
      { $group: { _id: '$label', count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $limit: 12 }
    ]),
    groupByMonth(Post),
    groupByMonth(Comment),
    groupByMonth(ChatRoom),
    groupByMonth(Message),
    AnalyticsEvent.aggregate([
      {
        $group: {
          _id: '$monthKey',
          pageviews: { $sum: { $cond: [{ $eq: ['$type', 'pageview'] }, 1, 0] } },
          devices: { $addToSet: '$deviceHash' }
        }
      }
    ])
  ]);

  const pageviewsByPage = { home: 0, explore: 0, chat: 0 };
  let totalPageviews = 0;
  for (const row of pageviewsAgg) {
    if (row._id in pageviewsByPage) pageviewsByPage[row._id] = row.count;
    totalPageviews += row.count;
  }

  const avgTimeByPage = { home: 0, explore: 0, chat: 0 };
  const totalTimeByPage = { home: 0, explore: 0, chat: 0 };
  for (const row of timeAgg) {
    if (row._id in avgTimeByPage) {
      avgTimeByPage[row._id] = Math.round((row.avg || 0) * 10) / 10;
      totalTimeByPage[row._id] = Math.round((row.total || 0) * 10) / 10;
    }
  }

  const monthMap = new Map();
  const ensureMonth = key => {
    if (!key) return null;
    if (!monthMap.has(key)) {
      monthMap.set(key, { month: key, posts: 0, comments: 0, chats: 0, messages: 0, pageviews: 0, uniqueDevices: 0 });
    }
    return monthMap.get(key);
  };
  ensureMonth(currentMonth);
  for (const r of postsMonthly) { const m = ensureMonth(r._id); if (m) m.posts = r.count; }
  for (const r of commentsMonthly) { const m = ensureMonth(r._id); if (m) m.comments = r.count; }
  for (const r of chatsMonthly) { const m = ensureMonth(r._id); if (m) m.chats = r.count; }
  for (const r of messagesMonthly) { const m = ensureMonth(r._id); if (m) m.messages = r.count; }
  for (const r of analyticsMonthly) {
    const m = ensureMonth(r._id);
    if (m) {
      m.pageviews = r.pageviews || 0;
      m.uniqueDevices = Array.isArray(r.devices) ? r.devices.filter(Boolean).length : 0;
    }
  }

  const monthlyBreakdown = [...monthMap.values()].sort((a, b) => b.month.localeCompare(a.month)).slice(0, 12);
  const availableMonths = [...monthMap.keys()].sort((a, b) => b.localeCompare(a));
  const io = req.app.get('io');

  res.json({
    selectedMonth: month,
    liveOnline: typeof io?.utOnlineCount === 'function' ? io.utOnlineCount() : 0,
    totalPosts,
    totalComments,
    totalChats,
    totalMessages,
    uniqueDevices: uniqueDeviceList.length,
    totalPageviews,
    pageviewsByPage,
    avgTimeByPage,
    totalTimeByPage,
    topClicks: clicksAgg.map(r => ({ label: r._id, count: r.count })),
    availableMonths,
    monthlyBreakdown
  });
});

router.get('/posts', async (req, res) => {
  const q = ['active', 'hidden', 'flagged_for_review'].includes(req.query.filter) ? { status: req.query.filter }
    : req.query.filter === 'reported' ? { reportCount: { $gt: 0 } } : {};
  const rawMonth = String(req.query.month || '').trim();
  if (MONTH_RE.test(rawMonth)) q.createdAt = monthRange(rawMonth);
  const list = await Post.find(q).sort(req.query.sort === 'new' ? { createdAt: -1 } : { reportCount: -1, createdAt: -1 })
    .limit(200).select('content status reportCount createdAt').lean();
  const ids = list.map(p => p._id);
  const counts = ids.length ? await Comment.aggregate([
    { $match: { postId: { $in: ids } } },
    { $group: { _id: '$postId', count: { $sum: 1 } } }
  ]) : [];
  const countMap = new Map(counts.map(c => [String(c._id), c.count]));
  res.json(list.map(p => ({ ...p, commentCount: countMap.get(String(p._id)) || 0 })));
});

router.get('/posts/:id/comments', async (req, res) => {
  if (!isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid post id.' });
  const list = await Comment.find({ postId: req.params.id }).sort({ createdAt: 1 }).limit(300)
    .select('postId content createdAt').lean();
  res.json(list);
});

router.delete('/comments/:id', async (req, res) => {
  if (!isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid comment id.' });
  const deleted = await Comment.findByIdAndDelete(req.params.id);
  if (!deleted) return res.status(404).json({ error: 'Comment not found.' });
  res.json({ ok: true, postId: String(deleted.postId) });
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
