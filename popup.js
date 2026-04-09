const analyzeButton = document.getElementById("analyzeButton");
const statusText = document.getElementById("statusText");
const output = document.getElementById("output");

function setStatus(message, isError = false) {
  statusText.textContent = message;
  statusText.classList.toggle("error", isError);
}

function renderJson(data) {
  output.textContent = JSON.stringify(data, null, 2);
}

async function requestAnalysis(message, loadingText) {
  analyzeButton.disabled = true;
  setStatus(loadingText);

  try {
    const response = await chrome.runtime.sendMessage(message);

    if (!response?.ok) {
      throw new Error(response?.error || "Unable to analyze this page.");
    }

    renderJson(response.data);
    setStatus("Analysis complete.");
  } catch (error) {
    renderJson({ error: error.message });
    setStatus(error.message, true);
  } finally {
    analyzeButton.disabled = false;
  }
}

function refreshAnalysis() {
  return requestAnalysis(
    { type: "ANALYZE_PAGE" },
    "Refreshing analysis for the active tab..."
  );
}

function loadLatestAnalysis() {
  return requestAnalysis(
    { type: "GET_LATEST_ANALYSIS" },
    "Loading the latest automatic analysis..."
  );
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== "ANALYSIS_UPDATED") {
    return;
  }

  renderJson(message.data);
  setStatus("Analysis updated automatically.");
});

analyzeButton.addEventListener("click", refreshAnalysis);
loadLatestAnalysis();
