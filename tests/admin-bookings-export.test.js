// Run with: node --test tests/
// Covers js/admin-bookings-export.js - the DOM-free core of the admin Bookings "Export CSV" button.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const X = require('../js/admin-bookings-export.js');

const UUID = '3f2b8c1e-9a7d-4e21-b0c4-5d6e7f8a9b0c';

// Shaped exactly like a GET /admin/bookings list item (backend AdminBookingListItem).
function booking(overrides) {
  return Object.assign({
    id: UUID,
    bookingReference: UUID,
    bookingNumber: 1007,
    customerName: 'Asha Rao',
    customerEmail: 'asha@example.com',
    customerPhone: '+91 98765 43210',
    product: { code: 'solo-pro-motion', name: 'Solo Pro' },
    date: '2026-09-02',
    time: '18:00',
    durationMinutes: 30,
    priceInr: 1000,
    status: 'confirmed',
    createdAt: '2026-09-01T06:30:00.000Z',
    allocatedSimulators: ['SIM-1'],
    payment: { status: 'paid', provider: 'phonepe' },
    bookingEnvironment: 'PRODUCTION'
  }, overrides);
}

// Minimal RFC 4180 parser so assertions are about cells, not string fragments.
function parseCsv(csv) {
  assert.equal(csv.charCodeAt(0), 0xfeff, 'starts with a UTF-8 BOM');
  const s = csv.slice(1);
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r' && s[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
    else cell += c;
  }
  return rows;
}

function rowObject(csv, index) {
  const rows = parseCsv(csv);
  return Object.fromEntries(rows[0].map((h, i) => [h, rows[index + 1][i]]));
}

const EXPECTED_HEADERS = [
  'Booking No.', 'Created Date', 'Session Date', 'Start Time', 'End Time', 'Customer Name', 'Phone', 'Email',
  'Package / Product', 'Simulator(s)', 'Booking Status', 'Booking Value (INR)', 'Payment Status', 'Payment Provider'
];

test('header row and column order are stable', () => {
  assert.deepEqual(X.CSV_HEADERS, EXPECTED_HEADERS);
  const rows = parseCsv(X.buildBookingsCsv([booking()]));
  assert.deepEqual(rows[0], EXPECTED_HEADERS);
  assert.equal(rows[1].length, EXPECTED_HEADERS.length);
});

test('escapeCsvCell quotes commas, quotes and line breaks', () => {
  assert.equal(X.escapeCsvCell('plain'), 'plain');
  assert.equal(X.escapeCsvCell('Rao, Asha'), '"Rao, Asha"');
  assert.equal(X.escapeCsvCell('The "Flash"'), '"The ""Flash"""');
  assert.equal(X.escapeCsvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(X.escapeCsvCell('line1\r\nline2'), '"line1\r\nline2"');
});

test('escaped values round-trip through a CSV parser intact', () => {
  const name = 'Rao, "Asha"\nJr';
  const csv = X.buildBookingsCsv([booking({ customerName: name })]);
  assert.equal(rowObject(csv, 0)['Customer Name'], name);
});

test('formula-like text is neutralised for Excel', () => {
  assert.equal(X.escapeCsvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(X.escapeCsvCell('@SUM(A1)'), "'@SUM(A1)");
});

test('human booking number is exported, never the UUID', () => {
  const csv = X.buildBookingsCsv([booking()]);
  assert.equal(rowObject(csv, 0)['Booking No.'], 'Booking #1007');
  assert.ok(!csv.includes(UUID));
});

test('no internal UUID, token, product code, environment or raw metadata leaks', () => {
  const csv = X.buildBookingsCsv([booking({
    cognitoSub: 'sub-abc-123',
    accessToken: 'eyJhbGciOiJSUzI1NiJ9.secret',
    metadata: { merchantTransactionId: 'MT-RAW-999' },
    payment: { status: 'paid', provider: 'phonepe', providerOrderId: 'ORD-RAW-1', metadata: { raw: 'RAWMETA' } }
  })]);
  for (const forbidden of [UUID, 'sub-abc-123', 'eyJhbGci', 'MT-RAW-999', 'ORD-RAW-1', 'RAWMETA', 'solo-pro-motion', 'PRODUCTION']) {
    assert.ok(!csv.includes(forbidden), `CSV must not contain ${forbidden}`);
  }
});

test('readable dates, times, end time and amount', () => {
  const r = rowObject(X.buildBookingsCsv([booking({ time: '23:30', durationMinutes: 60, priceInr: 1500 })]), 0);
  assert.equal(r['Created Date'], '01 Sep 2026, 12:00 IST');
  assert.equal(r['Session Date'], '2 Sep 2026');
  assert.equal(r['Start Time'], '11:30 PM');
  assert.equal(r['End Time'], '12:30 AM');
  assert.equal(r['Booking Value (INR)'], '1500.00');
  assert.equal(r['Booking Status'], 'Confirmed');
  assert.equal(r['Payment Status'], 'Paid');
  assert.equal(r['Payment Provider'], 'Phonepe');
  assert.equal(X.endTime('18:00', 90), '19:30');
});

test('phone numbers are kept as Excel text', () => {
  const csv = X.buildBookingsCsv([booking({ customerPhone: '09876543210' })]);
  assert.equal(rowObject(csv, 0).Phone, '="09876543210"');
  assert.equal(rowObject(X.buildBookingsCsv([booking()]), 0).Phone, '="+91 98765 43210"');
});

test('blank optional values stay blank - never "null"/"undefined"', () => {
  const csv = X.buildBookingsCsv([booking({
    customerName: null, customerEmail: undefined, customerPhone: '', allocatedSimulators: [], payment: null,
    durationMinutes: undefined
  })]);
  const r = rowObject(csv, 0);
  for (const col of ['Customer Name', 'Email', 'Phone', 'Simulator(s)', 'Payment Status', 'Payment Provider', 'End Time']) {
    assert.equal(r[col], '', col);
  }
  assert.doesNotMatch(csv, /null|undefined|NaN/);
});

test('multiple simulators render as one readable cell', () => {
  const r = rowObject(X.buildBookingsCsv([booking({ allocatedSimulators: ['SIM-1', 'SIM-2', 'SIM-3'] })]), 0);
  assert.equal(r['Simulator(s)'], 'SIM-1, SIM-2, SIM-3');
});

test('only PRODUCTION bookings are exported when the environment field exists', () => {
  const items = [
    booking({ bookingNumber: 1001 }),
    booking({ bookingNumber: 1002, bookingEnvironment: 'SANDBOX' }),
    booking({ bookingNumber: 1003, bookingEnvironment: null }),
    booking({ bookingNumber: 1004 })
  ];
  const rows = parseCsv(X.buildBookingsCsv(items));
  assert.deepEqual(rows.slice(1).map((r) => r[0]), ['Booking #1001', 'Booking #1004']);
});

test('no environment field at all: nothing is filtered', () => {
  const legacy = booking();
  delete legacy.bookingEnvironment;
  assert.equal(X.productionOnly([legacy]).length, 1);
});

test('zero exportable bookings returns null - no empty file', () => {
  assert.equal(X.buildBookingsCsv([]), null);
  assert.equal(X.buildBookingsCsv(undefined), null);
  assert.equal(X.buildBookingsCsv([booking({ bookingEnvironment: 'SANDBOX' })]), null);
});

test('rows are CRLF-terminated and the filename uses the given date', () => {
  const csv = X.buildBookingsCsv([booking(), booking({ bookingNumber: 1008 })]);
  assert.equal(csv.split('\r\n').length, 4);
  assert.ok(csv.endsWith('\r\n'));
  assert.equal(X.exportFilename('2026-12-01'), 'PlayX_Bookings_2026-12-01.csv');
});

test('admin.html loads the helper before admin.js and has the Export CSV button', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const helper = html.indexOf('<script src="js/admin-bookings-export.js"></script>');
  const admin = html.indexOf('<script src="js/admin.js"></script>');
  assert.ok(helper !== -1 && admin !== -1 && helper < admin);
  assert.match(html, /id="bookingsExportBtn"[^>]*>Export CSV</);
});
