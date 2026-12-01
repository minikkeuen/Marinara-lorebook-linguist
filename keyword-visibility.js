// Optional display-only enhancement for the host Lorebook editor.
(function (root) {
  "use strict";

  function create(document) {
    const limit = 10;
    const rowSelector = "[data-lorebook-entry-row-id]";
    const collapsed = "lkt-keyword-limit-collapsed";
    let enabled = false;
    let scheduled = false;

    function keyList(field) {
      const editor = field?.children?.[1];
      const list = editor?.children?.[0];
      const inputRow = editor?.children?.[1];
      if (list?.tagName !== "DIV" || inputRow?.tagName !== "DIV" ||
          !inputRow.querySelector("input") || !inputRow.querySelector("button")) return null;
      return list;
    }

    function chips(list) {
      return Array.from(list.children).filter((item) => item.tagName === "SPAN" && item.classList.contains("mari-editor-chip"));
    }

    function moreButton(list) {
      return Array.from(list.children).find((item) => item.tagName === "BUTTON" && item.dataset.lktKeywordMore === "true");
    }

    function updateList(list) {
      list.dataset.lktKeywordList = "true";
      const hiddenCount = chips(list).length - limit;
      let control = moreButton(list);
      if (hiddenCount <= 0) {
        list.classList.remove(collapsed);
        control?.remove();
        return;
      }
      if (!control) {
        control = document.createElement("button");
        control.type = "button";
        control.className = "lkt-keyword-more";
        control.dataset.lktKeywordMore = "true";
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "2");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
        svg.setAttribute("aria-hidden", "true");
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", "m6 9 6 6 6-6");
        svg.append(path);
        control.append(svg);
        control.addEventListener("click", (event) => {
          event.stopPropagation();
          control.dataset.expanded = control.dataset.expanded === "true" ? "false" : "true";
          updateList(list);
        });
        list.append(control);
      }
      if (list.children[list.children.length - 1] !== control) list.append(control);
      const expanded = control.dataset.expanded === "true";
      list.classList.toggle(collapsed, !expanded);
      control.setAttribute("aria-expanded", String(expanded));
      const label = expanded ? "키워드 접기" : `키워드 ${hiddenCount}개 더 보기`;
      control.setAttribute("aria-label", label);
      control.title = label;
    }

    function sync() {
      if (!enabled) return;
      for (const row of document.querySelectorAll(rowSelector)) {
        for (const grid of row.querySelectorAll("div.grid.items-start.gap-3")) {
          const primary = keyList(grid.children[1]);
          const secondary = keyList(grid.children[2]);
          if (!primary || !secondary) continue;
          updateList(primary);
          updateList(secondary);
          break;
        }
      }
    }

    function relevantMutation(record) {
      if (record.target.nodeType === 1 && record.target.closest(rowSelector)) return true;
      return Array.from(record.addedNodes).some((node) => node.nodeType === 1 &&
        (node.matches(rowSelector) || node.querySelector(rowSelector)));
    }

    const observer = new MutationObserver((records) => {
      if (!enabled || scheduled || !records.some(relevantMutation)) return;
      scheduled = true;
      Promise.resolve().then(() => { scheduled = false; sync(); });
    });

    function setEnabled(value) {
      if (enabled === value) return;
      enabled = value;
      if (enabled) {
        sync();
        observer.observe(document.body, { childList: true, subtree: true });
      } else {
        observer.disconnect();
        for (const list of document.querySelectorAll('[data-lkt-keyword-list="true"]')) {
          list.classList.remove(collapsed);
          moreButton(list)?.remove();
          delete list.dataset.lktKeywordList;
        }
      }
    }

    return Object.freeze({ setEnabled, destroy: () => setEnabled(false) });
  }

  root.MarinaraKeywordTranslatorVisibility = Object.freeze({ create });
  if (typeof module !== "undefined" && module.exports) module.exports = { create };
})(typeof globalThis !== "undefined" ? globalThis : this);
