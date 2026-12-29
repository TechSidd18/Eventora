const $ = (id) => document.getElementById(id);

let currentUser = null;
let events = [];
let selectedEventId = null;
let selectedAttendees = [];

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

function toDatetimeLocalValue(isoString) {
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderNavAndAccount(user) {
  const nav = $('adminNav');
  const pill = el('span', null, 'user-pill');
  pill.append(
    el('span', user.name),
    el('span', 'Organiser', 'role-badge')
  );

  const publicLink = Object.assign(el('a', 'Events View', 'btn btn-ghost btn-sm'), { href: '/' });
  const logoutBtn = el('button', 'Sign Out', 'btn btn-ghost btn-sm');
  logoutBtn.type = 'button';
  logoutBtn.onclick = async () => {
    logoutBtn.disabled = true;
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    window.location.assign('/login.html?role=admin');
  };

  nav.replaceChildren(pill, publicLink, logoutBtn);

  const initials = (user.name || user.email || 'O')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');
  $('orgAvatar').textContent = initials || 'O';
  $('orgName').textContent = user.name;
  $('orgEmail').textContent = user.email;
}

function renderRoster() {
  const q = $('rosterSearch').value.trim().toLowerCase();
  const rows = selectedAttendees.filter((row) =>
    `${row.name || ''} ${row.roll_no || ''} ${row.email || ''}`.toLowerCase().includes(q)
  );
  $('rosterCount').textContent = String(selectedAttendees.length);

  if (!selectedAttendees.length) {
    $('rosterContainer').replaceChildren(
      el('div', 'No participants registered for this event yet.', 'state-card')
    );
    return;
  }

  if (!rows.length) {
    $('rosterContainer').replaceChildren(
      el('div', 'No participants match that search.', 'state-card')
    );
    return;
  }

  const wrap = el('div', null, 'roster-table-wrap');
  const table = el('table', null, 'roster-table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const label of ['#', 'Name', 'College ID / Roll No', 'Email', 'Booked At']) {
    headRow.append(el('th', label));
  }
  thead.append(headRow);

  const tbody = document.createElement('tbody');
  rows.forEach((row, idx) => {
    const tr = document.createElement('tr');
    const rollCell = document.createElement('td');
    rollCell.append(el('span', row.roll_no || '—', 'roll-tag'));

    const bookedAt = row.created_at
      ? new Date(row.created_at).toLocaleString('en-IN', {
          day: 'numeric',
          month: 'short',
          hour: 'numeric',
          minute: '2-digit',
        })
      : '—';

    tr.append(
      el('td', String(idx + 1)),
      el('td', row.name || '—'),
      rollCell,
      el('td', row.email || '—'),
      el('td', bookedAt)
    );
    tbody.append(tr);
  });

  table.append(thead, tbody);
  wrap.append(table);
  $('rosterContainer').replaceChildren(wrap);
}

async function selectEvent(eventId) {
  selectedEventId = eventId;
  renderEventList();

  const ev = events.find((item) => item.id === eventId);
  if (!ev) {
    $('inspectorEmpty').classList.remove('hidden');
    $('inspectorBody').classList.add('hidden');
    return;
  }

  const seats = Number(ev.seats ?? ev.capacity ?? 0);
  const left = ev.seats_left !== undefined ? Number(ev.seats_left) : Math.max(0, seats - Number(ev.going ?? 0));
  const booked = Math.max(0, seats - left);
  const pct = seats > 0 ? Math.min(100, Math.round((booked / seats) * 100)) : 0;

  $('inspectorEmpty').classList.add('hidden');
  $('inspectorBody').classList.remove('hidden');
  $('editForm').classList.add('hidden');

  $('inspId').textContent = `Event #${ev.id}`;
  $('inspTitle').textContent = ev.title;
  $('inspSub').textContent = `${booked} registered · ${Math.max(0, left)} seat(s) remaining`;
  $('inspVenue').textContent = ev.venue;
  $('inspTime').textContent = new Date(ev.starts_at).toLocaleString('en-IN');
  $('inspSeats').textContent = `${booked} / ${seats} booked`;
  $('inspCapLabel').textContent = `${booked} of ${seats} seats filled`;
  $('inspPctLabel').textContent = `${pct}% occupied`;
  $('inspMeterFill').style.width = `${pct}%`;

  $('editTitle').value = ev.title;
  $('editVenue').value = ev.venue;
  $('editStartsAt').value = toDatetimeLocalValue(ev.starts_at);
  $('editSeats').value = String(seats);

  $('rosterContainer').replaceChildren(el('div', 'Loading participant roster...', 'state-card'));
  try {
    const res = await fetch(`/api/events/${ev.id}/registrations`);
    const rows = await res.json().catch(() => []);
    if (res.status === 401 || res.status === 403) {
      window.location.assign('/login.html?role=admin&next=/admin.html');
      return;
    }
    if (!res.ok) {
      setMsg(rows.error || 'Could not load attendees', 'error');
      selectedAttendees = [];
      renderRoster();
      return;
    }
    selectedAttendees = Array.isArray(rows) ? rows : [];
    renderRoster();
  } catch {
    setMsg('Network error loading attendees.', 'error');
    selectedAttendees = [];
    renderRoster();
  }
}

function renderEventList() {
  if (!events.length) {
    $('adminList').replaceChildren(
      el('div', 'No events published yet. Click "+ New Event" above to publish one.', 'state-card')
    );
    $('inspectorEmpty').classList.remove('hidden');
    $('inspectorBody').classList.add('hidden');
    return;
  }

  $('adminList').replaceChildren(...events.map((e) => {
    const seats = Number(e.seats ?? e.capacity ?? 0);
    const left = e.seats_left !== undefined ? Number(e.seats_left) : Math.max(0, seats - Number(e.going ?? 0));
    const booked = Math.max(0, seats - left);
    const pct = seats > 0 ? Math.min(100, Math.round((booked / seats) * 100)) : 0;
    const active = e.id === selectedEventId;

    const card = el('article', null, `event-card admin-event${active ? ' is-selected' : ''}`);
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-pressed', String(active));

    const head = el('div', null, 'admin-event-head');
    const info = document.createElement('div');
    info.append(
      el('h3', e.title),
      el('p', `${e.venue} · ${new Date(e.starts_at).toLocaleString('en-IN')}`, 'event-meta')
    );
    head.append(info, el('span', active ? 'Selected' : 'Inspect', `status-pill ${active ? 'status-open' : 'status-full'}`));

    const capBox = el('div', null, 'capacity-box');
    const capHead = el('div', null, 'capacity-head');
    capHead.append(el('span', `${booked} / ${seats} booked`), el('span', `${pct}%`));
    const meter = el('div', null, 'meter');
    const fill = el('div', null, 'meter-fill');
    fill.style.width = `${pct}%`;
    meter.append(fill);
    capBox.append(capHead, meter);

    card.onclick = () => selectEvent(e.id);
    card.onkeydown = (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        selectEvent(e.id);
      }
    };

    card.append(head, capBox);
    return card;
  }));
}

async function loadEvents({ selectId } = {}) {
  const res = await fetch('/api/events');
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const errMsg = payload?.error || 'Could not load events';
    const card = el('div', null, 'state-card is-error');
    card.append(el('h3', 'Unable to Load Events'), el('p', errMsg));
    $('adminList').replaceChildren(card);
    throw new Error(errMsg);
  }
  events = Array.isArray(payload) ? payload : [];

  const totalCapacity = events.reduce((s, e) => s + Number(e.seats ?? e.capacity ?? 0), 0);
  const totalBooked = events.reduce((s, e) => {
    const cap = Number(e.seats ?? e.capacity ?? 0);
    const left = e.seats_left !== undefined ? Number(e.seats_left) : Math.max(0, cap - Number(e.going ?? 0));
    return s + Math.max(0, cap - left);
  }, 0);
  $('kpiEvents').textContent = String(events.length);
  $('kpiCapacity').textContent = String(totalCapacity);
  $('kpiBooked').textContent = String(totalBooked);

  const targetId = selectId ?? (events.some((e) => e.id === selectedEventId) ? selectedEventId : events[0]?.id ?? null);
  renderEventList();
  if (targetId !== null) {
    await selectEvent(targetId);
  }
}

$('openCreateToggle').onclick = () => {
  $('teamDrawer').classList.add('hidden');
  $('createDrawer').classList.toggle('hidden');
};
$('closeCreateBtn').onclick = () => $('createDrawer').classList.add('hidden');

$('openTeamToggle').onclick = async () => {
  $('createDrawer').classList.add('hidden');
  $('teamDrawer').classList.toggle('hidden');
  if (!$('teamDrawer').classList.contains('hidden')) await loadOrganisers();
};
$('closeTeamBtn').onclick = () => $('teamDrawer').classList.add('hidden');

async function loadOrganisers() {
  const res = await fetch('/api/admin/organisers');
  const rows = await res.json().catch(() => []);
  if (!res.ok) {
    setMsg(rows.error || 'Could not load organisers', 'error');
    return;
  }
  $('organisersList').replaceChildren(...rows.map((org) => {
    const li = document.createElement('li');
    const left = document.createElement('div');
    left.append(el('strong', org.name), el('span', ` (${org.email})`, 'event-meta'));
    const right = document.createElement('div');
    if (org.id === currentUser?.id) {
      right.append(el('span', 'You', 'status-pill status-open'));
    } else if (org.source === 'env') {
      right.append(el('span', 'Configured in .env', 'status-pill status-full'));
    } else {
      const rm = el('button', 'Remove', 'btn-danger btn-sm');
      rm.type = 'button';
      rm.onclick = async () => {
        rm.disabled = true;
        const r = await fetch(`/api/admin/organisers/${encodeURIComponent(org.id)}`, { method: 'DELETE' });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) {
          setMsg(d.error || 'Could not remove organiser', 'error');
          rm.disabled = false;
          return;
        }
        setMsg(`Removed organiser access for ${org.email}.`, 'info');
        await loadOrganisers();
      };
      right.append(rm);
    }
    li.append(left, right);
    return li;
  }));
}

$('addOrganiserForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const email = $('organiserEmailInput').value.trim();
  if (!email) return;
  $('addOrganiserBtn').disabled = true;
  setMsg('');
  try {
    const res = await fetch('/api/admin/organisers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsg(data.error || 'Could not add organiser', 'error');
      return;
    }
    $('organiserEmailInput').value = '';
    setMsg(`Granted organiser access to ${data.organiser.email}.`, 'ok');
    await loadOrganisers();
  } catch {
    setMsg('Network error adding organiser.', 'error');
  } finally {
    $('addOrganiserBtn').disabled = false;
  }
};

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
    $('createDrawer').classList.add('hidden');
    setMsg(`Published "${data.title}".`, 'ok');
    await loadEvents({ selectId: data.id });
  } catch {
    setMsg('Network error while creating event.', 'error');
  } finally {
    $('createBtn').disabled = false;
  }
};

$('editToggleBtn').onclick = () => $('editForm').classList.toggle('hidden');
$('editCancelBtn').onclick = () => $('editForm').classList.add('hidden');

$('editForm').onsubmit = async (ev) => {
  ev.preventDefault();
  if (!selectedEventId) return;

  $('editSaveBtn').disabled = true;
  setMsg('');
  try {
    const res = await fetch(`/api/events/${selectedEventId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: $('editTitle').value.trim(),
        venue: $('editVenue').value.trim(),
        starts_at: new Date($('editStartsAt').value).toISOString(),
        seats: Number($('editSeats').value),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsg(data.error || 'Could not update event', 'error');
      return;
    }
    setMsg(`Updated "${data.title}".`, 'ok');
    await loadEvents({ selectId: data.id });
  } catch {
    setMsg('Network error while updating event.', 'error');
  } finally {
    $('editSaveBtn').disabled = false;
  }
};

$('copyEmailsBtn').onclick = async () => {
  const emails = selectedAttendees.map((r) => r.email).filter(Boolean);
  if (!emails.length) {
    setMsg('No registered emails to copy for this event.', 'info');
    return;
  }
  await navigator.clipboard.writeText(emails.join(', '));
  setMsg(`Copied ${emails.length} attendee email(s) to clipboard.`, 'ok');
};

$('csvBtn').onclick = () => {
  const ev = events.find((item) => item.id === selectedEventId);
  if (!ev) return;
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    ['Name', 'College ID / Roll No', 'Email', 'Registered At'].map(esc).join(','),
    ...selectedAttendees.map((r) =>
      [r.name, r.roll_no || '', r.email, r.created_at || ''].map(esc).join(',')
    ),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), {
    href: url,
    download: `event-${ev.id}-participants.csv`,
  });
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
};

$('deleteSelectedBtn').onclick = async () => {
  const ev = events.find((item) => item.id === selectedEventId);
  if (!ev) return;
  if (!window.confirm(`Delete "${ev.title}" and all its registrations?`)) return;

  $('deleteSelectedBtn').disabled = true;
  setMsg('');
  try {
    const res = await fetch(`/api/events/${ev.id}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsg(data.error || 'Could not delete event', 'error');
      return;
    }
    selectedEventId = null;
    setMsg(`Deleted "${ev.title}".`, 'info');
    await loadEvents();
  } catch {
    setMsg('Network error deleting event.', 'error');
  } finally {
    $('deleteSelectedBtn').disabled = false;
  }
};

$('rosterSearch').oninput = renderRoster;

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
    currentUser = user;
    renderNavAndAccount(user);
    if (user.role !== 'admin') {
      $('deniedText').textContent = `You are signed in as ${user.email} (Participant). Sign in with an organiser account to manage events and view participant details.`;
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
