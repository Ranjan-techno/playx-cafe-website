// DOM-free helper for js/admin.js: the Bookings "Export CSV" button on admin.html.
// Everything here is pure (no DOM, no fetch) so tests/admin-bookings-export.test.js can cover it
// directly; js/admin.js owns the GET /admin/bookings pagination loop and the download itself.
//
// WHITELIST: the CSV is built only from the explicit COLUMNS table below - never by iterating a
// booking's keys - so internal fields GET /admin/bookings also returns (the booking UUID `id`,
// `bookingReference` (same UUID), product code, bookingEnvironment) can never leak into a file
// handed to accounting. The list response carries no Cognito IDs, tokens or payment metadata.
//
// SOURCE: only fields GET /admin/bookings' list items actually carry (see
// backend/src/lib/admin-repository.ts's AdminBookingListItem). Booking source, racers, amount
// paid and payment reference are not in that response, so they are not exported rather than
// costing one GET /admin/bookings/{id} per booking.
(function (root) {
  const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const STATUS_LABELS = {
    pending: 'Pending',
    confirmed: 'Confirmed',
    cancelled: 'Cancelled',
    completed: 'Completed',
    no_show: 'No Show'
  };

  function blank(value) {
    return value === null || value === undefined || value === '';
  }

  function text(value) {
    return blank(value) ? '' : String(value);
  }

  // "paid" -> "Paid", "no_show" -> "No Show".
  function titleCase(value) {
    if (blank(value)) return '';
    return String(value)
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }

  // "2026-09-02" -> "2 Sep 2026" (same output as js/format-utils.js's formatDateDisplay()).
  function formatDate(yyyyMmDd) {
    if (blank(yyyyMmDd)) return '';
    const [year, month, day] = String(yyyyMmDd).split('-').map(Number);
    if (!year || !month || !day || month > 12) return String(yyyyMmDd);
    return `${day} ${MONTH_ABBR[month - 1]} ${year}`;
  }

  // "18:00" -> "6:00 PM" (same output as js/format-utils.js's formatTimeDisplay()).
  function formatTime(hhmm) {
    if (blank(hhmm)) return '';
    const [hourStr, minuteStr] = String(hhmm).split(':');
    let hour = Number(hourStr);
    if (Number.isNaN(hour) || !minuteStr) return String(hhmm);
    const period = hour >= 12 ? 'PM' : 'AM';
    hour = hour % 12;
    if (hour === 0) hour = 12;
    return `${hour}:${minuteStr} ${period}`;
  }

  // ISO timestamp -> "02 Sep 2026, 18:00 IST" (js/admin.js's formatDateTimeDisplay() layout, but
  // with a numeric month mapped through MONTH_ABBR - ICU's short month renders "Sept" in some
  // browsers/Node versions, see js/format-utils.js).
  function formatDateTime(isoString) {
    if (blank(isoString)) return '';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return String(isoString);
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(d);
    const part = (type) => parts.find((p) => p.type === type).value;
    return `${part('day')} ${MONTH_ABBR[Number(part('month')) - 1]} ${part('year')}, ${part('hour')}:${part('minute')} IST`;
  }

  // "18:00" + 90 -> "19:30" (24-hour, wraps past midnight). '' if either input is missing.
  function endTime(hhmm, durationMinutes) {
    if (blank(hhmm) || typeof durationMinutes !== 'number' || !Number.isFinite(durationMinutes)) return '';
    const [h, m] = String(hhmm).split(':').map(Number);
    if (Number.isNaN(h) || Number.isNaN(m)) return '';
    const total = (((h * 60 + m + durationMinutes) % 1440) + 1440) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }

  // Plain number with 2 decimals ("1500.00") so Excel can sum the column; the header says INR.
  function formatAmount(value) {
    if (blank(value)) return '';
    const n = Number(value);
    return Number.isFinite(n) ? n.toFixed(2) : '';
  }

  function bookingNumber(item) {
    return typeof item.bookingNumber === 'number' && Number.isFinite(item.bookingNumber)
      ? `Booking #${item.bookingNumber}`
      : '';
  }

  // Excel strips leading zeros/"+" and turns long digit runs into 9.88E+09, so a phone made only
  // of phone characters is wrapped as a text formula ="..." (rendered as plain text by Excel).
  // Anything else falls through to the normal formula-injection guard in escapeCsvCell().
  const PHONE_SAFE_RE = /^[0-9+()\- ]+$/;
  function phoneCell(value) {
    if (blank(value)) return '';
    const phone = String(value).trim();
    return PHONE_SAFE_RE.test(phone) ? { raw: `="${phone}"` } : phone;
  }

  // The exported columns, in order. `fmt` lets js/admin.js pass its own date/time display
  // formatters; the defaults above produce the same output.
  const COLUMNS = [
    { header: 'Booking No.', value: (b) => bookingNumber(b) },
    { header: 'Created Date', value: (b, f) => f.dateTime(b.createdAt) },
    { header: 'Session Date', value: (b, f) => f.date(b.date) },
    { header: 'Start Time', value: (b, f) => f.time(b.time) },
    { header: 'End Time', value: (b, f) => f.time(endTime(b.time, b.durationMinutes)) },
    { header: 'Customer Name', value: (b) => text(b.customerName) },
    { header: 'Phone', value: (b) => phoneCell(b.customerPhone) },
    { header: 'Email', value: (b) => text(b.customerEmail) },
    { header: 'Package / Product', value: (b) => text(b.product && b.product.name) },
    {
      header: 'Simulator(s)',
      value: (b) => (Array.isArray(b.allocatedSimulators) ? b.allocatedSimulators.filter((s) => !blank(s)).join(', ') : '')
    },
    { header: 'Booking Status', value: (b) => (blank(b.status) ? '' : STATUS_LABELS[b.status] || titleCase(b.status)) },
    { header: 'Booking Value (INR)', value: (b) => formatAmount(b.priceInr) },
    // The list response's latest payment is only { status, provider } - provider is the gateway
    // ("phonepe") or "counter" for walk-ins, not the cash/UPI/card method, so it's labelled as such.
    { header: 'Payment Status', value: (b) => titleCase(b.payment && b.payment.status) },
    { header: 'Payment Provider', value: (b) => titleCase(b.payment && b.payment.provider) }
  ];

  const CSV_HEADERS = COLUMNS.map((c) => c.header);

  const FORMULA_START_RE = /^[=+\-@\t\r]/;

  // RFC 4180 quoting, plus a leading "'" on anything Excel would evaluate as a formula (a customer
  // name like "=HYPERLINK(...)"). A { raw } value is a pre-built safe cell (see phoneCell()).
  function escapeCsvCell(value) {
    if (value && typeof value === 'object' && typeof value.raw === 'string') {
      return `"${value.raw.replace(/"/g, '""')}"`;
    }
    let s = text(value);
    if (FORMULA_START_RE.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  // Only real business: when a booking carries bookingEnvironment, keep it only if it is exactly
  // PRODUCTION (null/unknown fail closed, matching backend/src/lib/environment.ts). A response
  // without the field at all is passed through unfiltered.
  function productionOnly(items) {
    return (items || []).filter((b) => b && (!('bookingEnvironment' in b) || b.bookingEnvironment === 'PRODUCTION'));
  }

  function bookingToRow(item, fmt) {
    const f = Object.assign({ dateTime: formatDateTime, date: formatDate, time: formatTime }, fmt || {});
    return COLUMNS.map((c) => c.value(item, f));
  }

  // Full file contents: UTF-8 BOM (so Excel reads ₹/non-ASCII names correctly), header row, CRLF
  // line endings. Returns null when nothing is left to export, so the caller never downloads a
  // header-only file.
  function buildBookingsCsv(items, fmt) {
    const rows = productionOnly(items);
    if (rows.length === 0) return null;
    const lines = [CSV_HEADERS.map(escapeCsvCell).join(',')];
    rows.forEach((b) => lines.push(bookingToRow(b, fmt).map(escapeCsvCell).join(',')));
    return `﻿${lines.join('\r\n')}\r\n`;
  }

  // PlayX_Bookings_YYYY-MM-DD.csv - `isoDate` is the caller's current (IST) date.
  function exportFilename(isoDate) {
    return `PlayX_Bookings_${isoDate}.csv`;
  }

  const api = {
    CSV_HEADERS,
    escapeCsvCell,
    productionOnly,
    bookingToRow,
    buildBookingsCsv,
    exportFilename,
    endTime
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PlayXAdminBookingsExport = api;
})(typeof window !== 'undefined' ? window : globalThis);
