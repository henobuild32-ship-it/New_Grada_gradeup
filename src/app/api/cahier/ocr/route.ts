import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { openSchoolPdf } from '@/lib/pdf-reader';
import { authenticateRequestActive, AuthError } from '@/lib/auth/authenticate';
import { db } from '@/lib/db';
import { uploadPrivateFile } from '@/lib/storage';

export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const MAX_PDF_PAGES = 5;
const SUPPORTED_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

type OcrLine = { text: string; confidence: number };

function safeFilename(name: string) {
  const basename = name.split(/[\\/]/).pop() || 'cahier';
  return basename.normalize('NFKD').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100) || 'cahier';
}

function textLines(text: string, confidence: number): OcrLine[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => ({ text: line, confidence }));
}

async function recognizeWithTesseract(image: Buffer): Promise<{ text: string; lines: OcrLine[]; confidence: number }> {
  const {createGradeUpWorker} = await import('@/lib/ocr-worker');
  const worker = await createGradeUpWorker();
  try {
    await worker.setParameters({ preserve_interword_spaces: '1', user_defined_dpi: '300' });
    const result = await worker.recognize(image, {}, { blocks: true });
    const blocks = result.data.blocks || [];
    const lines = blocks.flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines.map((line) => ({
      text: line.text.trim(),
      confidence: line.confidence,
    })))).filter((line) => line.text);
    const confidence = result.data.confidence || 0;
    return { text: result.data.text.trim(), lines: lines.length ? lines : textLines(result.data.text, confidence), confidence };
  } finally {
    await worker.terminate();
  }
}

async function recognizeImage(image: Buffer, deadline: number) {
  try {
    const { recognizePaddle } = await import('@/lib/paddle-ocr');
    const result = await recognizePaddle(image, deadline);
    if (result.text) return result;
  } catch (error) {
    if (error instanceof Error && error.message === 'OCR_PAGE_LIMIT') throw error;
    console.warn('[Cahier OCR] Lecture de secours');
  }
  const {default: sharp} = await import('sharp');
  const processed = await sharp(image, { limitInputPixels: 60_000_000 })
    .rotate()
    .flatten({ background: '#ffffff' })
    .extend({top:12,bottom:12,left:12,right:12,background:'#fff'})
    .resize({ width: 1800, height: 2400, fit: 'inside', withoutEnlargement: false })
    .grayscale()
    .normalize()
    .sharpen()
    .png()
    .toBuffer();
  const local = await recognizeWithTesseract(processed);
  return { ...local, provider: 'tesseract' };
}

type PageResult = { text:string; lines:OcrLine[]; confidence:number|null; provider:string };

function nativePage(text: string, provider: string): PageResult {
  const lines = textLines(text,0).map(line => {
    const parts = line.text.replace(/^\||\|$/g,'').split('|');
    return parts.length < 2 ? line : { ...line, cells:parts.map(value => ({text:value.trim(),confidence:0})) };
  });
  return { text, lines, provider, confidence:null };
}

export async function POST(request: NextRequest) {
  try {
    const deadline = Date.now() + 47_000;
    const auth = await authenticateRequestActive(request);
    if (!['TEACHER', 'ADMIN'].includes(auth.role)) {
      return NextResponse.json({ error: 'Accès réservé aux professeurs et administrateurs.' }, { status: 403 });
    }

    const form = await request.formData();
    const file = form.get('file');
    const classId = form.get('classId');
    const courseId = form.get('courseId');
    if (!(file instanceof File) || typeof classId !== 'string' || typeof courseId !== 'string') {
      return NextResponse.json({ error: 'Fichier, classe et matière requis.' }, { status: 400 });
    }
    const isDocx = file.name.toLowerCase().endsWith('.docx') || file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if ((!SUPPORTED_TYPES.has(file.type) && !isDocx) || file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ error: 'Choisissez une image JPEG, PNG, WebP, un PDF ou DOCX de 12 Mo maximum.' }, { status: 400 });
    }

    const course = await db.course.findFirst({
      where: { id: courseId, classId, schoolId: auth.schoolId, deletedAt: null },
      select: { id: true, teacherId: true },
    });
    if (!course || (auth.role === 'TEACHER' && course.teacherId !== auth.userId)) {
      return NextResponse.json({ error: 'Cette classe ou cette matière ne vous est pas attribuée.' }, { status: 403 });
    }

    const original = Buffer.from(await file.arrayBuffer());
    const storedPath = `cahier/${auth.schoolId}/${classId}/${randomUUID()}-${safeFilename(file.name)}`;

    const pages: PageResult[] = [];
    if (isDocx) {
      const {default: mammoth} = await import('mammoth');
      const extracted = await mammoth.extractRawText({ buffer: original });
      pages.push(nativePage(extracted.value.trim(), 'docx-text'));
    } else if (file.type === 'application/pdf') {
      const parser = await openSchoolPdf(original);
      try {
        const info = await parser.getInfo();
        if (info.total > MAX_PDF_PAGES) {
          return NextResponse.json({ error: `Le PDF contient ${info.total} pages. Limite : ${MAX_PDF_PAGES} pages par import.` }, { status: 400 });
        }
        const pdfText = await parser.getText({ cellSeparator: ' | ', lineEnforce: true });
        for (const page of pdfText.pages) {
          const text = page.text.trim();
          if (text) {
            pages.push(nativePage(text, 'pdf-text'));
          } else {
            const scan = await parser.getScreenshot({ partial:[page.num], desiredWidth:1600, imageBuffer:true, imageDataUrl:false });
            if (!scan.pages[0]) throw new Error('Missing PDF page');
            pages.push(await recognizeImage(Buffer.from(scan.pages[0].data), deadline));
          }
        }
      } finally {
        await parser.destroy();
      }
    } else {
      pages.push(await recognizeImage(original, deadline));
    }

    const text = pages.map(page => page.text).filter(Boolean).join('\n\n');
    if (!text) return NextResponse.json({ error:'Aucun texte reconnu. Essayez une photo plus nette ou saisissez les notes manuellement.' }, {status:422});
    const lines = pages.flatMap(page => page.lines);
    if (lines.length > 500) throw new Error('OCR_PAGE_LIMIT');
    const provider = [...new Set(pages.map(page => page.provider))].join(' + ');
    const confidences = pages.flatMap(page => page.confidence === null ? [] : [page.confidence]);
    const confidence = confidences.length ? confidences.reduce((sum,n) => sum+n,0)/confidences.length : null;
    const warning = [
      pages.some(page => !page.text) ? 'Certaines pages n’ont pas pu être lues.' : '',
      provider.includes('tesseract') ? 'Lecture de secours.' : '',
      'Comparez chaque ligne avec le document. Une virgule, un chiffre ou une rature peuvent être mal lus.',
    ].filter(Boolean).join(' ');
    await uploadPrivateFile(original, storedPath, file.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    return NextResponse.json({
      text: text.slice(0, 30_000),
      lines,
      confidence: confidence === null ? null : Math.round(confidence * 10) / 10,
      provider,
      warning,
      sourceDocumentPath: storedPath,
      sourceDocumentName: safeFilename(file.name),
    });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    const message = error instanceof Error ? error.message : 'Échec de l’import OCR.';
    if (message === 'OCR_PAGE_LIMIT') return NextResponse.json({ error: 'Page trop dense. Importez une partie du tableau à la fois.' }, { status: 422 });
    console.error('[Cahier OCR] import failed:', message);
    return NextResponse.json({ error: message.includes('service OCR') || message.includes('securely') || message.includes('storage') ? message : 'L’import OCR a échoué. Vérifiez le fichier puis réessayez.' }, { status: 500 });
  }
}
