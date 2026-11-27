(() => {
  const BRANCH_LABEL_RE = /\bbranch\s+(?:in\s+new\s+chat|from\s+here)\b/i;
  const NEW_TAB_LABEL = "Branch in new tab";
  const ARM_TTL_MS = 15000;

  const CLONE_ATTR = "data-gemini-branch-new-tab";
  const INJECTED_ATTR = "data-gemini-branch-injected";
  const ITEM_SELECTOR =
    '[role="menuitem"], [mat-menu-item], .mat-mdc-menu-item, [role="menu"] button, .mat-mdc-menu-content button';
  const ICON_ANCESTOR_SELECTOR =
    "mat-icon, svg, .google-symbols, .material-icons, .material-symbols-outlined, .material-symbols-rounded, .material-symbols-sharp";

  let isArmed = false;
  let isArmingClick = false;
  let armTimer = null;

  function isBranchButton(el) {
    if (!el || !(el instanceof Element)) return false;
    if (el.hasAttribute(CLONE_ATTR)) return false;

    const aria = el.getAttribute("aria-label") || "";
    const text = (el.innerText || el.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    const combined = `${aria} ${text}`.trim();
    return combined.length < 100 && BRANCH_LABEL_RE.test(combined);
  }

  function armBranch() {
    isArmed = true;
    clearTimeout(armTimer);
    armTimer = setTimeout(() => {
      isArmed = false;
    }, ARM_TTL_MS);

    const send = browser.runtime
      .sendMessage({
        type: "ARM_BRANCH",
        sourceUrl: window.location.href,
        historyLength: window.history.length
      })
      .catch(() => {});

    return Promise.race([
      send,
      new Promise((resolve) => setTimeout(resolve, 250))
    ]);
  }

  function disarmBranch() {
    if (!isArmed) return;
    isArmed = false;
    clearTimeout(armTimer);
    browser.runtime.sendMessage({ type: "DISARM_BRANCH" }).catch(() => {});
  }

  function replaceBranchText(clone) {
    let replaced = false;

    // Update accessibility/tooltip labels if present
    for (const el of [clone, ...clone.querySelectorAll("[aria-label], [title]")]) {
      for (const attr of ["aria-label", "title"]) {
        const val = el.getAttribute(attr);
        if (val && BRANCH_LABEL_RE.test(val)) {
          el.setAttribute(attr, val.replace(BRANCH_LABEL_RE, NEW_TAB_LABEL));
        }
      }
    }

    // Replace only the visible text node so the icon on the left stays untouched
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (parent && parent.closest(ICON_ANCESTOR_SELECTOR)) continue;
      if (BRANCH_LABEL_RE.test(node.nodeValue)) {
        node.nodeValue = node.nodeValue.replace(BRANCH_LABEL_RE, NEW_TAB_LABEL);
        replaced = true;
      }
    }

    // Fallback if Gemini splits the text across nested spans
    if (!replaced) {
      const textContainer =
        clone.querySelector(".mat-mdc-menu-item-text, .mdc-list-item__primary-text") ||
        Array.from(clone.querySelectorAll("span, div")).find(
          (el) =>
            !el.closest(ICON_ANCESTOR_SELECTOR) &&
            !el.querySelector(ICON_ANCESTOR_SELECTOR) &&
            BRANCH_LABEL_RE.test(el.textContent || "")
        );
      if (textContainer) {
        textContainer.textContent = NEW_TAB_LABEL;
      }
    }
  }

  function getInsertionAnchor(originalBtn) {
    const menuContainer = originalBtn.closest(
      '[role="menu"], .mat-mdc-menu-content, .mat-menu-content'
    );
    let anchor = originalBtn;
    while (
      menuContainer &&
      anchor.parentElement &&
      anchor.parentElement !== menuContainer &&
      anchor.parentElement.querySelectorAll(ITEM_SELECTOR).length === 1
    ) {
      anchor = anchor.parentElement;
    }
    return anchor;
  }

  async function triggerBranchInNewTab(event, originalBtn) {
    event.preventDefault();
    event.stopPropagation();
    if (isArmingClick || !originalBtn.isConnected) return;

    isArmingClick = true;
    try {
      await armBranch();
      originalBtn.click();
    } finally {
      setTimeout(() => {
        isArmingClick = false;
      }, 300);
    }
  }

  function injectNewTabButton(originalBtn) {
    if (originalBtn.hasAttribute(INJECTED_ATTR)) return;

    const anchor = getInsertionAnchor(originalBtn);
    if (anchor.nextElementSibling?.hasAttribute(CLONE_ATTR)) {
      originalBtn.setAttribute(INJECTED_ATTR, "true");
      return;
    }

    const clone = originalBtn.cloneNode(true);
    clone.setAttribute(CLONE_ATTR, "true");
    clone.removeAttribute("id");
    clone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
    clone.querySelectorAll(".mat-ripple-element").forEach((el) => el.remove());

    replaceBranchText(clone);

    clone.addEventListener("click", (event) => {
      triggerBranchInNewTab(event, originalBtn);
    });

    if (clone.tagName !== "BUTTON") {
      clone.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          triggerBranchInNewTab(event, originalBtn);
        }
      });
    }

    originalBtn.setAttribute(INJECTED_ATTR, "true");
    anchor.insertAdjacentElement("afterend", clone);
  }

  function scanElement(root) {
    if (!(root instanceof Element)) return;

    if (root.matches(ITEM_SELECTOR) && isBranchButton(root)) {
      injectNewTabButton(root);
    }

    const items = root.querySelectorAll(ITEM_SELECTOR);
    for (const item of items) {
      if (isBranchButton(item)) {
        injectNewTabButton(item);
      }
    }
  }

  // Watch for Gemini's three-dot menu opening
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.target instanceof Element) {
        const item = mutation.target.closest(ITEM_SELECTOR);
        if (item && isBranchButton(item)) {
          injectNewTabButton(item);
        }
      }
      for (const node of mutation.addedNodes) {
        if (node instanceof Element) {
          scanElement(node);
        }
      }
    }
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
    scanElement(document.body);
  }

  // Disarm if the user clicks anything else before branching finishes
  document.addEventListener(
    "click",
    (event) => {
      if (!event.isTrusted || isArmingClick) return;
      const path =
        typeof event.composedPath === "function"
          ? event.composedPath()
          : [event.target];
      const clickedClone = path.some(
        (node) => node instanceof Element && node.hasAttribute(CLONE_ATTR)
      );
      if (!clickedClone) {
        disarmBranch();
      }
    },
    true
  );

  browser.runtime.onMessage.addListener((msg) => {
    if (msg?.type !== "REVERT_TO_SOURCE") return;

    isArmed = false;
    clearTimeout(armTimer);

    const { sourceUrl, prevHistoryLength } = msg;
    const usedPushState = window.history.length > prevHistoryLength;

    if (usedPushState) {
      setTimeout(() => {
        if (window.location.href !== sourceUrl) {
          window.history.back();
        }
        setTimeout(() => {
          if (window.location.href !== sourceUrl) {
            window.location.replace(sourceUrl);
          }
        }, 500);
      }, 80);
    } else if (window.location.href !== sourceUrl) {
      window.location.replace(sourceUrl);
    }
  });
})();