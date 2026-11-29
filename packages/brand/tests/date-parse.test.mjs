import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDate, formatDate, parseTime, stepTime, todayInZone, dateProblem } from '../react/date-parse.ts';

test('typed dates refuse rollover and two-digit years', () => {
  for (const text of ['31/02/2026', '29/02/2025', '14/10/26', '141026', '14 Oct 26', '00/10/2026', '14/13/2026']) assert.equal(parseDate(text), null, text);
  for (const text of ['14/10/2026', '14.10.2026', '14102026', '14 Oct 2026', '2026-10-14']) assert.equal(parseDate(text), '2026-10-14', text);
  assert.equal(parseDate('  '), '');
  assert.equal(parseDate('29/02/2024'), '2024-02-29');
});
test('instance formats round trip ISO dates, including leap days', () => {
  for (const format of ['dd/mm/yyyy', 'DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'D MMM YYYY']) {
    for (const iso of ['2024-02-29', '2026-12-31', '2000-01-01']) assert.equal(parseDate(formatDate(iso, format), format), iso);
  }
  assert.equal(formatDate('2026-10-14', 'MM/DD/YYYY'), '10/14/2026');
  assert.equal(formatDate('invalid'), '');
  assert.equal(dateProblem('2026-10-13', undefined, '2026-10-14'), 'Choose a date on or after 14/10/2026');
});
test('24-hour time parsing, stepping and clamping', () => {
  assert.equal(parseTime('9:05'), '09:05');
  assert.equal(parseTime('0905'), '09:05');
  for (const bad of ['24:00', '12:60', '9pm', '9:5']) assert.equal(parseTime(bad), null);
  assert.equal(stepTime('09:00', 1, { step: 15 }), '09:15');
  assert.equal(stepTime('23:55', 1, { step: 15 }), '23:59');
  assert.equal(stepTime('00:05', -1, { step: 15 }), '00:00');
  assert.equal(stepTime('09:15', -1, { step: 30, min: '09:00' }), '09:00');
  assert.equal(stepTime('17:50', 1, { step: 30, max: '18:00' }), '18:00');
  assert.equal(stepTime('', 1, { min: '08:00' }), '08:00');
});
test('today uses the supplied business zone across midnight and DST', () => {
  const instant = new Date('2026-10-15T00:30:00Z');
  assert.equal(todayInZone('Europe/London', instant), '2026-10-15');
  assert.equal(todayInZone('America/Los_Angeles', instant), '2026-10-14');
  assert.equal(todayInZone('Pacific/Kiritimati', new Date('2026-12-31T12:00:00Z')), '2027-01-01');
  assert.equal(todayInZone('Europe/London', new Date('2026-03-29T23:30:00Z')), '2026-03-30');
});

test('date bounds are inclusive and format errors show the instance format', () => {
  assert.equal(dateProblem('14/10/2026', undefined, '2026-10-14', '2026-10-14'), '');
  assert.equal(dateProblem('15/10/2026', undefined, undefined, '2026-10-14'), 'Choose a date on or before 14/10/2026');
  assert.equal(dateProblem('14/10/26'), 'Use a date like 14/10/2026');
  assert.equal(dateProblem('wrong', 'MM/DD/YYYY'), 'Use a date like 10/14/2026');
  assert.equal(parseDate('2026-02-30'), null);
  assert.equal(parseDate('2026-10-14'), '2026-10-14');
});
