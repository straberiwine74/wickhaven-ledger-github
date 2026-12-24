import test from 'node:test';
import assert from 'node:assert/strict';
import { registrationInput, adjustmentInput, staffAllowed } from '../src/admin.js';

test('registration accepts prefix-only and paired or suffix-only brackets', () => {
  assert.equal(registrationInput('Ryder','R:').prefix,'R:');
  assert.equal(registrationInput('Lyra','[',']').suffix,']');
  assert.equal(registrationInput('Other','',')').suffix,')');
  assert.throws(() => registrationInput('Bad','',''), /nonempty/);
  assert.throws(() => registrationInput('Bad','R:\n'), /line breaks/);
});
test('adjustments validate calendar dates, future dates, delta and reasons', () => {
  assert.equal(adjustmentInput(-1,'2026-10-31','Correct test credit','2026-10-31').delta,-1);
  for (const date of ['2026-02-30','2026-11-01','10/31/2026']) assert.throws(() => adjustmentInput(1,date,'Correction','2026-10-31'));
  for (const delta of [0,5,-5,1.5]) assert.throws(() => adjustmentInput(delta,'2026-10-31','Correction','2026-10-31'));
  assert.throws(() => adjustmentInput(1,'2026-10-31','x','2026-10-31'));
});
test('staff authorization needs administrator or an explicitly configured role', () => {
  const member = (admin,roles) => ({ permissions: { has: () => admin }, roles: { cache: new Map(roles.map(r => [r,true])) } });
  assert.equal(staffAllowed(member(false,['player']),['mod']),false);
  assert.equal(staffAllowed(member(false,['mod']),['mod']),true);
  assert.equal(staffAllowed(member(true,[])),true);
});
