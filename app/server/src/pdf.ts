// Takes the printed words out of a PDF, with unpdf (Mozilla's PDF.js). Nothing is
// written anywhere and scripts inside a PDF are never run.
import type { PdfRead, PdfWord } from "../../client/src/statement";

/** The printed words of a PDF. Throws nothing for a protected file: the
 *  problem comes back instead, so the page can ask for the password. */
export async function pdfWords(bytes: Uint8Array, password?: string): Promise<PdfRead> {
  const { getDocument } = await import("unpdf/pdfjs");
  const task = getDocument({ data: bytes.slice(), password, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 } as Parameters<typeof getDocument>[0]);
  try {
    const doc = await task.promise;
    const words: PdfWord[] = [];
    for (let p = 1; p <= Math.min(doc.numPages, 100); p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      for (const it of content.items) {
        if (!("str" in it) || it.str.trim() === "") continue;
        const t = it.transform as number[];
        words.push({ text: it.str, x0: t[4]!, x1: t[4]! + it.width, y: t[5]!, page: p, size: Math.hypot(t[2]!, t[3]!) || it.height || 10 });
      }
    }
    return { words, problem: words.length < 5 ? "scanned" : "" };
  } catch (e) {
    const err = e as { name?: string; code?: number };
    if (err.name === "PasswordException") return { words: [], problem: err.code === 2 ? "wrong-password" : "password" };
    throw new Error("That PDF is damaged or isn't a real PDF. Try downloading it again.");
  } finally {
    await task.destroy();
  }
}
