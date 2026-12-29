import {test} from 'node:test'
import assert from 'node:assert/strict'
import {scoreFromOcrLine} from '../../src/lib/ocr-score.ts'
test('Le numérateur, y compris zéro et les décimales, est proposé',()=>{
 for(const [line,want] of [['Alice 15 / 20',15],['| 5 | Mbala | 17,5/20 |',17.5],['B 0 sur 20',0],['16. Alice 12',12],['Élie 7,25',7.25]]) assert.equal(scoreFromOcrLine(line,20),want,line)
})
test('Pas de note automatique ambiguë ou hors barème',()=>{
 for(const line of ['Alice 25 / 20','3. Elise','Éric -4','A 45/50','9/20 15/20','Alice 3 7','Alice /20','Alice 18/11/2026']) assert.equal(scoreFromOcrLine(line,20),undefined,line)
})
