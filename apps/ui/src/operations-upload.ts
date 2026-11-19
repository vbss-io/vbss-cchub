export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

export const UPLOAD_EXTENSIONS: readonly string[] = ["csv", "json", "xlsx", "xls", "ofx", "txt", "md", "pdf"];

export const UPLOAD_ACCEPT = UPLOAD_EXTENSIONS.map((extension) => `.${extension}`).join(",");

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
};

export function validateUpload(name: string, size: number): string | null {
  if (name.trim().length === 0) return "Pick a file to upload.";
  if (!UPLOAD_EXTENSIONS.includes(extensionOf(name))) return `Only ${UPLOAD_EXTENSIONS.join(", ")} files can be uploaded.`;
  if (size <= 0) return "That file is empty.";
  if (size > UPLOAD_MAX_BYTES) return "That file is larger than 10 MB.";
  return null;
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

const READ_FAILED = "Could not read that file.";

export function readFileBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(READ_FAILED));
    reader.onload = () => {
      const result = reader.result;
      const comma = typeof result === "string" ? result.indexOf(",") : -1;
      if (typeof result !== "string" || comma < 0) {
        reject(new Error(READ_FAILED));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}
