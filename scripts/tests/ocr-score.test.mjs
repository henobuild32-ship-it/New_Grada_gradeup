import {test} from 'node:test'
import assert from 'node:assert/strict'
import {scoreFromOcrLine,scoreFromOcrCell,confirmedOcrMarks} from '../../src/lib/ocr-score.ts'
test('Le numérateur, y compris zéro et les décimales, est proposé',()=>{
 for(const [line,want] of [['Alice 15 / 20',15],['| 5 | Mbala | 17,5/20 |',17.5],['B 0 sur 20',0],['16. Alice 12',12],['Élie 7,25',7.25]]) assert.equal(scoreFromOcrLine(line,20),want,line)
})
test('Pas de note automatique ambiguë ou hors barème',()=>{
 for(const line of ['Alice 25 / 20','3. Elise','Éric -4','A 45/50','9/20 15/20','Alice 3 7','Alice /20','Alice 18/11/2026']) assert.equal(scoreFromOcrLine(line,20),undefined,line)
})

test('Une colonne choisie ne prend jamais les chiffres de la colonne voisine',()=>{
 assert.equal(scoreFromOcrLine('Alice 10 | 15/20',20),undefined)
 assert.equal(scoreFromOcrCell('8,5',10),8.5)
 assert.equal(scoreFromOcrCell('0 / 20',20),0)
 for(const value of ['8i5','85','-2','', '8 5','7 / 10','5/20 3','X']) assert.equal(scoreFromOcrCell(value,20),undefined)
})
test('Un import OCR exige une confirmation par élève et par valeur',()=>{
 const row={studentId:'a',score:'8,5',confirmed:true}
 assert.ok(confirmedOcrMarks({a:8.5},[row]))
 for(const rows of [[],[row,row],[{...row,confirmed:false}],[{...row,score:'8'}],[{...row,studentId:'b'}]]) assert.ok(!confirmedOcrMarks({a:8.5},rows))
 assert.ok(!confirmedOcrMarks({a:8.5,b:0},[row]))
})

test('Les dixièmes ne sont proposés que sur choix explicite du professeur',()=>{
 assert.equal(scoreFromOcrCell('75',10),undefined)
 for(const value of ['75','7,5','7.5'])assert.equal(scoreFromOcrCell(value,10,true),7.5)
 for(const value of ['7','7i5','7/5','100','105','-2'])assert.equal(scoreFromOcrCell(value,10,true),undefined)
})
