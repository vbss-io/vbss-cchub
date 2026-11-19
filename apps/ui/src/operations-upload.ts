export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

export const UPLOAD_EXTENSIONS: readonly string[] = ["csv", "json", "xlsx", "xls", "ofx", "txt", "md", "pdf"];

export const UPLOAD_ACCEPT = UPLOAD_EXTENSIONS.map((extension) => `.${extension}`).join(",");

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
};

export const UPLOAD_NAME_MAX = 200;

const FORBIDDEN_NAME_CHARS = /[\u0000-\u001f<>:"/\\|?*]/;

const RESERVED_NAME = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;

const SHORT_NAME = /~[0-9]/;

export const UPLOAD_TOO_LARGE = "That file is too large for the hub upload limit.";

export function validateUploadName(name: string): string | null {
  if (name.length > UPLOAD_NAME_MAX) return `The file name can have up to ${UPLOAD_NAME_MAX} characters.`;
  if (FORBIDDEN_NAME_CHARS.test(name)) return "The file name cannot contain folders or the characters < > : / | ? * and quotes.";
  if (name.includes("..")) return "The file name cannot contain two dots in a row.";
  if (/^\s/.test(name) || /[. ]$/.test(name)) return "The file name cannot start with a space or end with a dot or a space.";
  if (RESERVED_NAME.test((name.split(".")[0] ?? "").trim())) return "That file name is reserved by Windows. Rename the file.";
  if (SHORT_NAME.test(name)) return "The file name cannot contain a tilde followed by a digit.";
  return null;
}

export function validateUpload(name: string, size: number): string | null {
  if (name.trim().length === 0) return "Pick a file to upload.";
  const nameProblem = validateUploadName(name);
  if (nameProblem !== null) return nameProblem;
  const extension = extensionOf(name);
  if (name.slice(0, name.lastIndexOf(".")).length === 0 || !UPLOAD_EXTENSIONS.includes(extension)) return `Only ${UPLOAD_EXTENSIONS.join(", ")} files can be uploaded.`;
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
