const analysisCache = new Map();
const recentDownloads = [];
const MAX_DOWNLOAD_HISTORY = 10;

function getFileName(downloadItem) {
  if (downloadItem.filename) {
    const parts = downloadItem.filename.split(/[\\/]/);
    return parts[parts.length - 1] || "Unknown file";
  }

  try {
    const parsedUrl = new URL(downloadItem.finalUrl || downloadItem.url || "");
    const segments = parsedUrl.pathname.split("/").filter(Boolean);
    return segments[segments.length - 1] || "Unknown file";
  } catch {
    return "Unknown file";
  }
}

function getFileExtension(fileName) {
  const segments = String(fileName || "").split(".");
  return segments.length > 1 ? segments[segments.length - 1].toLowerCase() : "";
}

function buildDownloadInfo(downloadItem) {
  const fileName = getFileName(downloadItem);

  return {
    id: downloadItem.id,
    download_url: downloadItem.finalUrl || downloadItem.url || "",
    filename: fileName,
    file_extension: getFileExtension(fileName),
    file_size: typeof downloadItem.fileSize === "number" && downloadItem.fileSize >= 0
      ? downloadItem.fileSize
      : null,
    mime_type: downloadItem.mime || null,
    timestamp: downloadItem.startTime || new Date().toISOString()
  };
}

function updateTrackedDownload(downloadItem) {
  const nextItem = {
    ...(recentDownloads.find((item) => item.id === downloadItem.id) || {}),
    ...buildDownloadInfo(downloadItem)
  };
  const withoutCurrent = recentDownloads.filter((item) => item.id !== nextItem.id);

  recentDownloads.splice(0, recentDownloads.length, nextItem, ...withoutCurrent.slice(0, MAX_DOWNLOAD_HISTORY - 1));
}

function getDownloadSnapshot() {
  return recentDownloads.map((download) => ({ ...download }));
}

function isSupportedUrl(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const [tab] = tabs;

  if (!tab?.id || !tab.url) {
    throw new Error("No active tab available for analysis.");
  }

  return tab;
}

async function ensureContentScript(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"]
  });
}

function containsIpAddress(hostname) {
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(hostname);
}

function countSubdomains(hostname) {
  if (!hostname) {
    return 0;
  }

  const parts = hostname.split(".").filter(Boolean);
  if (parts.length <= 2) {
    return 0;
  }

  return parts.length - 2;
}

function getSuspiciousKeywords(url) {
  const candidates = ["login", "verify", "bank", "secure", "account", "update"];
  const lowerUrl = url.toLowerCase();
  return candidates.filter((keyword) => lowerUrl.includes(keyword));
}

function calculateEntropy(value) {
  if (!value) {
    return 0;
  }

  const frequencies = new Map();
  for (const char of value) {
    frequencies.set(char, (frequencies.get(char) || 0) + 1);
  }

  let entropy = 0;
  for (const count of frequencies.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }

  return Number(entropy.toFixed(4));
}

function buildUrlFeatures(pageUrl) {
  const parsedUrl = new URL(pageUrl);
  const hostname = parsedUrl.hostname;

  return {
    url_length: pageUrl.length,
    domain_dot_count: (hostname.match(/\./g) || []).length,
    subdomain_count: countSubdomains(hostname),
    has_ip_address: containsIpAddress(hostname),
    suspicious_keywords: getSuspiciousKeywords(pageUrl),
    uses_https: parsedUrl.protocol === "https:",
    special_characters: {
      at_symbol: pageUrl.includes("@"),
      hyphen: hostname.includes("-"),
      double_slash_in_path: parsedUrl.pathname.includes("//")
    },
    domain_entropy: calculateEntropy(hostname)
  };
}

async function getPageFeatures(tabId) {
  await ensureContentScript(tabId);
  return chrome.tabs.sendMessage(tabId, { type: "EXTRACT_PAGE_DATA" });
}

function buildAnalysisResult(pageData) {
  return {
    url: pageData.url,
    domain: pageData.domain,
    title: pageData.title,
    url_features: buildUrlFeatures(pageData.url),
    page_features: {
      html_content: pageData.html_content,
      form_count: pageData.form_count,
      has_password_fields: pageData.has_password_fields,
      iframe_count: pageData.iframe_count,
      external_script_count: pageData.external_script_count,
      anchor_links: pageData.anchor_links,
      download_links: pageData.download_links
    },
    downloads: {
      recent_browser_downloads: getDownloadSnapshot(),
      page_download_links: pageData.download_links
    },
    analyzed_at: new Date().toISOString()
  };
}

function broadcastAnalysis(data) {
  chrome.runtime.sendMessage({ type: "ANALYSIS_UPDATED", data }).catch(() => {});
}

async function analyzeTab(tabId) {
  const tab = await chrome.tabs.get(tabId);

  if (!tab?.id || !isSupportedUrl(tab.url)) {
    throw new Error("This tab cannot be analyzed automatically.");
  }

  const pageData = await getPageFeatures(tab.id);
  const analysis = buildAnalysisResult(pageData);
  analysisCache.set(tab.id, analysis);
  await chrome.storage.session.set({ [`analysis:${tab.id}`]: analysis });
  broadcastAnalysis(analysis);
  return analysis;
}

async function analyzeActiveTab(forceRefresh = false) {
  const tab = await getActiveTab();

  if (!forceRefresh) {
    const cachedAnalysis = analysisCache.get(tab.id);
    if (cachedAnalysis) {
      return cachedAnalysis;
    }

    const sessionKey = `analysis:${tab.id}`;
    const stored = await chrome.storage.session.get(sessionKey);
    if (stored?.[sessionKey]) {
      analysisCache.set(tab.id, stored[sessionKey]);
      return stored[sessionKey];
    }
  }

  return analyzeTab(tab.id);
}

async function maybeAnalyzeTab(tabId) {
  try {
    await analyzeTab(tabId);
  } catch {
    // Ignore unsupported pages and transient navigation states.
  }
}

chrome.downloads.onCreated.addListener((downloadItem) => {
  updateTrackedDownload(downloadItem);
  chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
    if (tab?.id) {
      maybeAnalyzeTab(tab.id);
    }
  });
});

chrome.downloads.onChanged.addListener((delta) => {
  if (delta.id == null) {
    return;
  }

  const currentDownload = recentDownloads.find((item) => item.id === delta.id);
  if (!currentDownload) {
    return;
  }

  if (delta.filename?.current) {
    currentDownload.filename = getFileName({ filename: delta.filename.current });
    currentDownload.file_extension = getFileExtension(currentDownload.filename);
  }

  if (delta.finalUrl?.current) {
    currentDownload.download_url = delta.finalUrl.current;
  }

  if (delta.fileSize?.current != null) {
    currentDownload.file_size = delta.fileSize.current;
  }

  if (delta.mime?.current) {
    currentDownload.mime_type = delta.mime.current;
  }

  chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
    if (tab?.id) {
      maybeAnalyzeTab(tab.id);
    }
  });
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  maybeAnalyzeTab(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && isSupportedUrl(tab?.url)) {
    maybeAnalyzeTab(tabId);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "ANALYZE_PAGE") {
    analyzeActiveTab(true)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));

    return true;
  }

  if (message?.type === "GET_LATEST_ANALYSIS") {
    analyzeActiveTab(false)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));

    return true;
  }
});
