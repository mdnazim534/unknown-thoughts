const $ = s => document.querySelector(s);
const el = (tag, text = '', cls = '') => Object.assign(document.createElement(tag), { textContent: text, className: cls });

const ICONS = {
  heart: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>',
  comment: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>',
  msg: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>',
  flag: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path><line x1="4" y1="22" x2="4" y2="15"></line></svg>'
};

let toastTimer;
function toast(message, isError = false) {
  const t = $('#toast');
  t.textContent = message;
  t.className = isError ? 'toast error' : 'toast';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

const iconBtn = (iconSvg, label, fn, cls = '') => {
  const b = el('button', '', cls);
  b.type = 'button';
  b.innerHTML = iconSvg;
  const span = el('span', label);
  b.append(span);
  b._label = span;
  b.onclick = () => Promise.resolve(fn(b)).catch(e => toast(e.message, true));
  return b;
};

const btn = (text, fn, cls = '') => {
  const b = el('button', text, cls);
  b.type = 'button';
  b.onclick = () => Promise.resolve(fn(b)).catch(e => toast(e.message, true));
  return b;
};

function wireMascotFallbacks() {
  document.querySelectorAll('.mascot-badge').forEach(badge => {
    const video = badge.querySelector('video');
    const img = badge.querySelector('img');
    if (!video || !img) return;
    const useFallback = () => {
      video.hidden = true;
      img.hidden = false;
    };
    video.addEventListener('error', useFallback);
    video.addEventListener('loadeddata', () => {
      img.hidden = true;
      video.hidden = false;
    });
    if (video.error || video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) useFallback();
  });
}

function formatTime(iso) {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

let token = localStorage.getItem('ut_token') || '';
let sort = 'new';
let page = 0;
let room = null;
let socket;
let pendingRequestPost = null;
let appReady = false;
let feedLoaded = false;
let lastBaseView = 'home';
let isApplyingRoute = false;

function parseHash() {
  const raw = (window.location.hash || '').replace(/^#/, '').trim();
  if (!raw || raw === 'home') return { view: 'home' };
  if (raw === 'explore') return { view: 'explore' };
  if (raw === 'share') return { view: 'share' };
  if (raw === 'requests') return { view: 'requests' };
  const chatMatch = raw.match(/^chat\/([a-f0-9]{24})$/i);
  if (chatMatch) return { view: 'chat', roomId: chatMatch[1] };
  return { view: 'home' };
}

function navigate(hash, { replace = false } = {}) {
  const target = hash.startsWith('#') ? hash : '#' + hash;
  if (replace) {
    if (window.location.hash !== target) {
      history.replaceState(null, '', target);
    }
    applyRoute();
    return;
  }
  if (window.location.hash === target) {
    applyRoute();
    return;
  }
  window.location.hash = target;
}

function closeOtherDialogs(keepSelector = null) {
  for (const id of ['#compose', '#inbox', '#chat', '#reqDialog']) {
    if (id === keepSelector) continue;
    const dlg = $(id);
    if (dlg && dlg.open) dlg.close();
  }
  if (keepSelector !== '#chat') setChatMenu(false);
}

function setBaseView(view, { loadIfNeeded = true } = {}) {
  const isFeed = view === 'explore';
  lastBaseView = isFeed ? 'explore' : 'home';
  $('#home').hidden = isFeed;
  $('#feed').hidden = !isFeed;
  if (isFeed && loadIfNeeded && !feedLoaded) {
    load().catch(e => toast(e.message, true));
  }
}

let activeAnalyticsPage = null;
let activePageStartedAt = 0;

function sendAnalytics(payload, useBeacon = false) {
  try {
    const body = JSON.stringify(payload);
    if (useBeacon && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon('/api/analytics/track', blob)) return;
    }
    fetch('/api/analytics/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-author-token': token },
      body,
      keepalive: useBeacon
    }).catch(() => {});
  } catch {}
}

function flushTimeSpent(useBeacon = false) {
  if (!activeAnalyticsPage || !activePageStartedAt) return;
  const elapsed = (Date.now() - activePageStartedAt) / 1000;
  activePageStartedAt = Date.now();
  if (elapsed >= 1) {
    sendAnalytics({
      type: 'time_spent',
      page: activeAnalyticsPage,
      durationSeconds: Math.min(7200, Math.round(elapsed * 10) / 10)
    }, useBeacon);
  }
}

function trackPage(nextPage) {
  if (!['home', 'explore', 'chat'].includes(nextPage)) return;
  if (activeAnalyticsPage === nextPage) return;
  if (activeAnalyticsPage && document.visibilityState !== 'hidden') {
    flushTimeSpent(false);
  }
  activeAnalyticsPage = nextPage;
  activePageStartedAt = document.visibilityState === 'hidden' ? 0 : Date.now();
  sendAnalytics({ type: 'pageview', page: nextPage });
}

function trackClick(label) {
  const page = activeAnalyticsPage || lastBaseView || 'home';
  sendAnalytics({ type: 'click', page, label });
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    flushTimeSpent(true);
    activePageStartedAt = 0;
  } else if (activeAnalyticsPage) {
    activePageStartedAt = Date.now();
  }
});

window.addEventListener('pagehide', () => {
  flushTimeSpent(true);
  activePageStartedAt = 0;
});

function applyRoute() {
  const route = parseHash();
  isApplyingRoute = true;
  try {
    if (route.view === 'home') {
      closeOtherDialogs();
      setBaseView('home', { loadIfNeeded: false });
      trackPage('home');
    } else if (route.view === 'explore') {
      closeOtherDialogs();
      setBaseView('explore', { loadIfNeeded: appReady });
      trackPage('explore');
    } else if (route.view === 'share') {
      closeOtherDialogs('#compose');
      setBaseView(lastBaseView, { loadIfNeeded: appReady });
      if (!activeAnalyticsPage) trackPage(lastBaseView);
      if (!$('#compose').open) {
        $('#compose').showModal();
        setTimeout(() => $('#content').focus(), 40);
      }
    } else if (route.view === 'requests') {
      closeOtherDialogs('#inbox');
      setBaseView(lastBaseView, { loadIfNeeded: appReady });
      if (!activeAnalyticsPage) trackPage(lastBaseView);
      if (appReady) {
        inbox()
          .then(() => {
            if (parseHash().view === 'requests' && !$('#inbox').open) {
              $('#inbox').showModal();
            }
          })
          .catch(e => toast(e.message, true));
      }
    } else if (route.view === 'chat') {
      closeOtherDialogs('#chat');
      setBaseView(lastBaseView, { loadIfNeeded: appReady });
      trackPage('chat');
      if (appReady && socket) {
        if (!$('#chat').open || room !== route.roomId) {
          openChatModal(route.roomId);
        }
      }
    }
  } finally {
    isApplyingRoute = false;
  }
}

function prependPost(post, { replaceIfExists = false } = {}) {
  const listEl = $('#list');
  const id = String(post.id);
  const existing = listEl.querySelector(`article[data-post-id="${CSS.escape(id)}"]`);
  if (existing) {
    if (replaceIfExists) existing.replaceWith(card(post));
    return false;
  }
  const empty = listEl.querySelector('.empty-state');
  if (empty) empty.remove();
  listEl.prepend(card(post));
  return true;
}

async function api(url, body, method = body ? 'POST' : 'GET') {
  const res = await fetch('/api' + url, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-author-token': token },
    body: body && JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Request failed.');
  return data;
}

function openRequestModal(post) {
  pendingRequestPost = post;
  const excerpt = post.content.length > 140 ? post.content.slice(0, 140) + '…' : post.content;
  $('#reqPreview').textContent = `“${excerpt}”`;
  $('#reqMsg').value = '';
  $('#reqCount').textContent = '0 / 300';
  $('#reqDialog').showModal();
  setTimeout(() => $('#reqMsg').focus(), 40);
}

function card(p) {
  const a = el('article', '', 'post-card');
  a.dataset.postId = String(p.id);
  const meta = el('div', '', 'post-meta');
  meta.append(
    el('span', '?', 'post-avatar'),
    el('span', 'Unknown', 'post-author'),
    el('span', `· ${formatTime(p.createdAt)}`, 'post-time')
  );

  const actionsRow = el('div', '', 'post-actions');
  const box = el('div', '', 'comments-box');
  box.hidden = true;
  const base = `/posts/${p.id}`;

  const likeBtn = iconBtn(ICONS.heart, String(p.likes), async b => {
    const r = await api(base + '/like', {});
    b._label.textContent = String(r.likes);
    b.classList.toggle('on', r.liked);
    trackClick('Like');
  }, `action-btn${p.liked ? ' on' : ''}`);
  likeBtn.setAttribute('aria-label', 'Like thought');

  let commentCount = p.comments;
  const renderComments = async () => {
    const list = await api(base + '/comments');
    commentCount = list.length;
    commentBtn._label.textContent = String(commentCount);

    const nodes = list.length
      ? list.map(c => {
          const item = el('div', '', 'comment-item');
          item.append(el('div', 'Unknown', 'comment-author'), el('p', c.content, 'text'));
          return item;
        })
      : [el('p', 'No comments yet. Reply as Unknown.', 'comment-empty')];

    const form = el('form', '', 'comment-compose');
    const input = el('input');
    input.maxLength = 500;
    input.placeholder = 'Reply as Unknown...';
    input.setAttribute('aria-label', 'Write a comment');
    const submit = el('button', 'Reply', 'primary');
    submit.type = 'submit';
    form.append(input, submit);
    form.onsubmit = async e => {
      e.preventDefault();
      const val = input.value.trim();
      if (!val) return;
      try {
        await api(base + '/comments', { content: val });
        trackClick('Comment');
        toast('Reply posted.');
        await renderComments();
      } catch (err) {
        toast(err.message, true);
      }
    };

    box.replaceChildren(...nodes, form);
  };

  const commentBtn = iconBtn(ICONS.comment, String(p.comments), async () => {
    if (!box.hidden) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.replaceChildren(el('p', 'Loading comments...', 'comment-empty'));
    await renderComments();
  }, 'action-btn');
  commentBtn.setAttribute('aria-label', 'Toggle comments');

  const msgBtn = iconBtn(ICONS.msg, 'Msg', async () => {
    if (p.mine) {
      toast("You can't send a message request to your own thought.");
      return;
    }
    openRequestModal(p);
  }, `action-btn${p.mine ? ' is-own' : ''}`);
  msgBtn.setAttribute('aria-label', p.mine ? 'Your own thought' : 'Send message request');

  const reportBtn = iconBtn(ICONS.flag, 'Report', async () => {
    if (!confirm('Report this thought for breaking the community rules?')) return;
    await api(base + '/report', {});
    trackClick('Report');
    toast('Reported. Thank you for helping keep this space safe.');
  }, 'action-btn danger');
  reportBtn.setAttribute('aria-label', 'Report thought');

  // Exactly 4 action buttons in a horizontal row
  actionsRow.append(likeBtn, commentBtn, msgBtn, reportBtn);

  a.append(meta, el('p', p.content, 'text'), actionsRow, box);
  return a;
}

async function load(reset = true) {
  page = reset ? 0 : page + 1;
  const list = await api(`/posts?sort=${sort}&page=${page}`);
  if (reset) $('#list').replaceChildren();
  for (const p of list) {
    const existing = $('#list').querySelector(`article[data-post-id="${CSS.escape(String(p.id))}"]`);
    if (!existing) $('#list').append(card(p));
  }
  if (reset && !list.length) {
    $('#list').append(el('article', 'No thoughts here yet. Share the first one.', 'empty-state'));
  }
  $('#more').hidden = list.length < 20;
  feedLoaded = true;
}

const show = feed => navigate(feed ? '#explore' : '#home');

let pendingRequests = [];
let activeChats = [];

function sortActiveChats() {
  activeChats.sort((a, b) =>
    new Date(b.lastMessageAt || b.createdAt).getTime() - new Date(a.lastMessageAt || a.createdAt).getTime()
  );
}

function syncInboxDot() {
  const hasUnread = pendingRequests.length > 0 || activeChats.some(c => c.unread);
  $('#inboxBtn').classList.toggle('dot', hasUnread);
}

function renderInbox() {
  sortActiveChats();
  syncInboxDot();
  const nodes = [el('h3', 'Message Requests', 'inbox-section-title')];

  if (!pendingRequests.length) {
    nodes.push(el('p', 'No pending message requests.', 'inbox-empty'));
  } else {
    for (const r of pendingRequests) {
      const box = el('div', '', 'req-card');
      const head = el('div', '', 'req-card-head');
      head.append(el('strong', 'Unknown'), el('small', r.createdAt ? formatTime(r.createdAt) : 'Pending'));
      box.append(head, el('p', `On thought: “${r.excerpt}”`, 'req-excerpt'));

      if (r.introMessage) {
        box.append(el('div', r.introMessage, 'req-intro'));
      }

      const actions = el('div', '', 'req-actions');
      actions.append(
        btn('Accept', async () => {
          const x = await api(`/requests/${r.id}/accept`, {});
          await inbox();
          openChat(x.roomId);
        }, 'primary'),
        btn('Delete', async () => {
          await api(`/requests/${r.id}/delete`, {});
          toast('Request deleted.');
          await inbox();
        }, 'danger')
      );
      box.append(actions);
      nodes.push(box);
    }
  }

  nodes.push(el('h3', 'Active Chats', 'inbox-section-title'));
  if (!activeChats.length) {
    nodes.push(el('p', 'No active chats yet.', 'inbox-empty'));
  } else {
    for (const c of activeChats) {
      const row = el('button', '', `chat-row-btn${c.unread ? ' unread' : ''}`);
      row.type = 'button';
      row.dataset.roomId = String(c.id);

      const left = el('div', '', 'chat-row-left');
      left.append(el('span', '?', 'post-avatar'));

      const info = el('div', '', 'chat-row-info');
      const titleRow = el('div', '', 'chat-row-title');
      titleRow.append(el('span', 'Unknown', 'chat-row-name'));
      if (c.unread) {
        titleRow.append(el('span', '', 'unread-dot'));
      }

      const metaText = c.unread
        ? (c.lastMessagePreview ? `New message: ${c.lastMessagePreview}` : 'New message')
        : (c.lastMessagePreview || 'Anonymous chat');
      info.append(titleRow, el('div', metaText, `chat-row-meta${c.unread ? ' unread' : ''}`));
      left.append(info);

      const right = el('div', '', 'chat-row-right');
      if (c.unread) right.append(el('span', 'New', 'unread-badge'));
      right.append(el('small', formatTime(c.lastMessageAt || c.createdAt)));

      row.append(left, right);
      row.onclick = () => openChat(c.id);
      nodes.push(row);
    }
  }

  $('#items').replaceChildren(...nodes);
}

async function inbox() {
  const d = await api('/inbox');
  pendingRequests = Array.isArray(d.requests) ? d.requests : [];
  activeChats = Array.isArray(d.chats) ? d.chats : [];
  renderInbox();
}

function setChatMenu(open) {
  const menu = $('#chatMenu');
  menu.hidden = !open;
  $('#chatMenuBtn').setAttribute('aria-expanded', String(open));
}

function bubble(m) {
  const hint = $('#log .chat-empty-hint');
  if (hint) hint.remove();
  $('#log').append(el('div', m.text, m.mine ? 'msg mine' : 'msg'));
  $('#log').scrollTop = $('#log').scrollHeight;
}

function openChat(id) {
  navigate(`#chat/${id}`);
}

function markChatReadLocal(id) {
  const target = activeChats.find(c => String(c.id) === String(id));
  if (target && target.unread) {
    target.unread = false;
    syncInboxDot();
    if ($('#inbox').open) renderInbox();
  }
  api(`/chats/${id}/read`, {}).catch(() => {});
}

function openChatModal(id) {
  room = id;
  setChatMenu(false);
  markChatReadLocal(id);
  $('#log').replaceChildren();
  if ($('#inbox').open) $('#inbox').close();
  if (!$('#chat').open) $('#chat').showModal();
  socket.emit('history', { roomId: id }, r => {
    if (r.error) {
      toast(r.error, true);
      if (parseHash().view === 'chat' && parseHash().roomId === id) {
        navigate('#requests', { replace: true });
      }
      return;
    }
    if (!r.messages.length) {
      $('#log').append(el('div', 'Say hello to Unknown.', 'chat-empty-hint'));
    } else {
      r.messages.forEach(bubble);
    }
  });
  setTimeout(() => $('#msg').focus(), 40);
}

$('#chatMenuBtn').onclick = e => {
  e.stopPropagation();
  setChatMenu($('#chatMenu').hidden);
};

$('#chat').addEventListener('click', e => {
  if (!e.target.closest('.chat-menu-wrap')) setChatMenu(false);
});

$('#chat').addEventListener('close', () => {
  setChatMenu(false);
  if (parseHash().view === 'chat' && parseHash().roomId === room) {
    navigate('#requests');
  }
});
$('#chatBack').onclick = () => {
  setChatMenu(false);
  navigate('#requests');
};

$('#chatForm').onsubmit = e => {
  e.preventDefault();
  const text = $('#msg').value.trim();
  if (!text || !room) return;
  socket.emit('message', { roomId: room, text }, r => {
    if (r.error) return toast(r.error, true);
    $('#msg').value = '';
    $('#msg').focus();
  });
};

$('#end').onclick = () => {
  setChatMenu(false);
  if (confirm('End this chat? Both users will leave the conversation.')) {
    socket.emit('end', { roomId: room }, () => {});
  }
};

$('#block').onclick = () => {
  setChatMenu(false);
  if (confirm('Block this user? They will not be able to send you new requests.')) {
    socket.emit('block', { roomId: room }, () => {});
  }
};

$('#reqMsg').oninput = e => {
  $('#reqCount').textContent = `${e.target.value.length} / 300`;
};

$('#reqSend').onclick = async () => {
  if (!pendingRequestPost) return;
  const introMessage = $('#reqMsg').value.trim();
  if (!introMessage) {
    toast('Please write a short introductory message.', true);
    $('#reqMsg').focus();
    return;
  }
  const sendBtn = $('#reqSend');
  sendBtn.disabled = true;
  try {
    await api(`/posts/${pendingRequestPost.id}/request`, { introMessage });
    trackClick('Send Request');
    $('#reqDialog').close();
    pendingRequestPost = null;
    toast('Message request sent to Unknown.');
  } catch (e) {
    toast(e.message, true);
  } finally {
    sendBtn.disabled = false;
  }
};

async function warnings() {
  const w = await api('/check-warnings');
  if (!w) return;
  $('#warnText').textContent = w.message;
  $('#warning').showModal();
  $('#understand').onclick = async () => {
    await api(`/warnings/${w.id}/read`, {});
    $('#warning').close();
    warnings();
  };
}

$('#warning').oncancel = e => e.preventDefault();
$('#compose').addEventListener('close', () => {
  if (parseHash().view === 'share') navigate('#' + lastBaseView);
});
$('#inbox').addEventListener('close', () => {
  if (parseHash().view === 'requests') navigate('#' + lastBaseView);
});
document.querySelectorAll('.share').forEach(b => b.onclick = () => {
  trackClick('Share');
  navigate('#share');
});
document.querySelectorAll('.close').forEach(b => b.onclick = () => b.closest('dialog').close());
document.querySelectorAll('[data-sort]').forEach(b => b.onclick = () => {
  sort = b.dataset.sort;
  document.querySelectorAll('[data-sort]').forEach(x => x.classList.toggle('on', x === b));
  load(true).catch(e => toast(e.message, true));
});

$('#explore').onclick = () => {
  trackClick('Explore');
  show(true);
};
$('#back').onclick = () => show(false);
$('#more').onclick = () => load(false).catch(e => toast(e.message, true));
$('#content').oninput = e => {
  $('#count').textContent = `${e.target.value.length} / 1000`;
};
$('#send').onclick = async () => {
  const sendBtn = $('#send');
  sendBtn.disabled = true;
  try {
    const r = await api('/posts', { content: $('#content').value });
    trackClick('Post Thought');
    $('#content').value = '';
    $('#count').textContent = '0 / 1000';
    toast('Your thought is now live.');
    const wasNewFeedLoaded = feedLoaded && sort === 'new';
    sort = 'new';
    document.querySelectorAll('[data-sort]').forEach(x => x.classList.toggle('on', x.dataset.sort === 'new'));
    if (wasNewFeedLoaded) {
      if (r.post) prependPost(r.post, { replaceIfExists: true });
      navigate('#explore');
    } else {
      await load(true);
      if (r.post) prependPost(r.post, { replaceIfExists: true });
      navigate('#explore');
    }
  } catch (e) {
    toast(e.message, true);
  } finally {
    sendBtn.disabled = false;
  }
};

window.addEventListener('hashchange', applyRoute);
$('#inboxBtn').onclick = () => {
  trackClick('Requests');
  navigate('#requests');
};

wireMascotFallbacks();

// Apply initial hash immediately so refreshing on #explore never flashes Home
if (!window.location.hash) {
  history.replaceState(null, '', '#home');
}
applyRoute();

(async () => {
  try {
    token = (await api('/me')).token;
    localStorage.setItem('ut_token', token);
    socket = io({ auth: { token } });
    socket.on('notify', () => {
      $('#inboxBtn').classList.add('dot');
      if ($('#inbox').open) inbox().catch(() => {});
    });
    socket.on('new_post', post => {
      if (!post || !post.id || !feedLoaded) return;
      if (sort === 'new') {
        prependPost(post, { replaceIfExists: false });
      }
    });
    socket.on('message', m => {
      const isActiveOpen = m.roomId === room && $('#chat').open;
      if (isActiveOpen) {
        bubble(m);
        socket.emit('read', { roomId: room }, () => {});
      }
      const chatEntry = activeChats.find(c => String(c.id) === String(m.roomId));
      if (chatEntry) {
        chatEntry.lastMessageAt = m.createdAt || new Date().toISOString();
        chatEntry.lastMessagePreview = m.preview || String(m.text || '').slice(0, 60);
        chatEntry.unread = !m.mine && !isActiveOpen;
        sortActiveChats();
        syncInboxDot();
        if ($('#inbox').open) renderInbox();
      } else {
        if (!m.mine && !isActiveOpen) $('#inboxBtn').classList.add('dot');
        inbox().catch(() => {});
      }
    });
    socket.on('ended', id => {
      activeChats = activeChats.filter(c => String(c.id) !== String(id));
      syncInboxDot();
      if (id === room && $('#chat').open) {
        toast('This chat has ended.');
        navigate('#requests', { replace: true });
      }
      if ($('#inbox').open) renderInbox();
    });
    appReady = true;
    applyRoute();
    if (parseHash().view !== 'requests') await inbox();
    await warnings();
  } catch (e) {
    toast('Unable to connect right now. Please refresh.', true);
  }
})();

// Drifting "unspoken thoughts": orbs rise and briefly connect
const cv = $('#sky'), cx = cv.getContext('2d');
const size = () => { cv.width = innerWidth; cv.height = innerHeight; };
size();
addEventListener('resize', size);
const orbs = Array.from({ length: Math.min(60, innerWidth / 14) }, () => ({
  x: Math.random(),
  y: Math.random(),
  r: 1 + Math.random() * 3,
  v: 0.0002 + Math.random() * 0.0006,
  p: Math.random() * 7
}));
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
(function draw(t = 0) {
  const w = cv.width, h = cv.height;
  cx.clearRect(0, 0, w, h);
  orbs.forEach((o, i) => {
    o.y = (o.y - o.v + 1) % 1;
    const x = o.x * w + Math.sin(t / 2000 + o.p) * 18;
    const y = o.y * h;
    o.px = x;
    o.py = y;
    cx.globalAlpha = 0.25 + 0.25 * Math.sin(t / 900 + o.p);
    cx.fillStyle = cx.shadowColor = i % 3 ? '#8CB31D' : '#2D3F0E';
    cx.shadowBlur = 14;
    cx.beginPath();
    cx.arc(x, y, o.r, 0, 7);
    cx.fill();
    for (const q of orbs.slice(0, i)) {
      const d = Math.hypot(x - q.px, y - q.py);
      if (d < 110) {
        cx.globalAlpha = (1 - d / 110) * 0.25 * Math.max(0, Math.sin(t / 1500 + o.p));
        cx.strokeStyle = '#8CB31D';
        cx.beginPath();
        cx.moveTo(x, y);
        cx.lineTo(q.px, q.py);
        cx.stroke();
      }
    }
  });
  if (!still) requestAnimationFrame(draw);
})();
