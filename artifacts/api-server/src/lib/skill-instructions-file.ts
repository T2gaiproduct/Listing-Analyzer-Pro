import { memoryFileExtension, parsePdfBuffer } from "./sellermate-memory-file.js";

const SKILL_FILE_MAX_BYTES = 5 * 1024 * 1024;

export async function extractSkillInstructionsFileText(
  filename: string,
  buffer: Buffer,
): Promise<string> {
  if (buffer.length > SKILL_FILE_MAX_BYTES) {
    throw new Error("Skill file is too large (max 5 MB).");
  }
  const ext = memoryFileExtension(filename);
  if (ext === ".pdf" || (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46)) {
    return parsePdfBuffer(buffer);
  }
  if (ext === ".json" || ext === ".md" || ext === ".txt" || ext === "") {
    const text = buffer.toString("utf8");
    if (text.trimStart().startsWith("%PDF")) {
      throw new Error("This looks like a PDF. Upload it with a .pdf extension so we can extract the text.");
    }
    return text;
  }
  throw new Error("Unsupported skill file type. Use .md, .txt, .json, or .pdf.");
}