const cookieParser = require('cookie-parser');
const { isValidObjectId } = require('mongoose');
const { ChatRoom, Message } = require('./models');
const { UUID, check } = require('./identity');
module.exports = io => {
  io.engine.use(cookieParser());
  io.use((s, next) => {
    s.token = [s.request.cookies?.ut_token, s.handshake.auth?.token].find(v => UUID.test(v || ''));
    next(s.token ? undefined : new Error('No identity'));
  });
  const sent = new Map();
  const online = new Map();
  io.utOnlineCount = () => online.size;
  io.utSocketCount = () => io.engine.clientsCount || 0;
  io.on('connection', s => {
    s.join('u:' + s.token);
    online.set(s.token, (online.get(s.token) || 0) + 1);
    s.on('disconnect', () => {
      const next = (online.get(s.token) || 1) - 1;
      if (next <= 0) online.delete(s.token);
      else online.set(s.token, next);
    });
    const on = (name, fn) => s.on(name, async (data, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const room = isValidObjectId(data?.roomId) && await ChatRoom.findOne({ _id: data.roomId, participants: s.token, ended: false });
        if (!room) return reply({ error: 'This chat has ended.' });
        await fn(room, data, reply);
      } catch (e) { console.error(e); reply({ error: 'Something went wrong.' }); }
    });
    on('history', async (room, d, reply) => {
      await ChatRoom.updateOne({ _id: room._id }, { $pull: { unreadBy: s.token } });
      const list = await Message.find({ roomId: room._id }).sort({ createdAt: -1 }).limit(100).lean();
      reply({ messages: list.reverse().map(m => ({ text: m.text, mine: m.senderToken === s.token })) });
    });
    on('read', async (room, d, reply) => {
      await ChatRoom.updateOne({ _id: room._id }, { $pull: { unreadBy: s.token } });
      reply({ ok: true });
    });
    on('message', async (room, d, reply) => {
      const now = Date.now(), recent = (sent.get(s.token) || []).filter(t => now - t < 10000);
      if (recent.length >= 8) return reply({ error: 'Slow down a little.' });
      sent.set(s.token, [...recent, now]);
      const text = String(d.text ?? '').trim(), error = await check(s.token, text, 1000);
      if (error) return reply({ error });
      const createdAt = new Date();
      const preview = text.length > 60 ? text.slice(0, 60) + '…' : text;
      const recipients = room.participants.filter(p => p !== s.token);
      await Message.create({ roomId: room._id, senderToken: s.token, text, createdAt });
      await ChatRoom.updateOne(
        { _id: room._id },
        {
          $set: { lastMessageAt: createdAt, lastMessagePreview: preview },
          ...(recipients.length ? { $addToSet: { unreadBy: { $each: recipients } } } : {})
        }
      );
      for (const p of room.participants) {
        io.to('u:' + p).emit('message', {
          roomId: String(room._id),
          text,
          mine: p === s.token,
          createdAt: createdAt.toISOString(),
          preview
        });
      }
      reply({ ok: true });
    });
    const close = blocked => async (room, d, reply) => {
      await room.updateOne({ ended: true, isBlocked: blocked });
      for (const p of room.participants) io.to('u:' + p).emit('ended', String(room._id));
      reply({ ok: true });
    };
    on('end', close(false));
    on('block', close(true));
  });
};
