import { describe, expect, test } from "vitest";
import { formatBytes, readFileBase64, UPLOAD_ACCEPT, UPLOAD_MAX_BYTES, UPLOAD_NAME_MAX, validateUpload, validateUploadName } from "./operations-upload";

describe("validateUpload", () => {
  test("accepts the allowed extensions in any case", () => {
    for (const name of ["a.csv", "a.JSON", "a.xlsx", "a.xls", "a.ofx", "a.txt", "a.md", "report.final.PDF"]) expect(validateUpload(name, 10)).toBeNull();
  });

  test("refuses other extensions and missing ones", () => {
    expect(validateUpload("a.exe", 10)).toBe("Only csv, json, xlsx, xls, ofx, txt, md, pdf files can be uploaded.");
    expect(validateUpload("noextension", 10)).toMatch(/Only csv/);
  });

  test("refuses empty files, files over 10 MB and a missing file", () => {
    expect(validateUpload("a.csv", 0)).toBe("That file is empty.");
    expect(validateUpload("a.csv", UPLOAD_MAX_BYTES)).toBeNull();
    expect(validateUpload("a.csv", UPLOAD_MAX_BYTES + 1)).toBe("That file is larger than 10 MB.");
    expect(validateUpload(" ", 10)).toBe("Pick a file to upload.");
  });

  test("the accept attribute lists the same extensions", () => {
    expect(UPLOAD_ACCEPT).toBe(".csv,.json,.xlsx,.xls,.ofx,.txt,.md,.pdf");
  });
});

describe("validateUploadName", () => {
  test("accepts plain names, including dots and spaces inside", () => {
    for (const name of ["data.csv", "Q3 report.final.pdf", "a-b_c.md", "x".repeat(UPLOAD_NAME_MAX - 4) + ".csv"]) expect(validateUploadName(name)).toBeNull();
  });

  test("refuses names over the length limit", () => {
    expect(validateUploadName("x".repeat(UPLOAD_NAME_MAX + 1))).toBe("The file name can have up to 200 characters.");
  });

  test.each(["a/b.csv", "a\\b.csv", "a:b.csv", "a<b.csv", "a>b.csv", 'a"b.csv', "a|b.csv", "a?b.csv", "a*b.csv", "a\u0001b.csv"])("refuses the separator or special character in %j", (name) => {
    expect(validateUploadName(name)).toMatch(/cannot contain folders/);
  });

  test("refuses two dots, a leading space and a trailing dot or space", () => {
    expect(validateUploadName("a..csv")).toMatch(/two dots/);
    expect(validateUploadName(" a.csv")).toMatch(/start with a space/);
    expect(validateUploadName("a.csv.")).toMatch(/end with a dot or a space/);
    expect(validateUploadName("a.csv ")).toMatch(/end with a dot or a space/);
  });

  test.each(["CON", "con.txt", "PRN.csv", "aux.md", "NUL.txt", "COM0.csv", "com9.csv", "LPT0.txt", "lpt9.txt", "CONIN$.txt", "conout$.csv", "nul .txt", "COM¹.csv", "com².txt", "LPT³.csv", "lpt¹.md"])("refuses the reserved name %s", (name) => {
    expect(validateUploadName(name)).toBe("That file name is reserved by Windows. Rename the file.");
  });

  test("does not refuse names that only start like a reserved one", () => {
    for (const name of ["console.csv", "com10.csv", "com¹².csv", "auxiliary.txt", "lpt.txt"]) expect(validateUploadName(name)).toBeNull();
  });

  test("refuses short-name tildes followed by a digit but not a lone tilde", () => {
    expect(validateUploadName("REPORT~1.csv")).toMatch(/tilde/);
    expect(validateUploadName("a~b.csv")).toBeNull();
  });

  test("validateUpload runs the name rules before the extension and size", () => {
    expect(validateUpload("CON.csv", 10)).toMatch(/reserved/);
    expect(validateUpload(".csv", 10)).toMatch(/Only csv/);
    expect(validateUpload("a~1.csv", 0)).toMatch(/tilde/);
  });
});

test("formats sizes", () => {
  expect(formatBytes(512)).toBe("512 B");
  expect(formatBytes(2048)).toBe("2.0 KB");
  expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
});

describe("readFileBase64", () => {
  test("returns the base64 of the bytes without the data URL prefix", async () => {
    await expect(readFileBase64(new File(["hello"], "a.txt", { type: "text/plain" }))).resolves.toBe("aGVsbG8=");
  });

  test("returns the same bytes for binary content", async () => {
    const bytes = new Uint8Array([0, 255, 16, 32]);
    await expect(readFileBase64(new File([bytes], "a.xlsx"))).resolves.toBe("AP8QIA==");
  });

  test("rejects when the reader fails", async () => {
    const original = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function failing(this: FileReader) {
      queueMicrotask(() => this.onerror?.(new ProgressEvent("error") as ProgressEvent<FileReader>));
    };
    try {
      await expect(readFileBase64(new File(["x"], "a.txt"))).rejects.toThrow("Could not read that file.");
    } finally {
      FileReader.prototype.readAsDataURL = original;
    }
  });

  test("rejects when the reader does not give a data URL", async () => {
    const original = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function odd(this: FileReader) {
      Object.defineProperty(this, "result", { value: "nocomma", configurable: true });
      queueMicrotask(() => this.onload?.(new ProgressEvent("load") as ProgressEvent<FileReader>));
    };
    try {
      await expect(readFileBase64(new File(["x"], "a.txt"))).rejects.toThrow("Could not read that file.");
    } finally {
      FileReader.prototype.readAsDataURL = original;
    }
  });
});
