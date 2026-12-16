import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { convert } from 'html-to-text';
import ipaddr from 'ipaddr.js';
import { z } from 'zod';

const formats = {
  pdf: ['application/pdf', '255044462d'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '504b0304'],
  png: ['image/png', '89504e470d0a1a0a'],
  jpg: ['image/jpeg', 'ffd8ff'],
  webp: ['image/webp', '52494646'],
};

function validFile({ format, data }) {
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > 10 * 1024 * 1024 || bytes.toString('base64') !== data) return false;
  if (!bytes.subarray(0, 12).toString('hex').startsWith(formats[format][1])) return false;
  if (format === 'docx') return bytes.includes('word/document.xml');
  return format !== 'webp' || bytes.toString('ascii', 8, 12) === 'WEBP';
}

export const studyMaterialSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string().trim().min(1).max(200000) }),
  z.object({
    kind: z.literal('website'),
    url: z
      .string()
      .trim()
      .max(2048)
      .url()
      .refine((value) => {
        if (!URL.canParse(value)) return false;
        const url = new URL(value);
        return url.protocol === 'https:' && !url.port && !url.username && !url.password;
      }, 'Enter a public HTTPS page'),
  }),
  z
    .object({
      kind: z.literal('file'),
      format: z.enum(Object.keys(formats)),
      data: z.string().min(1).max(13981016),
    })
    .refine(validFile, 'Choose a valid PDF, DOCX, PNG, JPEG or WebP up to 10 MB'),
]);

// Resolve each redirect separately and pin the connection to the checked address.
async function pageText(url, signal, redirects = 0) {
  if (redirects > 4 || url.protocol !== 'https:' || url.port || url.username || url.password)
    throw new Error('Unsupported page address');
  const { address } = await lookup(url.hostname, { family: 4 });
  if (ipaddr.parse(address).range() !== 'unicast') throw new Error('Private address');
  const response = await new Promise((resolve, reject) => {
    get(
      url,
      {
        signal,
        agent: false,
        family: 4,
        lookup: (_host, _options, callback) => callback(null, address, 4),
      },
      resolve,
    ).on('error', reject);
  });
  try {
    const { location } = response.headers;
    if (location && [301, 302, 303, 307, 308].includes(response.statusCode))
      return pageText(new URL(location, url), signal, redirects + 1);
    const type = response.headers['content-type']?.split(';')[0].trim();
    if (response.statusCode !== 200 || !['text/html', 'text/plain'].includes(type))
      throw new Error('Page unavailable');
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > 3000000) throw new Error('Page too large');
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    const text = (
      type === 'text/plain'
        ? raw
        : convert(raw, {
            wordwrap: false,
            limits: { maxInputLength: 3000000 },
            selectors: ['nav', 'footer', 'form', 'img'].map((selector) => ({
              selector,
              format: 'skip',
            })),
          })
    ).trim();
    if (!text || text.length > 200000) throw new Error('Unsupported page length');
    return text;
  } finally {
    response.destroy();
  }
}

export async function studyContent(source) {
  if (source.kind === 'website')
    return {
      type: 'input_text',
      text: await pageText(new URL(source.url), AbortSignal.timeout(15000)),
    };
  if (source.kind === 'text') return { type: 'input_text', text: source.text };
  const [mime] = formats[source.format];
  const data = `data:${mime};base64,${source.data}`;
  return mime.startsWith('image/')
    ? { type: 'input_image', image_url: data }
    : { type: 'input_file', filename: 'notes.' + source.format, file_data: data };
}
