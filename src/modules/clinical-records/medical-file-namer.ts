import { env } from '../../config/env';
import { logger } from '../../lib/logger';
import { type UploadedFile } from '../../lib/file-uploads';

const NAMEABLE_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];

const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

const PROMPT = `You name a medical document for a clinic's file list.
In 2 to 3 words, say what kind of document this is, in Title Case, with no punctuation or quotes.
Examples: Blood Test Report, Thyroid Lab Report, Pelvic Ultrasound, Prescription, Discharge Summary, X-Ray Report, Mammogram Report.
If you cannot tell, answer: Medical Document.
Reply with only the label.`;

function cleanLabel(raw: string): string | null {
  const label = raw
    .replace(/["'`\r\n]+/g, ' ')
    .replace(/[.,:;]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48);
  return label.length >= 2 ? label : null;
}

async function requestJson(
  url: string,
  headers: Record<string, string>,
  payload: unknown,
  timeoutMs = 30_000,
): Promise<unknown | null> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

async function nameWithOpenAi(file: Express.Multer.File): Promise<string | null> {
  const data = file.buffer.toString('base64');
  const attachment =
    file.mimetype === 'application/pdf'
      ? {
          type: 'input_file',
          filename: file.originalname || 'document.pdf',
          file_data: `data:application/pdf;base64,${data}`,
        }
      : { type: 'input_image', image_url: `data:${file.mimetype};base64,${data}`, detail: 'low' };
  const body = (await requestJson(
    'https://api.openai.com/v1/responses',
    { Authorization: `Bearer ${env.OPENAI_API_KEY ?? ''}` },
    {
      model: env.OPENAI_MODEL,
      input: [{ role: 'user', content: [attachment, { type: 'input_text', text: PROMPT }] }],
      reasoning: { effort: 'low' },
    },
  )) as { output?: { type?: string; content?: { type?: string; text?: string }[] }[] } | null;
  if (!body) return null;
  const text = (body.output ?? [])
    .filter((o) => o.type === 'message')
    .flatMap((o) => o.content ?? [])
    .filter((c) => c.type === 'output_text')
    .map((c) => c.text ?? '')
    .join('');
  return cleanLabel(text);
}

async function nameWithGemini(file: Express.Multer.File): Promise<string | null> {
  const body = (await requestJson(
    `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL}:generateContent`,
    { 'x-goog-api-key': env.GEMINI_API_KEY ?? '' },
    {
      contents: [
        {
          role: 'user',
          parts: [
            { inline_data: { mime_type: file.mimetype, data: file.buffer.toString('base64') } },
            { text: PROMPT },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        thinkingConfig: env.GEMINI_MODEL.startsWith('gemini-2')
          ? { thinkingBudget: 0 }
          : { thinkingLevel: 'low' },
        responseMimeType: 'text/plain',
      },
    },
  )) as { candidates?: { content?: { parts?: { text?: string }[] } }[] } | null;
  if (!body) return null;
  const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  return cleanLabel(text);
}

export async function nameMedicalFiles(files: Express.Multer.File[]): Promise<(string | null)[]> {
  if (env.NODE_ENV === 'test') return files.map(() => null);
  const provider =
    env.AI_PROVIDER ?? (env.OPENAI_API_KEY ? 'openai' : env.GEMINI_API_KEY ? 'gemini' : null);
  if (!provider) return files.map(() => null);
  if (provider === 'openai' && !env.OPENAI_API_KEY) return files.map(() => null);
  if (provider === 'gemini' && !env.GEMINI_API_KEY) return files.map(() => null);
  return Promise.all(
    files.map(async (file) => {
      if (!NAMEABLE_TYPES.includes(file.mimetype)) return null;
      try {
        return provider === 'openai' ? await nameWithOpenAi(file) : await nameWithGemini(file);
      } catch (err) {
        logger.warn({ err: (err as Error)?.message }, 'AI medical file naming failed');
        return null;
      }
    }),
  );
}

export async function applyMedicalFileNames(
  files: Express.Multer.File[],
  uploaded: UploadedFile[],
): Promise<void> {
  const names = await nameMedicalFiles(files);
  uploaded.forEach((file, index) => {
    const label = names[index];
    if (!label) return;
    const ext = EXTENSIONS[file.contentType];
    file.originalName = ext ? `${label}.${ext}` : label;
  });
}
