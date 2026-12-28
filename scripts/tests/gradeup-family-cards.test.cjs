const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const path = require('node:path');

function load(name) {
  const result = buildSync({
    entryPoints: [path.resolve(__dirname, '../../src/lib', name + '.ts')],
    platform: 'node', format: 'cjs', write: false, bundle: true,
  });
  const mod = { exports: {} };
  new Function('module', 'exports', result.outputFiles[0].text)(mod, mod.exports);
  return mod.exports;
}

const { familyGradeKeys, familyGradeViews } = load('family-grades');
const { validCard, cardDates, cardPayment, paidCard } = load('card-validity');

test('les trimestres du primaire restent distincts des notes de périodes', () => {
  assert.deepEqual(familyGradeViews({cycle:'primaire'}).map(v => v.key), ['P1','P2','P3','1','P4','2','3']);
  assert.deepEqual(familyGradeKeys('1'), ['1','T1']);
  assert.deepEqual(familyGradeKeys('3'), ['3','T3']);
  assert.deepEqual(familyGradeKeys('P3'), ['P3']);
});

test('les deux semestres du secondaire regroupent leurs propres évaluations', () => {
  for (const cycle of ['EB','HUMANITES','secondaire']) {
    assert.deepEqual(familyGradeViews({cycle}).map(v => v.key), ['P1','P2','S1','P3','P4','S2']);
  }
  assert.deepEqual(familyGradeKeys('S1'), ['1','S1','P1','P2','EX1']);
  assert.deepEqual(familyGradeKeys('S2'), ['2','S2','P3','P4','EX2']);
});

test('la carte est valable un an, y compris celle délivrée un 29 février', () => {
  const card = {cardId:'test', ...cardDates(new Date('2024-02-29T10:00:00Z'))};
  assert.equal(card.cardExpiryDate, '2025-02-28');
  assert.equal(validCard(card, '2024-02-28'), false);
  assert.equal(validCard(card, '2024-09-01'), true);
  assert.equal(validCard(card, '2025-02-27'), true);
  assert.equal(validCard(card, '2025-02-28'), false);
});

test('un règlement consommé ne peut pas payer une deuxième émission', () => {
  assert.equal(cardPayment('school', '2026-2027').cardIssuedDate, null);
  assert.deepEqual(paidCard('school'), {
    schoolId:'school', month:'Carte scolaire', status:'paid', currency:'CDF', deletedAt:null,
  });
});
