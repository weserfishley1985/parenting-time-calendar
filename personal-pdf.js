'use strict';

window.PersonalPDF = (() => {
  const maxBytes = 15 * 1024 * 1024;
  const maxPages = 350;
  const maxCharacters = 1_500_000;

  async function read(file) {
    if (!file || file.size === 0 || file.size > maxBytes) {
      throw new Error('Choose a PDF up to 15 MB.');
    }
    const signature = await file.slice(0, 1024).text();
    if (!signature.includes('%PDF-')) throw new Error('Choose a PDF document.');
    const pdfjs = await import('./pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.mjs', document.baseURI).href;
    const task = pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      isEvalSupported: false, useSystemFonts: false, disableFontFace: true,
      useWorkerFetch: false, stopAtErrors: true, verbosity: 0
    });
    try {
      const pdf = await task.promise;
      if (pdf.numPages > maxPages) throw new Error('Choose a document with 350 pages or fewer.');
      const pages = [];
      let characters = 0;
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        const parts = [];
        for (const item of content.items) {
          if (typeof item.str !== 'string') continue;
          parts.push(item.str, item.hasEOL ? '\n' : ' ');
          characters += item.str.length + 1;
          if (characters > maxCharacters) throw new Error('The document is too large to review in this browser.');
        }
        pages.push({ page: pageNumber, text: parts.join('').trim() });
        page.cleanup();
      }
      if (!pages.some(p => /\p{L}{2}/u.test(p.text))) {
        throw new Error('This PDF has no readable text layer. Upload a searchable PDF or a copy processed with OCR.');
      }
      return pages;
    } catch (error) {
      if (error.name === 'PasswordException') {
        throw new Error('This PDF is password-protected. Choose an unlocked copy you have permission to use.');
      }
      if (['InvalidPDFException', 'UnknownErrorException', 'FormatError'].includes(error.name)) {
        throw new Error('This PDF could not be read. Export a searchable PDF and try again.');
      }
      throw error;
    } finally {
      await task.destroy();
    }
  }
  return Object.freeze({ read });
})();
