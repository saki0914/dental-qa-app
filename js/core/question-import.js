export const QUESTION_DOCUMENT_MAX_BYTES = 900_000;
export const QUESTION_CHUNK_TARGET_BYTES = 700_000;
export const QUESTION_CHUNK_STORAGE_MODE = "chunked-v1";

// 一括登録で受け付ける文字数の上限。問題文は改訂20で500から2,000文字にした
// （空欄の多い長文の穴埋めなど）。
// The longest texts the bulk import takes. They check the data, not the
// storage: the questions are kept in documents of about 700KB. The question
// text went from 500 to 2,000 characters in revision 20, for long
// fill-in-the-blank passages.
export const QUESTION_TEXT_LIMITS = Object.freeze({
  subject: 80,
  subcategory: 80,
  question: 2000,
  explanation: 2000
});

export function questionTextLengthIssues({ subject = "", subcategories = [], question = "", explanation = "" }, rowNo) {
  const limits = QUESTION_TEXT_LIMITS;
  const issues = [];
  if (subcategories.some(item => String(item).length > limits.subcategory)) {
    issues.push(`行${rowNo}: subCategories は1件${limits.subcategory}文字以内にしてください。`);
  }
  if (subject.length > limits.subject) issues.push(`行${rowNo}: subject は${limits.subject}文字以内にしてください。`);
  if (question.length > limits.question) issues.push(`行${rowNo}: question は${limits.question}文字以内にしてください。`);
  if (explanation.length > limits.explanation) {
    issues.push(`行${rowNo}: explanation は${limits.explanation}文字以内にしてください。`);
  }
  return issues;
}

export function normalizeImportAssetPath(value) {
  return String(value || "")
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/")
    .toLowerCase();
}

function getFilePath(file) {
  return normalizeImportAssetPath(file?.webkitRelativePath || file?.name || "");
}

export function resolveImportImageFile(reference, files = []) {
  const normalizedReference = normalizeImportAssetPath(reference);
  if (!normalizedReference) return { file: null, error: null };

  const source = Array.from(files || []);
  const exactMatches = source.filter(file => {
    const path = getFilePath(file);
    return path === normalizedReference || path.endsWith(`/${normalizedReference}`);
  });

  if (exactMatches.length === 1) return { file: exactMatches[0], error: null };
  if (exactMatches.length > 1) return { file: null, error: "ambiguous" };

  const basename = normalizedReference.split("/").pop();
  const basenameMatches = source.filter(file => getFilePath(file).split("/").pop() === basename);

  if (basenameMatches.length === 1) return { file: basenameMatches[0], error: null };
  if (basenameMatches.length > 1) return { file: null, error: "ambiguous" };
  return { file: null, error: "missing" };
}

export function estimateQuestionDocumentBytes(questions) {
  return new TextEncoder().encode(JSON.stringify({ allQuestions: questions })).byteLength;
}

export function splitQuestionsIntoChunks(questions, options = {}) {
  if (!Array.isArray(questions)) {
    throw new TypeError("保存する問題データは配列で指定してください。");
  }

  const targetBytes = options.targetBytes || QUESTION_CHUNK_TARGET_BYTES;
  const maxBytes = options.maxBytes || QUESTION_DOCUMENT_MAX_BYTES;
  const encoder = new TextEncoder();
  const emptyDocumentBytes = estimateQuestionDocumentBytes([]);
  const chunks = [];
  let current = [];
  let currentBytes = emptyDocumentBytes;

  questions.forEach((question, index) => {
    const serializedQuestion = JSON.stringify(question) ?? "null";
    const questionBytes = encoder.encode(serializedQuestion).byteLength;
    const singleBytes = emptyDocumentBytes + questionBytes;
    if (singleBytes > maxBytes) {
      throw new RangeError(
        `行${index + 1}の問題データだけで${Math.ceil(singleBytes / 1000)}KBあり、` +
        `1件あたりの安全上限${Math.ceil(maxBytes / 1000)}KBを超えています。`
      );
    }

    const candidateBytes = currentBytes + questionBytes + (current.length ? 1 : 0);
    if (current.length && candidateBytes > targetBytes) {
      chunks.push(current);
      current = [question];
      currentBytes = singleBytes;
    } else {
      current.push(question);
      currentBytes = candidateBytes;
    }
  });

  if (current.length) chunks.push(current);
  return chunks;
}

export function createQuestionChunkStorage(questions, metadata = {}) {
  const chunks = splitQuestionsIntoChunks(questions);
  return {
    manifest: {
      ...metadata,
      storageMode: QUESTION_CHUNK_STORAGE_MODE,
      questionCount: questions.length,
      chunkCount: chunks.length
    },
    chunks: chunks.map((allQuestions, chunkIndex) => ({
      allQuestions,
      chunkIndex,
      chunkCount: chunks.length,
      updatedAt: metadata.updatedAt
    }))
  };
}

export function restoreQuestionsFromChunks(manifest, chunkDocuments) {
  const expectedChunkCount = Number.isInteger(manifest?.chunkCount) && manifest.chunkCount >= 0
    ? manifest.chunkCount
    : 0;
  if (!Array.isArray(chunkDocuments) || chunkDocuments.length !== expectedChunkCount) {
    throw new Error("問題データの分割ファイル数が保存情報と一致しません。");
  }

  const allQuestions = [];
  chunkDocuments.forEach((document, index) => {
    if (!Array.isArray(document?.allQuestions)) {
      throw new Error(`問題データの分割ファイル${index + 1}を読み込めませんでした。`);
    }
    allQuestions.push(...document.allQuestions);
  });

  if (Number.isInteger(manifest?.questionCount) && manifest.questionCount !== allQuestions.length) {
    throw new Error("問題データの件数が分割保存情報と一致しません。再読み込みしてください。");
  }
  return allQuestions;
}
