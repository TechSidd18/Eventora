const $ = (id) => document.getElementById(id);

const SVG_NS = 'http://www.w3.org/2000/svg';

let events = [];
let bookingsByEventId = new Map();
let currentUser = null;
let selectedEvent = null;
let activeFilter = 'all';

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

function iconSvg(paths) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

const pinIcon = () => iconSvg(['M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0', 'M12 10m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0']);
const clockIcon = () => iconSvg(['M12 6v6l4 2', 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z']);
const warnIcon = () => iconSvg(['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01']);
const calIcon = () => iconSvg(['M8 2v4', 'M16 2v4', 'M3 10h18', 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z']);

function normalizeEvent(raw) {
  const totalSeats = Number(raw.seats ?? raw.capacity ?? 0);
  const seatsLeft = raw.seats_left !== undefined
    ? Number(raw.seats_left)
    : Math.max(0, totalSeats - Number(raw.going ?? 0));
  return { ...raw, totalSeats, seatsLeft };
}

function setPageMsg(text, type = 'info') {
  const box = $('pageMsg');
  box.textContent = text || '';
  box.className = text ? `msg msg-${type}` : 'msg';
}

function setModalMsg(text, type = 'info') {
  const box = $('msg');
  box.textContent = text || '';
  box.className = text ? `msg msg-${type}` : 'msg';
}

function renderAccountAndNav() {
  const nav = $('navActions');
  if (!currentUser) return;

  const roleLabel = currentUser.role === 'admin' ? 'Organiser' : 'Participant';
  const pill = el('span', null, 'user-pill');
  pill.append(el('span', currentUser.name), el('span', roleLabel, 'role-badge'));

  const items = [pill];
  if (currentUser.role === 'admin') {
    items.push(Object.assign(el('a', 'Organiser Panel', 'btn btn-ghost btn-sm'), { href: '/admin.html' }));
  }

  const logoutBtn = el('button', 'Sign Out', 'btn btn-ghost btn-sm');
  logoutBtn.type = 'button';
  logoutBtn.onclick = async () => {
    logoutBtn.disabled = true;
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } finally {
      window.location.replace('/login.html');
    }
  };
  items.push(logoutBtn);
  nav.replaceChildren(...items);

  const initials = (currentUser.name || currentUser.email || 'U')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  $('accAvatar').textContent = initials || 'U';
  $('accName').textContent = currentUser.name;
  $('accRole').textContent = roleLabel;
  $('accEmail').textContent = currentUser.email;

  const firstBookingRoll = [...bookingsByEventId.values()].find((b) => b.roll_no)?.roll_no || '';
  $('accRoll').textContent = currentUser.rollNo || firstBookingRoll || 'Enter during event booking';

  if (currentUser.role === 'admin') {
    const adminBtn = Object.assign(el('a', 'Open Organiser Panel', 'btn btn-indigo btn-sm'), { href: '/admin.html' });
    $('accActions').replaceChildren(adminBtn);
  } else {
    $('accActions').replaceChildren();
  }
  $('accountCard').classList.remove('hidden');
}

function updateStats(normalizedEvents) {
  $('statEvents').textContent = String(normalizedEvents.length);
  const openTotal = normalizedEvents.reduce((sum, e) => sum + Math.max(0, e.seatsLeft), 0);
  $('statSeats').textContent = String(openTotal);
  $('statMine').textContent = String(bookingsByEventId.size);
}

function renderStateCard({ title, message, isError = false, actionLabel, onAction }) {
  const card = el('div', null, isError ? 'state-card is-error' : 'state-card');
  const iconWrap = el('div', null, 'state-icon');
  iconWrap.append(isError ? warnIcon() : calIcon());
  card.append(iconWrap, el('h3', title), el('p', message));

  if (actionLabel && onAction) {
    const btn = el('button', actionLabel, isError ? 'btn-indigo' : 'btn-secondary');
    btn.type = 'button';
    btn.onclick = onAction;
    card.append(btn);
  }
  $('list').replaceChildren(card);
}

function render() {
  const q = $('search').value.trim().toLowerCase();
  $('clearSearch').classList.toggle('hidden', !q);

  document.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === activeFilter);
  });

  const normalized = events.map(normalizeEvent);
  updateStats(normalized);

  const rows = normalized.filter((e) => {
    if (q && !`${e.title} ${e.venue}`.toLowerCase().includes(q)) return false;
    if (activeFilter === 'open') return e.seatsLeft > 0;
    if (activeFilter === 'full') return e.seatsLeft <= 0;
    if (activeFilter === 'mine') return bookingsByEventId.has(e.id);
    return true;
  });

  const count = bookingsByEventId.size;
  $('bookingSummary').textContent = count
    ? `${count} active registration${count === 1 ? '' : 's'} on your account`
    : 'Pick an event below to register with your College ID / Roll No';

  if (!rows.length) {
    renderStateCard({
      title: 'No matching events',
      message: q || activeFilter !== 'all'
        ? 'Try clearing your search or switching event filters.'
        : 'No campus events are scheduled yet.',
      actionLabel: (q || activeFilter !== 'all') ? 'Reset filters' : undefined,
      onAction: () => {
        $('search').value = '';
        activeFilter = 'all';
        render();
      },
    });
    return;
  }

  $('list').replaceChildren(...rows.map((e) => {
    const booking = bookingsByEventId.get(e.id);
    const isBooked = Boolean(booking);
    const isFull = e.seatsLeft <= 0;
    const pctTaken = e.totalSeats > 0
      ? Math.min(100, Math.round(((e.totalSeats - e.seatsLeft) / e.totalSeats) * 100))
      : 100;
    const isLow = !isFull && e.totalSeats > 0 && e.seatsLeft / e.totalSeats <= 0.25;

    const cardClass = isBooked
      ? 'event-card is-booked'
      : isFull
        ? 'event-card is-full'
        : 'event-card';
    const card = el('article', null, cardClass);

    const date = new Date(e.starts_at);
    const top = el('div', null, 'event-card-top');
    const dateBadge = el('time', null, 'date-badge');
    dateBadge.dateTime = e.starts_at;
    dateBadge.append(
      el('span', date.toLocaleDateString('en-IN', { month: 'short' }), 'month'),
      el('span', date.toLocaleDateString('en-IN', { day: '2-digit' }), 'day')
    );

    let statusPill;
    if (isBooked) statusPill = el('span', 'Booked Pass', 'status-pill status-booked');
    else if (isFull) statusPill = el('span', 'Sold Out', 'status-pill status-full');
    else if (isLow) statusPill = el('span', 'Filling Fast', 'status-pill status-low');
    else statusPill = el('span', 'Open', 'status-pill status-open');

    top.append(dateBadge, statusPill);

    const body = document.createElement('div');
    const metaList = el('div', null, 'meta-list');
    const venueRow = el('p', null, 'meta-row');
    venueRow.append(pinIcon(), el('span', e.venue));
    const timeRow = el('p', null, 'meta-row');
    timeRow.append(
      clockIcon(),
      el('span', date.toLocaleString('en-IN', { weekday: 'short', hour: 'numeric', minute: '2-digit' }))
    );
    metaList.append(venueRow, timeRow);
    body.append(el('h3', e.title), metaList);

    const capBox = el('div', null, 'capacity-box');
    const capHead = el('div', null, 'capacity-head');
    capHead.append(
      el('span', `${Math.max(0, e.seatsLeft)} seats left`),
      el('span', `${pctTaken}% full`)
    );
    const meter = el('div', null, 'meter');
    const fill = el('div', null, `meter-fill${isFull ? ' meter-full' : isLow ? ' meter-low' : ''}`);
    fill.style.width = `${pctTaken}%`;
    meter.append(fill);
    capBox.append(capHead, meter);

    const actions = el('div', null, 'card-actions');
    const parts = [top, body, capBox];

    if (isBooked) {
      const rollLabel = booking.roll_no ? ` · Roll No: ${booking.roll_no}` : '';
      parts.push(el('div', `Registered: ${booking.name}${rollLabel}`, 'pass-meta-line'));

      const cancelBtn = el('button', 'Cancel Booking', 'btn-secondary');
      cancelBtn.type = 'button';
      cancelBtn.onclick = async () => {
        cancelBtn.disabled = true;
        setPageMsg('');
        try {
          const res = await fetch(`/api/registrations/${e.id}`, { method: 'DELETE' });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            setPageMsg(data.error || 'Could not cancel registration', 'error');
            cancelBtn.disabled = false;
            return;
          }
          setPageMsg(`Cancelled booking for ${e.title}.`, 'info');
          await loadAll();
        } catch {
          setPageMsg('Network error while cancelling booking.', 'error');
          cancelBtn.disabled = false;
        }
      };
      actions.append(cancelBtn);
    } else if (isFull) {
      const fullBtn = el('button', 'Sold Out');
      fullBtn.disabled = true;
      actions.append(fullBtn);
    } else {
      const btn = el('button', 'Select & Register');
      btn.type = 'button';
      btn.onclick = () => {
        selectedEvent = e;
        $('form').reset();
        $('bookName').value = currentUser.name || '';
        $('bookRoll').value = currentUser.rollNo || '';
        $('bookEmail').value = currentUser.email || '';
        setModalMsg('');
        $('boxTitle').textContent = e.title;
        $('boxMeta').textContent = `${e.venue} · ${date.toLocaleString('en-IN')}`;
        $('box').showModal();
      };
      actions.append(btn);
    }

    parts.push(actions);
    card.append(...parts);
    return card;
  }));
}

async function loadSessionAndRegistrations() {
  try {
    const res = await fetch('/api/auth/session');
    if (res.ok) {
      const data = await res.json();
      currentUser = data.user || null;
    }
  } catch {
    currentUser = null;
  }

  if (!currentUser) {
    window.location.replace('/login.html');
    return false;
  }

  bookingsByEventId = new Map();
  try {
    const res = await fetch('/api/my-registrations');
    if (res.ok) {
      const regs = await res.json();
      for (const r of regs) bookingsByEventId.set(r.event_id, r);
    }
  } catch {
    // Keep page usable even if registrations check transiently fails.
  }

  renderAccountAndNav();
  return true;
}

async function loadEvents() {
  try {
    const res = await fetch('/api/events');
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const message = data?.error || 'Could not load events from the server.';
      renderStateCard({
        title: data?.code === 'SCHEMA_MISSING' ? 'Database Setup Required' : 'Unable to Load Events',
        message,
        isError: true,
        actionLabel: 'Retry Connection',
        onAction: () => loadAll(),
      });
      return;
    }
    events = Array.isArray(data) ? data : [];
    render();
  } catch {
    renderStateCard({
      title: 'Server Connection Error',
      message: 'Could not reach the Eventora API. Make sure the Node server is running and try again.',
      isError: true,
      actionLabel: 'Retry Connection',
      onAction: () => loadAll(),
    });
  }
}

async function loadAll() {
  const ok = await loadSessionAndRegistrations();
  if (!ok) return;
  await loadEvents();
}

document.querySelectorAll('[data-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeFilter = btn.dataset.filter;
    render();
  });
});

$('clearSearch').addEventListener('click', () => {
  $('search').value = '';
  render();
  $('search').focus();
});

$('form').onsubmit = async (ev) => {
  ev.preventDefault();
  if (!selectedEvent) return;

  $('bookSubmit').disabled = true;
  setModalMsg('');
  try {
    const name = $('bookName').value.trim();
    const roll_no = $('bookRoll').value.trim();
    const res = await fetch('/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event_id: selectedEvent.id,
        name,
        roll_no,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      window.location.assign('/login.html?next=/');
      return;
    }
    if (!res.ok) {
      setModalMsg(data.error || 'Registration failed', 'error');
      return;
    }
    currentUser.name = name;
    currentUser.rollNo = roll_no;
    $('box').close();
    setPageMsg(`Seat confirmed for ${selectedEvent.title}!`, 'ok');
    await loadAll();
  } catch {
    setModalMsg('Network error, please try again.', 'error');
  } finally {
    $('bookSubmit').disabled = false;
  }
};

$('close').onclick = () => $('box').close();
$('search').oninput = render;

loadAll();
