// Reading documents with no outside tools (what Windows and Linux use): hand-built PDF, Word, OpenDocument, EPUB and
// RTF files, an encrypted PDF, and, on a Mac, files made by Apple's tools checked against PDFKit/textutil.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { pdfText, docxText, odtText, epubText, rtfText, readZip, documentText, legacyDocText } from '../engine/docread.ts';
import { extractText } from '../engine/extract.ts';

/** Assemble a PDF from object bodies (1-based), with a correct xref table. */
function buildPdf(objs: (string | Buffer)[], trailerExtra = ''): Buffer {
  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offs: number[] = [];
  let len = parts[0].length;
  objs.forEach((o, i) => {
    offs.push(len);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.isBuffer(o) ? o : Buffer.from(o, 'latin1'), Buffer.from('\nendobj\n')]);
    parts.push(b);
    len += b.length;
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R ${trailerExtra}>>\nstartxref\n${len}\n%%EOF\n`;
  parts.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(parts);
}
const stream = (dict: string, data: Buffer) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream')]);

test('PDF: lines, word gaps from glyph widths, kerning that is not a space', () => {
  const widths = Array(95).fill(500).join(' ');
  const content = Buffer.from(
    [
      'BT /F1 12 Tf 72 720 Td (Hello) Tj ( world) Tj',
      '0 -16 Td [(Ker) -20 (ning) -40 ( stays)] TJ', // small kerning: no extra space
      '0 -16 Td [(Gap) -600 (here)] TJ', // a big gap: a space
      '0 -16 Td (Caf\\351 \\(fine\\)) Tj', // octal escape, escaped parens
      'ET',
    ].join('\n'),
  );
  const pdf = buildPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    stream('/Filter /FlateDecode', zlib.deflateSync(content)),
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 126 /Widths [${widths}] >>`,
  ]);
  assert.equal(pdfText(pdf), 'Hello world\nKerning stays\nGap here\nCafé (fine)');
});

test('PDF: Type0 font with a ToUnicode map, page in an object stream, two pages in order', () => {
  const cmap = Buffer.from('/CIDInit /ProcSet findresource begin\nbegincmap\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n2 beginbfchar <0001> <0048> <0002> <0069> endbfchar\n1 beginbfrange <0010> <0012> <0410> endbfrange\nendcmap end');
  const page = (n: number) => `<< /Type /Page /Parent 2 0 R /Contents ${n} 0 R /Resources << /Font << /F1 6 0 R >> >> >>`;
  // object 3 (page 1) lives in an object stream (object 9)
  const objstmBody = `${page(4)}`;
  const objstm = stream(`/Type /ObjStm /N 1 /First 5 /Filter /FlateDecode`, zlib.deflateSync(Buffer.from(`3 0  ${objstmBody}`)));
  const pdf = buildPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 >>',
    '<< /Placeholder true >>', // superseded by the object stream copy below? no: a direct object wins, so keep it absent
    stream('', Buffer.from('BT /F1 10 Tf 0 0 Td <00010002> Tj ET')),
    stream('', Buffer.from('BT /F1 10 Tf 0 0 Td <001000110012> Tj ET')),
    '<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /DescendantFonts [7 0 R] /ToUnicode 10 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /DW 600 /W [1 [700 300]] >>',
    page(5),
    objstm,
    stream('', cmap),
  ]
    // drop the placeholder: object 3 must come from the object stream
    .map((o, i) => (i === 2 ? '<< >>' : o)));
  // with object 3 present as an empty direct object the object stream copy must not override it, so build without it
  const text = pdfText(buildPdfWithout(pdf));
  assert.equal(text, 'Hi\n\nАБВ');
});
/** Remove "3 0 obj … endobj" so that object 3 exists only in the object stream. */
function buildPdfWithout(pdf: Buffer): Buffer {
  const s = pdf.toString('latin1');
  return Buffer.from(s.replace(/\n3 0 obj\n<< >>\nendobj\n/, '\n'), 'latin1');
}

test('PDF: RC4 encryption with an empty user password opens; a real password is reported', () => {
  const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
  const md5 = (...b: Buffer[]) => crypto.createHash('md5').update(Buffer.concat(b)).digest();
  const rc4 = (key: Buffer, data: Buffer) => {
    const S = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 0, j = 0; i < 256; i++) {
      j = (j + S[i] + key[i % key.length]) & 255;
      [S[i], S[j]] = [S[j], S[i]];
    }
    const out = Buffer.alloc(data.length);
    for (let k = 0, i = 0, j = 0; k < data.length; k++) {
      i = (i + 1) & 255;
      j = (j + S[i]) & 255;
      [S[i], S[j]] = [S[j], S[i]];
      out[k] = data[k] ^ S[(S[i] + S[j]) & 255];
    }
    return out;
  };
  const O = crypto.randomBytes(32);
  const id = crypto.randomBytes(16);
  const P = -3904;
  const p = Buffer.alloc(4);
  p.writeInt32LE(P);
  let key = md5(PAD, O, p, id);
  for (let i = 0; i < 50; i++) key = md5(key.subarray(0, 16));
  key = key.subarray(0, 16);
  let u = rc4(key, md5(PAD, id));
  for (let i = 1; i <= 19; i++) u = rc4(Buffer.from(key.map((b) => b ^ i)), u);
  const U = Buffer.concat([u, Buffer.alloc(16)]);
  const objKey = (num: number) => md5(key, Buffer.from([num, 0, 0, 0, 0])).subarray(0, 16);
  const content = rc4(objKey(4), zlib.deflateSync(Buffer.from('BT /F1 12 Tf 72 700 Td (Secret but readable) Tj ET')));
  const make = (Ubytes: Buffer) =>
    buildPdf(
      [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        stream('/Filter /FlateDecode', content),
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        `<< /Filter /Standard /V 2 /R 3 /Length 128 /P ${P} /O <${O.toString('hex')}> /U <${Ubytes.toString('hex')}> >>`,
      ],
      `/Encrypt 6 0 R /ID [<${id.toString('hex')}> <${id.toString('hex')}>] `,
    );
  assert.equal(pdfText(make(U)), 'Secret but readable');
  assert.throws(() => pdfText(make(crypto.randomBytes(32))), /password/);
});

test('PDF: broken input fails cleanly', () => {
  assert.throws(() => pdfText(Buffer.from('not a pdf')), /not a PDF/);
  assert.equal(pdfText(Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n')), '');
  const truncated = buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Contents 4 0 R >>', stream('/Filter /FlateDecode', zlib.deflateSync(Buffer.from('BT (Partial text here) Tj ET')).subarray(0, 20))]);
  assert.doesNotThrow(() => pdfText(truncated));
});

/** A minimal zip writer (deflate). */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const data = zlib.deflateRawSync(raw);
    const n = Buffer.from(name);
    const crc = zlib.crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(off, 42);
    locals.push(lh, n, data);
    centrals.push(ch, n);
    off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('Word, OpenDocument, EPUB, RTF', () => {
  const docx = zip({
    '[Content_Types].xml': '<Types/>',
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Quarterly &amp; annual</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve">report </w:t></w:r></w:p><w:p><w:r><w:instrText> PAGE </w:instrText><w:t>Line two</w:t><w:br/><w:t>after a break</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
  });
  const t = docxText(docx);
  assert.match(t, /^Quarterly & annual\treport/);
  assert.match(t, /Line two\nafter a break/);
  assert.match(t, /A1/);
  assert.doesNotMatch(t, /PAGE/);
  assert.equal(documentText('Report.DOCX', docx), t);
  assert.equal(readZip(docx).size, 2);

  const odt = zip({ mimetype: 'application/vnd.oasis.opendocument.text', 'content.xml': '<office:document-content><office:body><office:text><text:h>Title</text:h><text:p>One<text:s text:c="3"/>two<text:tab/>three</text:p></office:text></office:body></office:document-content>' });
  assert.equal(odtText(odt), 'Title\nOne   two\tthree');

  const epub = zip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>',
    'OEBPS/book.opf': '<package><manifest><item id="c2" href="ch2.xhtml"/><item id="c1" href="ch1.xhtml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>',
    'OEBPS/ch1.xhtml': '<html><head><title>x</title><style>p{}</style></head><body><h1>Chapter 1</h1><p>It began.</p></body></html>',
    'OEBPS/ch2.xhtml': '<html><body><h1>Chapter 2</h1><p>It ended &mdash; or did it&#x3F;</p></body></html>',
  });
  const e = epubText(epub);
  assert.ok(e.indexOf('Chapter 1') < e.indexOf('Chapter 2'));
  assert.match(e, /did it\?/);

  const rtf = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times;}}{\colortbl;\red0\green0\blue0;}{\*\generator Test;}\f0 Hello {\b bold} world\par Caf\'e9 na\u239?ve \u8212? dash\tab Tab\par}`;
  assert.equal(rtfText(rtf), 'Hello bold world\nCafé naïve — dash\tTab');

  assert.throws(() => docxText(Buffer.from('nope')), /zip/);
});

test('on a Mac: files made by Apple tools read the same as PDFKit/textutil', { skip: process.platform !== 'darwin' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-docread-'));
  const txt = path.join(dir, 'in.txt');
  const body = 'Cruz reads documents on every platform.\nSecond paragraph with ümlauts, café and naïve.\nThird line: 42 numbers & symbols (ok).';
  fs.writeFileSync(txt, body);
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu));
  const want = words(body);
  for (const fmt of ['docx', 'odt', 'rtf', 'doc']) {
    const out = path.join(dir, `out.${fmt}`);
    if (spawnSync('/usr/bin/textutil', ['-convert', fmt, '-output', out, txt]).status !== 0) continue;
    const got = words(fmt === 'doc' ? legacyDocText(fs.readFileSync(out)) : documentText(out, fs.readFileSync(out))!);
    const missing = [...want].filter((w) => !got.has(w));
    assert.deepEqual(missing, [], `${fmt}: missing ${missing.join(' ')}`);
  }
  // a PDF made by macOS's own print system
  const pdfFile = path.join(dir, 'out.pdf');
  const r = spawnSync('/usr/sbin/cupsfilter', [txt], { maxBuffer: 1e8 });
  if (r.status === 0 && r.stdout.length) {
    fs.writeFileSync(pdfFile, r.stdout);
    const got = words(pdfText(r.stdout));
    const missing = [...want].filter((w) => !got.has(w));
    assert.deepEqual(missing, [], `Quartz PDF: missing ${missing.join(' ')}`);
  }
  // extractText falls back to the built-in reader when the system tools give nothing
  assert.match(extractText('x.docx', 'document', fs.readFileSync(path.join(dir, 'out.docx')))!, /every platform/);
});
