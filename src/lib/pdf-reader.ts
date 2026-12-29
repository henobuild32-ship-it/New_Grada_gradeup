// Charge le moteur PDF et le canevas natif uniquement pour les PDF.
export async function openSchoolPdf(data: Buffer) {
  // Le worker initialise DOMMatrix et Path2D dans Node avant le chargement de PDF.js.
  const { getData, CanvasFactory } = await import('pdf-parse/worker');
  const { PDFParse } = await import('pdf-parse');
  PDFParse.setWorker(getData());
  return new PDFParse({ data: new Uint8Array(data), CanvasFactory });
}
