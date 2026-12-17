import type { PlatformBusinessDocument } from "./business-documents.models";

const FORMAT_EXTENSIONS: Readonly<
  Record<PlatformBusinessDocument["format"], string>
> = {
  PDF: "pdf",
  CSV: "csv",
  XML: "xml",
};

export { PlatformFileDownloadService as PlatformBusinessDocumentDownloadService } from "../../../core/platform-file-download.service";

export function platformBusinessDocumentDownloadFilename(
  document: Pick<
    PlatformBusinessDocument,
    "documentNumber" | "documentType" | "id" | "format"
  >,
): string {
  const basis = document.documentNumber || document.documentType;
  const safeBasis = safeFilenamePart(basis) || "business-document";
  const safeId = safeFilenamePart(document.id);
  const extension = FORMAT_EXTENSIONS[document.format];
  return `${safeBasis}${safeId ? `-${safeId}` : ""}.${extension}`;
}

function safeFilenamePart(value: string): string {
  return value
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
}
