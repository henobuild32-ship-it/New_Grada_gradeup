import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import * as ort from 'onnxruntime-web';

type Box = { left: number; top: number; width: number; height: number };
type Cell = { text: string; confidence: number };
type Page = { data: Buffer; width: number; height: number };

ort.env.wasm.numThreads = 1;
const directory = join(process.cwd(), 'models', 'ppocr');

async function loadModels() {
  const load = async (name: string) => ort.InferenceSession.create(
    new Uint8Array(await readFile(join(directory, name))),
    { executionProviders: ['wasm'], logSeverityLevel: 3 },
  );
  const keys = ['', ...JSON.parse(await readFile(join(directory, 'latin.json'), 'utf8')), ' '];
  return { keys, rec: await load('latin.onnx'), det: await load('det.onnx') };
}
let cached: ReturnType<typeof loadModels> | undefined;
function models() {
  return cached ??= loadModels().catch(error => { cached = undefined; throw error; });
}

// Paddle's two networks expect BGR, channels first, with different input normalizations.
function input(pixels: Buffer, target: Float32Array, offset: number, w: number, h: number, stride: number, detect: boolean) {
  for (let c = 0; c < 3; c++) {
    const mean = detect ? [0.485, 0.456, 0.406][c] : 0.5;
    const scale = detect ? [0.229, 0.224, 0.225][c] : 0.5;
    for (let y = 0; y < h; y++) {
      let k = offset + (c * h + y) * stride;
      for (let x = 0; x < w; x++) {
        target[k++] = (pixels[3 * (y * w + x) + 2 - c] / 255 - mean) / scale;
      }
    }
  }
}

async function infer(session: ort.InferenceSession, data: Float32Array, dims: number[]) {
  const tensor = new ort.Tensor('float32', data, dims);
  const output = await session.run({ [session.inputNames[0]]: tensor });
  return output[session.outputNames[0]];
}

async function readCells(images: Page[], deadline: number) {
  const { rec, keys } = await models();
  const queue = images.map((image, index) => ({
    ...image, index, w: Math.min(960, Math.max(8, Math.ceil(image.width * 48 / image.height))),
  })).sort((a,b) => a.w - b.w);
  const result: Cell[] = [];
  for (let i = 0; i < queue.length; i += 6) {
    if (Date.now() > deadline) throw new Error('OCR_PAGE_LIMIT');
    const batch = queue.slice(i, i + 6);
    const stride = Math.max(64, Math.ceil(batch[batch.length - 1].w / 32) * 32);
    const size = stride * 48 * 3;
    const data = new Float32Array(batch.length * size);
    for (const [j, image] of batch.entries()) {
      const raw = { width: image.width, height: image.height, channels: 3 as const };
      const pixels = await sharp(image.data, { raw }).resize(image.w, 48, { fit: 'fill' }).raw().toBuffer();
      input(pixels, data, j * size, image.w, 48, stride, false);
    }
    const out = await infer(rec, data, [batch.length, 3, 48, stride]);
    const [, steps, classes] = out.dims;
    if (classes !== keys.length) throw new Error('Incompatible OCR alphabet');
    const scores = out.data as Float32Array;
    // CTC: collapse consecutive repeats, but retain repeats separated by a blank.
    for (const [j, image] of batch.entries()) {
      let text = '', previous = 0, sum = 0, count = 0;
      for (let t = 0; t < steps; t++) {
        const start = (j * steps + t) * classes;
        let best = 0;
        for (let n = 1; n < classes; n++) if (scores[start+n] > scores[start+best]) best = n;
        if (best && previous !== best) {
          text += keys[best];
          sum += scores[start+best];
          count++;
        }
        previous = best;
      }
      result[image.index] = { text: text.trim(), confidence: count ? Math.round(sum * 100 / count) : 0 };
    }
  }
  return result;
}

function crop(page: Page, box: Box): Page {
  const { left, top, width, height } = box;
  const data = Buffer.allocUnsafe(width * height * 3);
  for (let row = 0; row < height; row++) {
    const offset = ((top + row) * page.width + left) * 3;
    page.data.copy(data, row * width * 3, offset, offset + width * 3);
  }
  return { data, width, height };
}

// Long dark rules, grouped by thickness. Only use a grid when both axes are present.
function grid(page: Page) {
  const { data, width, height } = page;
  const vertical = new Int32Array(width), horizontal = new Int32Array(height);
  for (let i = 0; i < width * height; i++) {
    if (data[i*3] + data[i*3+1] + data[i*3+2] < 540) {
      vertical[i % width]++;
      horizontal[Math.floor(i / width)]++;
    }
  }
  function rules(values: Int32Array, min: number) {
    const lines: number[] = [];
    for (let k = 0; k < values.length; k++) {
      if (values[k] < min) continue;
      const start = k;
      while (values[k+1] >= min) k++;
      if (start > 1 && k < values.length - 2) lines.push(Math.round((start + k) / 2));
    }
    return lines;
  }
  const xs = rules(vertical, height * .38), ys = rules(horizontal, width * .45);
  if (xs.length < 3 || ys.length < 3 || xs.length > 40 || ys.length > 200) return;
  if (xs[0] > width * .08 || xs[xs.length-1] < width * .92) return;
  const rows: Box[][] = [];
  for (let j = 1; j < ys.length; j++) {
    const row: Box[] = [];
    for (let k = 1; k < xs.length; k++) {
      const width = xs[k] - xs[k-1], height = ys[j] - ys[j-1];
      if (width < 12 || height < 12) return;
      const margin = Math.max(2, Math.round(Math.min(width,height) * .05));
      row.push({ left: xs[k-1] + margin, top: ys[j-1] + margin, width: width-2*margin, height: height-2*margin });
    }
    rows.push(row);
  }
  return rows;
}

function hasInk({ data, width, height }: Page) {
  let count = 0, across = 0;
  for (let y = 0; y < height; y++) {
    let dark = 0;
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 3;
      if (data[p] + data[p+1] + data[p+2] < 570) dark++;
    }
    count += dark;
    if (dark > width * .85 && y > height * .25 && y < height * .75) across++;
  }
  // A horizontal strike through a zero must not turn absence into a mark.
  return !across && count >= width * height * .008;
}

async function detect(page: Page) {
  const { det } = await models();
  const scale = Math.min(960 / Math.max(page.width,page.height), 2);
  const dim = (n: number) => Math.max(32, Math.round(n * scale / 32) * 32);
  const w = dim(page.width), h = dim(page.height);
  const raw = { width: page.width, height: page.height, channels: 3 as const };
  const pixels = await sharp(page.data, { raw }).resize(w,h,{fit:'fill'}).raw().toBuffer();
  const data = new Float32Array(w*h*3);
  input(pixels, data, 0, w, h, w, true);
  const mask = (await infer(det, data, [1,3,h,w])).data as Float32Array;
  const boxes: Box[] = [];
  const queue = new Int32Array(w*h);
  const seen = new Uint8Array(w*h);
  // Connected regions of the probability map. Expand back to the edges of the glyphs.
  for (let k = 0; k < w*h; k++) {
    if (seen[k] || mask[k] < .3) continue;
    let end = 1, sum = 0, l = w, r = 0, t = h, b = 0;
    queue[0] = k;
    seen[k] = 1;
    for (let i = 0; i < end; i++) {
      const pos = queue[i], x = pos % w, y = Math.floor(pos / w);
      sum += mask[pos];
      l = Math.min(l,x); r = Math.max(r,x); t = Math.min(t,y); b = Math.max(b,y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const n = pos + dy*w + dx;
        if (x+dx < 0 || x+dx >= w || n < 0 || n >= w*h || seen[n] || mask[n] < .3) continue;
        seen[n] = 1;
        queue[end++] = n;
      }
    }
    if (end < 8 || sum / end < .5 || b-t < 2 || r-l < 2) continue;
    const pad = 1 + .75*(r-l)*(b-t)/(r-l+b-t);
    const left = Math.max(0, Math.floor((l-pad)*page.width/w));
    const top = Math.max(0, Math.floor((t-pad)*page.height/h));
    const width = Math.min(page.width,Math.ceil((r+pad)*page.width/w)) - left;
    const height = Math.min(page.height,Math.ceil((b+pad)*page.height/h)) - top;
    boxes.push({ left, top, width, height });
    if (boxes.length > 400) throw new Error('OCR_PAGE_LIMIT');
  }
  const mid = (a: Box) => a.top + a.height/2;
  const rows: Box[][] = [];
  for (const box of boxes.sort((a,b) => mid(a)-mid(b))) {
    const row = rows[rows.length-1];
    if (!row || mid(box) - mid(row[0]) > .45*Math.min(box.height,row[0].height)) rows.push([box]);
    else row.push(box);
  }
  return rows.map(row => row.sort((a,b) => a.left-b.left));
}

export async function recognizePaddle(image: Buffer, deadline = Date.now() + 45_000) {
  const {data,info} = await sharp(image, {limitInputPixels:60_000_000})
    .rotate().flatten({background:'#fff'}).toColourspace('srgb')
    .resize(2048,2560,{fit:'inside',withoutEnlargement:true})
    .normalize().raw().toBuffer({resolveWithObject:true});
  const page = {data, width:info.width, height:info.height};
  const table = grid(page);
  const rows = table || await detect(page);
  if (rows.flat().reduce((n,box) => n + box.width*box.height,0) > page.width * page.height * 3) throw new Error('OCR_PAGE_LIMIT');
  const patches: Page[] = [];
  const indexes = rows.map(row => row.map(box => {
    const patch = crop(page,box);
    if (table && !hasInk(patch)) return -1;
    return patches.push(patch)-1;
  }));
  if (patches.length > 400) throw new Error('OCR_PAGE_LIMIT');
  const values = await readCells(patches, deadline);
  const lines = indexes.map((row, i) => {
    const cells = row.map(index => values[index] || {text:'', confidence:0});
    const text = cells.map(cell => cell.text).join(table ? ' | ' : ' ').trim();
    const filled = cells.filter(cell => cell.text);
    const confidence = filled.length ? Math.min(...filled.map(c => c.confidence)) : 0;
    const top = Math.min(...rows[i].map(b => b.top)) / page.height;
    const bottom = Math.max(...rows[i].map(b => b.top+b.height)) / page.height;
    return {text,confidence,top,bottom,cells: table ? cells : undefined};
  }).filter(line => /[\p{L}\d]/u.test(line.text));
  const confidence = lines.reduce((sum,line) => sum + line.confidence,0) / Math.max(lines.length,1);
  return {lines,confidence,text:lines.map(line => line.text).join('\n'), provider:'paddleocr-v5'};
}
