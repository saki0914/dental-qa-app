import { expect, test } from "@playwright/test";
import { expectNoBodyHorizontalOverflow, guardProductionFirebase } from "../helpers/readOnlyApp.mjs";

// 問題文・解説の表（改訂21）
// Tables written in a question or an explanation (revision 21): the six
// examples of the request (改修指示書の「8. テストしてほしい例」).

const SUBJECT = "E2E表";
// 例1: 嚢胞の分類（表の中に空欄5つ、orderedAnswers: true）。
const CYSTS = {
  subject: SUBJECT,
  subcategories: ["嚢胞"],
  question: "嚢胞の分類について空欄を埋めよ。\n| 嚢胞 | 何から | なぜ | どこに |\n|---|---|---|---|\n| 含歯性嚢胞 | 【a】 | 発育性 | 顎骨 |\n| 萌出嚢胞 | 歯原性 | 発育性 | 【b】 |\n| 歯根嚢胞 | 歯原性 | 【c】 | 顎骨 |\n| 鼻歯槽嚢胞 | 【d】 | 発育性 | 軟組織 |\n| 残留嚢胞 | 歯原性 | 【e】 | 顎骨 |",
  answers: ["歯原性", "軟組織", "炎症性", "非歯原性", "炎症性"],
  orderedAnswers: true,
  explanation: "含歯性嚢胞・萌出嚢胞は発育性、歯根嚢胞・残留嚢胞は炎症性。"
};
// 例2: 表の前に文があり、表の外にも空欄がある。
const DEVELOPMENT = {
  subject: SUBJECT,
  subcategories: ["歯の発生"],
  question: "歯の発生について、文と表の空欄を埋めよ。\n歯の発生は、口腔上皮が肥厚して【a】ができることから始まる。\n| 時期 | 特徴 |\n|---|---|\n| 蕾状期 | 歯堤から上皮が球状に増殖する |\n| 帽状期 | エナメル器・歯乳頭・【b】ができる |\n| 鐘状期 | 内エナメル上皮が【c】に分化する |",
  answers: ["歯堤", "歯小嚢", "エナメル芽細胞"],
  orderedAnswers: true,
  explanation: "歯堤→蕾状期→帽状期→鐘状期の順に進む。"
};
// 例3: 6列以上で横にスクロールする表。
const WIDE = {
  subject: SUBJECT,
  subcategories: ["歯数"],
  question: "乳歯と永久歯の歯数について、表の空欄を埋めよ。\n| 歯列 | 総数 | 切歯 | 犬歯 | 小臼歯 | 大臼歯 | 歯式（上顎片側） |\n|---|---|---|---|---|---|---|\n| 乳歯 | 20本 | 8本 | 4本 | 0本 | 8本 | i2 c1 m2 |\n| 永久歯 | 32本 | 8本 | 4本 | 【a】 | 【b】 | I2 C1 P2 M3 |",
  answers: ["8本", "12本"],
  orderedAnswers: true,
  explanation: "乳歯に小臼歯はない。"
};
// 例4: 区切りの行（|---|）がない表。
const NO_SEPARATOR = {
  subject: SUBJECT,
  subcategories: ["乳歯"],
  question: "乳歯と永久歯を比べた表の空欄を埋めよ。\n| 項目 | 乳歯 | 永久歯 |\n| 歯数 | 20本 | 【a】 |\n| 色 | 【b】 | 黄白色 |",
  answers: ["32本", "青白色"],
  orderedAnswers: true,
  explanation: "乳歯は青白色、永久歯は黄白色。"
};
// 例5: 解説に表がある（記述の問題と選択問題）。
const EXPLANATION_TABLE = {
  subject: SUBJECT,
  subcategories: ["嚢胞"],
  question: "失活歯の根尖に生じる炎症性の嚢胞を答えよ。",
  answers: ["歯根嚢胞"],
  explanation: "歯根嚢胞は失活歯の根尖に生じる炎症性嚢胞である。\n\n【この問題のまとめ】\n| 嚢胞 | 由来 | 原因 |\n|---|---|---|\n| 歯根嚢胞 | 歯原性 | 炎症性 |\n| 含歯性嚢胞 | 歯原性 | 発育性 |\n| 鼻歯槽嚢胞 | 非歯原性 | 発育性 |\n\n残留嚢胞は、抜歯後に残った歯根嚢胞である。"
};
const CHOICE_TABLE = {
  subject: SUBJECT,
  subcategories: ["嚢胞"],
  question: "炎症性の嚢胞はどれか。\na. 含歯性嚢胞\nb. 歯根嚢胞\nc. 鼻歯槽嚢胞\nd. 萌出嚢胞",
  answers: ["b"],
  explanation: "【この問題のまとめ】\n| 嚢胞 | 原因 |\n|---|---|\n| 含歯性嚢胞 | 発育性 |\n| 歯根嚢胞 | 炎症性 |"
};
// 例6: 見出しとセルの数が違う行（取り込みで警告）。
const UNEVEN = {
  subject: SUBJECT,
  subcategories: ["嚢胞"],
  question: "萌出嚢胞が生じる場所を答えよ。\n| 嚢胞 | 何から | なぜ | どこに |\n|---|---|---|---|\n| 含歯性嚢胞 | 歯原性 | 発育性 | 顎骨 |\n| 萌出嚢胞 | 歯原性 | 発育性 |",
  answers: ["軟組織"],
  explanation: "萌出嚢胞は歯肉の軟組織に生じる。"
};
// 表のない問題は今までどおり（| の行が1行だけなら文のまま）。
const PLAIN = {
  subject: SUBJECT,
  subcategories: ["その他"],
  question: "表のない問題。\n| これは1行だけ |\n【a】を答えよ。",
  answers: ["そのまま"],
  explanation: "解説も | 1行だけ | そのまま。"
};
// 答えの順番を問わない表（iPad版で入れ替えて書いても正解）。
const UNORDERED = {
  subject: SUBJECT,
  subcategories: ["嚢胞"],
  question: "炎症性の嚢胞を2つ答えよ。\n| 原因 | 嚢胞 |\n|---|---|\n| 炎症性 | 【a】、【b】 |\n| 発育性 | 含歯性嚢胞 |",
  answers: ["歯根嚢胞", "残留嚢胞"],
  explanation: "順番は問わない。"
};
// 選択問題の問題文の表。
const CHOICE_STEM_TABLE = {
  subject: SUBJECT,
  subcategories: ["嚢胞"],
  question: "次の表で炎症性の嚢胞はどれか。\n| 記号 | 嚢胞 |\n|---|---|\n| ア | 歯根嚢胞 |\n| イ | 含歯性嚢胞 |\na. ア\nb. イ",
  answers: ["a"],
  explanation: "歯根嚢胞は炎症性。"
};
const ALL = [CYSTS, DEVELOPMENT, WIDE, NO_SEPARATOR, EXPLANATION_TABLE, CHOICE_TABLE, UNEVEN, PLAIN, UNORDERED, CHOICE_STEM_TABLE];

async function createEmulatorUser(email, password) {
  const response = await fetch(
    "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    }
  );
  const body = await response.json();
  expect(response.ok, JSON.stringify(body)).toBeTruthy();
}

async function signInAndImport(page, questions) {
  const blockedRequests = await guardProductionFirebase(page);
  const email = `table-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`;
  const password = "DentalTable!123";
  await createEmulatorUser(email, password);
  await page.goto("/?firebaseEmulator=1", { waitUntil: "domcontentloaded" });
  await page.locator("#emailInput").fill(email);
  await page.locator("#passwordInput").fill(password);
  await page.locator("#signInBtn").click();
  await expect(page.locator("#authStatus")).toContainText(email, { timeout: 20_000 });

  await page.locator("#tabBtnManage").click();
  await page.locator("#bulkImportFile").setInputFiles({
    name: "questions.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(questions))
  });
  const dialogs = [];
  const acceptDialog = async dialog => {
    dialogs.push(dialog.message());
    await dialog.accept();
  };
  page.on("dialog", acceptDialog);
  await page.locator("#bulkImportExecuteBtn").click();
  await expect(page.locator("#bulkImportStatus")).toContainText("一括追加・保存完了", { timeout: 20_000 });
  page.off("dialog", acceptDialog);
  return { email, blockedRequests, dialogs };
}

async function openStudy(page, mode) {
  await page.locator("#tabBtnStudy").click();
  await page.locator(mode).click();
  await page.locator("#subjectFilter").selectOption({ label: SUBJECT });
}

async function pickBlank(page, letter, word) {
  await page.locator(`#question .study-blank[data-blank-letter="${letter}"]`).click();
  await page.locator("#studyBlankPopover .study-blank-option").filter({ hasText: new RegExp(`^${word}$`) }).click();
}

async function tableTexts(table) {
  return {
    header: await table.locator("thead th").allTextContents(),
    rows: await table.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)))
  };
}

test("@authenticated 表を表として表示し、iPhone版では表の中の空欄を4択で答え、解説の表も表示する", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { blockedRequests, dialogs } = await signInAndImport(page, ALL);

  // 例6: セルの数が見出しと違う行だけを、問題の番号と行つきで知らせる（取り込みは止めない）。
  const report = dialogs.join("\n");
  expect(report).toContain("行7: question の表の2行目（見出しを除く）「| 萌出嚢胞 | 歯原性 | 発育性 |」は、セルが3つで、見出しの行（4つ）と数が違います。");
  expect(report.match(/セルが\d+つで/g)).toHaveLength(1);
  expect(report).toContain("10件");

  await openStudy(page, "#chooseIphone");
  await expect(page.locator("#totalCount")).toHaveText("10");
  const question = page.locator("#question");
  const popover = page.locator("#studyBlankPopover");

  // 例1: 見出しに色と太字、罫線。区切りの行と | は見せない。空欄5つは表の中。
  const table = question.locator(".study-table");
  await expect(table).toHaveCount(1);
  await expect(question).toContainText("嚢胞の分類について空欄を埋めよ。");
  await expect(question).not.toContainText("|");
  await expect(question).not.toContainText("---");
  expect(await tableTexts(table)).toEqual({
    header: ["嚢胞", "何から", "なぜ", "どこに"],
    rows: [
      ["含歯性嚢胞", "", "発育性", "顎骨"],
      ["萌出嚢胞", "歯原性", "発育性", ""],
      ["歯根嚢胞", "歯原性", "", "顎骨"],
      ["鼻歯槽嚢胞", "", "発育性", "軟組織"],
      ["残留嚢胞", "歯原性", "", "顎骨"]
    ]
  });
  await expect(table.locator(".study-blank")).toHaveCount(5);
  const look = await table.evaluate(element => {
    const th = element.querySelector("thead th");
    const td = element.querySelector("tbody td:nth-child(2)");
    const style = getComputedStyle(th);
    return {
      headBackground: style.backgroundColor,
      headWeight: Number(style.fontWeight),
      bodyBackground: getComputedStyle(td).backgroundColor,
      border: getComputedStyle(td).borderRightWidth,
      fontSize: parseFloat(getComputedStyle(td).fontSize)
    };
  });
  expect(look.headBackground).not.toBe(look.bodyBackground);
  expect(look.headWeight).toBeGreaterThanOrEqual(700);
  expect(look.border).toBe("1px");
  expect(look.fontSize).toBeGreaterThanOrEqual(14);
  // 4列の表はiPhoneの幅に収まる（横にスクロールしない）。
  const fits = await question.locator(".study-table-wrap").evaluate(wrap => wrap.scrollWidth <= wrap.clientWidth + 1);
  expect(fits).toBe(true);

  // 空欄を押すと4択。同じ列の言葉（どこに→顎骨）が紛らわしい選択肢に入る。
  await question.locator('.study-blank[data-blank-letter="b"]').click();
  await expect(popover).toBeVisible();
  const choicesB = await popover.locator(".study-blank-option").allTextContents();
  expect(choicesB).toHaveLength(4);
  expect(choicesB).toContain("軟組織");
  expect(choicesB).toContain("顎骨");
  // 一番長い間違いを選ぶ（答えたあとも表が画面に収まるかを確かめるため）。
  const wrongB = choicesB.filter(word => word !== "軟組織").sort((first, second) => second.length - first.length)[0];
  await popover.locator(".study-blank-option").filter({ hasText: new RegExp(`^${wrongB}$`) }).click();
  await expect(popover).toBeHidden();
  // 選んだ言葉がセルに入り、正誤の色がつく。
  const cellB = table.locator("tbody tr:nth-child(2) td:nth-child(4)");
  await expect(cellB.locator(".study-blank-word.is-wrong")).toHaveText(wrongB);
  await expect(cellB.locator(".study-blank-word.is-correction")).toHaveText("軟組織");
  await expect(cellB.locator(".study-blank-word.is-wrong")).toHaveCSS("text-decoration-line", "line-through");
  await pickBlank(page, "a", "歯原性");
  await expect(table.locator("tbody tr:nth-child(1) td:nth-child(2) .study-blank-word.is-right")).toHaveText("歯原性");
  await pickBlank(page, "c", "炎症性");
  await pickBlank(page, "d", "非歯原性");
  await pickBlank(page, "e", "炎症性");
  await expect(page.locator("#answerBox")).toHaveText("不正解（5つ中4つ正解）　正答：a 歯原性、b 軟組織、c 炎症性、d 非歯原性、e 炎症性");
  await expect(page.locator("#studyCard")).toHaveClass(/is-incorrect/);
  await expect(page.locator("#wrongCount")).toHaveText("1");
  // 答えたあとも表は画面に収まる。
  expect(await question.locator(".study-table-wrap").evaluate(wrap => wrap.scrollWidth <= wrap.clientWidth + 1)).toBe(true);
  await expectNoBodyHorizontalOverflow(page);

  // 解き直すと空欄に戻り、全部正しく選ぶと「できる」になる。
  await page.locator("#choiceRetryBtn").click();
  await expect(table.locator(".study-blank")).toHaveCount(5);
  for (const [letter, word] of [["a", "歯原性"], ["b", "軟組織"], ["c", "炎症性"], ["d", "非歯原性"], ["e", "炎症性"]]) {
    await pickBlank(page, letter, word);
  }
  await expect(page.locator("#answerBox")).toContainText("正解");
  await expect(page.locator("#studyCard")).toHaveClass(/is-correct/);
  await expect(page.locator("#correctCount")).toHaveText("1");
  await expect(page.locator("#wrongCount")).toHaveText("0");

  // 例2: 表の前の文と、表の外の空欄。答えを見ると、表の空欄にも正答が出る。
  await page.locator("#nextBtn").click();
  await expect(question.locator(".study-table")).toHaveCount(1);
  await expect(question).toContainText("歯の発生は、口腔上皮が肥厚して");
  const outside = question.locator('.study-blank[data-blank-letter="a"]');
  await expect(outside).toHaveCount(1);
  expect(await outside.evaluate(button => !button.closest(".study-table"))).toBe(true);
  await expect(question.locator(".study-table .study-blank")).toHaveCount(2);
  await expect(question.locator(".study-table tbody tr:nth-child(2) td:nth-child(2)")).toContainText("エナメル器・歯乳頭・");
  await page.locator("#showAnswerBtn").click();
  await expect(question.locator(".study-blank-word.is-revealed")).toHaveText(["歯堤", "歯小嚢", "エナメル芽細胞"]);
  await expect(question.locator(".study-table .study-blank-word.is-revealed")).toHaveText(["歯小嚢", "エナメル芽細胞"]);
  await expect(page.locator("#correctCount")).toHaveText("1");
  await expect(page.locator("#wrongCount")).toHaveText("0");

  // 例3: 7列の表は表だけが横にスクロールし、1列目は左に残る。ページは横にはみ出さない。
  await page.locator("#nextBtn").click();
  const wide = question.locator(".study-table-wrap");
  await expect(wide.locator("thead th")).toHaveCount(7);
  const scroll = await wide.evaluate(wrap => {
    const before = wrap.scrollWidth > wrap.clientWidth + 1;
    const first = wrap.querySelector("tbody td");
    const left = () => first.getBoundingClientRect().left - wrap.getBoundingClientRect().left;
    const leftBefore = left();
    wrap.scrollLeft = wrap.scrollWidth;
    return { scrolls: before, scrolled: wrap.scrollLeft > 0, leftBefore, leftAfter: left(), position: getComputedStyle(first).position };
  });
  expect(scroll.scrolls).toBe(true);
  expect(scroll.scrolled).toBe(true);
  expect(scroll.position).toBe("sticky");
  expect(Math.abs(scroll.leftAfter - scroll.leftBefore)).toBeLessThanOrEqual(1);
  await expectNoBodyHorizontalOverflow(page);
  await question.locator('.study-blank[data-blank-letter="a"]').click();
  const choicesA = await popover.locator(".study-blank-option").allTextContents();
  expect(choicesA).toContain("8本");
  expect(choicesA).toContain("0本");
  await page.keyboard.press("Escape");

  // 例4: 区切りの行がなくても表。1行目が見出し。
  await page.locator("#nextBtn").click();
  expect(await tableTexts(question.locator(".study-table"))).toEqual({
    header: ["項目", "乳歯", "永久歯"],
    rows: [["歯数", "20本", ""], ["色", "", "黄白色"]]
  });
  await expect(question.locator(".study-table .study-blank")).toHaveCount(2);

  // 例5: 解説の【この問題のまとめ】の表（記述の問題）。
  await page.locator("#nextBtn").click();
  await expect(question.locator(".study-table")).toHaveCount(0);
  const explain = page.locator("#explainBox");
  await expect(explain).toBeHidden();
  await page.locator("#showAnswerBtn").click();
  await expect(explain.locator(".study-table")).toBeVisible();
  await expect(explain).toContainText("【この問題のまとめ】");
  await expect(explain).toContainText("残留嚢胞は、抜歯後に残った歯根嚢胞である。");
  await expect(explain).not.toContainText("|");
  expect(await tableTexts(explain.locator(".study-table"))).toEqual({
    header: ["嚢胞", "由来", "原因"],
    rows: [["歯根嚢胞", "歯原性", "炎症性"], ["含歯性嚢胞", "歯原性", "発育性"], ["鼻歯槽嚢胞", "非歯原性", "発育性"]]
  });
  await expect(explain.locator("b").first()).toHaveText("解説");

  // 例5: 選択問題の解説の表。
  await page.locator("#nextBtn").click();
  await expect(question).toHaveText("炎症性の嚢胞はどれか。");
  await expect(page.locator("#studyChoices .study-option")).toHaveCount(4);
  await page.locator('#studyChoices [data-choice-label="b"]').click();
  await expect(explain.locator(".study-table tbody tr")).toHaveCount(2);
  await expect(explain).not.toContainText("|");

  // 例6: セルの足りない行は空のセルで表示する。
  await page.locator("#nextBtn").click();
  const uneven = question.locator(".study-table");
  expect(await tableTexts(uneven)).toEqual({
    header: ["嚢胞", "何から", "なぜ", "どこに"],
    rows: [["含歯性嚢胞", "歯原性", "発育性", "顎骨"], ["萌出嚢胞", "歯原性", "発育性", ""]]
  });

  // 表のない問題と解説は今までどおり。
  await page.locator("#nextBtn").click();
  await expect(question.locator(".study-table")).toHaveCount(0);
  await expect(question).toContainText("| これは1行だけ |");
  await expect(question.locator(".study-blank")).toHaveCount(1);
  await page.locator("#showAnswerBtn").click();
  await expect(explain).toHaveText("解説解説も | 1行だけ | そのまま。");
  await expect(explain.locator(".study-table")).toHaveCount(0);
  await expectNoBodyHorizontalOverflow(page);

  // 選択問題の問題文の表も表で表示し、選択肢はボタンのまま。
  await page.locator("#nextBtn").click();
  await page.locator("#nextBtn").click();
  await expect(question).toContainText("次の表で炎症性の嚢胞はどれか。");
  expect(await tableTexts(question.locator(".study-table"))).toEqual({
    header: ["記号", "嚢胞"],
    rows: [["ア", "歯根嚢胞"], ["イ", "含歯性嚢胞"]]
  });
  await expect(page.locator("#studyChoices .study-option")).toHaveCount(2);

  expect(blockedRequests).toEqual([]);
});

test("@authenticated iPad版では表の中の空欄をセルの中に書いて答え、判定や答えでセルに正答が出る", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 820, height: 1180 });
  const { blockedRequests } = await signInAndImport(page, ALL);
  await openStudy(page, "#chooseIpad");
  const question = page.locator("#question");

  // 例1: 入力欄は表のセルの中に5つ。表の下の入力欄は出さない。
  const inputs = question.locator(".study-table .study-cell-input");
  await expect(inputs).toHaveCount(5);
  await expect(page.locator("#multiAnswerArea .multi-answer-input")).toHaveCount(0);
  await expect(page.locator("#userAnswer")).toBeHidden();
  expect(await inputs.evaluateAll(elements => elements.map(element => element.placeholder))).toEqual(["a", "b", "c", "d", "e"]);
  const input = letter => question.locator(`.study-cell-field[data-blank-letter="${letter}"] .study-cell-input`);
  const answer = letter => question.locator(`.study-cell-field[data-blank-letter="${letter}"] .study-cell-answer`);
  await expect(input("b")).toBeVisible();
  expect(await input("b").evaluate(element => element.closest("td").cellIndex)).toBe(3);

  await input("a").fill("歯原性");
  await input("b").fill("顎骨");
  await input("c").fill("炎症性");
  await input("e").fill("炎症性");
  await page.locator("#judgeBtn").click();
  await expect(page.locator("#judgeStatus")).toHaveText("未入力: d\n違う可能性がある欄: b");
  await expect(input("a")).toHaveClass(/is-right/);
  await expect(input("b")).toHaveClass(/is-wrong/);
  await expect(input("d")).toHaveClass(/is-wrong/);
  await expect(answer("a")).toBeHidden();
  await expect(answer("b")).toHaveText("→ 軟組織（正答）");
  await expect(answer("d")).toHaveText("→ 非歯原性（正答）");
  await expect(page.locator("#wrongCount")).toHaveText("1");

  // 書き直してもう一度判定すると、正解になり正答の表示は消える。
  await input("b").fill("軟組織");
  await input("d").fill("非歯原性");
  await page.locator("#judgeBtn").click();
  await expect(page.locator("#judgeStatus")).toHaveText("正解です。");
  for (const letter of ["a", "b", "c", "d", "e"]) {
    await expect(input(letter)).toHaveClass(/is-right/);
    await expect(answer(letter)).toBeHidden();
  }
  await expect(page.locator("#correctCount")).toHaveText("1");
  await expect(page.locator("#wrongCount")).toHaveText("0");

  // 例2: 表の外の空欄もその場で書く。答えを見ると各空欄に正答が出て、記録はしない。
  await page.locator("#nextBtnIpad").click();
  await expect(question.locator(".study-cell-input")).toHaveCount(3);
  await expect(question.locator(".study-table .study-cell-input")).toHaveCount(2);
  await page.locator("#showAnswerBtnIpad").click();
  await expect(question.locator(".study-cell-answer .study-blank-word.is-revealed")).toHaveText(["歯堤", "歯小嚢", "エナメル芽細胞"]);
  await expect(page.locator("#correctCount")).toHaveText("1");
  await expect(page.locator("#wrongCount")).toHaveText("0");
  await expectNoBodyHorizontalOverflow(page);

  // 表のない問題は今までどおり、表の下の入力欄で答える。
  for (let step = 0; step < 6; step += 1) await page.locator("#nextBtnIpad").click();
  await expect(question).toHaveText("表のない問題。\n| これは1行だけ |\n【a】を答えよ。");
  await expect(page.locator("#multiAnswerArea .multi-answer-input")).toHaveCount(1);
  await expect(question.locator(".study-cell-input")).toHaveCount(0);

  // 答えの順番を問わない問題は、セルを入れ替えて書いても正解。
  await page.locator("#nextBtnIpad").click();
  await question.locator('.study-cell-field[data-blank-letter="a"] .study-cell-input').fill("残留嚢胞");
  await question.locator('.study-cell-field[data-blank-letter="b"] .study-cell-input').fill("歯根嚢胞");
  await page.locator("#judgeBtn").click();
  await expect(page.locator("#judgeStatus")).toHaveText("正解です。");
  await expect(question.locator(".study-cell-input.is-right")).toHaveCount(2);

  expect(blockedRequests).toEqual([]);
});
