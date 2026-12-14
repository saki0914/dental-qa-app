import assert from "node:assert/strict";
import test from "node:test";
import {
  displayBlocks,
  isTableLine,
  isTableSeparatorLine,
  splitTableCells,
  splitTextIntoBlocks,
  tableCellCountProblems,
  tableCellCountWarnings,
  textHasTable
} from "../../js/core/question-tables.js";
import {
  createBlankChoicePool,
  parseBlankQuestion,
  pickBlankDistractors,
  splitTextAtBlanks,
  tableSiblingWords
} from "../../js/core/question-blanks.js";

// 問題文・解説の表（改訂21）
// Tables in a question or an explanation (revision 21).

// 改修指示書の例1: 嚢胞の分類（空欄5つ、orderedAnswers: true）。
const CYSTS = {
  id: "q-cysts",
  subject: "口腔病理学",
  subcategories: ["嚢胞"],
  question: "嚢胞の分類について空欄を埋めよ。\n| 嚢胞 | 何から | なぜ | どこに |\n|---|---|---|---|\n| 含歯性嚢胞 | 【a】 | 発育性 | 顎骨 |\n| 萌出嚢胞 | 歯原性 | 発育性 | 【b】 |\n| 歯根嚢胞 | 歯原性 | 【c】 | 顎骨 |\n| 鼻歯槽嚢胞 | 【d】 | 発育性 | 軟組織 |\n| 残留嚢胞 | 歯原性 | 【e】 | 顎骨 |",
  answers: ["歯原性", "軟組織", "炎症性", "非歯原性", "炎症性"],
  orderedAnswers: true
};

test("例1: 2行目の |---| を区切りとして読み、1行目を見出し、残りを本文の行にする", () => {
  const blocks = splitTextIntoBlocks(CYSTS.question);
  assert.deepEqual(blocks.map(block => block.type), ["text", "table"]);
  assert.equal(blocks[0].text, "嚢胞の分類について空欄を埋めよ。");
  const table = blocks[1];
  assert.equal(table.hasSeparator, true);
  assert.deepEqual(table.header, ["嚢胞", "何から", "なぜ", "どこに"]);
  assert.equal(table.rows.length, 5);
  assert.deepEqual(table.rows[0], ["含歯性嚢胞", "【a】", "発育性", "顎骨"]);
  assert.deepEqual(table.rows[4], ["残留嚢胞", "歯原性", "【e】", "顎骨"]);
  assert.equal(table.columnCount, 4);
  assert.deepEqual(tableCellCountProblems(CYSTS.question), []);
});

test("例1: 表の中の【a】〜【e】も問題全体の空欄として数え、答えの数と合わせる", () => {
  const parsed = parseBlankQuestion(CYSTS);
  assert.ok(parsed);
  assert.deepEqual(parsed.blanks.map(blank => [blank.letter, blank.answer]), [
    ["a", "歯原性"], ["b", "軟組織"], ["c", "炎症性"], ["d", "非歯原性"], ["e", "炎症性"]
  ]);
  assert.equal(parsed.ordered, true);
  // 空欄が1つ足りなければ、今までと同じく4択にしない。
  assert.equal(parseBlankQuestion({ ...CYSTS, answers: CYSTS.answers.slice(0, 4) }), null);
});

test("例2: 表の前の文と、表の外の空欄も読む", () => {
  const question = "次の文と表の空欄を埋めよ。\n歯の発生は【a】期から始まる。\n| 時期 | 特徴 |\n|---|---|\n| 蕾状期 | 【b】が増殖する |\n| 帽状期 | エナメル器ができる |\n表のあとの文。";
  const blocks = splitTextIntoBlocks(question);
  assert.deepEqual(blocks.map(block => block.type), ["text", "table", "text"]);
  assert.equal(blocks[0].text, "次の文と表の空欄を埋めよ。\n歯の発生は【a】期から始まる。");
  assert.equal(blocks[2].text, "表のあとの文。");
  const parsed = parseBlankQuestion({ question, answers: ["蕾状", "歯堤の上皮"], orderedAnswers: true });
  assert.deepEqual(parsed.blanks.map(blank => blank.answer), ["蕾状", "歯堤の上皮"]);
});

test("例3: 6列以上の表も列の数をそのまま読む", () => {
  const question = "| 歯種 | 石灰化開始 | 歯冠完成 | 萌出 | 歯根完成 | 根数 | 備考 |\n|---|---|---|---|---|---|---|\n| 中切歯 | 3〜4か月 | 4〜5歳 | 7〜8歳 | 9〜10歳 | 1 | 【a】 |";
  const [table] = splitTextIntoBlocks(question);
  assert.equal(table.type, "table");
  assert.equal(table.columnCount, 7);
  assert.equal(table.rows[0][6], "【a】");
});

test("例4: 区切りの行がない表も表として読み、1行目を見出しにする", () => {
  const question = "| 項目 | 乳歯 | 永久歯 |\n| 歯数 | 20本 | 32本 |\n| 石灰化 | 胎生期 | 出生後 |";
  const [table] = splitTextIntoBlocks(question);
  assert.equal(table.type, "table");
  assert.equal(table.hasSeparator, false);
  assert.deepEqual(table.header, ["項目", "乳歯", "永久歯"]);
  assert.deepEqual(table.rows, [["歯数", "20本", "32本"], ["石灰化", "胎生期", "出生後"]]);
});

test("例5: 解説の【この問題のまとめ】の表も、前後の文と分けて読む", () => {
  const explanation = "含歯性嚢胞は埋伏歯の歯冠を含む。\n\n【この問題のまとめ】\n| 嚢胞 | 由来 |\n|:---|:---:|\n| 歯根嚢胞 | 炎症性 |\n| 含歯性嚢胞 | 発育性 |\n\n覚え方：炎症は歯根から。";
  assert.equal(textHasTable(explanation), true);
  const blocks = displayBlocks(explanation);
  assert.deepEqual(blocks.map(block => block.type), ["text", "table", "text"]);
  // 表のすぐ上と下の空行は表の余白で表す。
  assert.equal(blocks[0].text, "含歯性嚢胞は埋伏歯の歯冠を含む。\n\n【この問題のまとめ】");
  assert.equal(blocks[2].text, "覚え方：炎症は歯根から。");
  assert.equal(blocks[1].hasSeparator, true);
});

test("例6: 見出しとセルの数が違う行を、表と行の番号つきで知らせる", () => {
  const question = "| 嚢胞 | 何から | なぜ | どこに |\n|---|---|---|---|\n| 含歯性嚢胞 | 歯原性 | 発育性 | 顎骨 |\n| 萌出嚢胞 | 歯原性 |\n| 歯根嚢胞 | 歯原性 | 炎症性 | 顎骨 | 余分 |";
  assert.deepEqual(tableCellCountProblems(question), [
    { table: 1, row: 2, line: "| 萌出嚢胞 | 歯原性 |", cells: 2, expected: 4 },
    { table: 1, row: 3, line: "| 歯根嚢胞 | 歯原性 | 炎症性 | 顎骨 | 余分 |", cells: 5, expected: 4 }
  ]);
  const warnings = tableCellCountWarnings(question, { field: "question", rowNo: 6 });
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /^行6: question の表の2行目（見出しを除く）「\| 萌出嚢胞 \| 歯原性 \|」は、セルが2つで、見出しの行（4つ）と数が違います。/);
  assert.match(warnings[1], /セルが5つ.*多いセルは見出しのない列/);
  // 表示では一番多い行に列をそろえる。
  const [table] = splitTextIntoBlocks(question);
  assert.equal(table.columnCount, 5);
});

test("表が2つあると、何番目の表かも示す", () => {
  const text = "| a | b |\n| 1 | 2 |\n\n| c | d |\n| 3 |";
  const blocks = splitTextIntoBlocks(text);
  // 空行で分けた2つの表（間の空行は表の余白で表す）。
  assert.deepEqual(blocks.map(block => block.type), ["table", "table"]);
  const warnings = tableCellCountWarnings(text, { field: "explanation", rowNo: 2 });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^行2: explanation の2つ目の表の1行目/);
});

test("| で始まり | で終わる行が1行だけなら文のまま。表のない文は今までどおり1つの文", () => {
  assert.equal(textHasTable("| これは1行だけ |\n次の行"), false);
  assert.deepEqual(splitTextIntoBlocks("| これは1行だけ |\n次の行"), [{ type: "text", text: "| これは1行だけ |\n次の行" }]);
  const plain = "空欄【a】を埋めよ。\n2行目";
  assert.equal(textHasTable(plain), false);
  assert.deepEqual(splitTextIntoBlocks(plain), [{ type: "text", text: plain }]);
  assert.deepEqual(tableCellCountProblems(plain), []);
  assert.deepEqual(splitTextIntoBlocks(""), []);
});

test("行の前後の空白は読み飛ばし、\\n と書いた改行も表として読む", () => {
  assert.equal(isTableLine("  | a | b |  "), true);
  assert.equal(isTableLine("| a | b"), false);
  assert.equal(isTableLine("a | b |"), false);
  assert.equal(isTableLine("|"), false);
  assert.deepEqual(splitTableCells("|  a  |b|  |"), ["a", "b", ""]);
  assert.equal(isTableSeparatorLine("| :--- | ---: | :-: |"), true);
  assert.equal(isTableSeparatorLine("|---|---|"), true);
  assert.equal(isTableSeparatorLine("|   |   |"), false);
  assert.equal(isTableSeparatorLine("| -1 | 2 |"), false);
  const [table] = splitTextIntoBlocks("| a | b |\\n|---|---|\\n| 1 | 2 |");
  assert.equal(table.type, "table");
  assert.deepEqual(table.rows, [["1", "2"]]);
});

test("区切りの行が見出しの次でなければ、本文の行として表示する", () => {
  const [table] = splitTextIntoBlocks("| a | b |\n| 1 | 2 |\n|---|---|");
  assert.equal(table.hasSeparator, false);
  assert.deepEqual(table.rows, [["1", "2"], ["---", "---"]]);
});

test("文を空欄で区切る（表のセルにも使う）", () => {
  assert.deepEqual(splitTextAtBlanks("【a】と【ｂ】の間"), [
    { type: "blank", letter: "a" },
    { type: "text", text: "と" },
    { type: "blank", letter: "b" },
    { type: "text", text: "の間" }
  ]);
  assert.deepEqual(splitTextAtBlanks("空欄なし"), [{ type: "text", text: "空欄なし" }]);
  assert.deepEqual(splitTextAtBlanks(""), []);
});

test("表のセルがまるごと空欄なら、同じ列のほかのセルを間違いの選択肢の候補にする", () => {
  assert.deepEqual(tableSiblingWords(CYSTS.question, "b"), ["顎骨", "軟組織"]);
  assert.deepEqual(tableSiblingWords(CYSTS.question, "c"), ["発育性"]);
  // 見出しの空欄は、見出しのほかのセル。
  assert.deepEqual(tableSiblingWords("| 【a】 | 帽状期 | 鐘状期 |\n| 1 | 2 | 3 |", "a"), ["帽状期", "鐘状期"]);
  // セルの一部だけが空欄なら使わない。表の外の空欄にもない。
  assert.deepEqual(tableSiblingWords("| 名前 | 由来 |\n| 歯根嚢胞 | 【a】性 |\n| 含歯性嚢胞 | 発育性 |", "a"), []);
  assert.deepEqual(tableSiblingWords("文の中の【a】", "a"), []);
});

test("例1の4択: 同じ列の言葉（どこに→顎骨、なぜ→発育性）が間違いの選択肢に入る", () => {
  const others = [
    { id: "o1", subject: "口腔病理学", subcategories: ["嚢胞"], question: "【a】は歯原性腫瘍である。", answers: ["エナメル上皮腫"] },
    { id: "o2", subject: "口腔病理学", subcategories: ["嚢胞"], question: "【a】は再発しやすい。", answers: ["歯原性角化嚢胞"] }
  ];
  const pool = createBlankChoicePool([CYSTS, ...others], "口腔病理学");
  const parsed = parseBlankQuestion(CYSTS);
  const pick = index => pickBlankDistractors({ question: CYSTS, parsed, blankIndex: index, pool });
  assert.equal(pick(1)[0], "顎骨");
  assert.equal(pick(2)[0], "発育性");
  assert.equal(pick(3)[0], "歯原性");
  for (let index = 0; index < 5; index += 1) {
    const words = pick(index);
    assert.equal(words.length, 3);
    assert.ok(!words.includes(parsed.blanks[index].answer));
    // 同じ問題からは毎回同じ言葉。
    assert.deepEqual(pick(index), words);
  }
});
