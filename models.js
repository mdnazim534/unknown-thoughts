const { Schema, model } = require('mongoose');
const S = String, D = { type: Date, default: Date.now }, Id = Schema.Types.ObjectId;
const make = (name, def) => model(name, new Schema({ ...def, createdAt: D }));
module.exports = {
  Post: make('Post', { content: { type: S, required: true, maxlength: 1000 }, authorToken: S,
    status: { type: S, enum: ['active', 'hidden', 'flagged_for_review'], default: 'active', index: true },
    reportCount: { type: Number, default: 0 }, reportedBy: [S], likes: { type: Number, default: 0 }, likedBy: [S] }),
  Comment: make('Comment', { postId: { type: Id, index: true }, content: { type: S, maxlength: 500 }, authorToken: S }),
  MessageRequest: make('MessageRequest', { fromToken: S, toToken: { type: S, index: true }, postId: Id,
    introMessage: { type: S, maxlength: 300, default: '' },
    status: { type: S, enum: ['pending', 'accepted', 'deleted'], default: 'pending' } }),
  ChatRoom: make('ChatRoom', {
    participants: [S],
    isBlocked: { type: Boolean, default: false },
    ended: { type: Boolean, default: false },
    lastMessageAt: { type: Date, default: null, index: true },
    lastMessagePreview: { type: S, default: '', maxlength: 80 },
    unreadBy: { type: [S], default: [] }
  }),
  Message: make('Message', { roomId: { type: Id, index: true }, senderToken: S, text: { type: S, maxlength: 1000 } }),
  Warning: make('Warning', { targetToken: { type: S, index: true }, message: S, isRead: { type: Boolean, default: false } }),
  Ban: make('Ban', { targetToken: { type: S, index: true }, bannedUntil: Date, reason: S }),
  AnalyticsEvent: model('AnalyticsEvent', new Schema({
    type: { type: S, enum: ['pageview', 'click', 'time_spent'], required: true, index: true },
    page: { type: S, enum: ['home', 'explore', 'chat'], required: true, index: true },
    label: { type: S, default: '', maxlength: 60 },
    durationSeconds: { type: Number, default: 0, min: 0, max: 7200 },
    deviceHash: { type: S, index: true },
    monthKey: { type: S, required: true, index: true },
    createdAt: { type: Date, default: Date.now, index: true }
  }))
};
