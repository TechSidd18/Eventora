const $ = (id) => document.getElementById(id);

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

function setMsg(text, type = 'info') {
  const box = $('adminMsg');
  box.textContent = text || '';
  box.className = text ? `msg msg-${type}` : 'msg';
}

function renderNav(user) {
  const nav = $('adminNav');
  const pill = el('span', null, 'user-pill');
  pill.append(
    el('span', user.name),
    el('span', user.role === 'admin' ? 'Organiser' : 'Attendee', 'role-badge')
  );

  const publicLink = Object.assign(el('a', 'Public Events', 'btn btn-ghost btn-sm'), { href: '/' });
  const logoutBtn = el('button', 'Sign Out', 'btn btn-ghost btn-sm');
  logoutBtn.type = 'button';
  logoutBtn.onclick = async () => {
    logoutBtn.disabled = true;
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    window.location.assign('/login.html?role=admin&next=/admin.html');
  };

  nav.replaceChildren(pill, publicLink, logoutBtn);
}

async function loadEvents() {
  const res = await fetch('/api/events');
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const errMsg = payload?.error || 'Could not load events';
    const card = el('div', null, 'state-card is-error');
    card.append(el('h3', 'Unable to Load Events'), el('p', errMsg));
    $('adminList').replaceChildren(card);
    throw new Error(errMsg);
  }
  const events = Array.isArray(payload) ? payload : [];

  const totalCapacity = events.reduce((s, e) => s + Number(e.seats ?? e.capacity ?? 0), 0);
  const totalBooked = events.reduce((s, e) => {
    const cap = Number(e.seats ?? e.capacity ?? 0);
    const left = e.seats_left !== undefined ? Number(e.seats_left) : Math.max(0, cap - Number(e.going ?? 0));
    return s + Math.max(0, cap - left);
  }, 0);
  $('kpiEvents').textContent = String(events.length);
  $('kpiCapacity').textContent = String(totalCapacity);
  $('kpiBooked').textContent = String(totalBooked);

  if (!events.length) {
    $('adminList').replaceChildren(
      el('div', 'No events published yet. Use the form on the left to create one.', 'state-card')
    );
    return;
  }

  $('adminList').replaceChildren(...events.map((e) => {
    const seats = Number(e.seats ?? e.capacity ?? 0);
    const left = e.seats_left !== undefined ? Number(e.seats_left) : Math.max(0, seats - Number(e.going ?? 0));
    const booked = Math.max(0, seats - left);
    const pct = seats > 0 ? Math.min(100, Math.round((booked / seats) * 100)) : 0;

    const card = el('article', null, 'event-card admin-event');
    const head = el('div', null, 'admin-event-head');
    const info = document.createElement('div');
    info.append(
      el('h3', e.title),
      el('p', `${e.venue} · ${new Date(e.starts_at).toLocaleString('en-IN')}`, 'event-meta')
    );

    const actions = el('div', null, 'admin-event-actions');
    const viewBtn = el('button', 'View Attendees', 'btn-secondary btn-sm');
    viewBtn.type = 'button';
    const copyBtn = el('button', 'Copy Emails', 'btn-secondary btn-sm hidden');
    copyBtn.type = 'button';
    const delBtn = el('button', 'Delete', 'btn-danger btn-sm');
    delBtn.type = 'button';
    actions.append(viewBtn, copyBtn, delBtn);
    head.append(info, actions);

    const capBox = el('div', null, 'capacity-box');
    const capHead = el('div', null, 'capacity-head');
    capHead.append(el('span', `${booked} / ${seats} booked`), el('span', `${pct}% filled`));
    const meter = el('div', null, 'meter');
    const fill = el('div', null, 'meter-fill');
    fill.style.width = `${pct}%`;
    meter.append(fill);
    capBox.append(capHead, meter);

    const ul = el('ul', null, 'attendee-list hidden');
    let cachedEmails = [];

    copyBtn.onclick = async () => {
      if (!cachedEmails.length || !navigator.clipboard) return;
      await navigator.clipboard.writeText(cachedEmails.join(', '));
      setMsg(`Copied ${cachedEmails.length} attendee email(s) to clipboard.`, 'ok');
    };

    viewBtn.onclick = async () => {
      if (!ul.classList.contains('hidden')) {
        ul.classList.add('hidden');
        copyBtn.classList.add('hidden');
        viewBtn.textContent = 'View Attendees';
        return;
      }
      viewBtn.disabled = true;
      setMsg('');
      try {
        const r = await fetch(`/api/events/${e.id}/registrations`);
        const rows = await r.json().catch(() => []);
        if (r.status === 401 || r.status === 403) {
          window.location.assign('/login.html?role=admin&next=/admin.html');
          return;
        }
        if (!r.ok) {
          setMsg(rows.error || 'Could not load attendees', 'error');
          return;
        }
        cachedEmails = rows.map((row) => row.email).filter(Boolean);
        copyBtn.classList.toggle('hidden', !cachedEmails.length);
        if (!rows.length) {
          ul.replaceChildren(el('li', 'No registrations yet.'));
        } else {
          ul.replaceChildren(...rows.map((row) => {
            const li = document.createElement('li');
            li.append(el('strong', row.name), el('span', row.email, 'event-meta'));
            return li;
          }));
        }
        ul.classList.remove('hidden');
        viewBtn.textContent = 'Hide Attendees';
      } catch {
        setMsg('Network error loading attendees.', 'error');
      } finally {
        viewBtn.disabled = false;
      }
    };

    delBtn.onclick = async () => {
      if (!window.confirm(`Delete "${e.title}" and all its registrations?`)) return;
      delBtn.disabled = true;
      setMsg('');
      try {
        const r = await fetch(`/api/events/${e.id}`, { method: 'DELETE' });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) {
          setMsg(data.error || 'Could not delete event', 'error');
          delBtn.disabled = false;
          return;
        }
        setMsg(`Deleted "${e.title}".`, 'info');
        await loadEvents();
      } catch {
        setMsg('Network error deleting event.', 'error');
        delBtn.disabled = false;
      }
    };

    card.append(head, capBox, ul);
    return card;
  }));
}

$('createForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const formData = Object.fromEntries(new FormData(ev.target));
  const payload = {
    title: formData.title,
    venue: formData.venue,
    starts_at: new Date(formData.starts_at).toISOString(),
    seats: Number(formData.seats),
  };

  $('createBtn').disabled = true;
  setMsg('');
  try {
    const res = await fetch('/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsg(data.error || 'Could not create event', 'error');
      return;
    }
    ev.target.reset();
    setMsg(`Published "${data.title}".`, 'ok');
    await loadEvents();
  } catch {
    setMsg('Network error while creating event.', 'error');
  } finally {
    $('createBtn').disabled = false;
  }
};

$('switchToAdminBtn').onclick = async () => {
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  window.location.assign('/login.html?role=admin&next=/admin.html');
};

async function init() {
  try {
    const res = await fetch('/api/auth/session');
    const { user } = await res.json();
    if (!user) {
      window.location.assign('/login.html?role=admin&next=/admin.html');
      return;
    }
    renderNav(user);
    if (user.role !== 'admin') {
      $('deniedText').textContent = `You are signed in as ${user.email} (Attendee). Sign in with an organiser account to manage events.`;
      $('accessDenied').classList.remove('hidden');
      return;
    }
    $('adminWorkspace').classList.remove('hidden');
    await loadEvents();
  } catch (err) {
    setMsg(err?.message || 'Could not verify your session.', 'error');
  }
}

init();
