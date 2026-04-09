function getExternalScriptCount() {
  return Array.from(document.scripts).filter((script) => {
    if (!script.src) {
      return false;
    }

    try {
      return new URL(script.src, window.location.href).origin !== window.location.origin;
    } catch {
      return false;
    }
  }).length;
}

function getAnchorLinks() {
  return Array.from(document.querySelectorAll("a[href]"))
    .map((anchor) => anchor.href)
    .filter(Boolean)
    .slice(0, 50);
}

function isDownloadableLink(url) {
  return /\.(zip|rar|7z|exe|msi|dmg|pkg|deb|rpm|iso|pdf|docx?|xlsx?|pptx?|csv|apk|mp3|mp4|mov|avi)(?:[?#]|$)/i.test(url);
}

function getDownloadLinks() {
  return Array.from(document.querySelectorAll("a[href]"))
    .map((anchor) => ({
      url: anchor.href,
      marked_download: anchor.hasAttribute("download")
    }))
    .filter((link) => link.url && (link.marked_download || isDownloadableLink(link.url)))
    .slice(0, 50);
}

function extractPageData() {
  return {
    url: window.location.href,
    domain: window.location.hostname,
    title: document.title || "",
    html_content: document.documentElement.outerHTML.slice(0, 20000),
    form_count: document.forms.length,
    has_password_fields: Boolean(document.querySelector('input[type="password"]')),
    iframe_count: document.querySelectorAll("iframe").length,
    external_script_count: getExternalScriptCount(),
    anchor_links: getAnchorLinks(),
    download_links: getDownloadLinks()
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "EXTRACT_PAGE_DATA") {
    sendResponse(extractPageData());
  }
});
