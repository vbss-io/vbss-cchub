import { describe, expect, test } from "vitest";
import { formatBytes, readFileBase64, UPLOAD_ACCEPT, UPLOAD_MAX_BYTES, validateUpload } from "./operations-upload";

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
