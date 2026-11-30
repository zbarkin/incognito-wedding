// A stand-in BridalLive with the same methods as bridallive.mjs, so the whole shop flow (stock,
// order, payment) runs before the shop has API access. Items come from our own catalog, one per
// size and colour, with made-up stock. Orders take stock off, the way the real one should.
// Nothing is saved: restarting the server resets it.

export function mockBridalLive(catalog, { payBase = '/api/shop/mock-pay' } = {}) {
  const items = [], contacts = [], trxs = [];
  let nextItem = 5001, nextContact = 9001, nextTrx = 70001;

  // Stable fake stock: most sizes 1 to 4, a few sold out, and the catalog's sold-out sizes at 0.
  const stock = (s) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 9 === 0 ? 0 : 1 + (h % 4); };
  for (const p of catalog.products) for (const v of p.variants) {
    const qty = v.available === false ? 0 : stock(v.id);
    items.push({
      id: nextItem++, name: p.title, vendorItemName: p.title, departmentName: p.type === 'suit' ? 'Suits' : 'Accessories',
      size: v.size, sizeString: v.size, color: v.color || '', colorString: v.color || '',
      regularPrice: v.price ?? p.price, currentPrice: v.price ?? p.price, status: 'A',
      inventoryItem: true, quantityInStock: qty, quantityOnHand: qty
    });
  }

  const delay = (x) => new Promise((r) => setTimeout(() => r(structuredClone(x)), 15));

  return {
    name: 'mock',
    employee: { id: 1, firstName: 'Website' },
    listItems: () => delay(items),
    getItem: (id) => delay(items.find((i) => i.id === Number(id)) || null),

    async findOrCreateContact(c) {
      let hit = contacts.find((x) => x.emailAddress.toLowerCase() === c.email.toLowerCase());
      if (!hit) contacts.push(hit = { id: nextContact++, firstName: c.firstName, lastName: c.lastName, emailAddress: c.email, mobilePhoneNumber: c.phone || '' });
      return delay(hit);
    },

    async createTransaction(trx) {
      for (const li of trx.lineItems) {
        const it = items.find((i) => i.id === li.inventoryItemId);
        if (!it || it.quantityInStock < li.quantity) { const e = new Error('Not enough stock for item ' + li.inventoryItemId); e.status = 409; throw e; }
      }
      for (const li of trx.lineItems) { const it = items.find((i) => i.id === li.inventoryItemId); it.quantityInStock -= li.quantity; it.quantityOnHand -= li.quantity; }
      const total = trx.lineItems.reduce((a, l) => a + l.price * l.quantity, 0);
      const who = contacts.find((c) => c.id === trx.contactId);
      const t = { ...trx, contact: who && { id: who.id, emailAddress: who.emailAddress }, id: nextTrx++, trxNumber: trxs.length + 1001, status: 'Pending', totalAmount: total, totalPaymentAmount: 0, balanceDue: total, payments: [] };
      trxs.push(t);
      return delay(t);
    },
    getTransaction: (id) => delay(trxs.find((t) => t.id === Number(id)) || null),

    async addPayment(trxId, payment) {
      const t = trxs.find((x) => x.id === Number(trxId));
      if (!t) { const e = new Error('No such transaction'); e.status = 404; throw e; }
      t.payments.push({ ...payment, id: t.payments.length + 1 });
      t.totalPaymentAmount += payment.amount; t.balanceDue = Math.max(0, t.totalAmount - t.totalPaymentAmount);
      return delay(t);
    },

    // The real portal link opens BridalLive's Client Portal. Ours opens a local test payment page.
    async portalUrl(contactId) {
      const t = [...trxs].reverse().find((x) => x.contactId === contactId);
      return delay({ contactId, trxId: t && t.id, hasPayment: true, paymentAmount: t && t.requestedPaymentAmount, url: payBase + '?trx=' + (t && t.id) });
    },

    // ---- Scheduling: a stand-in calendar with the shop's types, rooms and staff ---------------
    listAppointmentTypes: () => delay(apptTypes),
    listFittingRooms: () => delay(fittingRooms),
    listEmployees: () => delay(employees),
    availableAppointments: () => delay([]),
    createAppointment: (a) => {
      const row = { ...a, id: nextAppt++, status: a.status || 'Booked' };
      appts.push(row);
      return delay(row);
    },
    scheduleAppointment(s) { return this.createAppointment({ appointmentType: { id: s.appointmentTypeId }, startDateTime: s.startDateTimeStr, duration: s.duration, notes: s.notes }); },
    getAppointment: (id) => delay(appts.find((x) => x.id === Number(id)) || null),
    async updateAppointment(id, changes) {
      const a = appts.find((x) => x.id === Number(id));
      if (!a) { const e = new Error('No such appointment'); e.status = 404; throw e; }
      Object.assign(a, changes);
      return delay(a);
    },
    async cancelAppointment(id) { return this.updateAppointment(id, { status: 'Cancelled' }); },
    listAppointments: (from, to) => delay(appts.filter((a) => a.startDateTime >= from && a.startDateTime <= to)),
    // Test helper: a booking made "at the counter" in BridalLive.
    _counterBooking(a) { return this.createAppointment({ ...a, createdByUser: 'counter' }); },
    _appointments: () => appts
  };
}

const apptTypes = [
  { id: 301, description: 'Wedding Consultation', duration: 45, bookOnline: true },
  { id: 302, description: 'Group Measuring', duration: 30, bookOnline: true },
  { id: 303, description: 'Fitting', duration: 30, bookOnline: true },
  { id: 304, description: 'Alteration Check', duration: 30, bookOnline: false },
  { id: 305, description: 'Pickup', duration: 15, bookOnline: true },
  { id: 306, description: 'Return', duration: 15, bookOnline: false },
  { id: 307, description: 'Private Shopping', duration: 60, bookOnline: true }
];
const fittingRooms = [
  { id: 41, description: 'Measuring Room' }, { id: 42, description: 'Fitting Room 1' }, { id: 43, description: 'Fitting Room 2' },
  { id: 44, description: 'Tailor’s Bench' }, { id: 45, description: 'Front Counter' }
];
const employees = [
  { id: 11, firstName: 'Marco', lastName: 'T' }, { id: 12, firstName: 'Jess', lastName: 'R' }, { id: 13, firstName: 'Lou', lastName: '' }
];
const appts = [];
let nextAppt = 880001;
