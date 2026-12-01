// The sync worker. One run:
//   1. matches our visit types, rooms and staff to BridalLive's (by name, or the map file)
//   2. works through the outbox: pushes new, moved and cancelled bookings to BridalLive, and
//      sends booking confirmations and reminders
//   3. pulls BridalLive's calendar (counter bookings) in, so those times are blocked here too
//   4. pulls the photos Incognito is tagged in (pending staff approval)
//   5. queues tomorrow's reminders and frees lapsed holds
// Each step is safe to repeat. Anything that fails stays in the outbox and is retried with
// backoff. Run on a schedule (Vercel cron, every few minutes) and right after each booking.
import { sendMessage } from './messenger.mjs';
import { pullTagged } from './social.mjs';

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export async function runSync({ db, bl, map = {}, env = process.env, only, ig = null } = {}) {
  const runId = await db.rpc('start_sync_run', { p_job: only || 'full' });
  const summary = { mapped: null, outbox: { done: 0, failed: 0, skipped: 0 }, pulled: null, reminders: 0, errors: [] };
  let ok = true;
  try {
    if (bl && only !== 'outbox') summary.mapped = await mapCatalog(db, bl, map);
    summary.outbox = await processOutbox({ db, bl, env, map });
    if (bl && only !== 'outbox') summary.pulled = await pullAppointments(db, bl, env);
    // Tagged photos: a failure here never stops the bookings sync.
    if (ig && only !== 'outbox') {
      try { summary.tagged = await pullTagged(db, ig); } catch (e) { summary.errors.push(e.message); }
    }
    if (only !== 'outbox') {
      summary.reminders = await db.rpc('queue_reminders');
      await db.rpc('release_expired_holds');
    }
  } catch (e) {
    ok = false; summary.errors.push(e.message);
  }
  await db.rpc('finish_sync_run', { p_id: runId, p_ok: ok, p_summary: summary });
  return { ok, ...summary };
}

// Links our types, rooms and staff to BridalLive's ids. A map entry wins; otherwise names are
// compared ("Group measuring" = "Group Measuring", "Marco T." = Marco).
export async function mapCatalog(db, bl, map = {}) {
  const ours = await db.rpc('sync_catalog');
  const [types, rooms, emps] = await Promise.all([bl.listAppointmentTypes(), bl.listFittingRooms(), bl.listEmployees()]);
  const out = { types: 0, rooms: 0, staff: 0, unmatched: [] };
  for (const t of ours.types) {
    const id = (map.appointment_types || {})[t.kind] || (types.find((x) => norm(x.description) === norm(t.label)) || {}).id;
    if (id) { await db.rpc('link_external', { p_system: 'bridallive', p_entity: 'appointment_type', p_local: t.kind, p_external: String(id) }); out.types++; }
    else out.unmatched.push('type ' + t.label);
  }
  for (const r of ours.rooms) {
    const id = (map.rooms || {})[r.key] || (rooms.find((x) => norm(x.description) === norm(r.name)) || {}).id;
    if (id) { await db.rpc('link_external', { p_system: 'bridallive', p_entity: 'room', p_local: String(r.id), p_external: String(id) }); out.rooms++; }
    else out.unmatched.push('room ' + r.name);
  }
  for (const s of ours.staff) {
    const first = norm(String(s.name).split(' ')[0]);
    const id = (map.staff || {})[s.key] || (emps.find((x) => norm(x.firstName) === first) || {}).id;
    if (id) { await db.rpc('link_external', { p_system: 'bridallive', p_entity: 'staff', p_local: String(s.id), p_external: String(id) }); out.staff++; }
    else out.unmatched.push('staff ' + s.name);
  }
  return out;
}

export async function processOutbox({ db, bl, env = process.env, map = {}, limit = 25 }) {
  const jobs = await db.rpc('claim_outbox', { p_limit: limit });
  const tally = { done: 0, failed: 0, skipped: 0 };
  for (const job of jobs) {
    try {
      const r = await handle(job, { db, bl, env, map });
      await db.rpc('finish_outbox', { p_id: job.id, p_ok: true, p_error: r && r.note || null, p_skip: !!(r && r.skip) });
      tally[r && r.skip ? 'skipped' : 'done']++;
    } catch (e) {
      await db.rpc('finish_outbox', { p_id: job.id, p_ok: false, p_error: e.message });
      tally.failed++;
    }
  }
  return tally;
}

async function handle(job, { db, bl, env, map }) {
  const id = job.payload && job.payload.appointment_id;
  switch (job.topic) {
    case 'appointment.created':
    case 'appointment.updated': {
      if (!bl) return { skip: true, note: 'BridalLive not connected' };
      let a = await db.rpc('appointment_for_push', { p_id: id });
      if (!a) return { skip: true, note: 'booking gone' };
      if (a.source === 'bridallive') return { skip: true, note: 'came from BridalLive' };
      if (!a.external_type_id) {        // first push before any full sync: match types, rooms and staff now
        await mapCatalog(db, bl, map);
        a = await db.rpc('appointment_for_push', { p_id: id });
      }
      if (!a.external_type_id) throw new Error('No BridalLive appointment type linked for "' + a.label + '"');
      const contactId = a.customer && (a.customer.external_id || await linkCustomer(db, bl, a.customer));
      const body = {
        appointmentType: { id: Number(a.external_type_id) }, typeId: Number(a.external_type_id),
        startDateTime: a.starts_local, duration: a.minutes,
        employeeId: a.external_staff_id ? Number(a.external_staff_id) : undefined,
        fittingRoomId: a.external_room_id ? Number(a.external_room_id) : undefined,
        contactId: contactId ? Number(contactId) : undefined,
        notes: [a.event && a.event.title, a.party_size > 1 ? a.party_size + ' people' : '', a.notes, 'Booked on the website'].filter(Boolean).join(' · '),
        status: a.status === 'held' ? 'Pending' : 'Booked'
      };
      if (a.external_id) await bl.updateAppointment(a.external_id, body);
      else {
        const made = await bl.createAppointment(body);
        await db.rpc('link_external', { p_system: 'bridallive', p_entity: 'appointment', p_local: String(id), p_external: String(made.id) });
      }
      return {};
    }
    case 'appointment.cancelled': {
      if (!bl) return { skip: true, note: 'BridalLive not connected' };
      const ext = await db.rpc('external_id_of', { p_system: 'bridallive', p_entity: 'appointment', p_local: String(id) });
      if (!ext) return { skip: true, note: 'never reached BridalLive' };
      await bl.cancelAppointment(ext);
      return {};
    }
    case 'message.booking_confirm':
    case 'message.booking_reminder': {
      const m = await db.rpc('render_booking_message', { p_appointment_id: id, p_template: job.topic === 'message.booking_confirm' ? 'booking_confirm' : 'booking_reminder' });
      if (!m) return { skip: true, note: 'no customer to message' };
      const sent = await sendMessage(m, env);
      if (!sent.sent && sent.configured) throw new Error(sent.error);           // retry later
      await db.rpc('log_message', { p: { ...m, appointment_id: id, sent: sent.sent, error: sent.error || null } });
      return sent.sent ? {} : { skip: true, note: sent.error };
    }
    default:
      return { skip: true, note: 'no handler for ' + job.topic };
  }
}

async function linkCustomer(db, bl, c) {
  if (!c.email) return null;
  const contact = await bl.findOrCreateContact({ firstName: c.first_name, lastName: c.last_name, email: c.email, phone: c.phone });
  if (contact && contact.id) await db.rpc('link_external', { p_system: 'bridallive', p_entity: 'customer', p_local: String(c.id), p_external: String(contact.id) });
  return contact && contact.id;
}

// Pulls BridalLive's calendar from yesterday to SYNC_DAYS_AHEAD (default 120) days out, or just
// the days given ({ from, to } as YYYY-MM-DD, shop-local), e.g. the day someone is booking.
export async function pullAppointments(db, bl, env = process.env, range = {}) {
  const ahead = Number(env.SYNC_DAYS_AHEAD || 120);
  const day = (n) => { const d = new Date(Date.now() + n * 864e5); return d.toISOString().slice(0, 10); };
  const list = await bl.listAppointments((range.from || day(-1)) + 'T00:00:00', (range.to || day(ahead)) + 'T23:59:59');
  const out = { seen: list.length, imported: 0, clashes: 0, ours: 0 };
  for (const a of list) {
    const r = await db.rpc('import_external_appointment', { p: {
      external_id: String(a.id),
      external_type_id: String((a.appointmentType && a.appointmentType.id) || a.typeId || ''),
      starts_local: String(a.startDateTime || '').replace(' ', 'T').slice(0, 19),
      minutes: a.duration,
      external_staff_id: a.employeeId ? String(a.employeeId) : null,
      external_room_id: a.fittingRoomId ? String(a.fittingRoomId) : null,
      status: a.status,
      notes: a.notes || null,
      customer: a.email || a.contactName ? { first_name: (a.contactName || '').split(' ')[0], last_name: (a.contactName || '').split(' ').slice(1).join(' '), email: a.email || null, phone: a.mobilePhoneNumber || null } : null
    } });
    if (r.action === 'imported') out.imported++; else if (r.action === 'clash') { out.imported++; out.clashes++; } else out.ours++;
  }
  return out;
}
