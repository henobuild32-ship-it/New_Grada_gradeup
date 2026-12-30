import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { recognizePaddle } from '../../src/lib/paddle-ocr.ts'
import { scoreFromOcrCell } from '../../src/lib/ocr-score.ts'

const png = body => sharp(Buffer.from('<svg width="840" height="360" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="white"/>'+body+'</svg>')).png().toBuffer()
test('Reconnaissance sans API externe, lignes et notes imprimées', async () => {
  const result = await recognizePaddle(await png('<text x="50" y="100" font-size="54">Alice 15 / 20</text><text x="50" y="200" font-size="54">Marc 13 / 20</text>'))
  assert.equal(result.provider, 'paddleocr-v5')
  assert.match(result.text, /Alice\s*15\s*\/\s*20\s*\nMarc\s*13\s*\/\s*20/i)
})
test('Une case vide et une case barrée ne décalent pas les autres notes', async () => {
  const result = await recognizePaddle(await png(
    '<path d="M25 25H815V325H25Z M25 125H815 M25 225H815 M475 25V325 M645 25V325 M475 278H645" fill="none" stroke="black" stroke-width="3"/>'+
    '<g font-size="60"><text x="110" y="95">Alice</text><text x="110" y="195">Marc</text><text x="110" y="295">Paul</text><text x="695" y="95">15</text><text x="515" y="195">12</text><text x="515" y="295">0</text></g>'))
  const cells = result.lines.map(l=>l.cells?.map(cell=>scoreFromOcrCell(cell.text,20)))
  assert.deepEqual(cells, [[undefined,undefined,15],[undefined,12,undefined],[undefined,undefined,undefined]])
})
