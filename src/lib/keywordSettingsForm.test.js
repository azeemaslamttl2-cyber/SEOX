import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NUMBER_FIELDS, MAX_BRANDS, MAX_BRAND_LEN, settingsToForm, formToSettings, validateKeywordSettings,
  normalizeBrandList, addBrand, isFormChanged, changedKeys,
} from './keywordSettingsForm.js';

const server = {
  brandVariations: ['Acme'], lowHangingMinPosition: 4, lowHangingMaxPosition: 20, minImpressions: 50,
  lostMinPrevImpressions: 50, lostConfirmChecks: 2, declinePct: 50, visibleMinScore: 60, partialMinScore: 40,
  defaultLimit: 10, aiBatchesPerRun: 3, description: 'x',
};

test('settingsToForm -> formToSettings round trips numbers and drops description', () => {
  const form = settingsToForm(server);
  assert.equal(form.lowHangingMinPosition, '4');
  assert.deepEqual(form.brandVariations, ['Acme']);
  const out = formToSettings(form);
  assert.equal(out.lowHangingMinPosition, 4);
  assert.equal(typeof out.defaultLimit, 'number');
  assert.equal('description' in out, false);
  assert.deepEqual(out.brandVariations, ['Acme']);
});

test('settingsToForm tolerates missing settings', () => {
  const f = settingsToForm(null);
  assert.deepEqual(f.brandVariations, []);
  assert.equal(f.defaultLimit, '10');
});

test('valid default form has no errors', () => {
  assert.deepEqual(validateKeywordSettings(settingsToForm(server)), { ok: true, errors: {} });
});

test('number bounds mirror the server', () => {
  const bad = (k, v) => validateKeywordSettings({ ...settingsToForm(server), [k]: v });
  assert.ok(bad('lowHangingMinPosition', '0').errors.lowHangingMinPosition);
  assert.ok(bad('lowHangingMaxPosition', '101').errors.lowHangingMaxPosition);
  assert.ok(bad('minImpressions', '-1').errors.minImpressions);
  assert.ok(bad('minImpressions', '1.5').errors.minImpressions);
  assert.ok(bad('minImpressions', '').errors.minImpressions);
  assert.ok(bad('minImpressions', 'abc').errors.minImpressions);
  assert.ok(bad('lostConfirmChecks', '0').errors.lostConfirmChecks);
  assert.ok(bad('lostConfirmChecks', '31').errors.lostConfirmChecks);
  assert.ok(bad('declinePct', '101').errors.declinePct);
  assert.ok(bad('visibleMinScore', '101').errors.visibleMinScore);
  assert.ok(bad('defaultLimit', '4').errors.defaultLimit);
  assert.ok(bad('defaultLimit', '51').errors.defaultLimit);
  assert.ok(bad('aiBatchesPerRun', '21').errors.aiBatchesPerRun);
  assert.equal(bad('aiBatchesPerRun', '0').ok, true);
  assert.equal(bad('defaultLimit', '50').ok, true);
  assert.equal(bad('minImpressions', '0').ok, true);
  assert.equal(Object.keys(NUMBER_FIELDS).length, 10);
});

test('min position must be less than max position (merged form values)', () => {
  const f = { ...settingsToForm(server), lowHangingMinPosition: '30' };
  const r = validateKeywordSettings(f);
  assert.equal(r.ok, false);
  assert.match(r.errors.lowHangingMinPosition, /less than/);
  assert.equal(validateKeywordSettings({ ...f, lowHangingMaxPosition: '40' }).ok, true);
  assert.equal(validateKeywordSettings({ ...f, lowHangingMinPosition: '20' }).ok, false);
});

test('brand list: trim, de-dupe case-insensitively, limits', () => {
  assert.deepEqual(normalizeBrandList(['  Acme ', 'acme', '', 'Beta']), ['Acme', 'Beta']);
  assert.deepEqual(addBrand(['Acme'], '  ACME '), ['Acme']);
  assert.deepEqual(addBrand(['Acme'], ' Beta '), ['Acme', 'Beta']);
  const long = 'x'.repeat(MAX_BRAND_LEN + 1);
  const f = { ...settingsToForm(server), brandVariations: [long] };
  assert.ok(validateKeywordSettings(f).errors.brandVariations);
  const many = Array.from({ length: MAX_BRANDS + 1 }, (_, i) => `b${i}`);
  assert.ok(validateKeywordSettings({ ...settingsToForm(server), brandVariations: many }).errors.brandVariations);
  assert.equal(validateKeywordSettings({ ...settingsToForm(server), brandVariations: many.slice(0, MAX_BRANDS) }).ok, true);
});

test('changed detection compares against server settings', () => {
  const form = settingsToForm(server);
  assert.equal(isFormChanged(form, server), false);
  assert.deepEqual(changedKeys(form, server), []);
  const f2 = { ...form, declinePct: '40', brandVariations: ['Acme', 'Beta'] };
  assert.equal(isFormChanged(f2, server), true);
  assert.deepEqual(changedKeys(f2, server).sort(), ['brandVariations', 'declinePct']);
});

test('save payload has real numbers for every numeric field and a string array for brands', () => {
  const payload = formToSettings({ ...settingsToForm(server), defaultLimit: ' 25 ', declinePct: '40' });
  for (const key of Object.keys(NUMBER_FIELDS)) assert.equal(typeof payload[key], 'number', key);
  assert.equal(payload.defaultLimit, 25);
  assert.ok(payload.brandVariations.every((b) => typeof b === 'string'));
});
