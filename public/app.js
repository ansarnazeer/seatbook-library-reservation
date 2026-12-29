'use strict';
const $ = (id) => document.getElementById(id);
let mode = 'login';
let token = localStorage.getItem('seatbook_token') || '';

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'something went wrong');
  return data;
}

function setMode(next) {
  mode = next;
  $('tabLogin').classList.toggle('active', mode === 'login');
  $('tabRegister').classList.toggle('active', mode === 'register');
  $('nameRow').classList.toggle('hidden', mode === 'login');
  $('authBtn').textContent = mode === 'login' ? 'Log in' : 'Create account';
}
$('tabLogin').onclick = () => setMode('login');
$('tabRegister').onclick = () => setMode('register');

$('authBtn').onclick = async () => {
  $('authError').textContent = '';
  try {
    const body = { email: $('email').value, password: $('password').value };
    if (mode === 'register') body.name = $('name').value;
    const data = await api(`/api/auth/${mode}`, { method: 'POST', body: JSON.stringify(body) });
    token = data.token;
    localStorage.setItem('seatbook_token', token);
    await showApp(data.user);
  } catch (err) {
    $('authError').textContent = err.message;
  }
};

$('logoutBtn').onclick = () => {
  token = '';
  localStorage.removeItem('seatbook_token');
  location.reload();
};

function windowIso() {
  const date = $('date').value;
  return {
    startsAt: new Date(`${date}T${$('from').value}`).toISOString(),
    endsAt: new Date(`${date}T${$('to').value}`).toISOString(),
  };
}

async function loadSeats() {
  const { startsAt, endsAt } = windowIso();
  const { seats } = await api(`/api/seats?startsAt=${encodeURIComponent(startsAt)}&endsAt=${encodeURIComponent(endsAt)}`);
  const zones = {};
  for (const seat of seats) (zones[seat.zone] ||= []).push(seat);
  $('zones').innerHTML = Object.entries(zones).map(([zone, list]) => `
    <div class="zone"><h3>${zone}</h3><div class="seats">
      ${list.map((s) => `<button class="seat ${s.available ? '' : 'taken'}" data-id="${s.id}" ${s.available ? '' : 'disabled'}>${s.code}</button>`).join('')}
    </div></div>`).join('');
  document.querySelectorAll('.seat:not(.taken)').forEach((btn) => {
    btn.onclick = () => book(Number(btn.dataset.id), btn.textContent);
  });
}

async function book(seatId, code) {
  try {
    const { startsAt, endsAt } = windowIso();
    await api('/api/bookings', { method: 'POST', body: JSON.stringify({ seatId, startsAt, endsAt }) });
    $('bookMsg').textContent = `Booked seat ${code}. See it under My bookings below.`;
    await Promise.all([loadSeats(), loadMine(), loadStats()]);
  } catch (err) {
    $('bookMsg').textContent = err.message;
  }
}

async function loadMine() {
  const { bookings } = await api('/api/bookings/mine');
  $('myBookings').innerHTML = bookings.length
    ? bookings.map((b) => `
      <li class="${b.status}">
        <span><b>${b.seat_code}</b> (${b.zone}) — ${new Date(b.starts_at).toLocaleString()} to ${new Date(b.ends_at).toLocaleTimeString()}</span>
        ${b.status === 'active' ? `<button data-cancel="${b.id}">Cancel</button>` : '<span>cancelled</span>'}
      </li>`).join('')
    : '<li>No bookings yet.</li>';
  document.querySelectorAll('[data-cancel]').forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/bookings/${btn.dataset.cancel}/cancel`, { method: 'POST' });
      await Promise.all([loadSeats(), loadMine(), loadStats()]);
    };
  });
}

async function loadStats() {
  const s = await api('/api/stats');
  const top = s.byZone[0];
  $('stats').innerHTML = `
    <div class="stat"><b>${s.seats}</b>seats</div>
    <div class="stat"><b>${s.bookings_today}</b>bookings today</div>
    <div class="stat"><b>${s.active_bookings}</b>active bookings</div>
    <div class="stat"><b>${top ? top.zone : '-'}</b>most booked zone</div>`;
}

async function showApp(user) {
  $('authCard').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('userBar').classList.remove('hidden');
  $('userLabel').textContent = `${user.name} (${user.role})`;
  $('date').value = new Date().toISOString().slice(0, 10);
  await Promise.all([loadSeats(), loadMine(), loadStats()]);
}

$('checkBtn').onclick = () => loadSeats().catch((e) => { $('bookMsg').textContent = e.message; });

if (token) {
  api('/api/me').then(({ user }) => showApp(user)).catch(() => { token = ''; localStorage.removeItem('seatbook_token'); });
}
