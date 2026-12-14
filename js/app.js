import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { initializeFirebaseServices, verifyFirebaseEmulatorConnectivity } from "./config/firebase.js";
import { restoreLegacyQuestionStatuses } from "./core/cloud-sync-state.js";
import { createSaveCoordinator } from "./core/save-coordinator.js";
import {
  isNoteEditorReady as isNoteEditorSessionReady,
  selectNoteFeatureUser
} from "./core/note-editor-state.js";
import { createNoteStartupMetrics } from "./core/note-startup-metrics.js";
import {
  escapeDisplayText,
  escapeHtml,
  formatDisplayText,
  normalizeQuestionAnswers,
  normalizeSubcategories
} from "./core/text-utils.js";
import {
  compareAnswerLists,
  diffAnswerLists,
  isOrderSensitiveQuestion,
  normalizeAnswerForComparison
} from "./core/answer-comparison.js";
import {
  choiceRequirementText,
  isCorrectChoiceSelection,
  parseChoiceQuestion
} from "./core/question-choices.js";
import {
  buildBlankChoices,
  createBlankChoicePool,
  parseBlankQuestion,
  shuffleChoices,
  splitTextAtBlanks
} from "./core/question-blanks.js";
import { displayBlocks, textHasTable } from "./core/question-tables.js";
import {
  calculateStudyCounters,
  filterQuestionsForStudy,
  getStudyPrimaryCategories,
  getStudyRelatedCategories,
  getStudySubjects,
  migrateStudyConditionGroups,
  normalizeStudyCondition,
  normalizeStudyConditionGroups
} from "./core/study-filters.js";
import { createStudyNotes } from "./features/study-notes.js";
import {
  CloudSaveConflictError,
  readCloudState,
  readNoteEditorMaterialState,
  UnsafeEmptyOverwriteError,
  writeSplitDocuments
} from "./services/cloud-store.js";

const startupRouteParams = new URLSearchParams(globalThis.location?.search || "");
const noteEditorRoute = startupRouteParams.get("noteEditor") === "1";
let createImageMemoryFactory = null;
let createQuestionManagerFactory = null;
if (!noteEditorRoute) {
  const [imageMemoryModule, questionManagerModule] = await Promise.all([
    import("./features/image-memory.js"),
    import("./features/question-manager.js")
  ]);
  createImageMemoryFactory = imageMemoryModule.createImageMemory;
  createQuestionManagerFactory = questionManagerModule.createQuestionManager;
}
const navigationEntry = globalThis.performance?.getEntriesByType?.("navigation")?.[0];
const noteEditorStartupMetrics = createNoteStartupMetrics({
  enabled: noteEditorRoute,
  launchAtEpochMs: Number(startupRouteParams.get("noteStartupAt") || 0),
  navigationType: navigationEntry?.type || "navigate",
  publish: snapshot => { globalThis.__noteEditorStartupMetrics = snapshot; }
});
noteEditorStartupMetrics.mark("app-module-evaluated", {
  transferSize: Number(navigationEntry?.transferSize || 0),
  decodedBodySize: Number(navigationEntry?.decodedBodySize || 0)
});
if (noteEditorRoute && startupRouteParams.has("noteStartupAt")) {
  const cleanStartupUrl = new URL(globalThis.location.href);
  cleanStartupUrl.searchParams.delete("noteStartupAt");
  globalThis.history?.replaceState?.(null, "", cleanStartupUrl);
}

window.addEventListener("error", event => {
  console.error(event.error || event.message);
  const status = document.getElementById("cloudStatus");
  if (status) status.textContent = "画面処理でエラーが出ました。\n" + (event.message || event.error || "");
});

window.addEventListener("unhandledrejection", event => {
  console.error(event.reason);
  const status = document.getElementById("cloudStatus");
  if (status) status.textContent = "非同期処理でエラーが出ました。\n" + (event.reason?.message || event.reason || "");
});

let app = null;
let auth = null;
let db = null;
let storage = null;
let currentUser = null;
let useFirebaseEmulators = false;

let allQuestions = [];
let filteredQuestions = [];
let currentIndex = 0;
let wrongQuestionIds = [];
let deviceMode = "iphone";
let subjectFilter = "all";
let selectedSubcategories = [];
let selectedPrimarySubcategory = "";
let studyConditionGroups = [];
let migratedLegacyStudyFilters = false;
let orderMode = "sequential";
let progress = {};
let questionStatuses = {};
let studyMode = "normal";
let isApplyingCloudState = false;
let authEpoch = 0;
let syncPhase = "signed-out";
let activeSyncSession = null;
// The question shown on the study card, and its choices while it is a choice
// question: { questionId, choice, selected, result, revealed } (revision 14).
let studyCardQuestion = null;
let studyChoiceState = null;
// The fill-in-the-blank question on the study card of the iPhone version:
// { questionId, question, parsed, pool, blanks: [{ letter, index, answer,
// choices, picked }], result, revealed } (revision 19).
let studyBlankState = null;
// The iPad version's question whose table has blanks: they are inputs in
// their cells. { questionId, parsed, result: { marks } | null, revealed }
// (revision 21).
let studyCellInputState = null;

const el = {
  cloudStatus: document.getElementById("cloudStatus"),
  question: document.getElementById("question"),
  answerBox: document.getElementById("answerBox"),
  explainBox: document.getElementById("explainBox"),
  judgeStatus: document.getElementById("judgeStatus"),
  userAnswer: document.getElementById("userAnswer"),
  multiAnswerArea: document.getElementById("multiAnswerArea"),
  iphoneArea: document.getElementById("iphoneArea"),
  ipadArea: document.getElementById("ipadArea"),
  totalCount: document.getElementById("totalCount"),
  currentCount: document.getElementById("currentCount"),
  correctCount: document.getElementById("correctCount"),
  wrongCount: document.getElementById("wrongCount"),
  studyMeta: document.getElementById("studyMeta"),
  subjectFilter: document.getElementById("subjectFilter"),
  primarySubcategorySelect: document.getElementById("primarySubcategorySelect"),
  relatedSubcategoryChecklist: document.getElementById("relatedSubcategoryChecklist"),
  conditionGroupList: document.getElementById("conditionGroupList"),
  addConditionGroupBtn: document.getElementById("addConditionGroupBtn"),
  clearCurrentConditionBtn: document.getElementById("clearCurrentConditionBtn"),
  studyFilterMigrationNotice: document.getElementById("studyFilterMigrationNotice"),
  forceResetStudyFiltersBtn: document.getElementById("forceResetStudyFiltersBtn"),
  editSubcategories: document.getElementById("editSubcategories"),
  orderMode: document.getElementById("orderMode"),
  chooseIphone: document.getElementById("chooseIphone"),
  chooseIpad: document.getElementById("chooseIpad"),
  questionTableBody: document.getElementById("questionTableBody"),
  progressTableBody: document.getElementById("progressTableBody"),
  editSubject: document.getElementById("editSubject"),
  editQuestion: document.getElementById("editQuestion"),
  editAnswers: document.getElementById("editAnswers"),
  editExplanation: document.getElementById("editExplanation"),
  editOrderedAnswers: document.getElementById("editOrderedAnswers"),
  editDistractors: document.getElementById("editDistractors"),
  searchInput: document.getElementById("searchInput"),
  emailInput: document.getElementById("emailInput"),
  passwordInput: document.getElementById("passwordInput"),
  authStatus: document.getElementById("authStatus"),
  questionImageWrap: document.getElementById("questionImageWrap"),
  questionImage: document.getElementById("questionImage"),
  editImageFile: document.getElementById("editImageFile"),
  removeImageBtn: document.getElementById("removeImageBtn"),
  editImageName: document.getElementById("editImageName"),
  imagePreviewWrap: document.getElementById("imagePreviewWrap"),
  imagePreview: document.getElementById("imagePreview"),
  imageStatusText: document.getElementById("imageStatusText"),
  bulkImportFile: document.getElementById("bulkImportFile"),
  bulkImportImageFiles: document.getElementById("bulkImportImageFiles"),
  bulkImportValidateBtn: document.getElementById("bulkImportValidateBtn"),
  bulkImportExecuteBtn: document.getElementById("bulkImportExecuteBtn"),
  bulkImportResetBtn: document.getElementById("bulkImportResetBtn"),
  bulkImportStatus: document.getElementById("bulkImportStatus"),
  tabBtnStudy: document.getElementById("tabBtnStudy"),
  tabBtnManage: document.getElementById("tabBtnManage"),
  tabBtnAuth: document.getElementById("tabBtnAuth"),
  tabBtnProgress: document.getElementById("tabBtnProgress"),
  studyLockBanner: document.getElementById("studyLockBanner"),
  manageLockBanner: document.getElementById("manageLockBanner"),
  progressLockBanner: document.getElementById("progressLockBanner"),
  tabBtnPdf: document.getElementById("tabBtnPdf"),
  noteModeBtn: document.getElementById("noteModeBtn"),
  noteView: document.getElementById("noteView"),
  localEnvironmentBanner: document.getElementById("localEnvironmentBanner"),
  pdfStudyModeBtn: document.getElementById("pdfStudyModeBtn"),
  pdfEditModeBtn: document.getElementById("pdfEditModeBtn"),
  pdfStudyView: document.getElementById("pdfStudyView"),
  pdfEditView: document.getElementById("pdfEditView"),
  pdfSearchInput: document.getElementById("pdfSearchInput"),
  pdfSubjectFilterSelect: document.getElementById("pdfSubjectFilterSelect"),
  pdfCategoryFilterSelect: document.getElementById("pdfCategoryFilterSelect"),
  pdfTitleInput: document.getElementById("pdfTitleInput"),
  pdfSubjectInput: document.getElementById("pdfSubjectInput"),
  pdfSubjectOptions: document.getElementById("pdfSubjectOptions"),
  pdfCategoryInput: document.getElementById("pdfCategoryInput"),
  pdfCategoryOptions: document.getElementById("pdfCategoryOptions"),
  pdfFileInput: document.getElementById("pdfFileInput"),
  pdfFileOrderPanel: document.getElementById("pdfFileOrderPanel"),
  pdfFileOrderDescription: document.getElementById("pdfFileOrderDescription"),
  pdfFileOrderList: document.getElementById("pdfFileOrderList"),
  addPdfBtn: document.getElementById("addPdfBtn"),
  updatePdfBtn: document.getElementById("updatePdfBtn"),
  clearPdfEditorBtn: document.getElementById("clearPdfEditorBtn"),
  pdfSelectAllDeleteBtn: document.getElementById("pdfSelectAllDeleteBtn"),
  pdfClearDeleteSelectionBtn: document.getElementById("pdfClearDeleteSelectionBtn"),
  pdfDeleteCheckedBtn: document.getElementById("pdfDeleteCheckedBtn"),
  pdfTableBody: document.getElementById("pdfTableBody"),
  pdfEditTableBody: document.getElementById("pdfEditTableBody"),
  pdfEditPreview: document.getElementById("pdfEditPreview"),
  pdfMaskTableBody: document.getElementById("pdfMaskTableBody"),
  pdfViewerShell: document.getElementById("pdfViewerShell"),
  pdfViewerArea: document.getElementById("pdfViewerArea"),
  pdfFullscreenBtn: document.getElementById("pdfFullscreenBtn"),
  pdfFullscreenMaskControls: document.getElementById("pdfFullscreenMaskControls"),
  pdfMaskActionsHome: document.getElementById("pdfMaskActionsHome"),
  pdfMaskCompactActions: document.getElementById("pdfMaskCompactActions"),
  pdfStatus: document.getElementById("pdfStatus"),
  pdfEditStatus: document.getElementById("pdfEditStatus"),
  maskPageInput: document.getElementById("maskPageInput"),
  maskXInput: document.getElementById("maskXInput"),
  maskYInput: document.getElementById("maskYInput"),
  maskWInput: document.getElementById("maskWInput"),
  maskHInput: document.getElementById("maskHInput"),
  addMaskModeBtn: document.getElementById("addMaskModeBtn"),
  updateMaskBtn: document.getElementById("updateMaskBtn"),
  deleteMaskBtn: document.getElementById("deleteMaskBtn"),
  clearMaskSelectionBtn: document.getElementById("clearMaskSelectionBtn"),
  resetPdfRevealBtn: document.getElementById("resetPdfRevealBtn"),
  selectAllMasksBtn: document.getElementById("selectAllMasksBtn"),
  markWeakMaskBtn: document.getElementById("markWeakMaskBtn"),
  showAllMasksBtn: document.getElementById("showAllMasksBtn"),
  studyCard: document.getElementById("studyCard") || document.querySelector(".card"),
  studyQuestionHead: document.getElementById("studyQuestionHead"),
  studyQuestionNo: document.getElementById("studyQuestionNo"),
  studyQuestionTags: document.getElementById("studyQuestionTags"),
  studyChoices: document.getElementById("studyChoices"),
  studyChoiceActions: document.getElementById("studyChoiceActions"),
  choiceSubmitBtn: document.getElementById("choiceSubmitBtn"),
  choiceRetryBtn: document.getElementById("choiceRetryBtn"),
  studyBlankPopover: document.getElementById("studyBlankPopover"),
  judgeBtn: document.getElementById("judgeBtn"),
  studyActions: document.getElementById("studyActions"),
  prevBtn: document.getElementById("prevBtn"),
  prevBtnIpad: document.getElementById("prevBtnIpad"),
  nextBtn: document.getElementById("nextBtn"),
  nextBtnIpad: document.getElementById("nextBtnIpad")
};
ensureStudyCardElements();

// 学習カードの選択問題の表示に使う要素（改訂14）。公開直後に前版のindex.htmlが
// 残っていても動くよう、無ければ作る。
// Elements of the study card for choice questions (revision 14), created when
// a cached index.html of the previous release does not have them.
function ensureStudyCardElements() {
  const card = el.studyCard;
  if (!card || !el.question) return;
  card.classList.add("study-card");
  const create = (tag, id, className, text = "") => {
    const node = document.createElement(tag);
    node.id = id;
    node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  if (!el.studyQuestionHead) {
    el.studyQuestionHead = create("div", "studyQuestionHead", "study-qhead hidden");
    el.studyQuestionNo = create("span", "studyQuestionNo", "study-qno");
    el.studyQuestionTags = create("span", "studyQuestionTags", "study-qtags");
    el.studyQuestionHead.append(el.studyQuestionNo, el.studyQuestionTags);
    card.prepend(el.studyQuestionHead);
  }
  if (!el.studyChoices) {
    el.studyChoices = create("div", "studyChoices", "study-choices hidden");
    el.studyChoices.setAttribute("role", "group");
    el.studyChoices.setAttribute("aria-label", "選択肢");
    el.question.after(el.studyChoices);
  }
  if (!el.studyChoiceActions) {
    el.studyChoiceActions = create("div", "studyChoiceActions", "study-choice-actions hidden");
    el.choiceSubmitBtn = create("button", "choiceSubmitBtn", "study-drill-btn", "解答する");
    el.choiceRetryBtn = create("button", "choiceRetryBtn", "study-drill-btn ghost", "解き直す");
    el.choiceSubmitBtn.type = "button";
    el.choiceRetryBtn.type = "button";
    el.studyChoiceActions.append(el.choiceSubmitBtn, el.choiceRetryBtn);
    el.studyChoices.after(el.studyChoiceActions);
  }
  // The four choices of a blank (revision 19).
  if (!el.studyBlankPopover) {
    el.studyBlankPopover = create("div", "studyBlankPopover", "study-blank-popover");
    el.studyBlankPopover.hidden = true;
    el.studyBlankPopover.setAttribute("role", "listbox");
    card.append(el.studyBlankPopover);
  }
}

function isSyncSessionCurrent(session) {
  return !!session &&
    session === activeSyncSession &&
    currentUser?.uid === session.userId &&
    authEpoch === session.epoch;
}

function isInteractionReady() {
  return !!currentUser && !!activeSyncSession?.loaded &&
    activeSyncSession.conflicted !== true &&
    isSyncSessionCurrent(activeSyncSession);
}

function isNoteEditorReady() {
  const session = activeSyncSession;
  return isNoteEditorSessionReady({
    dedicatedEditor: noteEditorRoute,
    user: currentUser,
    session,
    activeSession: activeSyncSession,
    authEpoch
  });
}

function getSaveFailureMessage(error) {
  if (error instanceof CloudSaveConflictError) {
    return (
      "他の端末で先にクラウドデータが更新されたため、この端末からの保存を停止しました。\n" +
      "ページを再読み込みして最新の状態を確認してください。"
    );
  }
  if (error instanceof UnsafeEmptyOverwriteError) {
    return (
      "安全のため、空状態によるクラウドデータの上書きを停止しました。\n" +
      `対象: ${error.areas.join(", ")}\n` +
      "ページを再読み込みして状態を確認してください。"
    );
  }
  return "クラウド保存に失敗しました。\n" + (error?.message || error || "原因不明のエラー");
}

async function persistSnapshotToCloud({ session, snapshot, options }) {
  if (!db || !session?.loaded || session.conflicted) return false;

  try {
    const nextRevision = await writeSplitDocuments(db, session.userId, snapshot, {
      ...options,
      expectedRevision: session.revision
    });
    session.revision = nextRevision;
    return true;
  } catch (error) {
    const message = getSaveFailureMessage(error);
    if (isSyncSessionCurrent(session)) {
      if (error instanceof CloudSaveConflictError) {
        session.conflicted = true;
        syncPhase = "conflict";
        updateLoginLockedUI();
      }
      el.cloudStatus.textContent = message;
      if (options.showAlerts) alert(message);
    }
    throw error;
  }
}

const saveCoordinator = createSaveCoordinator({
  persist: persistSnapshotToCloud,
  debounceMs: 600,
  onTransition: event => {
    if (!isSyncSessionCurrent(event.session)) return;

    if (event.type === "waiting") {
      syncPhase = "ready";
      el.cloudStatus.textContent = "クラウド保存を待機しています...";
    } else if (event.type === "saving") {
      syncPhase = "saving";
      el.cloudStatus.textContent = "クラウドへ保存中です...";
    } else if (event.type === "saved") {
      syncPhase = "ready";
      el.cloudStatus.textContent = "クラウドに分離保存しました。";
    } else if (event.type === "error") {
      syncPhase = event.error instanceof CloudSaveConflictError ? "conflict" : "error";
      el.cloudStatus.textContent = getSaveFailureMessage(event.error);
      if (event.error instanceof CloudSaveConflictError) {
        event.session.conflicted = true;
        updateLoginLockedUI();
      }
    }
  }
});

const noopQuestionManager = {
  apply: () => {},
  bindEvents: () => {},
  render: () => {},
  renderFilter: () => {},
  resetBulkImport: () => {},
  serialize: () => ({})
};
const questionManager = createQuestionManagerFactory ? createQuestionManagerFactory({
  el,
  getCurrentUser: () => isInteractionReady() ? currentUser : null,
  getStorage: () => storage,
  getQuestions: () => allQuestions,
  setQuestions: questions => { allQuestions = questions; },
  ensureProgressRow,
  cleanupStaleStudyFilters,
  recalcProgressFromQuestionStates,
  updateSubjectOptions,
  buildFilteredQuestions,
  renderProgressTable,
  renderStudy,
  requestAutoSave: options => autoSaveToCloud(options),
  requestSave: options => saveToCloud(options)
}) : noopQuestionManager;

let studyNotes = null;

function setCombinedImageNoteMode(mode) {
  const normalized = ["note", "study", "edit"].includes(mode) ? mode : "note";
  el.noteView?.classList.toggle("hidden", normalized !== "note");
  el.pdfStudyView?.classList.toggle("hidden", normalized !== "study");
  el.pdfEditView?.classList.toggle("hidden", normalized !== "edit");
  [[el.noteModeBtn, "note"], [el.pdfStudyModeBtn, "study"], [el.pdfEditModeBtn, "edit"]].forEach(([button, value]) => {
    button?.classList.toggle("active", normalized === value);
    button?.setAttribute("aria-pressed", String(normalized === value));
  });
}

const noopImageMemory = {
  apply: () => {},
  bindEvents: () => {},
  ensureFilterUi: () => {},
  ensureMaterialDefaultNoteId: async (_materialId, preferredNoteId) => preferredNoteId || null,
  getMaterials: () => [],
  render: () => {},
  renderMasks: () => {},
  renderViewer: () => {},
  serialize: () => ({
    pdfMaterials: [], pdfRevealStates: {}, selectedPdfId: "",
    selectedMaskId: "", pdfSearchQuery: ""
  })
};

function instantiateImageMemory(factory) {
  return factory({
    el,
    getCurrentUser: () => isInteractionReady() ? currentUser : null,
    getStorage: () => storage,
    getQuestionSubjects: () => getStudySubjects(allQuestions),
    requestAutoSave: options => autoSaveToCloud(options),
    requestSave: options => saveToCloud(options),
    onViewModeChange: mode => setCombinedImageNoteMode(mode),
    onOpenMaterialNote: materialId => studyNotes?.openMaterialNote(materialId),
    confirmMaterialReplacement: (material, pageCount) => studyNotes?.confirmMaterialReplacement(material, pageCount),
    finalizeMaterialReplacement: decision => studyNotes?.finalizeMaterialReplacement(decision),
    confirmMaterialDeletion: materials => studyNotes?.confirmMaterialDeletion(materials),
    archiveMaterialLinkedNotes: (decision, operation) => studyNotes?.archiveMaterialLinkedNotes(decision, operation),
    finalizeMaterialDeletion: decision => studyNotes?.finalizeMaterialDeletion(decision)
  });
}

let imageMemory = createImageMemoryFactory
  ? instantiateImageMemory(createImageMemoryFactory)
  : noopImageMemory;
let dedicatedImageMemoryPromise = null;

async function ensureDedicatedImageMemory() {
  if (imageMemory !== noopImageMemory) return imageMemory;
  if (!dedicatedImageMemoryPromise) {
    dedicatedImageMemoryPromise = import("./features/image-memory.js").then(module => {
      imageMemory = instantiateImageMemory(module.createImageMemory);
      return imageMemory;
    }).catch(error => {
      dedicatedImageMemoryPromise = null;
      throw error;
    });
  }
  return dedicatedImageMemoryPromise;
}

studyNotes = createStudyNotes({
  // Notes use an independent Firestore/Storage save pipeline. In the
  // dedicated editor an authenticated user must still be able to retry or
  // restore an IndexedDB draft when the legacy app-wide cloud load failed.
  getCurrentUser: () => selectNoteFeatureUser({
    dedicatedEditor: noteEditorRoute,
    noteEditorReady: isNoteEditorReady(),
    user: currentUser,
    interactionReady: isInteractionReady()
  }),
  getDb: () => db,
  getStorage: () => storage,
  usesFirebaseEmulator: () => useFirebaseEmulators,
  getMaterials: () => imageMemory.getMaterials(),
  startupMetrics: noteEditorStartupMetrics,
  prepareNoteResources: async note => {
    if (!noteEditorRoute || note?.type !== "material-linked") return;
    await ensureDedicatedImageMemory();
    const result = await loadNoteEditorMaterials({ session: activeSyncSession });
    if (result.stale) return;
    el.cloudStatus.textContent = result.source === "legacy"
      ? "Firebase接続済みです。旧形式の教材データを読み込みました。通常画面で次回保存すると、以後は分割データから読み込みます。"
      : result.loaded
        ? "Firebase接続済みです。ノート用の教材データを読み込みました。"
        : "Firebase接続済みですが、連携教材データが見つかりません。";
  },
  ensureMaterialDefaultNoteId: (materialId, preferredNoteId) =>
    imageMemory.ensureMaterialDefaultNoteId(materialId, preferredNoteId),
  activateSection: (mode, { refresh = true } = {}) => {
    setCombinedImageNoteMode(mode);
    if (mode === "note" && refresh) void studyNotes.refresh();
  }
});

function renderManageTable() { questionManager.render(); }
function renderManageFilterUi() { questionManager.renderFilter(); }
function resetBulkImportState() { questionManager.resetBulkImport(); }
function renderPdfTable() { imageMemory.render(); }
function renderPdfFilterUi() { imageMemory.ensureFilterUi(); }
function renderPdfMaskTable() { imageMemory.renderMasks(); }
function renderPdfViewer(preserveScroll = false) { imageMemory.renderViewer(preserveScroll); }


function getCurrentQuestionAnswers(q) {
  return normalizeQuestionAnswers(q?.answers || []);
}

function ensureCurrentQuestionAnswers(q) {
  if (!q) return [];
  const normalized = getCurrentQuestionAnswers(q);
  if (JSON.stringify(q.answers || []) !== JSON.stringify(normalized)) {
    q.answers = normalized;
  }
  return normalized;
}



function getPrimarySubcategories() {
  return getStudyPrimaryCategories(allQuestions, subjectFilter);
}

function getRelatedSubcategories() {
  return getStudyRelatedCategories(allQuestions, subjectFilter, selectedPrimarySubcategory);
}

function renderPrimarySubcategorySelect() {
  if (!el.primarySubcategorySelect) return;
  const primaryItems = getPrimarySubcategories();

  if (!primaryItems.length) {
    el.primarySubcategorySelect.innerHTML = '<option value="">章・大分類は未登録です</option>';
    return;
  }

  el.primarySubcategorySelect.innerHTML = '<option value="">章・大分類を選択してください</option>' +
    primaryItems.map(item => `
      <option value="${escapeHtml(item)}" ${item === selectedPrimarySubcategory ? "selected" : ""}>
        ${escapeHtml(item)}
      </option>
    `).join("");
}

function renderRelatedSubcategoryChecklist() {
  const list = el.relatedSubcategoryChecklist;
  if (!list) return;

  if (!allQuestions.length) {
    list.innerHTML = '<div class="condition-group-help">問題が0件です。問題管理タブから問題を追加、またはJSON一括登録してください。</div>';
    return;
  }

  if (!selectedPrimarySubcategory) {
    list.innerHTML = '<div class="condition-group-help">章・大分類を選択すると追加カテゴリが表示されます。</div>';
    return;
  }

  const related = getRelatedSubcategories();

  if (!related.length) {
    list.innerHTML = '<div class="condition-group-help">対象の問題には追加カテゴリがありません。</div>';
    return;
  }

  list.innerHTML = related.map(tag => {
    const checked = selectedSubcategories.includes(tag);
    return `
      <label class="subcat-check-row ${checked ? "is-active" : ""}">
        <input type="checkbox" value="${escapeHtml(tag)}" ${checked ? "checked" : ""}>
        <span>${escapeHtml(tag)}</span>
      </label>
    `;
  }).join("");

  [...list.querySelectorAll("input[type='checkbox']")].forEach(input => {
    input.addEventListener("change", () => {
      const value = input.value;
      if (input.checked) {
        if (!selectedSubcategories.includes(value)) selectedSubcategories.push(value);
      } else {
        selectedSubcategories = selectedSubcategories.filter(tag => tag !== value);
      }
      applyStudyFilterChange();
    });
  });
}

function renderStudyFilterControls() {
  updateSubjectOptions();
  renderPrimarySubcategorySelect();
  renderRelatedSubcategoryChecklist();
  renderConditionGroups();
}

function clearCurrentStudyCondition({ resetSubject = false } = {}) {
  if (resetSubject) subjectFilter = "all";
  selectedPrimarySubcategory = "";
  selectedSubcategories = [];
}

function getCurrentStudyCondition() {
  return normalizeStudyCondition(allQuestions, {
    subject: subjectFilter,
    primaryCategory: selectedPrimarySubcategory,
    selectedRelatedCategories: selectedSubcategories
  });
}

function addCurrentStudyCondition() {
  const condition = getCurrentStudyCondition();
  if (!condition.primaryCategory) {
    alert("条件に追加する章・大分類を選択してください。");
    return;
  }

  const key = JSON.stringify(condition);
  if (!studyConditionGroups.some(group => JSON.stringify(group) === key)) {
    studyConditionGroups.push(condition);
  }

  clearCurrentStudyCondition();
  applyStudyFilterChange();
}

function renderConditionGroups() {
  if (!el.conditionGroupList) return;
  studyConditionGroups = normalizeStudyConditionGroups(allQuestions, studyConditionGroups);

  if (!studyConditionGroups.length) {
    el.conditionGroupList.innerHTML = '<div class="condition-group-help">追加済みの条件はありません。</div>';
    return;
  }

  el.conditionGroupList.innerHTML = studyConditionGroups.map((condition, index) => {
    const labels = [
      condition.subject === "all" ? "全教科" : condition.subject,
      condition.primaryCategory,
      ...condition.selectedRelatedCategories
    ];
    return `
      <div class="condition-group-card">
        <div class="condition-group-header">
          <div class="condition-group-title">条件${index + 1}</div>
          <button class="condition-group-remove" type="button" data-remove-condition="${index}" title="条件${index + 1}を削除" aria-label="条件${index + 1}を削除">×</button>
        </div>
        <div class="condition-group-tags">
          ${labels.map(label => `<span class="condition-group-tag">${escapeHtml(label)}</span>`).join("")}
        </div>
      </div>
    `;
  }).join("");

  [...el.conditionGroupList.querySelectorAll("[data-remove-condition]")].forEach(button => {
    button.addEventListener("click", () => {
      studyConditionGroups.splice(Number(button.dataset.removeCondition), 1);
      applyStudyFilterChange();
    });
  });
}

function applyStudyFilterChange({ reshuffle = orderMode === "random", save = true } = {}) {
  cleanupStaleStudyFilters();
  studyMode = "normal";
  currentIndex = 0;
  renderStudy({ reshuffle });
  if (save) autoSaveToCloud();
}

function getQuestionState(qid) {
  const value = questionStatuses[qid];
  return value === 1 || value === 2 ? value : null;
}

function setQuestionState(qid, state) {
  if (!qid) return;
  if (state === 1 || state === 2) {
    questionStatuses[qid] = state;
  } else {
    delete questionStatuses[qid];
  }
}

function isAnsweredQuestion(qid) {
  const state = getQuestionState(qid);
  return state === 1 || state === 2;
}

function isWeakQuestion(qid) {
  return getQuestionState(qid) === 2;
}

function migrateQuestionStatusesToFlags() {
  const migrated = {};
  Object.entries(questionStatuses || {}).forEach(([qid, value]) => {
    if (value === 1 || value === "known" || value === "done" || value === true) {
      migrated[qid] = 1;
    } else if (value === 2 || value === "unknown" || value === "wrong" || value === "weak") {
      migrated[qid] = 2;
    }
  });
  questionStatuses = migrated;
}

function recalcProgressFromQuestionStates() {
  progress = {};
  allQuestions.forEach(q => {
    ensureProgressRow(q.subject);
    const state = getQuestionState(q.id);
    if (state === 1 || state === 2) progress[q.subject].known += 1;
    if (state === 2) progress[q.subject].unknown += 1;
  });
  wrongQuestionIds = allQuestions.filter(q => getQuestionState(q.id) === 2).map(q => q.id);
}

function currentQuestion() {
  const q = filteredQuestions[currentIndex] || null;
  if (q) ensureCurrentQuestionAnswers(q);
  return q;
}



function resetWrongQuestions() {
  allQuestions.forEach(q => {
    if (getQuestionState(q.id) === 2) {
      setQuestionState(q.id, null);
    }
  });

  recalcProgressFromQuestionStates();
  buildFilteredQuestions();
  renderProgressTable();
  renderStudy();
  autoSaveToCloud({ allowEmptyProgress: true });
}


function resetStudyFiltersToAll() {
  clearCurrentStudyCondition({ resetSubject: true });
  studyConditionGroups = [];
  currentIndex = 0;

  applyStudyFilterChange({ reshuffle: orderMode === "random" });
}


function getBaseStudyQuestions() {
  return filterQuestionsForStudy(allQuestions, {
    draftCondition: getCurrentStudyCondition(),
    conditionGroups: studyConditionGroups
  });
}

function applyCurrentStudyMode({ reshuffle = false } = {}) {
  const base = getBaseStudyQuestions();
  let nextQuestions;

  if (studyMode === "wrongOnly") {
    const wrongSet = new Set(wrongQuestionIds);
    nextQuestions = base.filter(q => wrongSet.has(q.id));
  } else if (studyMode === "unansweredOnly") {
    nextQuestions = base.filter(q => getQuestionState(q.id) === null);
  } else {
    nextQuestions = base;
  }

  if (orderMode === "random") {
    if (reshuffle || !filteredQuestions.length) {
      nextQuestions = shuffle(nextQuestions);
    } else {
      const nextById = new Map(nextQuestions.map(question => [question.id, question]));
      const retained = filteredQuestions
        .map(question => nextById.get(question.id))
        .filter(Boolean);
      const retainedIds = new Set(retained.map(question => question.id));
      nextQuestions = [...retained, ...nextQuestions.filter(question => !retainedIds.has(question.id))];
    }
  }

  filteredQuestions = nextQuestions;
  if (currentIndex >= filteredQuestions.length) currentIndex = 0;
}

function renderQuestionImage(q) {
  if (q && q.imageUrl) {
    el.questionImage.src = q.imageUrl;
    el.questionImage.alt = q.imageName || "問題画像";
    el.questionImageWrap.style.display = "block";
  } else {
    el.questionImage.removeAttribute("src");
    el.questionImage.alt = "";
    el.questionImageWrap.style.display = "none";
  }
}

function ensureProgressRow(subject) {
  if (!progress[subject]) progress[subject] = { known: 0, unknown: 0 };
}


function cleanupStaleStudyFilters() {
  const normalized = normalizeStudyCondition(allQuestions, {
    subject: subjectFilter,
    primaryCategory: selectedPrimarySubcategory,
    selectedRelatedCategories: selectedSubcategories
  });
  subjectFilter = normalized.subject;
  selectedPrimarySubcategory = normalized.primaryCategory;
  selectedSubcategories = normalized.selectedRelatedCategories;
  studyConditionGroups = normalizeStudyConditionGroups(allQuestions, studyConditionGroups);

  if (currentIndex >= filteredQuestions.length) {
    currentIndex = 0;
  }

  if (!allQuestions.length) {
    subjectFilter = "all";
    selectedSubcategories = [];
    selectedPrimarySubcategory = "";
    studyConditionGroups = [];
    currentIndex = 0;
  }
}


function updateSubjectOptions() {
  if (!el.subjectFilter) return;
  const subjects = getStudySubjects(allQuestions);
  if (subjectFilter !== "all" && !subjects.includes(subjectFilter)) subjectFilter = "all";
  el.subjectFilter.innerHTML = '<option value="all">すべての教科</option>' +
    subjects.map(subject => `<option value="${escapeHtml(subject)}">${escapeHtml(subject)}</option>`).join("");
  el.subjectFilter.value = subjectFilter;
}


function buildFilteredQuestions(options = {}) {
  applyCurrentStudyMode(options);
}

function updateStudyStatsOnly() {
  const counters = calculateStudyCounters(filteredQuestions, currentIndex, questionStatuses);
  el.totalCount.textContent = String(counters.total);
  el.currentCount.textContent = String(counters.current);
  el.correctCount.textContent = String(counters.known);
  el.wrongCount.textContent = String(counters.weak);
}

function renderStudy({ reshuffle = false } = {}) {
  cleanupStaleStudyFilters();
  renderStudyFilterControls();
  buildFilteredQuestions({ reshuffle });
  updateStudyStatsOnly();

  el.chooseIphone.classList.toggle("active", deviceMode === "iphone");
  el.chooseIpad.classList.toggle("active", deviceMode === "ipad");
  el.iphoneArea.classList.toggle("hidden", deviceMode !== "iphone");
  el.ipadArea.classList.toggle("hidden", deviceMode !== "ipad");

  const rangeText = studyConditionGroups.length
    ? `追加条件: ${studyConditionGroups.length}件`
    : (subjectFilter === "all" ? "全教科" : subjectFilter);
  const selectedCategoryLabels = [selectedPrimarySubcategory, ...selectedSubcategories].filter(Boolean);
  const subcatText = !studyConditionGroups.length && selectedCategoryLabels.length
    ? ` / カテゴリ: ${selectedCategoryLabels.join("・")}`
    : "";
  const orderText = orderMode === "random" ? "ランダム" : "順番どおり";
  const modeText = studyMode === "wrongOnly"
    ? " / 苦手復習"
    : studyMode === "unansweredOnly"
      ? " / 未解答のみ"
      : "";
  el.studyMeta.textContent = `${deviceMode === "iphone" ? "iPhone版" : "iPad版"} / ${rangeText}${subcatText} / ${orderText}${modeText}`;

  renderStudyQuestionCard(currentQuestion());
  updateStudyNavigationButtons();
}

// 問題カードの中身（renderStudyとrenderStudyCurrentOnlyで共通）。選択問題は
// 問題文と選択肢のボタンに分けて表示する（改訂14）。
// The contents of the study card. A choice question shows the question text
// and its options as buttons (revision 14).
function renderStudyQuestionCard(q) {
  closeStudyBlankPopover();
  const choice = q ? parseChoiceQuestion(q) : null;
  // 穴埋め問題は、iPhone版では空欄を押して4択で答える（改訂19）。
  const blank = q && !choice && deviceMode === "iphone" ? parseBlankQuestion(q) : null;
  // 表のセルに空欄がある問題は、iPad版ではセルの中に書いて答える（改訂21）。
  const cellBlanks = q && !choice && deviceMode !== "iphone" ? parseStudyCellBlanks(q) : null;
  studyCardQuestion = q || null;
  studyChoiceState = choice
    ? { questionId: q.id, choice, selected: [], result: null, revealed: false }
    : null;
  studyBlankState = blank
    ? {
      questionId: q.id,
      question: q,
      parsed: blank,
      pool: null,
      blanks: blank.blanks.map(item => ({ ...item, choices: null, picked: null })),
      result: null,
      revealed: false
    }
    : null;
  studyCellInputState = cellBlanks
    ? { questionId: q.id, parsed: cellBlanks, result: null, revealed: false }
    : null;
  renderStudyQuestionHead(q, choice);

  if (!q) {
    el.question.textContent = allQuestions.length ? "条件に合う問題がありません。" : "問題がありません。";
    renderQuestionImage(null);
    el.answerBox.innerHTML = "";
    el.explainBox.innerHTML = "";
    el.answerBox.style.display = "none";
    el.explainBox.style.display = "none";
    clearIpadAnswerInputs();
    clearJudgeStatus();
    renderStudyChoices();
    updateStudyBlankView();
    return;
  }

  if (blank) renderStudyBlankQuestion();
  else if (cellBlanks) el.question.replaceChildren(...createStudyRichText(q.question, { blankMode: "input" }));
  else renderStudyText(el.question, choice ? choice.stem : formatDisplayText(q.question));
  renderQuestionImage(q);
  if (choice) {
    // Filled with the verdict and the correct options when they are shown.
    el.answerBox.innerHTML = "";
    renderStudyExplanation(q.explanation, { heading: false });
  } else {
    el.answerBox.innerHTML = `<b>正解</b><br>${ensureCurrentQuestionAnswers(q).map(escapeDisplayText).join("\n")}`;
    renderStudyExplanation(q.explanation, { heading: true });
  }
  el.answerBox.style.display = "none";
  el.explainBox.style.display = "none";
  if (el.studyActions) el.studyActions.classList.remove("is-floating");
  // The inputs of a question with blanks in its table are in the table.
  if (choice || cellBlanks) hideIpadAnswerInputs();
  else renderIpadAnswerInputs(q);
  clearJudgeStatus();
  renderStudyChoices();
  updateStudyBlankView();
}

function renderStudyQuestionHead(q, choice) {
  if (!el.studyQuestionHead) return;
  el.studyQuestionHead.classList.toggle("hidden", !q);
  if (!q) return;
  if (el.studyQuestionNo) el.studyQuestionNo.textContent = `Q${String(currentIndex + 1).padStart(2, "0")}`;
  if (el.studyQuestionTags) {
    const category = Array.isArray(q.subcategories) ? q.subcategories[0] : "";
    el.studyQuestionTags.textContent = [q.subject, category, choiceRequirementText(choice)]
      .filter(Boolean)
      .join("・");
  }
}

function createStudyChoiceButton(option) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "study-option";
  button.dataset.choiceLabel = option.label;
  const key = document.createElement("span");
  key.className = "study-option-key";
  key.textContent = option.label;
  const text = document.createElement("span");
  text.className = "study-option-text";
  text.textContent = option.text;
  // The order of the selected options, for questions answered in order.
  const order = document.createElement("span");
  order.className = "study-option-order hidden";
  order.setAttribute("aria-hidden", "true");
  // "（正答）" or "（誤り）" for screen readers once the answer is shown.
  const note = document.createElement("span");
  note.className = "study-sr-only";
  button.append(key, text, order, note);
  return button;
}

function renderStudyChoices() {
  const state = studyChoiceState;
  if (el.studyChoices) {
    el.studyChoices.replaceChildren(...(state ? state.choice.choices.map(createStudyChoiceButton) : []));
    el.studyChoices.classList.toggle("hidden", !state);
  }
  el.judgeBtn?.classList.toggle("hidden", !!state);
  updateStudyChoiceView();
}

function updateStudyChoiceView() {
  const state = studyChoiceState;
  el.studyCard?.classList.toggle("is-choice", !!state);
  el.studyCard?.classList.toggle("is-correct", state?.result?.correct === true);
  el.studyCard?.classList.toggle("is-incorrect", state?.result?.correct === false);
  if (!state) {
    el.studyChoiceActions?.classList.add("hidden");
    return;
  }

  const { choice, selected, result, revealed } = state;
  const settled = !!result || revealed;
  const picked = result ? result.selected : selected;
  el.studyChoices?.querySelectorAll("[data-choice-label]").forEach(button => {
    const label = button.dataset.choiceLabel;
    const order = picked.indexOf(label);
    const isAnswer = choice.answers.includes(label);
    button.disabled = settled;
    button.classList.toggle("is-selected", !settled && order >= 0);
    button.classList.toggle("is-right", settled && isAnswer);
    button.classList.toggle("is-wrong", settled && !isAnswer && order >= 0);
    if (settled) button.removeAttribute("aria-pressed");
    else button.setAttribute("aria-pressed", String(order >= 0));
    const badge = button.querySelector(".study-option-order");
    if (badge) {
      badge.textContent = order >= 0 ? String(order + 1) : "";
      badge.classList.toggle("hidden", !(choice.ordered && !settled && order >= 0));
    }
    const note = button.querySelector(".study-sr-only");
    if (note) note.textContent = !settled ? "" : isAnswer ? "（正答）" : order >= 0 ? "（誤り）" : "";
  });

  const showSubmit = choice.multiple && !settled;
  if (el.choiceSubmitBtn) {
    el.choiceSubmitBtn.classList.toggle("hidden", !showSubmit);
    el.choiceSubmitBtn.disabled = selected.length !== choice.answers.length;
  }
  el.choiceRetryBtn?.classList.toggle("hidden", !settled);
  el.studyChoiceActions?.classList.toggle("hidden", !showSubmit && !settled);

  const correctLabels = escapeHtml(choice.answers.join("、"));
  if (result) {
    el.answerBox.innerHTML = `<span class="study-verdict ${result.correct ? "is-ok" : "is-ng"}">${result.correct ? "正解" : "不正解"}</span>　正答：${correctLabels}`;
  } else if (revealed) {
    el.answerBox.innerHTML = `正答：${correctLabels}`;
  } else {
    el.answerBox.innerHTML = "";
  }
}

function handleStudyChoiceClick(event) {
  const button = event.target.closest?.("[data-choice-label]");
  const state = studyChoiceState;
  if (!button || button.disabled || !state || state.result || state.revealed) return;
  const label = button.dataset.choiceLabel;
  if (!state.choice.multiple) {
    answerStudyChoice([label]);
    return;
  }
  const index = state.selected.indexOf(label);
  if (index >= 0) state.selected.splice(index, 1);
  else if (state.selected.length < state.choice.answers.length) state.selected.push(label);
  updateStudyChoiceView();
}

function submitStudyChoices() {
  const state = studyChoiceState;
  if (!state || state.result || state.revealed) return;
  if (state.selected.length !== state.choice.answers.length) return;
  answerStudyChoice(state.selected);
}

// 選んだ選択肢を判定し、iPad版の判定と同じく「できる／まだ」に記録する。
// Judge the selected options and record the result like the iPad judgement.
function answerStudyChoice(selectedLabels) {
  const state = studyChoiceState;
  if (!state || state.result || state.revealed || !isInteractionReady()) return;
  const correct = isCorrectChoiceSelection(state.choice, selectedLabels);
  state.selected = [...selectedLabels];
  state.result = { selected: [...selectedLabels], correct };
  setQuestionState(state.questionId, correct ? 1 : 2);
  recalcProgressFromQuestionStates();
  updateStudyChoiceView();
  showAnswerAndExplanation();
  renderProgressTable();
  buildFilteredQuestions();
  updateStudyStatsOnly();
  autoSaveToCloud();
}

// 解き直す: 表示だけを戻す。記録は次に解答したときに上書きする。
// Answer again: only the display is reset; the next answer replaces the record.
function retryStudyChoice() {
  if (studyBlankState) {
    retryStudyBlank();
    return;
  }
  const state = studyChoiceState;
  if (!state || (!state.result && !state.revealed)) return;
  state.selected = [];
  state.result = null;
  state.revealed = false;
  el.answerBox.style.display = "none";
  el.explainBox.style.display = "none";
  updateStudyChoiceView();
  requestAnimationFrame(updateFloatingStudyActions);
}

function showAnswerAndExplanation() {
  if (!studyCardQuestion) return;
  const state = studyChoiceState;
  if (state && !state.result && !state.revealed) {
    // Showing the answer first does not record the question.
    state.revealed = true;
    updateStudyChoiceView();
  }
  const blankState = studyBlankState;
  if (blankState && !blankState.result && !blankState.revealed) {
    // The blanks not answered yet show their answers; nothing is recorded.
    blankState.revealed = true;
    closeStudyBlankPopover();
    updateStudyBlankView();
  }
  const cellState = studyCellInputState;
  if (cellState && !cellState.revealed) {
    // The answers are shown in the table's blanks; nothing is recorded.
    cellState.revealed = true;
    updateStudyCellInputs();
  }
  el.answerBox.style.display = "block";
  el.explainBox.style.display = "block";
  requestAnimationFrame(updateFloatingStudyActions);
}


// ---- 穴埋め問題の4択（改訂19） ----
// Fill-in-the-blank questions on the iPhone version (revision 19): the blanks
// of the question are boxes; tapping one shows four choices, and a choice is
// marked right (green) or wrong (red, with the answer in green). When every
// blank is answered, the question is recorded like a choice question: できる
// when all are right, まだ otherwise. Showing the answer first records nothing.

const BLANK_MARKS = {
  right: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  wrong: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/></svg>'
};

function studyBlankByLetter(letter) {
  return studyBlankState?.blanks.find(blank => blank.letter === letter) || null;
}

// The place of a blank in the question, filled by updateStudyBlankView.
function createStudyBlankSlot(letter) {
  const slot = document.createElement("span");
  slot.className = "study-blank-slot";
  slot.dataset.blankLetter = letter;
  return slot;
}

function renderStudyBlankQuestion() {
  const state = studyBlankState;
  if (!state) return;
  // A question with a table has its blanks in the table's cells too.
  if (textHasTable(state.question.question)) {
    el.question.replaceChildren(...createStudyRichText(state.question.question, { blankMode: "slot" }));
    return;
  }
  const nodes = state.parsed.segments.map(segment => (
    segment.type === "text" ? document.createTextNode(segment.text) : createStudyBlankSlot(segment.letter)
  ));
  el.question.replaceChildren(...nodes);
}

function createStudyBlankMark(kind) {
  const mark = document.createElement("span");
  mark.className = "study-blank-mark";
  mark.innerHTML = BLANK_MARKS[kind];
  return mark;
}

// A word in a blank and, for screen readers, what it is. The note stays out
// of the word's box, which would otherwise show an empty piece of the box
// where a line breaks after the word.
function createStudyBlankWord(className, text, note, { mark = "", prefix = "" } = {}) {
  const word = document.createElement("span");
  // A short word stays on one line; a sentence wraps.
  word.className = `${className}${text.length <= 12 ? " is-nowrap" : ""}`;
  if (mark) word.append(createStudyBlankMark(mark));
  word.append(document.createTextNode(`${prefix}${text}`));
  const hidden = document.createElement("span");
  hidden.className = "study-sr-only";
  hidden.textContent = note;
  return [word, hidden];
}

// One place of a blank in the question, as its state shows it.
function renderStudyBlankSlot(slot, blank, state) {
  const settled = !!state.result || state.revealed;
  if (blank.picked !== null) {
    const right = blank.picked === blank.answer;
    const nodes = createStudyBlankWord(
      `study-blank-word ${right ? "is-right" : "is-wrong"}`,
      blank.picked,
      right ? "（正解）" : "（不正解）",
      { mark: right ? "right" : "wrong" }
    );
    if (!right) {
      // In a table cell the answer goes on its own line below, without the arrow.
      const prefix = slot.closest(".study-table") ? "" : "→ ";
      nodes.push(...createStudyBlankWord("study-blank-word is-correction", blank.answer, "（正答）", { prefix }));
    }
    slot.replaceChildren(...nodes);
    return;
  }
  if (settled) {
    slot.replaceChildren(...createStudyBlankWord("study-blank-word is-revealed", blank.answer, "（正答）"));
    return;
  }
  let button = slot.querySelector(".study-blank");
  if (!button) {
    button = document.createElement("button");
    button.type = "button";
    button.className = "study-blank";
    button.dataset.blankLetter = blank.letter;
    button.setAttribute("aria-haspopup", "listbox");
    const line = document.createElement("span");
    line.className = "study-blank-line";
    line.setAttribute("aria-hidden", "true");
    button.append(line);
    slot.replaceChildren(button);
  }
  const open = el.studyBlankPopover?.dataset.blankLetter === blank.letter && !el.studyBlankPopover.hidden;
  button.setAttribute("aria-expanded", String(open));
  button.setAttribute("aria-label", `空欄${state.blanks.length > 1 ? blank.letter : ""}（押すと選択肢）`);
}

function studyBlankAnswerText(state) {
  return state.blanks
    .map(blank => state.blanks.length > 1 ? `${blank.letter} ${blank.answer}` : blank.answer)
    .join("、");
}

function updateStudyBlankView() {
  const state = studyBlankState;
  el.studyCard?.classList.toggle("is-blank", !!state);
  if (!state) return;
  el.studyCard?.classList.toggle("is-correct", state.result?.correct === true);
  el.studyCard?.classList.toggle("is-incorrect", state.result?.correct === false);
  el.question.querySelectorAll(".study-blank-slot").forEach(slot => {
    const blank = studyBlankByLetter(slot.dataset.blankLetter);
    if (blank) renderStudyBlankSlot(slot, blank, state);
  });

  const settled = !!state.result || state.revealed;
  el.choiceSubmitBtn?.classList.add("hidden");
  el.choiceRetryBtn?.classList.toggle("hidden", !settled);
  el.studyChoiceActions?.classList.toggle("hidden", !settled);

  const answers = escapeHtml(studyBlankAnswerText(state));
  if (state.result) {
    const { correct, right, total } = state.result;
    const count = total > 1 && !correct ? `（${total}つ中${right}つ正解）` : "";
    el.answerBox.innerHTML = `<span class="study-verdict ${correct ? "is-ok" : "is-ng"}">${correct ? "正解" : "不正解"}</span>${count}　正答：${answers}`;
  } else if (state.revealed) {
    el.answerBox.innerHTML = `正答：${answers}`;
  } else {
    el.answerBox.innerHTML = "";
  }
}

function openStudyBlank(letter, anchor, { fromKeyboard = false } = {}) {
  const state = studyBlankState;
  const blank = studyBlankByLetter(letter);
  if (!state || !blank || state.result || state.revealed || blank.picked !== null) return;
  if (!isInteractionReady()) return;
  const popover = el.studyBlankPopover;
  if (!popover) return;
  if (!popover.hidden && popover.dataset.blankLetter === letter) {
    closeStudyBlankPopover({ restoreFocus: fromKeyboard });
    return;
  }
  if (!blank.choices) {
    state.pool ||= createBlankChoicePool(allQuestions, state.question.subject);
    blank.choices = buildBlankChoices({
      question: state.question,
      parsed: state.parsed,
      blankIndex: blank.index,
      pool: state.pool
    })?.choices || [blank.answer];
  }

  popover.dataset.blankLetter = letter;
  popover.setAttribute("aria-label", `空欄${state.blanks.length > 1 ? letter : ""}の選択肢`);
  popover.replaceChildren(...blank.choices.map((choice, index) => {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "study-blank-option";
    option.setAttribute("role", "option");
    option.dataset.blankChoice = String(index);
    option.textContent = choice;
    return option;
  }));
  popover.hidden = false;
  updateStudyBlankView();
  positionStudyBlankPopover(anchor);
  if (fromKeyboard) popover.querySelector(".study-blank-option")?.focus();
}

// Below the blank, or above it when it does not fit below; inside the card.
function positionStudyBlankPopover(anchor) {
  const popover = el.studyBlankPopover;
  const card = el.studyCard;
  if (!popover || !card || !anchor) return;
  const cardRect = card.getBoundingClientRect();
  const anchorRect = anchor.getBoundingClientRect();
  popover.style.left = "0px";
  popover.style.top = "0px";
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;
  const gap = 6;
  const margin = 8;
  const left = Math.min(
    Math.max(anchorRect.left - cardRect.left, margin),
    Math.max(margin, card.clientWidth - width - margin)
  );
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  const fitsBelow = anchorRect.bottom + gap + height <= viewportHeight - margin;
  const fitsAbove = anchorRect.top - gap - height >= margin;
  const below = fitsBelow || !fitsAbove;
  const top = below
    ? anchorRect.bottom - cardRect.top + gap
    : anchorRect.top - cardRect.top - gap - height;
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
  popover.classList.toggle("is-above", !below);
  if (below && !fitsBelow) popover.scrollIntoView?.({ block: "nearest" });
}

function closeStudyBlankPopover({ restoreFocus = false } = {}) {
  const popover = el.studyBlankPopover;
  if (!popover || popover.hidden) return;
  const letter = popover.dataset.blankLetter;
  popover.hidden = true;
  popover.replaceChildren();
  delete popover.dataset.blankLetter;
  if (studyBlankState) updateStudyBlankView();
  if (restoreFocus && letter) el.question?.querySelector(`.study-blank[data-blank-letter="${letter}"]`)?.focus();
}

function answerStudyBlank(choiceIndex) {
  const state = studyBlankState;
  const popover = el.studyBlankPopover;
  const blank = studyBlankByLetter(popover?.dataset.blankLetter);
  if (!state || !blank || state.result || state.revealed || blank.picked !== null) return;
  if (!isInteractionReady()) return;
  const choice = blank.choices?.[choiceIndex];
  if (choice === undefined) return;
  blank.picked = choice;
  closeStudyBlankPopover();
  if (state.blanks.every(item => item.picked !== null)) finishStudyBlank();
  else updateStudyBlankView();
}

// Every blank answered: record the question like the choice questions.
function finishStudyBlank() {
  const state = studyBlankState;
  if (!state || state.result) return;
  const right = state.blanks.filter(blank => blank.picked === blank.answer).length;
  const correct = right === state.blanks.length;
  state.result = { correct, right, total: state.blanks.length };
  setQuestionState(state.questionId, correct ? 1 : 2);
  recalcProgressFromQuestionStates();
  updateStudyBlankView();
  showAnswerAndExplanation();
  renderProgressTable();
  buildFilteredQuestions();
  updateStudyStatsOnly();
  autoSaveToCloud();
}

// 解き直す: the blanks are empty again, their choices in a new order. The
// next answer replaces the record.
function retryStudyBlank() {
  const state = studyBlankState;
  if (!state || (!state.result && !state.revealed)) return;
  state.blanks.forEach(blank => {
    blank.picked = null;
    if (blank.choices) blank.choices = shuffleChoices(blank.choices);
  });
  state.result = null;
  state.revealed = false;
  el.answerBox.style.display = "none";
  el.explainBox.style.display = "none";
  updateStudyBlankView();
  requestAnimationFrame(updateFloatingStudyActions);
}

function handleStudyBlankClick(event) {
  const button = event.target.closest?.(".study-blank");
  if (!button || !el.question.contains(button)) return;
  // A click from the keyboard (Enter, Space) has no pointer position.
  openStudyBlank(button.dataset.blankLetter, button, { fromKeyboard: event.detail === 0 });
}

function handleStudyBlankPopoverClick(event) {
  const option = event.target.closest?.("[data-blank-choice]");
  if (!option) return;
  answerStudyBlank(Number(option.dataset.blankChoice));
}

function handleStudyBlankOutsidePointer(event) {
  const popover = el.studyBlankPopover;
  if (!popover || popover.hidden) return;
  if (popover.contains(event.target) || event.target.closest?.(".study-blank")) return;
  closeStudyBlankPopover();
}

function handleStudyBlankKeydown(event) {
  const popover = el.studyBlankPopover;
  if (!popover || popover.hidden) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeStudyBlankPopover({ restoreFocus: true });
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const options = [...popover.querySelectorAll(".study-blank-option")];
  if (!options.length) return;
  event.preventDefault();
  const index = options.indexOf(document.activeElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  options[(index + step + options.length) % options.length].focus();
}

// A swipe that scrolls a table leaves the choices behind; they close.
function handleStudyTableScroll(event) {
  const popover = el.studyBlankPopover;
  if (!popover || popover.hidden) return;
  if (event.target?.classList?.contains("study-table-wrap")) closeStudyBlankPopover();
}


// ---- 表（改訂21） ----
// Tables in a question or an explanation (revision 21): lines like
// "| 見出し | 見出し |" are shown as a table (js/core/question-tables.js).
// A blank 【a】 in a cell is answered there: with four choices on the iPhone
// version, in an input on the iPad version. Text without a table is shown as
// before.

const BLANK_LETTERS = "abcdefghijklmnopqrstuvwxyz";

// The nodes of a text with its tables. blankMode: "text" shows 【a】 as it is
// written, "slot" makes the places the iPhone version fills
// (updateStudyBlankView), "input" makes the iPad version's inputs.
function createStudyRichText(value, { blankMode = "text" } = {}) {
  const withInput = new Set();
  const inline = text => {
    if (blankMode === "text") return text ? [document.createTextNode(text)] : [];
    return splitTextAtBlanks(text).map(segment => {
      if (segment.type === "text") return document.createTextNode(segment.text);
      if (blankMode === "slot") return createStudyBlankSlot(segment.letter);
      // A blank written twice has its input at the first place.
      const first = !withInput.has(segment.letter);
      withInput.add(segment.letter);
      return createStudyCellField(segment.letter, first);
    });
  };
  return displayBlocks(value).flatMap(block => (
    block.type === "table" ? [createStudyTable(block, inline)] : inline(block.text)
  ));
}

// The table scrolls sideways by itself when it is wider than the card; its
// first column stays in place.
function createStudyTable(block, inline) {
  const wrap = document.createElement("div");
  wrap.className = "study-table-wrap";
  const table = document.createElement("table");
  table.className = "study-table";
  const row = (cells, tag) => {
    const tr = document.createElement("tr");
    for (let index = 0; index < block.columnCount; index += 1) {
      const cell = document.createElement(tag);
      if (tag === "th") cell.scope = "col";
      // Keeps a column from getting narrower than a few characters.
      const content = document.createElement("div");
      content.className = "study-table-cell";
      content.append(...inline(cells[index] ?? ""));
      cell.append(content);
      tr.append(cell);
    }
    return tr;
  };
  const head = document.createElement("thead");
  head.append(row(block.header, "th"));
  const body = document.createElement("tbody");
  body.append(...block.rows.map(cells => row(cells, "td")));
  table.append(head, body);
  wrap.append(table);
  return wrap;
}

// The question text, with its tables when it has any.
function renderStudyText(container, text) {
  if (textHasTable(text)) container.replaceChildren(...createStudyRichText(text));
  else container.textContent = text;
}

function renderStudyExplanation(explanation, { heading }) {
  const value = explanation || "解説なし";
  if (!textHasTable(value)) {
    el.explainBox.innerHTML = heading ? `<b>解説</b><br>${escapeDisplayText(value)}` : escapeDisplayText(value);
    return;
  }
  const nodes = createStudyRichText(value);
  if (heading) {
    const title = document.createElement("b");
    title.textContent = "解説";
    nodes.unshift(title, document.createElement("br"));
  }
  el.explainBox.replaceChildren(...nodes);
}

// The blanks of a question whose table has a blank in a cell, or null.
function parseStudyCellBlanks(q) {
  if (!textHasTable(q.question)) return null;
  const parsed = parseBlankQuestion(q);
  if (!parsed) return null;
  const inCell = displayBlocks(q.question).some(block => block.type === "table" &&
    [block.header, ...block.rows].some(cells => cells.some(cell => splitTextAtBlanks(cell).some(part => part.type === "blank"))));
  return inCell ? parsed : null;
}

// A blank of the iPad version: its input (at its first place) and, after
// 判定する or 答えを見る, the answer beside it.
function createStudyCellField(letter, withInput) {
  const field = document.createElement("span");
  field.className = "study-cell-field";
  field.dataset.blankLetter = letter;
  if (withInput) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "study-cell-input";
    input.dataset.answerIndex = String(BLANK_LETTERS.indexOf(letter));
    input.placeholder = letter;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("autocapitalize", "off");
    input.setAttribute("aria-label", `空欄${letter}の答え`);
    field.append(input);
  } else {
    const label = document.createElement("span");
    label.className = "study-cell-ref";
    label.textContent = `【${letter}】`;
    field.append(label);
  }
  const answer = document.createElement("span");
  answer.className = "study-cell-answer";
  answer.hidden = true;
  field.append(answer);
  return field;
}

// Each input marked right or wrong, with the answer it should have had: the
// answer of its blank, or, when the answers may go in any order, one of the
// answers no input has.
function studyCellMarks(expected, actual, ordered) {
  const key = normalizeAnswerForComparison;
  if (ordered) {
    return expected.map((answer, index) => {
      const value = actual[index] || "";
      return { right: !!value && key(value) === key(answer), answer };
    });
  }
  const left = expected.map(answer => ({ answer, key: key(answer), used: false }));
  const marks = expected.map((_, index) => {
    const value = actual[index] || "";
    const hit = value ? left.find(item => !item.used && item.key === key(value)) : null;
    if (hit) hit.used = true;
    return { right: !!hit, answer: hit ? hit.answer : "" };
  });
  const rest = left.filter(item => !item.used);
  marks.forEach(mark => {
    if (!mark.right) mark.answer = rest.shift()?.answer ?? "";
  });
  return marks;
}

// After 判定する: green or red inputs, and the answer beside each wrong or
// empty one. After 答えを見る: the answers beside the inputs.
function updateStudyCellInputs() {
  const state = studyCellInputState;
  if (!state) return;
  const marks = state.result?.marks || null;
  el.question.querySelectorAll(".study-cell-field").forEach(field => {
    const blank = state.parsed.blanks.find(item => item.letter === field.dataset.blankLetter);
    if (!blank) return;
    const mark = marks?.[blank.index] || null;
    const input = field.querySelector(".study-cell-input");
    if (input) {
      input.classList.toggle("is-right", mark?.right === true);
      input.classList.toggle("is-wrong", !!mark && !mark.right);
      if (mark && !mark.right) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }
    const answer = field.querySelector(".study-cell-answer");
    if (!answer) return;
    const show = mark ? !mark.right : state.revealed;
    answer.hidden = !show;
    if (!show) {
      answer.replaceChildren();
      return;
    }
    answer.replaceChildren(...(mark
      ? createStudyBlankWord("study-blank-word is-correction", mark.answer, "（正答）", { prefix: "→ " })
      : createStudyBlankWord("study-blank-word is-revealed", blank.answer, "（正答）")));
  });
}


function previousQuestion() {
  if (!filteredQuestions.length) return;

  if (currentIndex <= 0) {
    currentIndex = 0;
    updateStudyNavigationButtons();
    return;
  }

  currentIndex -= 1;
  renderStudy();
  renderProgressTable();
  autoSaveToCloud();
}

function updateStudyNavigationButtons() {
  const disabled = currentIndex <= 0 || filteredQuestions.length === 0;

  if (el.prevBtn) {
    el.prevBtn.disabled = disabled;
  }

  if (el.prevBtnIpad) {
    el.prevBtnIpad.disabled = disabled;
  }

  if (el.nextBtn) {
    el.nextBtn.disabled = filteredQuestions.length === 0;
  }

  if (el.nextBtnIpad) {
    el.nextBtnIpad.disabled = filteredQuestions.length === 0;
  }
}

function nextQuestion() {
  if (!filteredQuestions.length) return;
  currentIndex = (currentIndex + 1) % filteredQuestions.length;
  renderStudy();
  renderProgressTable();
  autoSaveToCloud();

  updateStudyNavigationButtons();
}


function advanceAfterAnswer() {
  if (studyMode === "unansweredOnly") {
    buildFilteredQuestions();
    if (!filteredQuestions.length) {
      studyMode = "normal";
      currentIndex = 0;
      renderStudy();
      renderProgressTable();
      autoSaveToCloud();
      alert("未解答問題はなくなりました。先頭に戻ります。");
      return;
    }
    if (currentIndex >= filteredQuestions.length) currentIndex = 0;
    renderStudy();
    renderProgressTable();
    autoSaveToCloud();
    return;
  }

  nextQuestion();
}
function markKnown() {
  const q = currentQuestion();
  if (!q) return;
  setQuestionState(q.id, 1);
  recalcProgressFromQuestionStates();
  renderProgressTable();
  buildFilteredQuestions();
  updateStudyStatsOnly();
  autoSaveToCloud();
}

function markUnknown() {
  const q = currentQuestion();
  if (!q) return;
  setQuestionState(q.id, 2);
  recalcProgressFromQuestionStates();
  renderProgressTable();
  buildFilteredQuestions();
  updateStudyStatsOnly();
  autoSaveToCloud();
}

function reviewWrongOnly() {
  studyMode = "wrongOnly";
  buildFilteredQuestions();
  if (!filteredQuestions.length) {
    studyMode = "normal";
    buildFilteredQuestions();
    alert("苦手問題はありません。");
    return;
  }
  currentIndex = 0;
  renderStudyCurrentOnly();
}

function reviewUnansweredOnly() {
  studyMode = "unansweredOnly";
  buildFilteredQuestions();
  if (!filteredQuestions.length) {
    studyMode = "normal";
    buildFilteredQuestions();
    currentIndex = 0;
    alert("未解答問題はありません。先頭に戻ります。");
    renderStudy();
    return;
  }
  currentIndex = 0;
  renderStudyCurrentOnly();
}

function renderStudyCurrentOnly() {
  el.totalCount.textContent = String(filteredQuestions.length);
  el.currentCount.textContent = String(filteredQuestions.length ? currentIndex + 1 : 0);
  const q = currentQuestion();
  if (!q) return;
  el.studyMeta.textContent = `${deviceMode === "iphone" ? "iPhone版" : "iPad版"} / 苦手復習`;
  renderStudyQuestionCard(q);
}

function getAnswerLabel(index, orderSensitive) {
  if (orderSensitive) {
    const labels = ["a", "b", "c", "d", "e", "f", "g", "h"];
    return labels[index] ? `${labels[index]}` : `${index + 1}`;
  }
  return `回答${index + 1}`;
}

function renderIpadAnswerInputs(q) {
  if (!el.multiAnswerArea || !el.userAnswer) return;

  const normalizedAnswers = ensureCurrentQuestionAnswers(q);
  const answerCount = Math.max(1, normalizedAnswers.length || 1);
  const orderSensitive = isOrderSensitiveQuestion(q);

  // 旧textareaは内部互換用に残し、画面では回答数分のテキストボックスを使う。
  // Keep the old textarea for compatibility, but use one input per answer on screen.
  el.userAnswer.style.display = "none";
  el.userAnswer.value = "";
  el.multiAnswerArea.innerHTML = "";

  for (let index = 0; index < answerCount; index++) {
    const row = document.createElement("div");
    row.className = "multi-answer-row";

    const label = document.createElement("div");
    label.className = "multi-answer-label";
    label.textContent = getAnswerLabel(index, orderSensitive);

    const input = document.createElement("input");
    input.className = "multi-answer-input";
    input.type = "text";
    input.dataset.answerIndex = String(index);
    input.placeholder = orderSensitive
      ? `${getAnswerLabel(index, orderSensitive)} の答え`
      : `${index + 1}つ目の答え`;

    row.appendChild(label);
    row.appendChild(input);
    el.multiAnswerArea.appendChild(row);
  }
}

function clearIpadAnswerInputs() {
  if (el.multiAnswerArea) el.multiAnswerArea.innerHTML = "";
  if (el.userAnswer) {
    el.userAnswer.value = "";
    el.userAnswer.style.display = "";
  }
}

// Choice questions are answered with their options, not written.
function hideIpadAnswerInputs() {
  if (el.multiAnswerArea) el.multiAnswerArea.innerHTML = "";
  if (el.userAnswer) {
    el.userAnswer.value = "";
    el.userAnswer.style.display = "none";
  }
}

function getIpadAnswerInputs() {
  // The inputs in a table, in the order of the answers (a, b, c).
  if (studyCellInputState) {
    return [...el.question.querySelectorAll(".study-cell-input")]
      .sort((first, second) => Number(first.dataset.answerIndex) - Number(second.dataset.answerIndex));
  }
  return el.multiAnswerArea
    ? [...el.multiAnswerArea.querySelectorAll(".multi-answer-input")]
    : [];
}

function collectIpadAnswerValues() {
  const inputs = getIpadAnswerInputs();
  if (inputs.length) {
    return inputs.map(input => input.value.trim());
  }
  return normalizeQuestionAnswers(el.userAnswer.value || "");
}


function judgeIpadAnswer() {
  // A choice question is answered by pressing its options.
  if (studyChoiceState) return;
  const q = currentQuestion();
  if (!q) return;

  const inputValues = collectIpadAnswerValues();
  const rawInput = inputValues.join("\n");
  const expectedOriginal = ensureCurrentQuestionAnswers(q);
  const orderSensitive = isOrderSensitiveQuestion(q);

  if (!inputValues.some(value => value.trim())) {
    setJudgeStatus("warn", "まだ解答が入っていません。");
    return;
  }

  let isCorrect = false;
  let statusType = "ng";
  let statusMessage = "";

  if (orderSensitive) {
    const normalizedExpected = expectedOriginal.map(normalizeAnswerForComparison);
    const normalizedActual = inputValues.map(normalizeAnswerForComparison);
    const missingLabels = [];
    const wrongLabels = [];

    normalizedExpected.forEach((answer, index) => {
      const actual = normalizedActual[index] || "";
      if (!actual) missingLabels.push(getAnswerLabel(index, true));
      else if (actual !== answer) wrongLabels.push(getAnswerLabel(index, true));
    });

    const extraAnswers = normalizedActual.slice(normalizedExpected.length).filter(Boolean);

    if (
      compareAnswerLists(expectedOriginal, inputValues, { ordered: true }) &&
      !missingLabels.length &&
      !wrongLabels.length &&
      !extraAnswers.length
    ) {
      isCorrect = true;
      statusType = "ok";
      statusMessage = "正解です。";
    } else {
      const pieces = [];
      if (missingLabels.length) pieces.push(`未入力: ${missingLabels.join("、")}`);
      if (wrongLabels.length) pieces.push(`違う可能性がある欄: ${wrongLabels.join("、")}`);
      if (extraAnswers.length) pieces.push(`余計な答え: ${extraAnswers.join("、")}`);
      statusType = wrongLabels.length || extraAnswers.length ? "ng" : "warn";
      statusMessage = pieces.join("\n");
    }
  } else {
    const { missing, extra } = diffAnswerLists(expectedOriginal, inputValues);

    if (compareAnswerLists(expectedOriginal, inputValues)) {
      isCorrect = true;
      statusType = "ok";
      statusMessage = "正解です。";
    } else if (missing.length > 0 && extra.length === 0) {
      statusType = "warn";
      statusMessage = `惜しいです。\n足りない答え: ${missing.join("、")}`;
    } else {
      const pieces = [];
      if (missing.length) pieces.push(`足りない答え: ${missing.join("、")}`);
      if (extra.length) pieces.push(`余計な答え: ${extra.join("、")}`);
      statusType = "ng";
      statusMessage = pieces.join("\n");
    }
  }

  setQuestionState(q.id, isCorrect ? 1 : 2);
  recalcProgressFromQuestionStates();
  setJudgeStatus(statusType, statusMessage);
  if (studyCellInputState?.questionId === q.id) {
    // Each input in the table shows whether it is right.
    studyCellInputState.result = { marks: studyCellMarks(expectedOriginal, inputValues, orderSensitive) };
    updateStudyCellInputs();
  }
  showAnswerAndExplanation();
  renderProgressTable();
  buildFilteredQuestions();
  updateStudyStatsOnly();

  el.userAnswer.value = rawInput;
  autoSaveToCloud();
}

function setJudgeStatus(type, message) {
  el.judgeStatus.className = `status ${type}`;
  el.judgeStatus.textContent = message;
}

function clearJudgeStatus() {
  el.judgeStatus.className = "status";
  el.judgeStatus.textContent = "";
}

function updateFloatingStudyActions() {
  if (!el.studyActions || !el.studyCard) return;

  const q = currentQuestion();
  const answerVisible =
    el.answerBox.style.display === "block" || el.explainBox.style.display === "block";

  if (!q || !answerVisible) {
    el.studyActions.classList.remove("is-floating");
    return;
  }

  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;

  // 固定中に自分自身の位置を見て判定するとチカチカするため、
  // 本来の位置を測るための目印を一時的に作る。
  // If we measure the fixed element itself, it flickers.
  // So we create a temporary marker to measure the original position.
  let marker = document.getElementById("studyActionsMarker");
  if (!marker) {
    marker = document.createElement("div");
    marker.id = "studyActionsMarker";
    marker.style.height = "1px";
    marker.style.margin = "0";
    marker.style.padding = "0";
    marker.style.pointerEvents = "none";
    el.studyActions.parentNode.insertBefore(marker, el.studyActions);
  }

  const cardRect = el.studyCard.getBoundingClientRect();
  const markerRect = marker.getBoundingClientRect();
  const isFloating = el.studyActions.classList.contains("is-floating");

  // 問題カードが画面に見えている間だけ固定対象。
  // Only float while the study card is visible.
  const cardIsVisible = cardRect.top < viewportHeight && cardRect.bottom > 0;

  // ヒステリシスを入れて、境界付近で出たり消えたりしないようにする。
  // Hysteresis prevents flickering near the viewport boundary.
  const showThreshold = viewportHeight - 120;
  const hideThreshold = viewportHeight - 40;

  const shouldStartFloating = cardIsVisible && markerRect.top > showThreshold;
  const shouldStopFloating = !cardIsVisible || markerRect.top < hideThreshold;

  if (!isFloating && shouldStartFloating) {
    marker.style.height = `${el.studyActions.offsetHeight}px`;
    el.studyActions.classList.add("is-floating");
    return;
  }

  if (isFloating && shouldStopFloating) {
    el.studyActions.classList.remove("is-floating");
    marker.style.height = "1px";
  }
}

function renderProgressTable() {
  const subjects = [...new Set(allQuestions.map(q => q.subject).filter(Boolean))].sort();

  if (!subjects.length) {
    el.progressTableBody.innerHTML = '<tr><td colspan="5">問題がありません。</td></tr>';
    return;
  }

  el.progressTableBody.innerHTML = subjects.map(subject => {
    const subjectQuestions = allQuestions.filter(q => q.subject === subject);
    const total = subjectQuestions.length;
    const done = subjectQuestions.filter(q => getQuestionState(q.id) === 1).length;
    const notYet = subjectQuestions.filter(q => getQuestionState(q.id) === 2).length;
    const doneRate = total ? Math.round((done / total) * 100) : 0;

    return `
      <tr>
        <td>${escapeHtml(subject)}</td>
        <td>${total}</td>
        <td>${done}</td>
        <td>${notYet}</td>
        <td>${doneRate}%</td>
      </tr>
    `;
  }).join("");
}


function resetProgress() {
  if (!isInteractionReady()) return;
  if (!confirm("進捗をリセットしますか？")) return;
  progress = {};
  questionStatuses = {};
  wrongQuestionIds = [];
  studyMode = "normal";
  allQuestions.forEach(q => ensureProgressRow(q.subject));
  renderProgressTable();
  renderStudy();
  autoSaveToCloud({ allowEmptyProgress: true });
}

function applyStudyCondition() {
  orderMode = el.orderMode.value;
  applyStudyFilterChange({ reshuffle: orderMode === "random" });
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function showTab(tabName) {
  if (!isInteractionReady() && tabName !== "auth") {
    tabName = "auth";
  }
  document.querySelectorAll(".tab").forEach(tab => {
    const canShow = isInteractionReady() || tab.dataset.tab === "auth";
    tab.classList.toggle("active", canShow && tab.dataset.tab === tabName);
  });
  document.querySelectorAll('[id^="tab-"]').forEach(panel => panel.classList.add("hidden"));
  document.getElementById(`tab-${tabName}`).classList.remove("hidden");
}

function showDedicatedNoteEditorShell(state = "authenticating", detail = "現在の処理：ログイン状態を確認中", error = null) {
  if (!noteEditorRoute) return;
  document.querySelectorAll(".tab").forEach(tab => tab.classList.remove("active"));
  document.querySelectorAll('[id^="tab-"]').forEach(panel => panel.classList.add("hidden"));
  document.getElementById("tab-pdf")?.classList.remove("hidden");
  setCombinedImageNoteMode("note");
  studyNotes?.setStartupState?.(state, { detail, error });
}

// An exception while applying a sign-in state (for example a screen element
// missing from the HTML) must not leave the startup screen spinning: lock
// editing and tell the user to reload.
function showAuthStateFailure(error) {
  console.error("ログイン状態を画面へ反映できませんでした。", error);
  const message = error?.message || String(error);
  syncPhase = "error";
  if (activeSyncSession) {
    activeSyncSession.loaded = false;
    activeSyncSession.noteEditorReady = false;
  }
  if (el.cloudStatus) {
    el.cloudStatus.textContent =
      "ログイン状態を画面へ反映できなかったため、編集をロックしています。\n" +
      "ページを再読み込みしてください。\n" + message;
  }
  try {
    updateLoginLockedUI();
  } catch (uiError) {
    console.error("updateLoginLockedUI failed", uiError);
  }
  if (!noteEditorRoute) return;
  try {
    showDedicatedNoteEditorShell(
      "fatal-error",
      `ログイン状態を画面へ反映できませんでした。ページを再読み込みしてください。（${message}）`,
      error
    );
  } catch (shellError) {
    console.error("showDedicatedNoteEditorShell failed", shellError);
  }
}


function applyState(state) {
  isApplyingCloudState = true;
  try {
    allQuestions = Array.isArray(state.allQuestions) && state.allQuestions.length
      ? state.allQuestions.map(q => ({
          ...q,
          subcategories: normalizeSubcategories(q.subcategories || []),
          imageUrl: q.imageUrl || "",
          imagePath: q.imagePath || "",
          imageName: q.imageName || "",
          orderedAnswers: q.orderedAnswers === true
        }))
      : [];

    wrongQuestionIds = Array.isArray(state.wrongQuestionIds) ? state.wrongQuestionIds : [];
    currentIndex = Number.isInteger(state.currentIndex) ? state.currentIndex : 0;
    deviceMode = state.deviceMode || "iphone";
    const storedSubcategories = Array.isArray(state.selectedSubcategories) ? state.selectedSubcategories : [];
    const storedSubjects = Array.isArray(state.selectedSubjects) ? state.selectedSubjects : [];
    const storedPrimaryCategories = Array.isArray(state.selectedPrimarySubcategories)
      ? state.selectedPrimarySubcategories
      : [];
    subjectFilter = state.subjectFilter || (storedSubjects.length === 1 ? storedSubjects[0] : "all");
    selectedPrimarySubcategory = state.selectedPrimarySubcategory ||
      (storedPrimaryCategories.length === 1 ? storedPrimaryCategories[0] : "");
    selectedSubcategories = storedSubcategories.filter(tag => tag !== selectedPrimarySubcategory);
    studyConditionGroups = migrateStudyConditionGroups(allQuestions, state);
    migratedLegacyStudyFilters = state.studyFilterVersion !== "condition-groups-v3" &&
      studyConditionGroups.length > 0;
    orderMode = state.orderMode || "sequential";
    progress = state.progress || {};
    questionStatuses = restoreLegacyQuestionStatuses(state);
    migrateQuestionStatusesToFlags();
    recalcProgressFromQuestionStates();
    studyMode = state.studyMode || "normal";

    questionManager.apply(state);
    imageMemory.apply(state);

    allQuestions.forEach(q => ensureProgressRow(q.subject));
    updateSubjectOptions();
    el.orderMode.value = orderMode;
    cleanupStaleStudyFilters();
    buildFilteredQuestions();
    renderManageTable();
    renderProgressTable();
    renderStudy();
    renderPdfTable();
    renderPdfMaskTable();
    renderPdfViewer();
    setCombinedImageNoteMode("note");
    if (el.studyFilterMigrationNotice) {
      el.studyFilterMigrationNotice.classList.toggle("hidden", !migratedLegacyStudyFilters);
      el.studyFilterMigrationNotice.textContent = migratedLegacyStudyFilters
        ? "以前の学習条件を、教科を含む条件追加方式へ移行しました。追加済み条件を確認してください。"
        : "";
    }
  } finally {
    isApplyingCloudState = false;
  }
}

function setInteractiveDisabled(ids, disabled) {
  ids.forEach(id => {
    const node = document.getElementById(id);
    if (node) node.disabled = disabled;
  });
}

function updateLoginLockedUI() {
  const loggedIn = !!currentUser;
  const canInteract = isInteractionReady();
  const hasConflict = loggedIn && activeSyncSession?.conflicted === true;
  const lockMessages = hasConflict
    ? {
        study: "他の端末で更新されました。再読み込みするまで学習操作を停止しています。",
        manage: "他の端末で更新されました。再読み込みするまで問題管理を停止しています。",
        progress: "他の端末で更新されました。再読み込みするまで進捗操作を停止しています。"
      }
    : {
        study: loggedIn ? "クラウド読込の完了後に学習が使えます。" : "ログインすると学習が使えます。",
        manage: loggedIn ? "クラウド読込の完了後に問題管理が使えます。" : "ログインすると問題管理が使えます。",
        progress: loggedIn ? "クラウド読込の完了後に進捗が使えます。" : "ログインすると進捗が使えます。"
      };

  el.studyLockBanner.textContent = lockMessages.study;
  el.manageLockBanner.textContent = lockMessages.manage;
  el.progressLockBanner.textContent = lockMessages.progress;

  document.querySelectorAll('.tab').forEach(tab => {
    const isAuth = tab.dataset.tab === "auth";
    tab.classList.toggle("hidden", !canInteract && !isAuth);
  });

  document.getElementById("tab-study").classList.toggle("hidden", !canInteract);
  document.getElementById("tab-manage").classList.toggle("hidden", !canInteract);
  document.getElementById("tab-progress").classList.toggle("hidden", !canInteract);
  document.getElementById("tab-pdf").classList.toggle("hidden", !canInteract);
  document.getElementById("tab-auth").classList.toggle("hidden", false);

  el.studyLockBanner.classList.toggle("hidden", canInteract);
  el.manageLockBanner.classList.toggle("hidden", canInteract);
  el.progressLockBanner.classList.toggle("hidden", canInteract);

  setInteractiveDisabled([
    "chooseIphone","chooseIpad","subjectFilter","primarySubcategorySelect","orderMode","applyStudyBtn","shuffleBtn","forceResetStudyFiltersBtn","addConditionGroupBtn","clearCurrentConditionBtn",
    "userAnswer","judgeBtn","showAnswerBtnIpad","nextBtnIpad","showAnswerBtn","nextBtn",
    "knownBtn","unknownBtn","reviewWrongBtn","reviewUnansweredBtn","resetWrongQuestionsBtn"
  ], !canInteract);

  document.querySelectorAll("#relatedSubcategoryChecklist input")
    .forEach(input => { input.disabled = !canInteract; });

  setInteractiveDisabled([
    "editSubject","searchInput","editQuestion","editAnswers","editExplanation","editOrderedAnswers","editImageFile","removeImageBtn","editImageName",
    "addBtn","updateBtn","deleteBtn","clearFormBtn","bulkImportFile","bulkImportImageFiles","bulkImportValidateBtn","bulkImportExecuteBtn","bulkImportResetBtn",
    "resetProgressBtn",
    "noteModeBtn","newNoteBtn","pdfStudyModeBtn","pdfEditModeBtn","pdfSearchInput","pdfSubjectFilterSelect","pdfCategoryFilterSelect","pdfFullscreenBtn",
    "pdfTitleInput","pdfSubjectInput","pdfCategoryInput","pdfFileInput","addPdfBtn","updatePdfBtn","clearPdfEditorBtn",
    "pdfSelectAllDeleteBtn","pdfClearDeleteSelectionBtn","pdfDeleteCheckedBtn",
    "maskPageInput","maskXInput","maskYInput","maskWInput","maskHInput",
    "addMaskModeBtn","updateMaskBtn","deleteMaskBtn","clearMaskSelectionBtn","selectAllMasksBtn","markWeakMaskBtn","showAllMasksBtn","resetPdfRevealBtn"
  ], !canInteract);

  if (!canInteract) {
    document.querySelectorAll(".tab").forEach(tab => {
      tab.classList.toggle("active", tab.dataset.tab === "auth");
    });
  }

  if (loggedIn && !canInteract && syncPhase === "loading") {
    el.authStatus.textContent = `ログイン中: ${currentUser.email || "メール不明"}（クラウド読込中）`;
  } else if (hasConflict) {
    el.authStatus.textContent =
      `ログイン中: ${currentUser.email || "メール不明"}（他端末との保存競合により操作停止中）`;
  }
}

function clearLocalState() {
  applyState({});
  resetBulkImportState();
}

async function initFirebase() {
  const finishFirebaseInitialization = noteEditorStartupMetrics.startSpan("firebase-initialization");
  try {
    el.cloudStatus.textContent = "Firebase初期化中です...";
    let emulatorHost = "";
    const finishFirebaseServices = noteEditorStartupMetrics.startSpan("firebase-services-setup");
    ({ app, auth, db, storage, useEmulators: useFirebaseEmulators, emulatorHost } = initializeFirebaseServices());
    finishFirebaseServices({ emulator: useFirebaseEmulators });
    noteEditorStartupMetrics.setContext({
      emulator: useFirebaseEmulators,
      backend: useFirebaseEmulators ? "emulator" : "production"
    });
    el.localEnvironmentBanner?.classList.toggle("hidden", !useFirebaseEmulators);
    if (useFirebaseEmulators) {
      const status = document.getElementById("localEnvironmentStatus");
      const states = { Auth: "確認中", Firestore: "確認中", Storage: "確認中" };
      const renderStatus = () => {
        if (status) status.textContent = Object.entries(states).map(([name, value]) => `${name}: ${value}`).join(" / ");
      };
      renderStatus();
      el.cloudStatus.textContent = "Firebase Emulator 3サービスへ実疎通を確認中です...";
      const finishEmulatorConnectivity = noteEditorStartupMetrics.startSpan("emulator-connectivity");
      try {
        await verifyFirebaseEmulatorConnectivity(emulatorHost, {
          onStatus: (name, state) => {
            states[name] = state === "connected" ? "接続済み" : "接続エラー";
            renderStatus();
          }
        });
        finishEmulatorConnectivity({ services: 3 });
      } catch (error) {
        finishEmulatorConnectivity({ errorName: error?.name || "Error" }, "error");
        throw error;
      }
      const secureNotice = document.getElementById("localSecureContextNotice");
      if (secureNotice) secureNotice.classList.toggle("hidden", globalThis.isSecureContext === true);
    }
    el.cloudStatus.textContent = "Firebase初期化完了です。ログイン状態を確認しています...";
    finishFirebaseInitialization({ emulator: useFirebaseEmulators });

    const finishAuthStateWait = noteEditorStartupMetrics.startSpan("auth-state-wait");
    const applyAuthState = async user => {
      finishAuthStateWait({ authenticated: Boolean(user) });
      noteEditorStartupMetrics.mark("auth-state-ready", { authenticated: Boolean(user) });
      const epoch = ++authEpoch;
      saveCoordinator.setSession(null);
      activeSyncSession = null;
      currentUser = user || null;
      studyNotes.resetForUserChange();
      clearLocalState();

      if (!user) {
        syncPhase = "signed-out";
        el.authStatus.textContent = "未ログインです。";
        el.cloudStatus.textContent =
          "Firebase接続済みです。ログインすると学習・問題管理・進捗・クラウド連携が使えます。";
        updateLoginLockedUI();
        if (noteEditorRoute) {
          showDedicatedNoteEditorShell("fatal-error", "ログイン状態を確認できませんでした。ノート一覧へ戻ってログインしてください。");
        } else {
          showTab("auth");
        }
        return;
      }

      const session = {
        epoch,
        userId: user.uid,
        loaded: false,
        conflicted: false,
        revision: 0
      };
      activeSyncSession = session;
      saveCoordinator.setSession(session);
      syncPhase = "loading";
      el.authStatus.textContent = `ログイン中: ${user.email || "メール不明"}（クラウド読込中）`;
      el.cloudStatus.textContent = "Firebase接続済みです。クラウド保存データを確認しています...";
      updateLoginLockedUI();
      if (noteEditorRoute) showDedicatedNoteEditorShell();
      else showTab("auth");

      try {
        const result = noteEditorRoute
          ? { loaded: false, source: "note-editor", stale: false }
          : await loadFromCloud({
              session,
              silentNoData: true,
              autoMode: true
            });
        if (!isSyncSessionCurrent(session) || result.stale) return;

        if (noteEditorRoute) {
          // Dedicated-note readiness is independent from app-wide state. Keep
          // `loaded` false; linked material data is fetched only for a note
          // whose metadata (or whose tab URL, set by the note list) says it is
          // linked to a material.
          session.noteEditorReady = true;
          syncPhase = "note-editor-ready";
          el.authStatus.textContent = `ログイン中: ${user.email || "メール不明"}`;
          el.cloudStatus.textContent = "Firebase接続済みです。ノートを読み込みます。";
          updateLoginLockedUI();
          showDedicatedNoteEditorShell("loading-note-metadata", "現在の処理：ノート情報を読み込み中");
          noteEditorStartupMetrics.mark("note-open-requested");
          void studyNotes.refresh();
          return;
        }

        session.loaded = true;
        syncPhase = "ready";
        el.authStatus.textContent = `ログイン中: ${user.email || "メール不明"}`;
        el.cloudStatus.textContent = result.loaded
          ? result.source === "split-with-legacy-fallback"
            ? "Firebase接続済みです。分割データの欠損箇所を旧形式データで補完して反映しました。"
            : "Firebase接続済みです。クラウド内容を自動反映しました。"
          : "Firebase接続済みです。クラウド保存データがないため、空の初期状態を表示しています。";
        updateLoginLockedUI();
        showTab("study");
        void studyNotes.refresh();
      } catch (error) {
        if (!isSyncSessionCurrent(session)) return;
        console.error(error);
        syncPhase = "error";
        session.loaded = false;
        el.cloudStatus.textContent =
          "クラウドデータの初期読込に失敗したため、編集をロックしています。\n" +
          "ページを再読み込みしてください。\n" + (error.message || error);
        updateLoginLockedUI();
        if (noteEditorRoute) {
          showDedicatedNoteEditorShell("recoverable-error", `クラウド初期読込に失敗しました：${error.message || error}`);
        }
      }
    };
    onAuthStateChanged(auth, user => {
      const invocationEpoch = authEpoch + 1;
      void applyAuthState(user).catch(error => {
        // A later sign-in state owns the screen.
        if (authEpoch > invocationEpoch) return;
        showAuthStateFailure(error);
      });
    });
  } catch (error) {
    finishFirebaseInitialization({ errorName: error?.name || "Error" }, "error");
    console.error(error);
    auth = null;
    db = null;
    storage = null;
    syncPhase = "error";
    updateLoginLockedUI();
    el.cloudStatus.textContent = "Firebase接続エラーです。\n" + (error.message || error);
    if (noteEditorRoute) {
      showDedicatedNoteEditorShell("fatal-error", `Firebaseを初期化できませんでした：${error.message || error}`);
    } else {
      alert("Firebase接続エラーです。\n\n" + (error.message || error));
    }
  }
}

async function signInUser() {
  if (!auth) {
    alert("Firebase未接続です。");
    return;
  }
  const email = el.emailInput.value.trim();
  const password = el.passwordInput.value;

  if (!email || !password) {
    alert("メールアドレスとパスワードを入力してください。");
    return;
  }

  try {
    await signInWithEmailAndPassword(auth, email, password);
    el.cloudStatus.textContent = "ログインに成功しました。";
  } catch (error) {
    console.error(error);
    alert("ログインに失敗しました: " + error.message);
  }
}

async function signOutUser() {
  if (!auth) return;
  const session = activeSyncSession;

  if (currentUser) {
    const noteResults = await studyNotes.flush();
    if (noteResults.some(result => result instanceof Error)) {
      const proceed = confirm("ノートのクラウド保存が完了していません。端末内下書きは保持されています。ログアウトしますか？");
      if (!proceed) return;
    }
  }

  if (session && saveCoordinator.isDirty(session)) {
    el.cloudStatus.textContent = "未保存の変更を保存してからログアウトします...";
    const timeout = new Promise(resolve => {
      setTimeout(() => resolve("timeout"), 10_000);
    });
    const result = await Promise.race([
      saveCoordinator.flush(session),
      timeout
    ]);

    if (result !== true) {
      const proceed = confirm(
        result === "timeout"
          ? "クラウド保存が10秒以内に完了しませんでした。\n未保存の変更が失われる可能性がありますが、ログアウトしますか？"
          : "クラウド保存に失敗しました。\n未保存の変更が失われる可能性がありますが、ログアウトしますか？"
      );
      if (!proceed) {
        el.cloudStatus.textContent =
          "未保存の変更を保持するため、ログアウトを中止しました。";
        return;
      }
    }
  }

  await signOut(auth);
}


function buildSplitStates() {
  const imageState = imageMemory.serialize();
  const questionSettings = questionManager.serialize();

  return {
    questions: {
      allQuestions
    },
    pdfMaterials: {
      pdfMaterials: imageState.pdfMaterials,
      pdfRevealStates: imageState.pdfRevealStates,
      selectedPdfId: imageState.selectedPdfId,
      selectedMaskId: imageState.selectedMaskId,
      pdfSearchQuery: imageState.pdfSearchQuery
    },
    progress: {
      progress,
      questionStatuses,
      wrongQuestionIds
    },
    settings: {
      filteredQuestionIds: filteredQuestions.map(q => q.id),
      currentIndex,
      deviceMode,
      subjectFilter,
      selectedSubcategories,
      selectedPrimarySubcategory,
      studyConditionGroups,
      orderMode,
      studyMode,
      manageSubjectFilter: questionSettings.manageSubjectFilter,
      managePrimarySubcategory: questionSettings.managePrimarySubcategory,
      manageSelectedSubcategories: questionSettings.manageSelectedSubcategories,
      pdfSubjectFilter: imageState.pdfSubjectFilter,
      pdfCategoryFilter: imageState.pdfCategoryFilter,
      pdfViewMode: imageState.pdfViewMode,
      studyFilterVersion: "condition-groups-v3",
      schemaVersion: "split-v2"
    }
  };
}


async function saveToCloud(options = {}) {
  const session = activeSyncSession;
  const showAlerts = options.showAlerts !== false;
  if (!db || !isInteractionReady() || !session) {
    if (showAlerts) alert("クラウド読込の完了後に操作してください。");
    return false;
  }

  return saveCoordinator.request({
    session,
    snapshot: buildSplitStates(),
    options: {
      allowEmptyPdfMaterials: options.allowEmptyPdfMaterials === true,
      allowEmptyQuestions: options.allowEmptyQuestions === true,
      allowEmptyProgress: options.allowEmptyProgress === true,
      allowEmptySettings: options.allowEmptySettings === true,
      showAlerts
    },
    immediate: true
  });
}

async function loadFromCloud(options = {}) {
  const {
    session = activeSyncSession,
    silentNoData = false,
    autoMode = false
  } = options;
  if (!db || !session) {
    if (!silentNoData) alert("先にログインしてください。");
    return { loaded: false, source: "none", stale: false };
  }

  const result = await readCloudState(db, session.userId);
  if (!isSyncSessionCurrent(session)) {
    return {
      loaded: false,
      source: result.source,
      stale: true
    };
  }

  session.revision = result.revision;
  if (!result.hasData) {
    applyState({});
    if (!silentNoData) alert("クラウド保存データがまだありません。");
    return {
      loaded: false,
      source: result.source,
      stale: false
    };
  }

  applyState(result.state);

  if (!autoMode) {
    el.cloudStatus.textContent = result.source === "legacy"
      ? "旧形式のクラウドデータから再開しました。次回保存から分離保存されます。"
      : "クラウドから分離保存データを再開しました。";
  }
  return {
    loaded: true,
    source: result.source,
    stale: false
  };
}

async function loadNoteEditorMaterials({ session = activeSyncSession } = {}) {
  if (!db || !session) {
    return { loaded: false, source: "none", stale: false };
  }
  const result = await readNoteEditorMaterialState(db, session.userId);
  if (!isSyncSessionCurrent(session)) {
    return { loaded: false, source: result.source, stale: true };
  }
  imageMemory.apply(result.state);
  return {
    loaded: result.hasData,
    source: result.source,
    stale: false
  };
}

async function refreshFromCloudIfClean() {
  const session = activeSyncSession;
  if (
    !db ||
    !isSyncSessionCurrent(session) ||
    !session.loaded ||
    session.conflicted ||
    syncPhase !== "ready" ||
    saveCoordinator.isDirty(session)
  ) {
    return false;
  }
  if (session.refreshPromise) return session.refreshPromise;

  const refreshPromise = (async () => {
    try {
      const result = await readCloudState(db, session.userId);
      if (
        !isSyncSessionCurrent(session) ||
        !session.loaded ||
        session.conflicted ||
        saveCoordinator.isDirty(session)
      ) {
        return false;
      }
      if (result.revision === session.revision) return false;

      applyState(result.hasData ? result.state : {});
      session.revision = result.revision;
      el.cloudStatus.textContent =
        "他の端末で更新されたクラウド内容を自動反映しました。";
      return true;
    } catch (error) {
      if (isSyncSessionCurrent(session) && !saveCoordinator.isDirty(session)) {
        console.error(error);
        el.cloudStatus.textContent =
          "クラウドの更新確認に失敗しました。次回の画面復帰時に再試行します。\n" +
          (error?.message || error);
      }
      return false;
    } finally {
      if (session.refreshPromise === refreshPromise) {
        session.refreshPromise = null;
      }
    }
  })();
  session.refreshPromise = refreshPromise;
  return refreshPromise;
}

function autoSaveToCloud(options = {}) {
  const session = activeSyncSession;
  if (!db || !isInteractionReady() || !session || isApplyingCloudState) return;

  void saveCoordinator.request({
    session,
    snapshot: buildSplitStates(),
    options: {
      allowEmptyPdfMaterials: options.allowEmptyPdfMaterials === true,
      allowEmptyQuestions: options.allowEmptyQuestions === true,
      allowEmptyProgress: options.allowEmptyProgress === true,
      allowEmptySettings: options.allowEmptySettings === true,
      showAlerts: options.showAlerts === true
    },
    immediate: false
  });
}

document.querySelectorAll(".tab").forEach(tab => {
  tab.addEventListener("click", () => {
    showTab(tab.dataset.tab);
    if (tab.dataset.tab === "pdf") setCombinedImageNoteMode("study");
  });
});

window.addEventListener("scroll", updateFloatingStudyActions, { passive: true });
window.addEventListener("resize", updateFloatingStudyActions);
document.addEventListener("visibilitychange", () => {
  const session = activeSyncSession;
  if (document.visibilityState === "hidden" && session && saveCoordinator.isDirty(session)) {
    void saveCoordinator.flush(session);
  } else if (document.visibilityState === "visible") {
    void refreshFromCloudIfClean();
  }
});
window.addEventListener("pageshow", () => {
  void refreshFromCloudIfClean();
});
window.addEventListener("pagehide", () => {
  const session = activeSyncSession;
  if (session && saveCoordinator.isDirty(session)) {
    void saveCoordinator.flush(session);
  }
});
window.addEventListener("beforeunload", event => {
  const session = activeSyncSession;
  if (!session || !saveCoordinator.isDirty(session)) return;
  event.preventDefault();
  event.returnValue = "";
});

document.getElementById("chooseIphone").addEventListener("click", () => {
  deviceMode = "iphone";
  renderStudy();
  autoSaveToCloud();
});
document.getElementById("chooseIpad").addEventListener("click", () => {
  deviceMode = "ipad";
  renderStudy();
  autoSaveToCloud();
});

el.subjectFilter.addEventListener("change", () => {
  subjectFilter = el.subjectFilter.value || "all";
  selectedPrimarySubcategory = "";
  selectedSubcategories = [];
  applyStudyFilterChange();
});
el.primarySubcategorySelect.addEventListener("change", () => {
  selectedPrimarySubcategory = el.primarySubcategorySelect.value || "";
  selectedSubcategories = [];
  applyStudyFilterChange();
});
el.addConditionGroupBtn.addEventListener("click", addCurrentStudyCondition);
el.clearCurrentConditionBtn.addEventListener("click", () => {
  clearCurrentStudyCondition({ resetSubject: true });
  applyStudyFilterChange();
});
el.orderMode.addEventListener("change", () => {
  orderMode = el.orderMode.value;
  applyStudyFilterChange({ reshuffle: orderMode === "random" });
});
document.getElementById("applyStudyBtn").addEventListener("click", applyStudyCondition);
document.getElementById("shuffleBtn").addEventListener("click", () => {
  currentIndex = 0;
  renderStudy({ reshuffle: true });
  autoSaveToCloud();
});

document.getElementById("showAnswerBtn").addEventListener("click", showAnswerAndExplanation);
document.getElementById("showAnswerBtnIpad").addEventListener("click", showAnswerAndExplanation);
const nextBtn = document.getElementById("nextBtn");
if (nextBtn) nextBtn.addEventListener("click", nextQuestion);
const nextBtnIpad = document.getElementById("nextBtnIpad");
if (nextBtnIpad) nextBtnIpad.addEventListener("click", nextQuestion);
document.getElementById("judgeBtn").addEventListener("click", judgeIpadAnswer);
el.studyChoices?.addEventListener("click", handleStudyChoiceClick);
el.choiceSubmitBtn?.addEventListener("click", submitStudyChoices);
el.choiceRetryBtn?.addEventListener("click", retryStudyChoice);
el.question?.addEventListener("click", handleStudyBlankClick);
el.question?.addEventListener("scroll", handleStudyTableScroll, true);
el.studyBlankPopover?.addEventListener("click", handleStudyBlankPopoverClick);
document.addEventListener("pointerdown", handleStudyBlankOutsidePointer, true);
document.addEventListener("keydown", handleStudyBlankKeydown);
// The choices close when the width changes (rotation), not when the toolbar of
// iPhone Safari shows or hides while scrolling.
let studyBlankViewportWidth = window.innerWidth;
window.addEventListener("resize", () => {
  if (window.innerWidth === studyBlankViewportWidth) return;
  studyBlankViewportWidth = window.innerWidth;
  closeStudyBlankPopover();
});
document.getElementById("knownBtn").addEventListener("click", markKnown);
document.getElementById("unknownBtn").addEventListener("click", markUnknown);
document.getElementById("reviewWrongBtn").addEventListener("click", reviewWrongOnly);
document.getElementById("reviewUnansweredBtn").addEventListener("click", reviewUnansweredOnly);
const resetWrongBtn = document.getElementById("resetWrongQuestionsBtn");
if (resetWrongBtn) resetWrongBtn.addEventListener("click", resetWrongQuestions);

document.getElementById("resetProgressBtn").addEventListener("click", resetProgress);

questionManager.bindEvents();
imageMemory.bindEvents();

document.getElementById("signInBtn").addEventListener("click", signInUser);
document.getElementById("signOutBtn").addEventListener("click", signOutUser);

el.userAnswer.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    judgeIpadAnswer();
  }
});

function init() {
  try {
    allQuestions = [];
    wrongQuestionIds = [];
    progress = {};
    questionStatuses = {};
    studyMode = "normal";

    if (el.cloudStatus) {
      el.cloudStatus.textContent = "JavaScript起動確認：Firebase初期化を開始します...";
    }

    try { updateSubjectOptions(); } catch (error) { console.error("updateSubjectOptions failed", error); }
    try { renderManageTable(); } catch (error) { console.error("renderManageTable failed", error); }
    try { if (typeof renderManageFilterUi === "function") renderManageFilterUi(); } catch (error) { console.error("renderManageFilterUi failed", error); }
    try { renderProgressTable(); } catch (error) { console.error("renderProgressTable failed", error); }
    try { renderStudy(); } catch (error) { console.error("renderStudy failed", error); }
    try { renderPdfTable(); } catch (error) { console.error("renderPdfTable failed", error); }
    try { renderPdfFilterUi(); } catch (error) { console.error("renderPdfFilterUi failed", error); }
    try { renderPdfMaskTable(); } catch (error) { console.error("renderPdfMaskTable failed", error); }
    try { renderPdfViewer(); } catch (error) { console.error("renderPdfViewer failed", error); }
    try { resetBulkImportState(); } catch (error) { console.error("resetBulkImportState failed", error); }
    try { updateLoginLockedUI(); } catch (error) { console.error("updateLoginLockedUI failed", error); }
    try {
      if (noteEditorRoute) showDedicatedNoteEditorShell("initializing", "現在の処理：Firebaseを初期化中");
      else showTab("auth");
    } catch (error) { console.error("showTab failed", error); }
    if (el.forceResetStudyFiltersBtn) {
      el.forceResetStudyFiltersBtn.addEventListener("click", resetStudyFiltersToAll);
    }
  } catch (error) {
    console.error("init failed", error);
    if (el.cloudStatus) {
      el.cloudStatus.textContent = "初期表示でエラーが出ましたが、Firebase接続を続行します。\n" + (error.message || error);
    }
  } finally {
    initFirebase();
  }
}


if (el.prevBtn) {
  el.prevBtn.addEventListener("click", previousQuestion);
}
if (el.prevBtnIpad) {
  el.prevBtnIpad.addEventListener("click", previousQuestion);
}

init();
