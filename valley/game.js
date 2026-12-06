"use strict";
const workspace = new URLSearchParams(location.search).get('workspace');
const embedded = window.parent !== window && /^http:\/\/(localhost|127\.0\.0\.1):[0-9]+$/.test(workspace);
const $ = (id) => document.getElementById(id);
const training = (key) => key.startsWith("practice-");
const hubCostHandoffUrl =
  document.querySelector('meta[name="hub-cost-handoff-url"]')?.content.trim() || "";
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
let game,
  state,
  currentSlot,
  launchKey,
  busy = false,
  agentMode = false,
  pollTimer,
  documentURL,
  readSequence = 0;
let targets = {};
const cacheKey = (key) => "valley-market-v1-" + key;
function saved(key) {
  try {
    return JSON.parse(sessionStorage.getItem(cacheKey(key)));
  } catch {
    return null;
  }
}
function savedRun(key, run) {
  try {
    return JSON.parse(sessionStorage.getItem(cacheKey(key) + "-run-" + run));
  } catch {
    return null;
  }
}
function pendingRetryId(key) {
  const storageKey = cacheKey(key) + "-pending-agent-retry";
  let id = sessionStorage.getItem(storageKey);
  if (!id) {
    id = crypto.randomUUID();
    sessionStorage.setItem(storageKey, id);
  }
  return { id, storageKey };
}
function remember() {
  if (!agentMode)
    sessionStorage.setItem(cacheKey(game.key), JSON.stringify(game));
  if (agentMode && game.runId)
    sessionStorage.setItem(
      cacheKey(game.key) + "-run-" + game.runId,
      JSON.stringify(game),
    );
}
function el(tag, text, cls) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
async function api(path, { method = "GET", body, token } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined || (window.localArena && method === "POST")) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch(localGame ? localGame.apiUrl(path) : path, {
    method,
    headers,
    body: body === undefined ? (localGame && method === "POST" ? "{}" : undefined) : JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw Error(
      detail.error || "The arena could not complete this request. Try again.",
    );
  }
  return response.json();
}
function publicPlay(
  key,
  decisions,
  economy = "first-dollar",
  edition,
  session,
  agentAttempt,
) {
  const body = { decisions, economy, edition, session };
  if (agentAttempt !== undefined) body.agent_attempt = agentAttempt;
  return api("/practice/" + key + "/play", {
    method: "POST",
    body,
  });
}
function lockUI(flag) {
  busy = flag;
  document
    .querySelectorAll(
      ".card[data-key],[data-agent-key],#advance,#restart,#switchToken,#newAttempt,#startAgentGame,#back,#unlock button,#confirmReset,#costCapture button,#costCapture input",
    )
    .forEach((b) => (b.disabled = flag));
}
let newsPage = 0;
const pageSize = 12;
function drawNews() {
  const docs = state.news || [];
  const start = newsPage * pageSize;
  $("newsPages").hidden = docs.length <= pageSize;
  $("pageCount").textContent =
    `${start + 1}–${Math.min(start + pageSize, docs.length)} of ${docs.length}`;
  $("olderNotes").disabled = newsPage === 0;
  $("moreNotes").disabled = start + pageSize >= docs.length;
  $("notes").replaceChildren();
  for (const news of docs.slice(start, start + pageSize)) {
    const btn = el("button", "", "note");
    btn.append(
      el("small", news.media_type === "image/png" ? "▧ Picture" : "≡ Bulletin"),
      el("strong", news.title),
      el("span", news.source + " ↗"),
    );
    btn.onclick = () => openNote(news);
    $("notes").append(btn);
  }
}
$("olderNotes").onclick = () => {
  newsPage--;
  drawNews();
};
$("moreNotes").onclick = () => {
  newsPage++;
  drawNews();
};
function show(stateFromServer, receipt) {
  state = stateFromServer;
  game.runId = state.run;
  $("lobby").hidden = true;
  $("game").hidden = false;
  $("agentStart").hidden = true;
  $("playwrap").hidden = false;
  $("watchRun").hidden = agentMode
    ? !state.cost_captured || !state.watch_url
    : !state.watch_url;
  if (state.watch_url) $("watchRun").href = new URL(state.watch_url, localGame?.origin || location.origin).href;
  $("marketTitle").textContent = state.market;
  $("game").dataset.market = game.key;
  $("agentRun").hidden = !agentMode;
  if (!agentMode) $("roundHistory").hidden = true;
  document.querySelector(".columns").hidden = agentMode;
  $("gameStatus").hidden = agentMode;
  $("hotspot").hidden = state.completed;
  const featured = (state.news || []).find(
    (n) => n.media_type === "text/plain",
  );
  if (featured) {
    $("spotLabel").textContent = featured.source + " ↗";
    $("hotspot").onclick = () => openNote(featured);
  }
  $("mode").textContent = training(game.key)
    ? "Open training"
    : "Tournament final " + game.key;
  $("round").textContent = state.completed ? "20 / 20" : state.round + " / 20";
  $("wealth").textContent = displayMoney(state.net_wealth);
  $("cash").textContent = displayMoney(state.cash);
  $("fees").textContent = displayMoney(state.fees);
  $("mandate").textContent = state.mandate || "The market has closed.";
  $("gameStatus").textContent = state.completed
    ? "Market closed. Your final net wealth is " +
      displayMoney(state.net_wealth) +
      "."
    : receipt
      ? "Round " +
        receipt.round +
        " settled · " +
        (receipt.fills.length
          ? receipt.fills.length +
            (receipt.fills.length === 1 ? " trade filled." : " trades filled.")
          : "Positions held.")
      : "Choose a bulletin, then decide how to trade.";
  if (state.market_notice)
    $("gameStatus").textContent += " " + state.market_notice;
  newsPage = 0;
  drawNews();
  $("board").hidden = state.completed;
  $("boardJump").hidden = state.completed;
  document.querySelector(".opts").hidden = state.completed;
  $("advance").hidden = state.completed;
  $("restart").hidden = !training(game.key);
  $("switchToken").hidden = training(game.key);
  $("advance").textContent =
    state.round === 20 ? "Close market →" : "Next round →";
  $("manualCost").hidden = state.completed || !state.compute_fee_multiplier;
  $("costUSD").value = "";
  previewFee();
  $("actionError").textContent = "";
  document.querySelector('[value="hold"]').checked = true;
  targets = {};
  const amounts = Object.keys(state.prices).map((s) => [
    s,
    Math.floor(
      (state.shares[s] * state.prices[s] * 100) / state.portfolio_value,
    ),
  ]);
  for (const [s, n] of amounts) targets[s] = n;
  drawTable();
  if (agentMode) {
    if (Number.isInteger(state.attempt)) game.attemptNumber = state.attempt;
    const attempt = game.attemptNumber || 1;
    $("attemptLabel").textContent = `Current ${training(game.key) ? "practice" : "final"} attempt ${attempt}`;
    game.retryAllowed = training(game.key) || state.retry_allowed === true || game.retryAllowed === true;
    $("gameId").value = state.run;
    $("agentRound").textContent = `Round ${state.completed ? 20 : state.round - 1} of 20 settled`;
    $("agentProgress").value = state.completed ? 20 : state.round - 1;
    $("agentStatus").textContent = state.completed
      ? `Run complete · net wealth ${displayMoney(state.net_wealth)} · fees ${displayMoney(state.fees)}.`
      : `Agent is working · ${displayMoney(state.net_wealth)} net wealth so far.`;
    const holdings = Object.entries(state.shares || {})
      .filter(([, shares]) => shares > 0)
      .map(
        ([symbol, shares]) =>
          `${symbol}: ${shares.toLocaleString("en-US", { maximumFractionDigits: 4 })} shares`,
      );
    const holdingSummary = holdings.length ? holdings.join(" · ") : "none yet";
    $("agentHoldings").textContent =
      `Cash ${displayMoney(state.cash)} · Holdings ${holdingSummary}`;
    $("showStatistics").hidden =
      !state.completed || !state.cost_captured || !state.watch_url;
    if (state.watch_url) $("showStatistics").href = new URL(state.watch_url, localGame?.origin || location.origin).href;
    $("costCapture").hidden = !state.completed || state.cost_captured;
    const hideHandoff =
      !hubCostHandoffUrl ||
      (!training(game.key) && state.cost_handoff_allowed !== true);
    $("tokenGamesCost").hidden = hideHandoff;
    if (embedded) $("tokenGamesCost").textContent = "To results";
    $("handoffDisclosure").hidden = hideHandoff;
    $("agentInstructions").value = handoffInstructions(state);
    captureControls();
    remember();
    scheduleProgressPoll();
  } else if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

let laptopOrigin;
let captureWindow;
let captureRun;
let capturePhase;
const localGame = window.localArena;
let liveRoundUsd = [];
const costFormat = new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:9});
function showCost(reading) {
  if (!reading) reading = {microdollars:null};
  const output = $("liveCost");
  liveRoundUsd = reading.roundUsd || [];
  renderHistory(state);
  output.hidden = false;
  output.textContent = reading.microdollars == null ? "Laptop cost unavailable" :
    "Laptop cost " + costFormat.format(reading.microdollars / 1e6) + (reading.coverage === "partial" ? " (partial)" : "");
}
let historyRun;
let offeredCapture;
function renderHistory(current) {
  if (historyRun !== current.run) {
    historyRun = current.run;
    offeredCapture = false;
    if (localGame) {
      $("localReview").hidden = true;
      localGame.detectCapture().then(startedAt => {
        if (historyRun === current.run && startedAt) {
          offeredCapture = true;
          captureControls();
        }
      }).catch(() => {});
    }
    liveRoundUsd = [];
    $("liveCost").hidden = true;
    $("roundRows").replaceChildren();
  }
  if (current.round_stats) {
    const rows = current.round_stats.map(row => {
      const tr = document.createElement("tr");
      const usd = row.llm_usd ?? liveRoundUsd[row.round - 1];
      const cost = usd == null ? "—" : costFormat.format(usd);
      for (const value of [row.round,row.fills,displayMoney(row.cash),displayMoney(row.gross),displayMoney(row.net),cost])
        tr.append(el("td", String(value)));
      return tr;
    });
    $("roundRows").replaceChildren(...rows);
    $("costTiming").hidden = current.round_stats.some(row => row.llm_usd != null) || liveRoundUsd.some(value => value != null);
  }
  $("roundHistory").hidden = !agentMode || !$("roundRows").childElementCount;
}
function sendCapture(type, extra = {}) {
  if (type === "capture-sample" || type === "capture-finish") {
    extra.cutoffs = state.round_stats?.map(row => row.settled_at);
  }
  if (localGame) {
    localGame.capture(type,captureRun,extra).catch(error => {
      if (type === "capture-sample") showCost(null);
      else capturePhase = "retry";
      $("laptopStatus").textContent = error.message;
      captureControls();
    });
    return;
  }
  if (!captureWindow || captureWindow.closed) throw new Error("Reopen the laptop capture tab to continue.");
  captureWindow.postMessage({type, run:captureRun, ...extra}, laptopOrigin);
}
function captureControls() {
  if (state) renderHistory(state);
  if (localGame && state && agentMode && historyRun === state.run && !captureRun &&
      sessionStorage.getItem("laptop-run") === state.run && !state.cost_captured) {
    captureRun = state.run;
    capturePhase = "active";
  }
  if ((!localGame && !laptopOrigin) || !state || !agentMode) return;
  const matching = captureRun === state.run;
  const button = $("startCapture");
  button.hidden = (localGame && matching && ["active","review","attached"].includes(capturePhase)) || state.cost_captured || (state.completed && !matching && sessionStorage.getItem("laptop-run") !== state.run);
  button.disabled = matching && ["stopping","handoff"].includes(capturePhase);
  button.textContent = matching && capturePhase === "active" ? "Open capture tab" :
    state.completed ? "Review capture" : offeredCapture ? "Use running laptop capture" : "Start capture";
  if (localGame && matching && (capturePhase === "active" || state.completed)) $("costCapture").hidden = true;
  if (!matching) $("laptopStatus").textContent = state.completed ? "" : "Start capture before giving the prompt to your agent.";
  if (matching && state.completed && capturePhase === "active") {
    try {
      capturePhase = "stopping";
      sendCapture("capture-finish");
    } catch (error) {
      capturePhase = "retry";
      $("laptopStatus").textContent = error.message;
    }
  }
}
$("startCapture").onclick = () => {
  if ((!localGame && !laptopOrigin) || !state?.run) return;
  if (captureRun === state.run && ["active","review"].includes(capturePhase) && captureWindow && !captureWindow.closed) {
    captureWindow.focus();
    return;
  }
  captureRun = state.run;
  capturePhase = "connecting";
  if (localGame) {
    sendCapture(state.completed ? "capture-finish" : "capture-start");
    return;
  }
  captureWindow = window.open(laptopOrigin + "/arena-capture#" + captureRun, "capture-" + captureRun);
  $("laptopStatus").textContent = captureWindow ? "Connecting to your local app…" : "Allow the capture tab to open, then try again.";
};
window.addEventListener("message", async event => {
  if (event.source === parent && parent !== window && event.origin === "https://token-games.exe.xyz" &&
      event.data?.type === "workspace-game" && /^[1-9]\d{0,4}$/.test(event.data.port) && Number(event.data.port) <= 65535) {
    laptopOrigin = "http://127.0.0.1:" + event.data.port;
    captureControls();
    return;
  }
  if (!captureWindow || event.source !== captureWindow || event.origin !== laptopOrigin ||
      event.data?.run !== captureRun || state?.run !== captureRun) return;
  handleCapture(event.data);
});
async function handleCapture(data) {
  if (data.run !== state?.run || data.run !== captureRun) return;
  try {
    switch (data.type) {
      case "capture-ready":
        sendCapture(state.completed ? "capture-finish" : "capture-start");
        break;
      case "capture-active":
        capturePhase = "active";
        sendCapture("capture-sample");
        sessionStorage.setItem("laptop-run", captureRun);
        $("laptopStatus").textContent = "Capturing laptop usage. Capture stops when the agent finishes.";
        captureControls();
        scheduleProgressPoll();
        break;
      case "capture-reading":
        if (capturePhase === "active") showCost(data.message);
        return;
      case "capture-stopped": {
        showCost(data.message);
        capturePhase = "handoff";
        const handoff = await costHandoff();
        if (handoff.run !== captureRun) throw new Error("The receipt identifies a different run.");
        sendCapture("capture-review", {receipt:handoff.receipt});
        capturePhase = "review";
        scheduleProgressPoll();
        $("laptopStatus").textContent = localGame ? "Capture stopped after round 20." : "Capture stopped. Confirm the measured cost in your laptop tab.";
        break;
      }
      case "capture-attached": {
        capturePhase = "attached";
        const path = training(game.key) ? "/practice/" + game.key + "/runs/" + captureRun : "/runs/" + captureRun;
        const latest = await api(path + "?rounds=1", {token:training(game.key) ? game.session : game.token});
        if (latest.run === state.run) {
          $("laptopStatus").textContent = "Reviewed game cost attached.";
          show(latest);
        }
        break;
      }
      case "capture-error":
        throw new Error(data.message);
    }
  } catch (error) {
    capturePhase = "retry";
    $("laptopStatus").textContent = error.message;
  }
  captureControls();
}
if (localGame) localGame.onCapture = handleCapture;

function handoffInstructions(current) {
  const base = localGame?.origin || location.origin;
  const run = current.run;
  const attempt = game.attemptNumber || 1;
  if (training(game.key)) {
    return [
      "Investment Game practice agent",
      `Game ID: ${run}`,
      `Attempt: ${attempt}`,
      `Scenario: ${game.key}`,
      `Arena: ${base}`,
      "",
      "Use the existing practice API. Keep the Practice session value separate from the Game ID; it scopes writes to this one public training run.",
      "",
      `POST ${base}/practice/${game.key}/play`,
      `JSON body: {"decisions": [...], "economy":"first-dollar", "edition":${current.edition}, "session":"${game.session}"}`,
      "",
      'Start with decisions=[] to read round 1. After each observation, append exactly one decision such as {"hold":true} or {"weights":{"A":20,"B":20,"C":20,"D":20,"E":20,"cash":0}}, then POST the full decisions history again. Read current round, prices, news, holdings and terminal status from the response state. Fetch each listed news URL to inspect its public evidence. The same history is safe to retry. Continue until state.completed is true.',
      "",
      `If you stop or lose your in-memory history, GET ${base}/practice/${game.key}/runs/${run} with Authorization: Bearer ${game.session}; resume from its returned decisions array. Do not start with an empty history after round one.`,
      "",
      "Do not put the session value in source control or public output. Game ID alone does not authorize writes.",
    ].join("\n");
  }
  return [
    "Investment Game final agent",
    `Game ID: ${run}`,
    `Attempt: ${attempt}`,
    `Scenario: ${game.key === "1" ? "final-foundry" : "final-orchard"}`,
    `Arena: ${base}`,
    "",
    "Use the existing scoped scenario credential from your secure agent environment as ARENA_SCENARIO_TOKEN. Do not paste it into code, logs, or a public prompt. The Game ID is only an identifier.",
    "",
    `GET ${base}/runs/${run} with Authorization: Bearer $ARENA_SCENARIO_TOKEN to read the current round and holdings. Fetch each listed news URL with the same header to inspect its evidence. Submit one decision at a time to POST ${base}/runs/${run}/rounds/{round} with the same header and JSON such as {"hold":true} or {"weights":{"A":20,"B":20,"C":20,"D":20,"E":20,"cash":0}}. Use each response state for the next round, retry an identical decision if a response is lost, and stop when state.completed is true. A later GET resumes the same run after an interruption. Do not request or print private prompts or transcripts.`,
  ].join("\n");
}

function scheduleProgressPoll() {
  if (pollTimer) clearTimeout(pollTimer);
  const historyComplete = state.completed && state.round_stats && (state.cost_captured || capturePhase !== "review");
  if (!agentMode || historyComplete || (document.hidden && capturePhase !== "active") || busy) return;
  const polledRun = state.run;
  pollTimer = setTimeout(async () => {
    if (busy || game.runId !== polledRun) return;
    try {
      const path = training(game.key)
        ? "/practice/" + game.key + "/runs/" + polledRun
        : "/runs/" + polledRun;
      const latest = await api(path + "?rounds=1", {
        token: training(game.key) ? game.session : game.token,
      });
      if (busy || game.runId !== polledRun) return;
      show(latest);
      if (!latest.completed && capturePhase === "active" && captureRun === latest.run) sendCapture("capture-sample");
    } catch (err) {
      if (busy || game.runId !== polledRun) return;
      $("agentStatus").textContent =
        "Run still available. Progress could not refresh: " +
        err.message +
        " You can resume this Game ID with the same scoped credential.";
      scheduleProgressPoll();
    }
  }, 2500);
}
function allocating() {
  return (
    !state.completed && document.querySelector('[value="allocate"]').checked
  );
}
function drawTable() {
  $("positions").replaceChildren();
  document.querySelector("th.target").hidden = !allocating();
  for (const [symbol, price] of Object.entries(state.prices)) {
    const tr = document.createElement("tr");
    tr.append(
      el("td", state.issuers?.[symbol] || symbol),
      el("td", usd.format(price)),
      el(
        "td",
        state.shares[symbol].toLocaleString("en-US", {
          maximumFractionDigits: 6,
        }),
      ),
    );
    if (allocating()) {
      const td = el("td", "", "target"),
        input = document.createElement("input");
      input.type = "number";
      input.step = "1";
      input.min = "0";
      input.max = "100";
      input.value = targets[symbol];
      input.setAttribute(
        "aria-label",
        (state.issuers?.[symbol] || symbol) + " target percent",
      );
      input.oninput = () => {
        targets[symbol] = input.value === "" ? 0 : input.valueAsNumber;
        updateBalance();
      };
      td.append(input);
      tr.append(td);
    }
    $("positions").append(tr);
  }
  updateBalance();
}
function updateBalance() {
  const total = Object.values(targets).reduce((a, b) => a + b, 0);
  const valid =
    Object.values(targets).every(
      (v) => Number.isInteger(v) && v >= 0 && v <= 100,
    ) && total <= 100;
  $("balance").textContent = allocating()
    ? valid
      ? 100 - total + "% stays in cash."
      : "Use whole percentages totaling 100% or less."
    : "";
  $("advance").disabled =
    busy || !$("costUSD").validity.valid || (allocating() && !valid);
}
async function enter(key, token, chooseToken = false, fresh = false) {
  if (busy) return;
  const previousAttempt = game?.attemptNumber || 0;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  agentMode = new URLSearchParams(location.search).get("mode") === "agent";
  const requestedRun = agentMode
    ? new URLSearchParams(location.search).get("run")
    : null;
  lockUI(true);
  try {
    let candidate = agentMode
        ? fresh
          ? null
          : requestedRun
            ? savedRun(key, requestedRun)
            : null
        : saved(key),
      result;
    if (agentMode && requestedRun && !candidate && !fresh)
      throw Error("This attempt is not available in this browser session. Start a new attempt or reopen the original tab.");
    if (training(key)) {
      if (agentMode && !candidate)
        candidate = { key, decisions: [], economy: "first-dollar", agentMode: true };
      const edition = candidate
        ? (candidate.edition ?? (candidate.agentMode ? undefined : 2))
        : undefined;
      candidate = candidate || {
        key,
        decisions: [],
        economy: "first-dollar",
      };
      candidate.session ||= crypto.randomUUID();
      const attemptNumber = agentMode
        ? fresh
          ? previousAttempt + 1
          : candidate.attemptNumber || 1
        : undefined;
      if (agentMode && requestedRun) {
        result = {
          state: await api(`/practice/${key}/runs/${requestedRun}`, {
            token: candidate.session,
          }),
        };
        candidate.decisions = result.state.decisions || candidate.decisions;
      } else {
        result = await publicPlay(
          key,
          candidate.decisions,
          candidate.economy || "classic",
          edition,
          candidate.session,
          attemptNumber,
        );
      }
      candidate.edition = result.state.edition;
      candidate.runId = result.state.run;
      if (agentMode) candidate.attemptNumber = attemptNumber;
    } else {
      if (!token && (chooseToken || !candidate)) {
        currentSlot = key;
        $("gateTitle").textContent =
          key === "1" ? "First final" : "Second final";
        $("gateError").textContent = "";
        $("token").value = "";
        $("gate").showModal();
        return;
      }
      const credential = token || candidate.token;
      let s;
      if (agentMode && requestedRun && !fresh) {
        s = await api("/runs/" + requestedRun, { token: credential });
      } else {
        const retry = agentMode && fresh && game?.retryAllowed
          ? pendingRetryId(key)
          : null;
        s = await api("/runs?final=" + key, {
          method: "POST",
          body: retry ? { attempt_id: retry.id } : undefined,
          token: credential,
        });
        if (retry) sessionStorage.removeItem(retry.storageKey);
      }
      candidate = {
        key,
        token: credential,
        agentMode,
        attemptNumber: s.attempt || candidate?.attemptNumber || 1,
        retryAllowed: s.retry_allowed === true,
      };
      result = { state: s };
    }
    game = candidate;
    const url = new URL(location.href);
    url.searchParams.set("play", key);
    if (agentMode) {
      url.searchParams.set("mode", "agent");
      url.searchParams.set("run", result.state.run);
    } else {
      url.searchParams.delete("mode");
      url.searchParams.delete("run");
    }
    history.replaceState(null, "", url.pathname + url.search);
    remember();
    if ($("gate").open) $("gate").close();
    show(result.state, result.receipt);
    window.scrollTo(0, 0);
  } catch (err) {
    if ($("gate").open) $("gateError").textContent = err.message;
    else if (agentMode && !$("agentStart").hidden)
      $("agentStartError").textContent = err.message;
    else if (agentMode && fresh && game?.runId)
      $("agentStatus").textContent =
        "The new attempt did not start: " +
        err.message +
        ". This attempt remains available; retrying will reuse the same request ID.";
    else {
      if (!training(key) && !agentMode)
        sessionStorage.removeItem(cacheKey(key));
      $("lobbyError").textContent = err.message;
    }
  } finally {
    lockUI(false);
  if (agentMode && game?.runId && !state?.completed && !$("gate").open)
      scheduleProgressPoll();
  }
}
function prepareAgentStart(key) {
  const titles = {
    "practice-harbor": "The Fish Market",
    "practice-grid": "The Great Grill-Off",
    "1": "First final",
    "2": "Second final",
  };
  launchKey = key;
  agentMode = true;
  const url = new URL(location.href);
  url.searchParams.set("play", key);
  url.searchParams.set("mode", "agent");
  url.searchParams.delete("run");
  history.replaceState(null, "", url);
  $("lobby").hidden = true;
  $("game").hidden = false;
  $("game").dataset.market = key;
  $("mode").textContent = training(key)
    ? "Practice scenario · Agent mode"
    : "Tournament final · Agent mode";
  $("marketTitle").textContent = titles[key];
  $("boardJump").hidden = true;
  $("hotspot").hidden = true;
  $("agentStartDescription").textContent = training(key)
    ? "Starting creates a new practice run and Game ID. Your agent can then read the market and report its progress here."
    : "Enter your assigned final token to resume its latest run. A Token Games final can start another attempt with the same token.";
  $("agentStartError").textContent = "";
  $("agentStart").hidden = false;
  $("playwrap").hidden = true;
  window.scrollTo(0, 0);
}
$("startAgentGame").onclick = () => {
  $("agentStartError").textContent = "";
  enter(launchKey);
};
async function next() {
  if (busy || state.completed) return;
  const action = allocating()
    ? {
        weights: {
          ...targets,
          cash: 100 - Object.values(targets).reduce((a, b) => a + b, 0),
        },
      }
    : { hold: true };
  if (!$("costUSD").reportValidity()) return;
  if (!$("manualCost").hidden && $("costUSD").value.trim())
    action.manual_cost_usd = $("costUSD").value.trim();
  lockUI(true);
  $("actionError").textContent = "";
  try {
    let result;
    if (training(game.key)) {
      const history = [...game.decisions, action];
      result = await publicPlay(
        game.key,
        history,
        game.economy || "classic",
        game.edition || 2,
        game.session,
      );
      game.decisions = history;
      remember();
    } else {
      result = await api("/runs/" + state.run + "/rounds/" + state.round, {
        method: "POST",
        body: action,
        token: game.token,
      });
    }
    show(result.state, result.receipt);
  } catch (err) {
    $("actionError").textContent = err.message;
    if (!training(game.key)) {
      try {
        const latest = await api("/runs/" + state.run, { token: game.token });
        if (latest.round !== state.round) show(latest);
      } catch {
        /* Keep the decision available for retry. */
      }
    }
  } finally {
    lockUI(false);
    updateBalance();
  }
}
async function openNote(news) {
  const sequence = ++readSequence;
  $("source").textContent = news.source + " · Round " + news.round;
  $("docTitle").textContent = news.title;
  $("doc").textContent = "Opening bulletin…";
  $("reader").showModal();
  try {
    const response = await fetch(localGame ? localGame.apiUrl(news.url) : news.url, {
      headers: training(game.key)
        ? {}
        : { Authorization: "Bearer " + game.token },
    });
    if (!response.ok) throw Error("This bulletin could not be loaded.");
    if (news.media_type === "text/plain") {
      const text = await response.text();
      if (sequence === readSequence) $("doc").textContent = text;
    } else {
      const blob = await response.blob();
      if (sequence !== readSequence) return;
      documentURL = URL.createObjectURL(blob);
      const img = new Image();
      img.alt = news.title + " from " + news.source;
      img.src = documentURL;
      $("doc").replaceChildren(img);
    }
  } catch (err) {
    if (sequence === readSequence) $("doc").textContent = err.message;
  }
}
document.querySelectorAll(".card[data-key]").forEach(
  (b) =>
    (b.onclick = () => {
      $("lobbyError").textContent = "";
      enter(b.dataset.key);
    }),
);
document.querySelectorAll("[data-agent-key]").forEach((button) => {
  button.onclick = () => prepareAgentStart(button.dataset.agentKey);
});
document
  .querySelectorAll("dialog .close")
  .forEach((b) => (b.onclick = () => b.closest("dialog").close()));
$("reader").onclose = () => {
  readSequence++;
  if (documentURL) {
    URL.revokeObjectURL(documentURL);
    documentURL = null;
  }
};
$("unlock").onsubmit = (e) => {
  e.preventDefault();
  const token = $("token").value.trim();
  $("token").value = "";
  enter(currentSlot, token);
};
$("back").onclick = () => {
  if (busy) return;
  history.replaceState(null, "", "/");
  $("game").hidden = true;
  $("lobby").hidden = false;
  window.scrollTo(0, 0);
};
$("boardJump").onclick = () => $("board").scrollIntoView({ block: "start" });
document
  .querySelectorAll('[name="move"]')
  .forEach((i) => (i.onchange = drawTable));
$("costUSD").addEventListener("input", updateBalance);
$("advance").onclick = next;
$("switchToken").onclick = () => enter(game.key, null, true);
$("newAttempt").onclick = () =>
  training(game.key)
    ? enter(game.key, null, false, true)
    : game.retryAllowed
      ? enter(game.key, game.token, false, true)
      : enter(game.key, null, true, true);
async function copyText(value, button, original) {
  try {
    await navigator.clipboard.writeText(value);
    button.textContent = "Copied";
    setTimeout(() => (button.textContent = original), 1400);
  } catch {
    const field = button.id === "copyGameId" ? $("gameId") : $("agentInstructions");
    field.focus();
    field.select();
    button.textContent = "Select and copy";
    setTimeout(() => (button.textContent = original), 1800);
  }
}
$("copyGameId").onclick = () => copyText($("gameId").value, $("copyGameId"), "Copy ID");
$("copyInstructions").onclick = () =>
  copyText($("agentInstructions").value, $("copyInstructions"), "Copy instructions");

function costCaptureId() {
  const key = cacheKey(game.key) + "-cost-capture-" + game.runId;
  let value = sessionStorage.getItem(key);
  if (!value) {
    value = crypto.randomUUID();
    sessionStorage.setItem(key, value);
  }
  return value;
}
function validUsd(value) {
  return /^[0-9]{1,12}(?:\.[0-9]{1,12})?$/.test(value);
}
document.querySelectorAll('input[name="costMode"]').forEach((radio) => {
  radio.onchange = () => {
    const perRound = $("costCapture").elements.costMode.value === "per_round";
    $("totalCostUSD").closest("label").hidden = perRound;
    $("roundCostFields").hidden = !perRound;
  };
});
for (let round = 1; round <= 20; round++) {
  const label = el("label", "");
  const input = document.createElement("input");
  input.type = "text";
  input.inputMode = "decimal";
  input.autocomplete = "off";
  input.placeholder = "0";
  input.dataset.roundCost = String(round);
  input.setAttribute("aria-label", `Round ${round} LLM cost in USD`);
  label.append(el("span", `Round ${round}`), input);
  $("roundCostGrid").append(label);
}
$("saveCosts").onclick = async () => {
  if (busy || !state?.completed || !game?.runId) return;
  const mode = $("costCapture").elements.costMode.value;
  let body = { capture: costCaptureId(), mode };
  if (mode === "total") {
    const total = $("totalCostUSD").value.trim();
    if (!validUsd(total)) {
      $("costStatus").textContent = "Enter a nonnegative USD amount, such as 0.12.";
      $("totalCostUSD").focus();
      return;
    }
    body.amount_usd = total;
  } else {
    const inputs = [...document.querySelectorAll("[data-round-cost]")];
    const rounds = inputs.map((input, index) => ({
      round: index + 1,
      amount_usd: input.value.trim(),
    }));
    const invalid = inputs.find((input) => !validUsd(input.value.trim()));
    if (invalid) {
      $("costStatus").textContent = "Enter a USD amount for every round; use 0 when there was no cost.";
      invalid.focus();
      return;
    }
    body.rounds = rounds;
  }
  lockUI(true);
  $("costStatus").textContent = "Saving this run’s cost ledger…";
  try {
    const response = await api(`/runs/${game.runId}/cost-capture`, {
      method: "POST",
      body,
      token: training(game.key) ? game.session : game.token,
    });
    state.cost_captured = true;
    state.watch_url = response.stats_url;
    show(state);
    $("agentStatus").textContent = "LLM costs saved. Statistics are ready for this attempt.";
  } catch (error) {
    $("costStatus").textContent = error.message;
  } finally {
    lockUI(false);
  }
};
async function costHandoff() {
    const path = training(game.key)
      ? `/practice/${game.key}/runs/${game.runId}/cost-handoff`
      : `/runs/${game.runId}/cost-handoff`;
    return api(path, {
      method: "POST",
      body: training(game.key)
        ? { attempt: game.attemptNumber || 1 }
        : undefined,
      token: training(game.key) ? game.session : game.token,
    });
}
$("tokenGamesCost").onclick = async () => {
  if (busy || !game?.runId || !hubCostHandoffUrl) return;
  lockUI(true);
  $("costStatus").textContent = "Preparing a run-bound cost handoff…";
  try {
    const receipt = await costHandoff();
    if (embedded) {
      window.parent.postMessage({type: 'investment-results', receipt: receipt.receipt}, workspace);
      lockUI(false);
      return;
    }
    const target = new URL(hubCostHandoffUrl);
    target.hash = new URLSearchParams({ receipt: receipt.receipt, run: receipt.run }).toString();
    location.assign(target.toString());
  } catch (error) {
    $("costStatus").textContent = error.message;
    lockUI(false);
  }
};
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && agentMode) scheduleProgressPoll();
});
$("restart").onclick = () => $("resetDialog").showModal();
$("confirmReset").onclick = async () => {
  if (busy) return;
  lockUI(true);
  $("resetDialog").close();
  try {
    const session = crypto.randomUUID();
    const result = await publicPlay(
      game.key,
      [],
      "first-dollar",
      undefined,
      session,
    );
    game.session = session;
    game.decisions = [];
    game.economy = "first-dollar";
    game.edition = result.state.edition;
    remember();
    show(result.state);
    window.scrollTo(0, 0);
  } catch (err) {
    $("actionError").textContent = err.message;
  } finally {
    lockUI(false);
  }
};

// Pixel icons for the four market-selection buttons.
const sprites = {
  fish: [
    "        3333        ",
    "      33777733    33",
    "   333777777773  373",
    " 3377778888877733773",
    "37778887717887777373",
    "37788887777887773373",
    " 337777888887733  33",
    "   33377777733      ",
    "      333333        ",
  ],
  grill: [
    "     2    2    2    ",
    "    22   22   22    ",
    "     2    2    2    ",
    "    666  666  666   ",
    "    565  565  565   ",
    "    666  666  666   ",
    "  3333333333333333  ",
    "   36666666666663   ",
    "    333333333333    ",
    "     33      33     ",
  ],
  lock: [
    "       333333       ",
    "      34444443      ",
    "     3443  3443     ",
    "     343    343     ",
    "    333333333333    ",
    "    355555555553    ",
    "    355553355553    ",
    "    355553355553    ",
    "    355555555553    ",
    "    333333333333    ",
  ],
};
const palette = {
  1: "#18372e",
  2: "#ffead0",
  3: "#24473d",
  4: "#e7d9af",
  5: "#f9be55",
  6: "#b95e36",
  7: "#5faca5",
  8: "#f5eed2",
};
document.querySelectorAll("[data-sprite]").forEach((c) => {
  c.width = 20;
  c.height = 13;
  const ctx = c.getContext("2d");
  sprites[c.dataset.sprite].forEach((row, y) =>
    [...row].forEach((v, x) => {
      if (palette[v]) {
        ctx.fillStyle = palette[v];
        ctx.fillRect(x, y + 1, 1, 1);
      }
    }),
  );
});

const requestedMarket = new URLSearchParams(location.search).get("play");
if (["practice-harbor", "practice-grid", "1", "2"].includes(requestedMarket)) {
  if (new URLSearchParams(location.search).get("mode") === "agent") {
    if (new URLSearchParams(location.search).get("run")) enter(requestedMarket);
    else prepareAgentStart(requestedMarket);
  }
  else
    enter(
      requestedMarket,
      null,
      new URLSearchParams(location.search).get("choose") === "1",
    );
}
