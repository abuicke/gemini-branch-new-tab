const BRANCH_TIMEOUT_MS = 15000;
const GEMINI_CHAT_RE =
  /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?(?:app|gem\/[^/?#]+)\/[^/?#]+/;

const processingTabs = new Set();

function storageKey(tabId) {
  return `pendingBranch:${tabId}`;
}

function samePath(urlA, urlB) {
  try {
    return new URL(urlA).pathname === new URL(urlB).pathname;
  } catch {
    return urlA === urlB;
  }
}

browser.runtime.onMessage.addListener((msg, sender) => {
  const tabId = sender.tab?.id;
  if (tabId == null) return;

  if (msg?.type === "ARM_BRANCH") {
    return browser.storage.session.set({
      [storageKey(tabId)]: {
        sourceUrl: msg.sourceUrl,
        historyLength: msg.historyLength,
        expiresAt: Date.now() + BRANCH_TIMEOUT_MS
      }
    });
  }

  if (msg?.type === "DISARM_BRANCH") {
    return browser.storage.session.remove(storageKey(tabId));
  }
});

browser.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const newUrl = changeInfo.url;
  if (!newUrl || processingTabs.has(tabId)) return;

  const key = storageKey(tabId);
  const stored = await browser.storage.session.get(key);
  const pending = stored[key];
  if (!pending) return;

  if (Date.now() > pending.expiresAt) {
    await browser.storage.session.remove(key);
    return;
  }

  // Only intercept navigations to a distinct Gemini conversation URL
  if (!GEMINI_CHAT_RE.test(newUrl) || samePath(newUrl, pending.sourceUrl)) {
    return;
  }

  processingTabs.add(tabId);
  try {
    await browser.storage.session.remove(key);

    const createProps = {
      url: newUrl,
      windowId: tab.windowId,
      index: tab.index + 1,
      openerTabId: tabId,
      active: true // Set to false to open branched chats in a background tab
    };

    if (
      !tab.incognito &&
      tab.cookieStoreId &&
      tab.cookieStoreId !== "firefox-default"
    ) {
      createProps.cookieStoreId = tab.cookieStoreId;
    }

    await browser.tabs.create(createProps);

    try {
      await browser.tabs.sendMessage(tabId, {
        type: "REVERT_TO_SOURCE",
        sourceUrl: pending.sourceUrl,
        prevHistoryLength: pending.historyLength
      });
    } catch {
      await browser.tabs.update(tabId, {
        url: pending.sourceUrl,
        loadReplace: true
      });
    }
  } finally {
    processingTabs.delete(tabId);
  }
});

browser.tabs.onRemoved.addListener((tabId) => {
  browser.storage.session.remove(storageKey(tabId));
});