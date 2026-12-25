import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { FastifyPluginAsync } from "fastify";
import { PDFDocument } from "pdf-lib";
import sharp, { type FormatEnum } from "sharp";
import { resolvePython } from "../lib/python.js";
import { recordUsage } from "./usage.js";

const execFileAsync = promisify(execFile);
const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DOC_SCRIPT = path.join(BACKEND_DIR, "scripts", "doc_convert.py");
const PYTHON = resolvePython(import.meta.url);

const SUPPORTED_IMAGE_FORMATS = new Set(["png", "jpg", "jpeg", "webp", "avif", "gif", "tiff"]);
const SUPPORTED_DOC_FORMATS = new Set(["pdf", "docx", "pptx", "xlsx", "csv", "txt"]);
const SUPPORTED_OUTPUT_FORMATS = new Set([...SUPPORTED_IMAGE_FORMATS, ...SUPPORTED_DOC_FORMATS]);

const MIME_MAP: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv; charset=utf-8",
  txt: "text/plain; charset=utf-8",
};

function contentDispositionHeader(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "");
  return `attachment; filename="${asciiFallback || "converted"}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

interface ParsedFile {
  filename: string;
  data: Buffer;
}

interface ParsedMultipart {
  files: ParsedFile[];
  format?: string;
  pageSize?: string;
  orientation?: string;
  margin?: number;
}

function parseMultipartForm(body: Buffer, contentType: string | undefined): ParsedMultipart {
  if (!contentType) return { files: [] };
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];
  if (!boundary) return { files: [] };

  const delimiter = Buffer.from(`--${boundary}`);
  const parts: Buffer[] = [];
  let start = body.indexOf(delimiter);

  while (start !== -1) {
    const next = body.indexOf(delimiter, start + delimiter.length);
    if (next === -1) break;
    const part = body.subarray(start + delimiter.length + 2, next - 2);
    if (part.length > 0) parts.push(part);
    start = next;
  }

  const files: ParsedFile[] = [];
  let format: string | undefined;
  let pageSize: string | undefined;
  let orientation: string | undefined;
  let margin: number | undefined;

  for (const part of parts) {
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd === -1) continue;
    const headerStr = part.subarray(0, headerEnd).toString("utf8");
    const content = part.subarray(headerEnd + 4);

    const nameMatch = /name="([^"]+)"/i.exec(headerStr);
    const fieldName = nameMatch?.[1];
    if (!fieldName) continue;

    if (fieldName === "file") {
      const filenameMatch = /filename="([^"]*)"/i.exec(headerStr);
      if (content.length > 0) {
        files.push({
          filename: filenameMatch?.[1] || "upload",
          data: content,
        });
      }
    } else if (fieldName === "format") {
      format = content.toString("utf8").trim().toLowerCase();
    } else if (fieldName === "pageSize") {
      pageSize = content.toString("utf8").trim().toLowerCase();
    } else if (fieldName === "orientation") {
      orientation = content.toString("utf8").trim().toLowerCase();
    } else if (fieldName === "margin") {
      const parsed = Number(content.toString("utf8").trim());
      if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 100) {
        margin = parsed;
      }
    }
  }

  return { files, format, pageSize, orientation, margin };
}

function getPageDimensions(
  pageSize: string | undefined,
  orientation: string | undefined,
  imgWidth: number,
  imgHeight: number,
): [number, number] {
  if (pageSize === "a4") {
    return orientation === "landscape" ? [841.89, 595.28] : [595.28, 841.89];
  }
  if (pageSize === "letter") {
    return orientation === "landscape" ? [792, 612] : [612, 792];
  }
  return orientation === "landscape" && imgHeight > imgWidth
    ? [imgHeight, imgWidth]
    : [imgWidth, imgHeight];
}

export const convertRoutes: FastifyPluginAsync = async (app) => {
  app.post("/api/convert", async (request, reply) => {
    const body = request.body;
    if (!Buffer.isBuffer(body)) {
      return reply.status(400).send({ error: "Expected multipart/form-data body" });
    }

    const { files, format, pageSize, orientation, margin = 20 } = parseMultipartForm(
      body,
      request.headers["content-type"],
    );

    if (files.length === 0) {
      return reply.status(400).send({ error: "No file uploaded" });
    }

    const targetFormat = (format || "png").toLowerCase();
    if (!SUPPORTED_OUTPUT_FORMATS.has(targetFormat)) {
      return reply.status(422).send({
        error: `Unsupported output format "${targetFormat}". Supported formats: ${Array.from(SUPPORTED_OUTPUT_FORMATS).join(", ")}`,
      });
    }

    recordUsage("conversions");

    try {
      const firstFile = files[0]!;
      const srcExt = path.extname(firstFile.filename).replace(".", "").toLowerCase();
      const baseName = path.basename(firstFile.filename).replace(/\.[^.]+$/, "") || "converted";
      const outName = `${baseName}.${targetFormat}`;

      if (
        SUPPORTED_DOC_FORMATS.has(srcExt) ||
        (SUPPORTED_DOC_FORMATS.has(targetFormat) && targetFormat !== "pdf")
      ) {
        const dir = await mkdtemp(path.join(tmpdir(), "notiva-doc-"));
        const safeFilename = path.basename(firstFile.filename || `input.${srcExt || "pdf"}`).replace(/[\\/\0]/g, "_");
        const inPath = path.join(dir, safeFilename);
        const outPath = path.join(dir, outName);
        try {
          await writeFile(inPath, firstFile.data);
          const startedAt = Date.now();
          const { stderr } = await execFileAsync(PYTHON, [DOC_SCRIPT, inPath, outPath, targetFormat], {
            timeout: 120000,
          });
          app.log.info({ durationMs: Date.now() - startedAt, pythonStderr: stderr.trim() }, "Document conversion completed");
          const outBuf = await readFile(outPath);
          return reply
            .header("Content-Type", MIME_MAP[targetFormat] ?? "application/octet-stream")
            .header("Content-Disposition", contentDispositionHeader(outName))
            .send(outBuf);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }

      if (targetFormat === "pdf") {
        const pdfDoc = await PDFDocument.create();

        for (const f of files) {
          // Flatten transparency onto white background for clean PDF rendering
          const pngBuffer = await sharp(f.data)
            .flatten({ background: { r: 255, g: 255, b: 255 } })
            .png()
            .toBuffer();
          const pngImage = await pdfDoc.embedPng(pngBuffer);
          const [pageW, pageH] = getPageDimensions(
            pageSize,
            orientation,
            pngImage.width,
            pngImage.height,
          );
          const page = pdfDoc.addPage([pageW, pageH]);

          const pad = pageSize === "a4" || pageSize === "letter" ? margin : 0;
          const maxW = Math.max(1, pageW - pad * 2);
          const maxH = Math.max(1, pageH - pad * 2);
          const scale = Math.min(maxW / pngImage.width, maxH / pngImage.height, 1);
          const drawW = pngImage.width * scale;
          const drawH = pngImage.height * scale;

          page.drawImage(pngImage, {
            x: (pageW - drawW) / 2,
            y: (pageH - drawH) / 2,
            width: drawW,
            height: drawH,
          });
        }

        const pdfBytes = await pdfDoc.save();
        return reply
          .header("Content-Type", "application/pdf")
          .header("Content-Disposition", contentDispositionHeader(outName))
          .send(Buffer.from(pdfBytes));
      }

      const sharpFormat = targetFormat === "jpg" ? "jpeg" : targetFormat;
      const converted = await sharp(firstFile.data)
        .toFormat(sharpFormat as keyof FormatEnum)
        .toBuffer();

      return reply
        .header("Content-Type", `image/${sharpFormat}`)
        .header("Content-Disposition", contentDispositionHeader(outName))
        .send(converted);
    } catch (err) {
      const details = err as Error & { stderr?: string; code?: string };
      app.log.error({ err, pythonStderr: details.stderr?.trim() }, "Conversion failed");
      const message = `${details.message ?? ""}\n${details.stderr ?? ""}`;
      const unavailable = details.code === "ENOENT" || /No module named|can't open file/i.test(message);
      const timedOut = /timed out|SIGTERM|killed/i.test(message);
      return reply.status(unavailable ? 503 : timedOut ? 504 : 422).send({
        error: unavailable
          ? "Document conversion is not installed on this server. Install backend/requirements.txt and restart the backend."
          : timedOut
            ? "Document conversion took too long. Try a smaller file or fewer pages."
            : "Could not convert this file. Check that it is a valid, unlocked document and try again.",
      });
    }
  });
};
