(() => {
  const BRANCH_LABEL_RE = /\bbranch\s+(?:in\s+new\s+chat|from\s+here)\b/i;
  const ARM_TTL_MS = 15000;

  let isArmed = false;
  let armTimer = null;

  function findInteractiveTarget(event) {
    const path =
      typeof event.composedPath === "function"
        ? event.composedPath()
        : [event.target];

    for (const node of path) {
      if (!(node instanceof Element)) continue;
      if (
        node.matches(
          'button, a, [role="menuitem"], [role="button"], [mat-menu-item], [tabindex="0"]'
        )
      ) {
        return node;
      }
    }
    return null;
  }

  function isBranchButton(el) {
    if (!el) return false;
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

    browser.runtime
      .sendMessage({
        type: "ARM_BRANCH",
        sourceUrl: window.location.href,
        historyLength: window.history.length
      })
      .catch(() => {});
  }

  function disarmBranch() {
    if (!isArmed) return;
    isArmed = false;
    clearTimeout(armTimer);
    browser.runtime.sendMessage({ type: "DISARM_BRANCH" }).catch(() => {});
  }

  function handleInteraction(event) {
    const target = findInteractiveTarget(event);
    if (!target) return;

    if (isBranchButton(target)) {
      armBranch();
    } else {
      // Cancel pending capture if the user clicks another control before branching finishes
      disarmBranch();
    }
  }

  document.addEventListener("click", handleInteraction, true);
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Enter" || event.key === " ") {
        handleInteraction(event);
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
      // Let Gemini's SPA router finish its tick, then unwind cleanly via popstate
      setTimeout(() => {
        if (window.location.href !== sourceUrl) {
          window.history.back();
        }
        // Fallback if the SPA ignores popstate or lands on a different route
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