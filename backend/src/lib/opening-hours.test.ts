import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOSE_TIME,
  GRAND_OPENING_DATE,
  GRAND_OPENING_TIME,
  OPEN_TIME,
  dayOfWeekUtc,
  effectiveOpenTime,
  parseTimeToMinutes,
  validateBookingSchedule,
} from './opening-hours';

// Grand Opening launch restriction: Play X Cafe opens 2026-09-25 at 15:00 IST. The dates below are
// only in the future relative to the pre-launch day this suite was written for — validateBookingSchedule
// also rejects past dates (todayInIst()), which none of these scenarios are meant to exercise — so
// every scenario that books a specific 2026-09 date pins Date to 2026-09-24 12:00 IST via clockAt()
// below, and the suite's result never depends on the real "today".

test('sanity: the Grand Opening constants are what the business rule specifies', () => {
  assert.equal(GRAND_OPENING_DATE, '2026-09-25');
  assert.equal(GRAND_OPENING_TIME, '15:00');
});

// The pinned pre-launch clock: 2026-09-24 12:00 IST. Same mock.timers pattern as
// start-payment.test.ts; afterEach restores the real clock so no other test sees it.
const PRE_LAUNCH_NOON_IST_MS = Date.parse('2026-09-24T12:00:00+05:30');

afterEach(() => mock.timers.reset());

function clockAt(ms: number): void {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: ms });
}

test('2026-09-24 (the day before launch): every startTime is rejected as not_yet_open', () => {
  clockAt(PRE_LAUNCH_NOON_IST_MS);
  const violation = validateBookingSchedule('2026-09-24', '11:00', 60);
  assert.equal(violation?.code, 'not_yet_open');

  // Even the last possible slot of the day is still rejected — the whole day is closed, not just
  // "before some time".
  const lastSlot = validateBookingSchedule('2026-09-24', '22:00', 60);
  assert.equal(lastSlot?.code, 'not_yet_open');
});

test('2026-09-25 14:45 (before the 3pm launch time): rejected as invalid_time', () => {
  clockAt(PRE_LAUNCH_NOON_IST_MS);
  const violation = validateBookingSchedule('2026-09-25', '14:45', 15);
  assert.equal(violation?.code, 'invalid_time');
});

test('2026-09-25 15:00 (the launch moment itself): passes schedule validation', () => {
  clockAt(PRE_LAUNCH_NOON_IST_MS);
  const violation = validateBookingSchedule('2026-09-25', '15:00', 60);
  assert.equal(violation, null);
});

test('2026-09-25 15:00 remains bookable right up to closing, same as any other day', () => {
  clockAt(PRE_LAUNCH_NOON_IST_MS);
  // 15:00 + 60min finishes well before 23:00 close.
  assert.equal(validateBookingSchedule('2026-09-25', '15:00', 60), null);
  // 22:00 + 60min finishes exactly at 23:00 close — still valid.
  assert.equal(validateBookingSchedule('2026-09-25', '22:00', 60), null);
  // 22:15 + 60min would finish after close — invalid, same normal-hours rule as any other day.
  assert.equal(validateBookingSchedule('2026-09-25', '22:15', 60)?.code, 'invalid_time');
});

test('2026-09-26 (the day after launch): normal 11:00-23:00 operating hours apply', () => {
  clockAt(PRE_LAUNCH_NOON_IST_MS);
  assert.equal(validateBookingSchedule('2026-09-26', '11:00', 30), null);
  // Before the normal 11:00 open — same as any pre-launch-era date — is still rejected.
  assert.equal(validateBookingSchedule('2026-09-26', '10:45', 30)?.code, 'invalid_time');
});

test('Monday 2026-09-28 (after launch): open like any other day', () => {
  clockAt(PRE_LAUNCH_NOON_IST_MS);
  assert.equal(dayOfWeekUtc(2026, 9, 28), 1, 'sanity check: 2026-09-28 is a Monday');
  assert.equal(validateBookingSchedule('2026-09-28', '15:00', 30), null);
});

test('Monday 2026-10-12 (future): normal 11:00-23:00 hours apply, no closure', () => {
  clockAt(PRE_LAUNCH_NOON_IST_MS);
  assert.equal(dayOfWeekUtc(2026, 10, 12), 1, 'sanity check: 2026-10-12 is a Monday');
  assert.equal(validateBookingSchedule('2026-10-12', '11:00', 30), null, 'opening time');
  assert.equal(validateBookingSchedule('2026-10-12', '18:00', 60), null, 'mid-day');
  assert.equal(validateBookingSchedule('2026-10-12', '22:00', 60), null, 'finishes exactly at 23:00');
  assert.equal(validateBookingSchedule('2026-10-12', '10:45', 30)?.code, 'invalid_time', 'before 11:00');
  assert.equal(validateBookingSchedule('2026-10-12', '22:15', 60)?.code, 'invalid_time', 'would end after 23:00');
});

test('Monday in the past is still rejected as a past date, not as a closure', () => {
  clockAt(Date.parse('2026-10-13T12:00:00+05:30')); // Tuesday after Monday 2026-10-12
  assert.equal(validateBookingSchedule('2026-10-12', '18:00', 30)?.code, 'invalid_date');
});

test('every day of a week (Mon 2026-10-12 .. Sun 2026-10-18) passes the same schedule validation', () => {
  clockAt(PRE_LAUNCH_NOON_IST_MS);
  for (let day = 12; day <= 18; day += 1) {
    const date = `2026-10-${day}`;
    assert.equal(validateBookingSchedule(date, '11:00', 60), null, date);
    assert.equal(validateBookingSchedule(date, '22:15', 60)?.code, 'invalid_time', date);
  }
});

test('direct POST /bookings cannot bypass the launch restriction: validateBookingSchedule rejects it independent of any client-supplied field', () => {
  // create-booking.ts calls validateBookingSchedule(body.bookingDate, body.startTime, ...)
  // unconditionally, before ever touching simulator allocation — there is no code path that skips
  // it, so exercising the function directly with attacker-controlled-looking input is equivalent
  // to exercising the handler's own enforcement.
  clockAt(PRE_LAUNCH_NOON_IST_MS);
  assert.equal(validateBookingSchedule('2026-09-24', '11:00', 15)?.code, 'not_yet_open');
  assert.equal(validateBookingSchedule('2026-09-25', '00:00', 15)?.code, 'invalid_time');
});

test('effectiveOpenTime: normal days keep the usual OPEN_TIME', () => {
  assert.equal(effectiveOpenTime('2026-09-26'), OPEN_TIME);
  assert.equal(effectiveOpenTime('2026-01-01'), OPEN_TIME);
});

test('effectiveOpenTime: the Grand Opening date itself returns GRAND_OPENING_TIME', () => {
  assert.equal(effectiveOpenTime('2026-09-25'), GRAND_OPENING_TIME);
});

test('effectiveOpenTime: a malformed date falls back to OPEN_TIME rather than throwing', () => {
  assert.equal(effectiveOpenTime('not-a-date'), OPEN_TIME);
});

// GET /availability's slot enumeration (backend/src/lib/simulator-allocation.ts's
// computeAvailableSlots) is driven by parseTimeToMinutes(effectiveOpenTime(date)) as its
// openMinutes bound (see availability.ts) — confirms that combination actually yields 15:00 as the
// first minute of the Grand Opening day's bookable window, and 11:00 on every other day.
test('parseTimeToMinutes(effectiveOpenTime(...)) is the 15:00 bound GET /availability enumerates from on launch day', () => {
  assert.equal(parseTimeToMinutes(effectiveOpenTime('2026-09-25')), 15 * 60);
  assert.equal(parseTimeToMinutes(effectiveOpenTime('2026-09-26')), 11 * 60);
  assert.equal(parseTimeToMinutes(CLOSE_TIME), 23 * 60);
});
