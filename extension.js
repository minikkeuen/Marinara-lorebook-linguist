((marinara, core) => {
  "use strict";
  if (typeof marinara?.fetch !== "function" || typeof marinara.onCleanup !== "function" || !core) {
    throw new Error("Lorebook 키워드 변환에는 Full page External Extension API가 필요합니다.");
  }

  const state = { books: [], connections: [], listsLoaded: false, entries: [], proposals: new Map(), expanded: new Set(), selectedEntryIds: new Set(), busy: false, conversion: null, bookId: "", connectionId: "", language: "영어", customLanguage: "", precision: false, limitLorebookKeywords: false, statusMessage: "목록을 불러오는 중입니다." };
  const keywordVisibility = globalThis.MarinaraKeywordTranslatorVisibility?.create(document);
  let overlay = null;
  let dismissAdvisory = null;
  let status = null;
  let entryList = null;
  let bookSelect = null;
  let connectionSelect = null;
  let languageSelect = null;
  let languageInput = null;
  let customLanguageField = null;
  let precisionInput = null;
  let limitInput = null;
  let convertButton = null;
  let stopButton = null;
  let saveButton = null;
  let selectAllButton = null;
  let selectionCount = null;
  let entryLoadVersion = 0;
  let settingsSave = Promise.resolve();
  let preferencesLoaded = false;
  const preferencesPromise = marinara.storage.get().then((saved) => {
    if (!state.connectionId && typeof saved?.selectedConnectionId === "string") state.connectionId = saved.selectedConnectionId;
    state.limitLorebookKeywords = saved?.limitLorebookKeywords === true;
    keywordVisibility?.setEnabled(state.limitLorebookKeywords);
    if (limitInput) limitInput.checked = state.limitLorebookKeywords;
  }).catch((error) => { marinara.log?.warn("확장 설정을 불러오지 못했습니다.", error); }).finally(() => {
    preferencesLoaded = true;
    if (limitInput) limitInput.disabled = !keywordVisibility;
  });

  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (text, action, className = "") => {
    const element = node("button", className, text);
    element.type = "button";
    element.addEventListener("click", action);
    return element;
  };
  const setStatus = (message) => { state.statusMessage = message; if (status) status.textContent = message; };
  const failMessage = (error) => error instanceof Error ? error.message : String(error);

  function showPreflightAdvisory({ liteMixed, alreadyTarget, targetLanguage }) {
    return new Promise((resolve) => {
      const backdrop = node("div", "lkt-advice-overlay");
      const dialog = node("div", "lkt-advice-dialog");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      const notices = node("div", "lkt-advice-notices");
      const titles = []; const bodies = [];
      const addNotice = (suffix, titleText, bodyText) => {
        const section = node("section", "lkt-advice-item");
        const title = node("h3", "", titleText); title.id = `lkt-advice-${suffix}-title`;
        const body = node("p", "", bodyText); body.id = `lkt-advice-${suffix}-body`;
        section.append(title, body); notices.append(section);
        titles.push(title.id); bodies.push(body.id);
      };
      if (liteMixed) addNotice("lite", "혼합 언어 키워드가 감지되었습니다", "현재 선택한 Lite급 모델은 여러 언어가 섞인 키워드에서 의미 구분이나 대상 언어 변환이 불안정할 수 있습니다. 더 안정적인 변환을 위해 Flash급 이상의 모델 사용을 권장합니다.");
      if (alreadyTarget) addNotice("target", "대상 언어 키워드가 포함되어 있습니다", `선택한 키워드에 이미 ${targetLanguage} 키워드가 포함되어 있습니다. 그대로 변환하면 기존 키워드를 바탕으로 추가 표현이 생성될 수 있습니다.`);
      dialog.setAttribute("aria-labelledby", titles.join(" "));
      dialog.setAttribute("aria-describedby", bodies.join(" "));
      let closed = false;
      const finish = (choice) => {
        if (closed) return;
        closed = true;
        dismissAdvisory = null;
        backdrop.remove();
        if (overlay) overlay.inert = false;
        resolve(choice);
      };
      dismissAdvisory = () => finish("back");
      const actions = node("div", "lkt-advice-actions");
      if (alreadyTarget) actions.append(button("돌아가기", () => finish("back")));
      if (liteMixed) actions.append(button("모델 변경", () => finish("change")));
      const proceed = button("그대로 진행", () => finish("proceed"), "lkt-advice-proceed");
      actions.append(proceed);
      dialog.append(notices, actions); backdrop.append(dialog); document.body.append(backdrop);
      if (overlay) overlay.inert = true;
      backdrop.addEventListener("keydown", (event) => { if (event.key === "Escape") finish("back"); });
      proceed.focus?.();
    });
  }

  async function request(path, options = {}) {
    const method = options.method || "GET";
    const headers = new Headers(options.headers);
    if (method !== "GET") headers.set("x-marinara-csrf", "1");
    if (options.body !== undefined) headers.set("Content-Type", "application/json");
    const response = await marinara.fetch(path, {
      method, headers, cache: "no-store",
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    const raw = await response.text();
    let value;
    try { value = raw ? JSON.parse(raw) : null; } catch { throw new Error(`API 응답이 JSON이 아닙니다 (${response.status}).`); }
    if (!response.ok) throw new Error(value?.error || `API 요청 실패 (${response.status})`);
    return value;
  }

  function validEntry(value) {
    return value && typeof value.id === "string" && typeof value.lorebookId === "string" &&
      typeof value.name === "string" && typeof value.content === "string" &&
      Array.isArray(value.keys) && value.keys.every((key) => typeof key === "string") &&
      Array.isArray(value.secondaryKeys) && value.secondaryKeys.every((key) => typeof key === "string") &&
      typeof value.useRegex === "boolean" && typeof value.matchWholeWords === "boolean" &&
      typeof value.caseSensitive === "boolean";
  }

  function currentSettings() {
    state.bookId = bookSelect.value;
    state.connectionId = connectionSelect.value;
    state.customLanguage = languageInput.value.trim();
    state.language = languageSelect.value === "other" ? state.customLanguage : languageSelect.value;
    state.precision = precisionInput.checked;
  }

  function refreshButtons() {
    convertButton.disabled = state.busy || !state.bookId || !state.connectionId || !state.language || state.selectedEntryIds.size === 0;
    stopButton.disabled = !state.conversion || state.conversion.cancelRequested;
    saveButton.disabled = state.busy || !Array.from(state.proposals.values()).some((row) => row.primary.some((key) => key.selected) || row.secondary.some((key) => key.selected));
    selectAllButton.disabled = state.busy || !state.entries.length;
    selectionCount.textContent = `${state.selectedEntryIds.size}개 선택`;
    bookSelect.disabled = state.busy;
    connectionSelect.disabled = state.busy;
    languageSelect.disabled = state.busy;
    languageInput.disabled = state.busy;
    precisionInput.disabled = state.busy;
  }

  function renderEntries() {
    entryList.replaceChildren();
    for (const entry of state.entries) {
      const convertible = !entry.useRegex && core.hasSourceKeywords(entry);
      const proposal = state.proposals.get(entry.id);
      const row = node("details", "lkt-entry");
      if (proposal?.error || proposal?.saveError) row.className += " lkt-entry-failed";
      row.open = state.expanded.has(entry.id);
      row.addEventListener("toggle", () => {
        if (row.open) state.expanded.add(entry.id);
        else state.expanded.delete(entry.id);
      });
      const heading = node("summary", "lkt-entry-title");
      const select = node("input");
      select.type = "checkbox";
      select.checked = state.selectedEntryIds.has(entry.id);
      select.disabled = state.busy || !convertible;
      select.setAttribute("aria-label", `${entry.name} 변환 대상 선택`);
      select.addEventListener("click", (event) => event.stopPropagation());
      select.addEventListener("change", () => {
        if (select.checked) state.selectedEntryIds.add(entry.id);
        else state.selectedEntryIds.delete(entry.id);
        refreshButtons();
      });
      heading.append(select, node("span", "", entry.name));
      if (proposal?.error || proposal?.saveError) {
        heading.append(node("span", "lkt-failure-badge", proposal.error ? "변환 실패" : "저장 실패"));
      }
      const content = node("div", "lkt-entry-content");
      content.append(
        node("p", "lkt-existing", `기존 Primary: ${entry.keys.join(" / ") || "없음"}`),
        node("p", "lkt-existing", `기존 Secondary: ${entry.secondaryKeys.join(" / ") || "없음"}`),
      );
      if (entry.useRegex) {
        content.append(node("p", "lkt-note", "Regex 사용 엔트리: 자동 변환 제외"));
      } else if (!convertible) {
        content.append(node("p", "lkt-note", "변환할 문자 keyword가 없어 대상에서 제외"));
      } else if (proposal?.error) {
        content.append(node("p", "lkt-error", proposal.error));
      } else if (proposal) {
        if (proposal.saveError) content.append(node("p", "lkt-error", proposal.saveError));
        if (entry.selective && ["and_all", "not", "not_all"].includes(entry.selectiveLogic)) {
          content.append(node("p", "lkt-note", `Secondary 논리(${entry.selectiveLogic})로 인해 키워드 추가 시 활성화 조건이 달라질 수 있습니다.`));
        }
        for (const [field, label] of [["primary", "Primary"], ["secondary", "Secondary"]]) {
          const groupHeading = node("h4", "", `${label} 생성 결과`);
          content.append(groupHeading);
          if (!proposal[field].length) content.append(node("p", "lkt-note", "생성 결과 없음"));
          for (const item of proposal[field]) {
            const line = node("label", "lkt-keyword");
            const checkbox = node("input"); checkbox.type = "checkbox"; checkbox.checked = item.selected;
            checkbox.addEventListener("change", () => { item.selected = checkbox.checked; refreshButtons(); });
            const input = node("input"); input.type = "text"; input.value = item.text; input.maxLength = 200;
            input.setAttribute("aria-label", `${entry.name} ${label} keyword`);
            const warning = node("span", "lkt-source-warning", "대상 언어 외 문자 · 확인");
            const updateWarning = () => {
              warning.hidden = !core.isTargetLanguageViolation(item.text, proposal.targetLanguage);
            };
            input.addEventListener("input", () => { item.text = input.value; updateWarning(); });
            updateWarning();
            line.append(checkbox, input, warning); content.append(line);
          }
        }
      } else {
        content.append(node("p", "lkt-note", "변환 대기"));
      }
      row.append(heading, content);
      entryList.append(row);
    }
    refreshButtons();
  }

  async function loadEntries() {
    currentSettings();
    const version = ++entryLoadVersion;
    const bookId = state.bookId;
    state.proposals.clear();
    state.expanded.clear();
    state.selectedEntryIds.clear();
    state.entries = [];
    renderEntries();
    if (!bookId) return;
    try {
      const entries = await request(`/api/lorebooks/${encodeURIComponent(bookId)}/entries`);
      if (version !== entryLoadVersion) return;
      if (!Array.isArray(entries) || !entries.every(validEntry) || entries.some((entry) => entry.lorebookId !== bookId)) {
        throw new Error("Lorebook 엔트리 응답 형식이 올바르지 않습니다.");
      }
      state.entries = entries;
      for (const entry of entries) {
        if (!entry.useRegex && core.hasSourceKeywords(entry)) state.selectedEntryIds.add(entry.id);
      }
      renderEntries();
      setStatus(`${entries.length}개 엔트리 로드 · Regex ${entries.filter((entry) => entry.useRegex).length}개 제외`);
    } catch (error) { if (version === entryLoadVersion) setStatus(`엔트리 로드 실패: ${failMessage(error)}`); }
  }

  function populateLists() {
    bookSelect.replaceChildren(new Option("로어북 선택", ""), ...state.books.map((book) => new Option(book.name, book.id)));
    connectionSelect.replaceChildren(new Option("모델 연결 선택", ""), ...state.connections.map((connection) => new Option(`${connection.name} · ${connection.model || "모델"}`, connection.id)));
    bookSelect.value = state.books.some((book) => book.id === state.bookId) ? state.bookId : "";
    connectionSelect.value = state.connections.some((connection) => connection.id === state.connectionId)
      ? state.connectionId : state.connections.find((connection) => connection.preferred)?.id || state.connections[0]?.id || "";
    currentSettings();
    renderEntries();
  }

  async function loadLists() {
    try {
      await preferencesPromise;
      const [books, connections] = await Promise.all([request("/api/lorebooks"), request("/api/connections")]);
      if (!Array.isArray(books) || !Array.isArray(connections)) throw new Error("목록 응답 형식이 올바르지 않습니다.");
      state.books = books.filter((book) => typeof book?.id === "string" && typeof book?.name === "string")
        .sort((a, b) => a.name.localeCompare(b.name, "ko") || a.id.localeCompare(b.id));
      state.connections = connections.filter((connection) => typeof connection?.id === "string" && typeof connection?.name === "string");
      state.listsLoaded = true;
      populateLists();
      if (!state.busy) setStatus(state.bookId ? state.statusMessage : "로어북과 대상 언어를 선택한 후 변환하세요.");
    } catch (error) { setStatus(`목록 로드 실패: ${failMessage(error)}`); }
  }

  async function convert() {
    currentSettings();
    if (!state.bookId || !state.connectionId || !state.language || state.busy) return;
    const candidates = state.entries.filter((entry) => state.selectedEntryIds.has(entry.id) && !entry.useRegex && core.hasSourceKeywords(entry));
    const modelName = state.connections.find((connection) => connection.id === state.connectionId)?.model;
    const liteMixed = typeof modelName === "string" && /(lite|라이트)/i.test(modelName) && candidates.some(core.hasMixedSourceLanguages);
    const supportedTarget = ["한국어", "영어", "일본어", "중국어"].includes(state.language);
    const alreadyTarget = supportedTarget && candidates.some((entry) => {
      const source = core.sourceKeywords(entry);
      return [...source.primary, ...source.secondary].some((keyword) => !core.isTargetLanguageViolation(keyword, state.language));
    });
    if (liteMixed || alreadyTarget) {
      state.busy = true; refreshButtons();
      const choice = await showPreflightAdvisory({ liteMixed, alreadyTarget, targetLanguage: state.language });
      state.busy = false; refreshButtons();
      if (choice !== "proceed") {
        if (choice === "change") connectionSelect.focus?.();
        else convertButton.focus?.();
        return;
      }
    }
    const conversion = { cancelRequested: false, controller: null, runId: "", connectionId: state.connectionId };
    state.conversion = conversion;
    state.busy = true; state.proposals.clear(); refreshButtons();
    for (let index = 0; index < candidates.length; index += 1) {
      if (conversion.cancelRequested) break;
      const entry = candidates[index];
      setStatus(`변환 중 ${index + 1}/${candidates.length}: ${entry.name}`);
      try {
        const messages = core.buildMessages(entry, state.language, state.precision);
        let result;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          conversion.controller = new AbortController();
          conversion.runId = `lkt-${Date.now()}-${Math.random().toString(36).slice(2)}`;
          try {
            const response = await request("/api/generate/raw", { method: "POST", body: {
              connectionId: conversion.connectionId,
              messages,
              streaming: false,
              runId: conversion.runId,
            }, signal: conversion.controller.signal });
            if (conversion.cancelRequested) break;
            result = core.parseResult(response?.content, entry);
            break;
          } catch (error) {
            if (conversion.cancelRequested) break;
            if (error?.code !== "INVALID_JSON" || attempt === 1) throw error;
            setStatus(`JSON 응답 오류 · ${entry.name} 1회 재시도 중`);
          }
        }
        if (conversion.cancelRequested) break;
        const toItems = (values) => values.map((text) => ({ text, selected: !core.isTargetLanguageViolation(text, state.language) }));
        state.proposals.set(entry.id, { primary: toItems(result.primary), secondary: toItems(result.secondary), targetLanguage: state.language });
      } catch (error) {
        if (conversion.cancelRequested) break;
        state.proposals.set(entry.id, { error: failMessage(error), primary: [], secondary: [] });
      }
      conversion.controller = null;
      conversion.runId = "";
      renderEntries();
    }
    const cancelled = conversion.cancelRequested;
    state.conversion = null;
    state.busy = false; refreshButtons();
    const counts = `성공 ${Array.from(state.proposals.values()).filter((row) => !row.error).length}개 / 실패 ${Array.from(state.proposals.values()).filter((row) => row.error).length}개`;
    setStatus(`${cancelled ? "변환 중단" : "변환 완료"} · ${counts}. 생성된 Preview는 검토 후 저장할 수 있습니다.`);
  }

  function stopConversion() {
    const conversion = state.conversion;
    if (!conversion || conversion.cancelRequested) return;
    conversion.cancelRequested = true;
    setStatus("변환을 중단하는 중입니다. 이미 생성된 Preview는 유지됩니다.");
    refreshButtons();
    if (conversion.runId) {
      void request("/api/generate/raw/abort", { method: "POST", body: {
        runId: conversion.runId, connectionId: conversion.connectionId,
      } }).catch(() => {});
    }
    conversion.controller?.abort();
  }

  async function save() {
    if (state.busy) return;
    state.busy = true; refreshButtons();
    let saved = 0; let failed = 0; let unchanged = 0;
    for (const entry of state.entries) {
      const proposal = state.proposals.get(entry.id);
      if (!proposal || proposal.error) continue;
      const chosen = (field) => proposal[field].filter((item) => item.selected).map((item) => item.text);
      const primary = chosen("primary"); const secondary = chosen("secondary");
      if (!primary.length && !secondary.length) continue;
      try {
        const latest = await request(`/api/lorebooks/${encodeURIComponent(state.bookId)}/entries/${encodeURIComponent(entry.id)}`);
        if (!validEntry(latest) || latest.id !== entry.id || latest.lorebookId !== state.bookId || latest.useRegex) {
          throw new Error("최신 엔트리의 식별자·형식 또는 Regex 설정이 변경되었습니다.");
        }
        const keys = core.mergeKeywords(latest.keys, primary, latest.caseSensitive);
        const secondaryKeys = core.mergeKeywords(latest.secondaryKeys, secondary, latest.caseSensitive);
        if (keys.length === latest.keys.length && secondaryKeys.length === latest.secondaryKeys.length) {
          unchanged += 1;
        } else {
          await request(`/api/lorebooks/${encodeURIComponent(state.bookId)}/entries/${encodeURIComponent(entry.id)}`, {
            method: "PATCH", body: { keys, secondaryKeys },
          });
          saved += 1;
        }
        state.proposals.delete(entry.id);
      } catch (error) {
        proposal.saveError = `저장 실패: ${failMessage(error)}`; failed += 1;
      }
      renderEntries();
    }
    state.busy = false; refreshButtons();
    setStatus(`저장 완료 · 추가 ${saved}개 엔트리 / 이미 존재 ${unchanged}개 / 실패 ${failed}개`);
    if (saved) {
      try {
        const entries = await request(`/api/lorebooks/${encodeURIComponent(state.bookId)}/entries`);
        if (Array.isArray(entries) && entries.every(validEntry)) { state.entries = entries; renderEntries(); }
      } catch { /* Saved entries remain committed; keep any failed previews available. */ }
    }
  }

  function open() {
    if (overlay) return;
    overlay = node("div", "lkt-overlay");
    const closeOverlay = () => { dismissAdvisory?.(); overlay?.remove(); overlay = null; };
    overlay.addEventListener("click", (event) => { if (event.target === overlay) closeOverlay(); });
    const dialog = node("div", "lkt-dialog");
    dialog.setAttribute("role", "dialog"); dialog.setAttribute("aria-modal", "true"); dialog.setAttribute("aria-label", "로어북 키워드 다국어 변환");
    const title = node("h2", "", "로어북 키워드 다국어 변환");
    const close = button("닫기", closeOverlay, "lkt-close");
    const headActions = node("div", "lkt-head-actions");
    const head = node("div", "lkt-head"); head.append(title, headActions);
    bookSelect = node("select"); bookSelect.setAttribute("aria-label", "로어북");
    bookSelect.addEventListener("change", loadEntries);
    connectionSelect = node("select"); connectionSelect.setAttribute("aria-label", "AI 모델 연결");
    connectionSelect.addEventListener("change", () => {
      currentSettings(); refreshButtons();
      const selectedConnectionId = state.connectionId;
      settingsSave = settingsSave.catch(() => {}).then(() => marinara.storage.patch({ selectedConnectionId }));
      void settingsSave.catch((error) => marinara.log?.warn("모델 연결 선택을 저장하지 못했습니다.", error));
    });
    languageSelect = node("select"); languageSelect.setAttribute("aria-label", "대상 언어");
    languageSelect.replaceChildren(...["한국어", "영어", "일본어", "중국어"].map((language) => new Option(language, language)), new Option("기타 (직접 입력)", "other"));
    languageSelect.value = ["한국어", "영어", "일본어", "중국어"].includes(state.language) ? state.language : "other";
    languageInput = node("input"); languageInput.type = "text";
    languageInput.value = languageSelect.value === "other" ? state.language : state.customLanguage;
    languageInput.maxLength = 80;
    languageInput.placeholder = "예: 영어, 일본어, 프랑스어";
    languageInput.addEventListener("input", () => { currentSettings(); refreshButtons(); });
    customLanguageField = node("label", "lkt-custom-language");
    customLanguageField.append(node("span", "", "기타 언어"), languageInput);
    customLanguageField.hidden = languageSelect.value !== "other";
    languageSelect.addEventListener("change", () => {
      customLanguageField.hidden = languageSelect.value !== "other";
      currentSettings(); refreshButtons();
    });
    precisionInput = node("input"); precisionInput.type = "checkbox"; precisionInput.checked = state.precision;
    const precisionLabel = node("label", "lkt-precision");
    precisionLabel.append(precisionInput, node("span", "", "너무 일반적인 키워드 피하기"));
    const precisionHelp = node("p", "lkt-help", "AI에 여러 문맥에서 흔히 쓰이는 짧은 키워드를 피하고, 의미가 분명한 표현을 우선합니다. 예: 물건 → thing (X)");
    precisionHelp.id = "lkt-precision-help";
    precisionHelp.hidden = true;
    const helpButton = button("?", () => {
      precisionHelp.hidden = !precisionHelp.hidden;
      helpButton.setAttribute("aria-expanded", String(!precisionHelp.hidden));
    }, "lkt-help-button");
    helpButton.setAttribute("aria-label", "너무 일반적인 키워드 피하기 도움말");
    helpButton.setAttribute("aria-controls", precisionHelp.id);
    helpButton.setAttribute("aria-expanded", "false");
    const precisionOption = node("div", "lkt-precision-option");
    const precisionRow = node("div", "lkt-precision-row");
    precisionRow.append(precisionLabel, helpButton);
    precisionOption.append(precisionRow, precisionHelp);
    const fields = node("div", "lkt-fields");
    for (const [label, control] of [["로어북", bookSelect], ["AI 모델 연결", connectionSelect], ["대상 언어", languageSelect]]) {
      const field = node("label"); field.append(node("span", "", label), control); fields.append(field);
    }
    fields.append(customLanguageField);
    selectAllButton = button("전체 선택", () => {
      for (const entry of state.entries) if (!entry.useRegex && core.hasSourceKeywords(entry)) state.selectedEntryIds.add(entry.id);
      renderEntries();
    });
    selectionCount = node("span", "lkt-selection-count");
    const selectionActions = node("div", "lkt-selection-actions");
    selectionActions.append(precisionOption, selectionCount, selectAllButton);
    convertButton = button("키워드 변환", convert);
    stopButton = button("중단", stopConversion);
    saveButton = button("로어북에 저장", save, "lkt-save");
    const leftActions = node("div", "lkt-action-group"); leftActions.append(convertButton, stopButton);
    const rightActions = node("div", "lkt-action-group");
    rightActions.append(saveButton);
    const actions = node("div", "lkt-actions"); actions.append(leftActions, rightActions);
    const reviewNote = node("p", "lkt-review-note", "결과는 저장 전에 직접 검토할 수 있습니다.");
    limitInput = node("input"); limitInput.type = "checkbox"; limitInput.checked = state.limitLorebookKeywords;
    limitInput.disabled = !preferencesLoaded || !keywordVisibility;
    limitInput.addEventListener("change", () => {
      state.limitLorebookKeywords = limitInput.checked;
      keywordVisibility?.setEnabled(state.limitLorebookKeywords);
      const limitLorebookKeywords = state.limitLorebookKeywords;
      settingsSave = settingsSave.catch(() => {}).then(() => marinara.storage.patch({ limitLorebookKeywords }));
      void settingsSave.catch((error) => marinara.log?.warn("로어북 키워드 표시 설정을 저장하지 못했습니다.", error));
    });
    const displayOption = node("label", "lkt-display-option");
    displayOption.append(limitInput, node("span", "", "로어북에서 키워드 10개씩 표시"));
    headActions.append(displayOption, close);
    status = node("p", "lkt-status", state.statusMessage); status.setAttribute("role", "status");
    entryList = node("div", "lkt-entries");
    dialog.append(head, fields, selectionActions, actions, reviewNote, status, entryList); overlay.append(dialog); document.body.append(overlay);
    if (state.listsLoaded) populateLists();
    else { refreshButtons(); void loadLists(); }
  }

  // Prompt Studio's top-bar mount point is used because the host contribution bar shows at most two buttons.
  const launcherId = "marinara-keyword-translator-topbar-root";
  let launcher = null;
  const ensureLauncher = () => {
    const nav = document.querySelector('[data-component="TopBar"] [data-tour="panel-buttons"]');
    let root = document.getElementById(launcherId);
    if (!nav) { root?.remove(); launcher = null; return; }
    if (root && root.parentElement !== nav) { root.remove(); root = null; }
    if (!root) {
      root = node("div", "lkt-topbar-root"); root.id = launcherId;
      const control = button("", open, "lkt-topbar-launch mari-topbar-action");
      control.setAttribute("aria-label", "로어북 키워드 다국어 변환");
      control.title = "로어북 키워드 다국어 변환";
      control.setAttribute("data-personal-extension-id", "lorebook-keyword-translator");
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      for (const [name, value] of Object.entries({ width: "16", height: "16", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(name, value);
      for (const shape of ["M4 7h7", "M7.5 4v3", "M5 11c.8 3 2.6 5.1 5 6.5", "M10 7c-.1 4.4-2.2 8.1-6 11", "m13 20 5-12 5 12", "m14.5 16h7"]) {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", shape); svg.append(path);
      }
      control.append(svg); root.append(control); nav.append(root);
    }
    launcher = root.querySelector(".lkt-topbar-launch");
  };
  ensureLauncher();
  const topbarPoll = marinara.setInterval(ensureLauncher, 1600);
  marinara.onCleanup(() => {
    marinara.clearInterval(topbarPoll);
    dismissAdvisory?.();
    keywordVisibility?.destroy();
    document.getElementById(launcherId)?.remove();
    launcher = null;
    overlay?.remove(); overlay = null;
  });
})(marinara, globalThis.MarinaraKeywordTranslatorCore);
