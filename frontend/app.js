
(() => {
  const SERVER_URL = window.UNO_SERVER_URL || "http://localhost:3000";

  const socket = io(SERVER_URL, {
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000
  });

  const $ = id => document.getElementById(id);

  let activeTab = "create";
  let state = null;
  let session = null;
  let selectedCardId = null;
  let pendingCardId = null;
  let toastTimer = null;
  let shuffleTimer = null;

  // VOICE CHAT STATE
  let localStream = null;
  let voiceWanted = false;
  const voicePeers = new Map();

  try {
    session = JSON.parse(localStorage.getItem("unoSession") || "null");
  } catch {
    session = null;
  }

  const sharedRoom = new URLSearchParams(location.search)
    .get("room")?.trim().toUpperCase();

  if (sharedRoom && /^[A-Z0-9]{6}$/.test(sharedRoom)) {
    if (session?.roomId !== sharedRoom) {
      session = null;
      localStorage.removeItem("unoSession");
      activeTab = "join";
      $("roomCode").value = sharedRoom;
    }
  }

  // NOTIFICATIONS
  function toast(message) {
    $("toast").textContent = message;
    $("toast").classList.remove("hidden");

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
      $("toast").classList.add("hidden");
    }, 2800);
  }

  // SOUND EFFECTS
  let audioContext = null;

  function playSound(type) {
    try {
      const AudioContextClass =
        window.AudioContext || window.webkitAudioContext;

      if (!AudioContextClass) return;

      if (!audioContext) {
        audioContext = new AudioContextClass();
      }

      if (audioContext.state === "suspended") {
        audioContext.resume();
      }

      const now = audioContext.currentTime;

      function tone(frequency, start, duration, volume = 0.12) {
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();

        oscillator.type = "sine";
        oscillator.frequency.value = frequency;

        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(volume, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(
          0.0001,
          start + duration
        );

        oscillator.connect(gain);
        gain.connect(audioContext.destination);

        oscillator.start(start);
        oscillator.stop(start + duration + 0.03);
      }

      if (type === "uno") {
        tone(660, now, 0.18, 0.15);
        tone(880, now + 0.16, 0.28, 0.16);
      } else if (type === "draw") {
        tone(240, now, 0.08, 0.1);
        tone(180, now + 0.08, 0.1, 0.08);
      }
    } catch (error) {
      console.warn("Sound could not be played:", error);
    }
  }

  // VIEW MANAGEMENT
  function show(view) {
    ["lobbyView", "roomView", "gameView"].forEach(id => {
      $(id).classList.toggle("hidden", id !== view);
    });
  }

  function setTab(tab) {
    activeTab = tab;

    document.querySelectorAll(".tab").forEach(button => {
      button.classList.toggle("active", button.dataset.tab === tab);
    });

    $("joinCodeWrap").classList.toggle("hidden", tab !== "join");

    $("roomSubmit").textContent =
      tab === "join" ? "Join room ↗" : "Create room ↗";
  }

  // GAME STATE HELPERS
  function isMyTurn() {
    return Boolean(
      state &&
      state.currentPlayerId === state.meId &&
      state.status === "playing"
    );
  }

  function isFinished() {
    return (
      state?.status === "finished" ||
      state?.status === "match-finished"
    );
  }

  function hasPendingPenalty() {
    return Boolean(
      state &&
      Number(state.pendingDrawCount) > 0 &&
      state.pendingDrawType
    );
  }

  function getMyPlayer() {
    return state?.players?.find(player => player.isYou);
  }

  function isUnoPendingForMe() {
    return Boolean(
      state?.unoPendingPlayerId &&
      state.unoPendingPlayerId === state.meId
    );
  }

  function canSelectCard(card) {
    if (!isMyTurn()) return false;

    if (hasPendingPenalty()) {
      return card.value === state.pendingDrawType;
    }

    if (state.hasDrawn) {
      return card.id === state.drawnCardId;
    }

    if (card.color === "wild") return true;

    const top = state.topCard;

    return Boolean(
      top &&
      (
        card.color === state.currentColor ||
        card.value === top.value
      )
    );
  }

  // CARD HELPERS
  function cardName(card) {
    const names = {
      skip: "SKIP",
      reverse: "REV",
      draw2: "+2",
      wild: "WILD",
      wild4: "+4"
    };

    return names[card.value] ?? card.value;
  }

  function cardClass(card) {
    return card.color === "wild" ? "wild" : card.color;
  }

  function createCardElement(card, disabled = false) {
    const element = document.createElement("button");

    element.type = "button";
    element.className = `uno-card ${cardClass(card)}`;
    element.disabled = disabled;

    const label = document.createElement("span");
    label.className = "card-text";
    label.textContent = cardName(card);

    element.appendChild(label);

    if (card.color === "wild") {
      const emblem = document.createElement("span");
      emblem.className = "wild-emblem";
      emblem.setAttribute("aria-hidden", "true");
      element.appendChild(emblem);
    }

    return element;
  }

  // SELECT A CARD
  function selectCard(card) {
    if (!isMyTurn()) {
      return toast("Wait for your turn.");
    }

    if (!canSelectCard(card)) {
      return toast(
        hasPendingPenalty()
          ? `You must play another ${state.pendingDrawType === "draw2" ? "+2" : "+4"} or draw the penalty.`
          : "You cannot select that card."
      );
    }

    selectedCardId =
      selectedCardId === card.id ? null : card.id;

    renderHand();
    renderDiscardButton();
  }

  // DISCARD SELECTED CARD
  function discardSelectedCard() {
    if (!isMyTurn()) {
      return toast("Wait for your turn.");
    }

    const card = state?.hand?.find(
      item => item.id === selectedCardId
    );

    if (!card) {
      return toast("Select a card first.");
    }

    if (!canSelectCard(card)) {
      return toast("That card cannot be played.");
    }

    if (card.color === "wild") {
      pendingCardId = card.id;
      $("colorModal").classList.remove("hidden");
      return;
    }

    socket.emit("game:play", {
      cardId: card.id
    });

    selectedCardId = null;
    renderDiscardButton();
  }

  // TOP CARD AND ACTIVE COLOUR
  function renderTopCard() {
    const container = $("topCard");
    const indicator = $("activeColorIndicator");

    container.innerHTML = "";

    if (state.topCard) {
      container.className =
        `uno-card large ${cardClass(state.topCard)}`;

      const label = document.createElement("span");
      label.className = "card-text";
      label.textContent = cardName(state.topCard);

      container.appendChild(label);

      if (state.topCard.color === "wild") {
        const emblem = document.createElement("span");

        emblem.className = "wild-emblem";
        emblem.setAttribute("aria-hidden", "true");

        container.appendChild(emblem);
      }
    } else {
      container.className = "uno-card large";
    }

    const color = state.currentColor;

    indicator.textContent = color
      ? `ACTIVE COLOR: ${color.toUpperCase()}`
      : "ACTIVE COLOR: NOT SET";

    indicator.className =
      `active-color-indicator ${color || ""}`;
  }

  // ROOM PLAYERS
  function renderPlayers() {
    $("playerSlots").innerHTML = "";

    state.players.forEach(player => {
      const div = document.createElement("div");

      div.className =
        `player-slot${player.isCurrent ? " current" : ""}`;

      const name = document.createElement("strong");

      name.textContent =
        player.name +
        (player.isYou ? " (You)" : "") +
        (player.isHost ? " · Host" : "");

      const status = document.createElement("small");

      status.textContent =
        state.status === "waiting"
          ? "Ready to play"
          : `${player.cardCount} cards`;

      div.append(name, status);
      $("playerSlots").appendChild(div);
    });
  }

  // OPPONENTS
  function renderOpponents() {
    $("opponents").innerHTML = "";

    state.players
      .filter(player => !player.isYou)
      .forEach(player => {
        const div = document.createElement("div");

        div.className =
          `opponent${player.isCurrent ? " current" : ""}`;

        const name = document.createElement("strong");
        name.textContent = player.name;

        const cards = document.createElement("small");
        cards.textContent = `${player.cardCount} cards`;

        div.append(name, cards);
        $("opponents").appendChild(div);
      });
  }

  // PLAYER HAND
  function renderHand() {
    $("myHand").innerHTML = "";

    (state.hand || []).forEach(card => {
      const playable = canSelectCard(card);
      const disabled = !playable;

      const element = createCardElement(card, disabled);

      if (card.id === selectedCardId) {
        element.classList.add("selected");
      }

      element.addEventListener("click", () => {
        selectCard(card);
      });

      $("myHand").appendChild(element);
    });

    renderDiscardButton();
  }

  // DISCARD BUTTON
  function renderDiscardButton() {
    const button = $("discardCard");

    const selected = state?.hand?.find(
      card => card.id === selectedCardId
    );

    button.disabled =
      !isMyTurn() ||
      !selected ||
      !canSelectCard(selected);

    button.textContent = selected
      ? "Discard selected card"
      : "Select a card first";
  }

  // UNO AND CATCH BUTTONS
  function renderUnoButtons() {
    const showUno =
      state &&
      state.status === "playing" &&
      state.hand?.length === 1 &&
      isUnoPendingForMe();

    const showCatch =
      state &&
      state.status === "playing" &&
      Boolean(state.unoPendingPlayerId) &&
      !isUnoPendingForMe();

    $("callUno").classList.toggle("hidden", !showUno);
    $("callUno").disabled = !showUno;

    $("catchUno").classList.toggle("hidden", !showCatch);
    $("catchUno").disabled = !showCatch;

    if (showCatch) {
      $("catchUno").textContent =
        `Catch ${state.unoPendingPlayerName || "UNO"} (+1 next turn)`;
    }
  }

  // DRAW BUTTON
  function renderDrawButton() {
    const button = $("drawCard");

    if (!isMyTurn()) {
      button.disabled = true;
      button.textContent = "Draw card";
      return;
    }

    if (hasPendingPenalty()) {
      button.disabled = false;
      button.textContent = `Draw ${state.pendingDrawCount} cards`;
      return;
    }

    button.disabled = Boolean(state.hasDrawn);

    button.textContent = state.hasDrawn
      ? "Card drawn"
      : "Draw one card";
  }

  // TURN MESSAGE
  function renderTurnMessage() {
    const current = state.players.find(
      player => player.id === state.currentPlayerId
    );

    $("gameTop").classList.toggle("my-turn", isMyTurn());

    $("myTurnBadge").classList.toggle(
      "hidden",
      !isMyTurn()
    );

    if (isFinished()) {
      $("gameMessage").textContent =
        state.status === "match-finished"
          ? "Match finished"
          : "Round finished";

      $("turnBanner").textContent = "Round complete";
      return;
    }

    if (state.status === "shuffling") {
      $("gameMessage").textContent = "Shuffling cards...";
      $("turnBanner").textContent =
        "Getting the cards ready. The game will start shortly.";
      return;
    }

    if (hasPendingPenalty()) {
      const penaltyCard =
        state.pendingDrawType === "draw2" ? "+2" : "+4";

      if (isMyTurn()) {
        $("gameMessage").textContent = "Your turn";

        $("turnBanner").textContent =
          `Penalty: ${state.pendingDrawCount} cards. ` +
          `Play another ${penaltyCard} to stack or draw all ` +
          `${state.pendingDrawCount} cards and lose your turn.`;
      } else {
        $("gameMessage").textContent =
          `${current?.name || "Opponent"}'s turn`;

        $("turnBanner").textContent =
          `${current?.name || "Opponent"} must stack ${penaltyCard} ` +
          `or draw ${state.pendingDrawCount} cards.`;
      }

      return;
    }

    $("gameMessage").textContent = isMyTurn()
      ? "Your turn"
      : `${current?.name || "Opponent"}'s turn`;

    $("turnBanner").textContent = isMyTurn()
      ? state.hasDrawn
        ? "You drew a card. Select it and press Discard, or keep it."
        : "Select a playable card and press Discard, or draw one card."
      : "Waiting for the current player...";
  }

  // DRAW CARD MODAL
  function renderDrawModal() {
    const shouldOpen =
      isMyTurn() &&
      state.drawnCardPlayable &&
      !hasPendingPenalty();

    if (!shouldOpen) {
      $("drawModal").classList.add("hidden");
      return;
    }

    const drawn = state.hand.find(
      card => card.id === state.drawnCardId
    );

    if (!drawn) {
      $("drawModal").classList.add("hidden");
      return;
    }

    $("drawnCardPreview").innerHTML = "";
    $("drawnCardPreview").appendChild(
      createCardElement(drawn, true)
    );

    $("drawModal").classList.remove("hidden");
  }

  // RESULTS AND LEADERBOARD
  function renderResults() {
    const finished = isFinished();

    $("resultsPanel").classList.toggle("hidden", !finished);

    if (!finished) return;

    const roundNumber = state.roundsPlayed || 1;

    $("winnerText").textContent =
      `🏆 ${state.roundWinner} wins round ${roundNumber}!`;

    $("roundPoints").textContent =
      `${state.roundWinner} earned ${state.roundPoints} points this round.`;

    $("leaderboard").innerHTML = "";

    (state.leaderboard || []).forEach((player, index) => {
      const row = document.createElement("div");
      row.className = "leaderboard-row";

      const rank = document.createElement("strong");
      rank.textContent = `#${index + 1}`;

      const name = document.createElement("span");
      name.textContent = player.name;

      const details = document.createElement("small");
      details.textContent =
        `${player.roundsWon || 0} rounds won`;

      const score = document.createElement("strong");
      score.textContent = `${player.score} pts`;

      row.append(rank, name, details, score);
      $("leaderboard").appendChild(row);
    });

    $("finalHands").innerHTML = "";

    (state.finalHands || []).forEach(player => {
      const section = document.createElement("div");
      section.className = "final-player";

      const heading = document.createElement("strong");
      heading.textContent =
        `${player.name} (${player.cards.length} cards)`;

      section.appendChild(heading);

      const cards = document.createElement("div");
      cards.className = "final-card-list";

      player.cards.forEach(card => {
        cards.appendChild(createCardElement(card, true));
      });

      section.appendChild(cards);
      $("finalHands").appendChild(section);
    });

    if (state.matchMode === "rounds") {
      $("matchWinner").textContent =
        state.status === "match-finished"
          ? `🏆 ${state.matchWinner} won the ${state.totalRounds}-round match!`
          : `Round ${state.roundsPlayed} of ${state.totalRounds} completed. ` +
            `The match continues.`;
    } else {
      $("matchWinner").textContent =
        state.status === "match-finished"
          ? `🏆 ${state.matchWinner} won the match by reaching ${
              state.leaderboard.find(
                p => p.name === state.matchWinner
              )?.score ?? 500
            } points!`
          : "First player to reach 500 cumulative points wins.";
    }

    const isHost = state.players.some(
      player => player.isYou && player.isHost
    );

    const canStartNext =
      isHost && state.status === "finished";

    $("nextRound").classList.toggle("hidden", !canStartNext);
    $("nextRound").disabled = !canStartNext;
    $("nextRound").textContent = "Start next round";
  }

  // MAIN RENDER
  function render() {
    if (!state) return;

    $("roomCodeDisplay").textContent = state.roomId;
    $("gameRoomCode").textContent = state.roomId;

    $("playerCount").textContent =
      `${state.players.length} / ${state.maxPlayers}`;

    $("roomStatusLabel").textContent =
      state.status === "waiting"
        ? "Waiting"
        : state.status === "shuffling"
          ? "Shuffling"
          : state.status === "playing"
            ? "In game"
            : "Finished";

    const isHost = state.players.some(
      player => player.isYou && player.isHost
    );

    $("hostSettings").classList.toggle(
      "hidden",
      !isHost || state.status !== "waiting"
    );

    $("maxPlayers").value = String(state.maxPlayers);
    $("startingCards").value = String(state.startingCards);
    $("matchMode").value = state.matchMode || "points";
    $("totalRounds").value = String(state.totalRounds || 2);

    $("roundsSetting").classList.toggle(
      "hidden",
      state.matchMode !== "rounds"
    );

    updateMatchSettingsHint();

    renderPlayers();

    $("startGame").disabled =
      !isHost ||
      state.players.length < 2 ||
      state.players.length > state.maxPlayers ||
      state.status !== "waiting";

    $("roomHint").textContent =
      state.players.length < 2
        ? "You need at least one more player to start."
        : state.players.length >= state.maxPlayers
          ? "Room is full. The host can start the game."
          : "Waiting for more players, or the host can start.";

    if (state.status === "waiting") {
      $("resultsPanel").classList.add("hidden");
      $("drawModal").classList.add("hidden");
      $("shuffleOverlay").classList.add("hidden");

      show("roomView");
      return;
    }

    show("gameView");

    $("directionIndicator").textContent =
      state.direction === 1
        ? "Direction: clockwise"
        : "Direction: counter-clockwise";

    $("drawCount").textContent =
      `Round ${state.roundsPlayed + 1}` +
      (state.matchMode === "rounds"
        ? ` of ${state.totalRounds}`
        : " · 500-point match");

    const me = getMyPlayer();
    $("myName").textContent = me?.name || "";

    renderTurnMessage();
    renderOpponents();
    renderTopCard();
    renderHand();
    renderDrawButton();
    renderDrawModal();
    renderUnoButtons();
    renderResults();
  }

  // SHUFFLE ANIMATION
  function showShuffleAnimation() {
    clearTimeout(shuffleTimer);

    $("shuffleOverlay").classList.remove("hidden");

    shuffleTimer = setTimeout(() => {
      $("shuffleOverlay").classList.add("hidden");
    }, 1900);
  }

  socket.on("game:shuffle", showShuffleAnimation);

  // SOCKET EVENTS
  socket.on("connect", () => {
    $("connection").classList.add("online");
    $("connectionText").textContent = "Connected";

    if (session?.roomId && session?.playerToken) {
      socket.emit("room:reconnect", session);
    }
  });

  socket.on("disconnect", () => {
    $("connection").classList.remove("online");
    $("connectionText").textContent = "Reconnecting...";

    closeVoicePeers();
  });

  socket.on("connect_error", () => {
    $("connectionText").textContent = "Connection failed";
  });

  socket.on("game:error", message => toast(message));
  socket.on("game:notice", message => toast(message));

  socket.on("game:sound", data => {
    if (data?.type) playSound(data.type);
  });

  socket.on("room:joined", data => {
    session = {
      roomId: data.roomId,
      playerToken: data.playerToken
    };

    localStorage.setItem("unoSession", JSON.stringify(session));

    history.replaceState(
      {},
      "",
      `${location.pathname}?room=${data.roomId}`
    );

    if (voiceWanted && localStream) {
      socket.emit("voice:join");
    }
  });

  socket.on("game:state", incoming => {
    state = incoming;

    const me = incoming.players.find(
      player => player.isYou
    );

    if (me) {
      state.meId = me.id;
    }

    if (
      selectedCardId &&
      !state.hand?.some(card => card.id === selectedCardId)
    ) {
      selectedCardId = null;
    }

    render();
  });

  // ROOM CREATION AND JOINING
  $("roomForm").addEventListener("submit", event => {
    event.preventDefault();

    const name = $("playerName").value.trim();

    if (!name) {
      return toast("Enter your name.");
    }

    if (!socket.connected) {
      return toast("Connecting to server. Try again.");
    }

    if (activeTab === "create") {
      socket.emit("room:create", { name });
    } else {
      const roomId = $("roomCode").value.trim().toUpperCase();

      if (!/^[A-Z0-9]{6}$/.test(roomId)) {
        return toast("Enter a valid 6-character room code.");
      }

      socket.emit("room:join", { roomId, name });
    }
  });

  document.querySelectorAll(".tab").forEach(button => {
    button.addEventListener("click", () => {
      setTab(button.dataset.tab);
    });
  });

  // HOST SETTINGS
  function updateMatchSettingsHint() {
    if (!$("matchMode")) return;

    if ($("matchMode").value === "rounds") {
      $("matchSettingsHint").textContent =
        `The player with the highest cumulative score after ` +
        `${$("totalRounds").value} rounds wins the match.`;
    } else {
      $("matchSettingsHint").textContent =
        "First player to reach 500 cumulative points wins the match.";
    }
  }

  function updateRoomSettings() {
    if (!state) return;

    const matchMode = $("matchMode").value;

    $("roundsSetting").classList.toggle(
      "hidden",
      matchMode !== "rounds"
    );

    updateMatchSettingsHint();

    socket.emit("room:settings", {
      maxPlayers: Number($("maxPlayers").value),
      startingCards: Number($("startingCards").value),
      matchMode,
      totalRounds: Number($("totalRounds").value)
    });
  }

  $("maxPlayers").addEventListener("change", updateRoomSettings);
  $("startingCards").addEventListener("change", updateRoomSettings);
  $("matchMode").addEventListener("change", updateRoomSettings);
  $("totalRounds").addEventListener("change", updateRoomSettings);

  $("startGame").addEventListener("click", () => {
    socket.emit("game:start");
  });

  // DISCARD
  $("discardCard").addEventListener("click", discardSelectedCard);

  // DRAW
  $("drawCard").addEventListener("click", () => {
    if (!isMyTurn()) {
      return toast("Wait for your turn.");
    }

    if (hasPendingPenalty()) {
      socket.emit("game:draw");
      return;
    }

    if (state.hasDrawn) {
      return toast("You have already drawn a card.");
    }

    selectedCardId = null;
    socket.emit("game:draw");
  });

  $("keepDrawnCard").addEventListener("click", () => {
    if (!isMyTurn() || hasPendingPenalty()) return;

    $("drawModal").classList.add("hidden");
    selectedCardId = null;

    socket.emit("game:keep");
  });

  // PLAY DRAWN CARD: SELECT IT, THEN PRESS DISCARD
  $("playDrawnCard").addEventListener("click", () => {
    if (!isMyTurn() || hasPendingPenalty()) return;

    const card = state?.hand?.find(
      item => item.id === state.drawnCardId
    );

    if (!card) return;

    selectedCardId = card.id;

    $("drawModal").classList.add("hidden");

    renderHand();
    toast("Card selected. Press Discard to play it.");
  });

  // UNO
  $("callUno").addEventListener("click", () => {
    if (!isUnoPendingForMe()) {
      return toast("You do not need to call UNO right now.");
    }

    socket.emit("game:uno");
  });

  $("catchUno").addEventListener("click", () => {
    if (!state?.unoPendingPlayerId) {
      return toast("There is nobody to catch.");
    }

    socket.emit("game:catch-uno");
  });

  // LEAVE ROOM
  function leaveRoom() {
    leaveVoiceChat();

    socket.emit("room:leave");

    localStorage.removeItem("unoSession");

    session = null;
    state = null;
    selectedCardId = null;
    pendingCardId = null;

    history.replaceState({}, "", location.pathname);

    $("drawModal").classList.add("hidden");
    $("colorModal").classList.add("hidden");
    $("shuffleOverlay").classList.add("hidden");

    show("lobbyView");
    setTab("create");
  }

  $("leaveRoom").addEventListener("click", leaveRoom);
  $("gameLeave").addEventListener("click", leaveRoom);
  $("resultsLeave").addEventListener("click", leaveRoom);

  // NEXT ROUND
  $("nextRound").addEventListener("click", () => {
    selectedCardId = null;
    socket.emit("game:next-round");
  });

  // COPY ROOM CODE
  $("copyCode").addEventListener("click", async () => {
    if (!state) {
      return toast("Room information is unavailable.");
    }

    try {
      await navigator.clipboard.writeText(state.roomId);
      toast("Room code copied.");
    } catch {
      toast(`Room code: ${state.roomId}`);
    }
  });

  // WHATSAPP INVITE
  $("shareWhatsApp").addEventListener("click", () => {
    if (!state) {
      return toast("Room information is unavailable.");
    }

    const roomUrl = new URL(location.pathname, location.origin);
    roomUrl.searchParams.set("room", state.roomId);

    const message =
      `🎮 Join my UNO game!\n\n` +
      `🃏 Play here: ${roomUrl.toString()}\n\n` +
      `🏠 Room Code: ${state.roomId}\n\n` +
      `Enter your name and join my room. Let's play!`;

    window.open(
      `https://wa.me/?text=${encodeURIComponent(message)}`,
      "_blank",
      "noopener,noreferrer"
    );
  });

  // WILD CARD COLOUR SELECTION
  document.querySelectorAll(".color-choice").forEach(button => {
    button.addEventListener("click", () => {
      if (!pendingCardId) return;

      if (!isMyTurn()) {
        pendingCardId = null;
        $("colorModal").classList.add("hidden");

        return toast("It is no longer your turn.");
      }

      const card = state?.hand?.find(
        item => item.id === pendingCardId
      );

      if (!card || !canSelectCard(card)) {
        pendingCardId = null;
        $("colorModal").classList.add("hidden");

        return toast("That card cannot be played.");
      }

      socket.emit("game:play", {
        cardId: pendingCardId,
        color: button.dataset.color
      });

      pendingCardId = null;
      selectedCardId = null;

      $("colorModal").classList.add("hidden");
    });
  });

  $("colorModal").addEventListener("click", event => {
    if (event.target === $("colorModal")) {
      pendingCardId = null;
      $("colorModal").classList.add("hidden");
    }
  });

  // WEBRTC VOICE CHAT
  function updateVoiceUI() {
    const micEnabled = Boolean(
      localStream &&
      localStream.getAudioTracks().some(track => track.enabled)
    );

    if (!localStream) {
      $("voiceToggle").textContent = "Join voice chat";
      $("voiceLeave").classList.add("hidden");
      $("voiceStatus").textContent = "Voice chat is off";
      return;
    }

    $("voiceToggle").textContent =
      micEnabled ? "Mute microphone" : "Unmute microphone";

    $("voiceLeave").classList.remove("hidden");

    $("voiceStatus").textContent =
      micEnabled
        ? `Microphone on · ${voicePeers.size} connected`
        : `Microphone muted · ${voicePeers.size} connected`;
  }

  function closeVoicePeers() {
    for (const [playerId, peer] of voicePeers.entries()) {
      peer.pc.close();

      const audio = document.getElementById(
        `voice-audio-${playerId}`
      );

      if (audio) audio.remove();
    }

    voicePeers.clear();
    updateVoiceUI();
  }

  function removeVoicePeer(playerId) {
    const peer = voicePeers.get(playerId);

    if (peer) {
      peer.pc.close();
      voicePeers.delete(playerId);
    }

    const audio = document.getElementById(
      `voice-audio-${playerId}`
    );

    if (audio) audio.remove();

    updateVoiceUI();
  }

  function sendVoiceSignal(targetPlayerId, signal) {
    socket.emit("voice:signal", {
      targetPlayerId,
      signal
    });
  }

  async function createVoicePeer(remotePlayerId, initiator) {
    if (!localStream || voicePeers.has(remotePlayerId)) return;

    const pc = new RTCPeerConnection({
      iceServers: [
        {
          urls: "stun:stun.l.google.com:19302"
        },
        {
          urls: "stun:stun1.l.google.com:19302"
        }
      ]
    });

    const peer = {
      pc,
      pendingCandidates: []
    };

    voicePeers.set(remotePlayerId, peer);

    localStream.getAudioTracks().forEach(track => {
      track.enabled = true;
      pc.addTrack(track, localStream);
    });

    pc.onicecandidate = event => {
      if (event.candidate) {
        sendVoiceSignal(remotePlayerId, {
          candidate: event.candidate
        });
      }
    };

    pc.ontrack = event => {
      let audio = document.getElementById(
        `voice-audio-${remotePlayerId}`
      );

      if (!audio) {
        audio = document.createElement("audio");
        audio.id = `voice-audio-${remotePlayerId}`;
        audio.autoplay = true;
        audio.playsInline = true;
        audio.volume = 1;
        audio.muted = false;
        audio.setAttribute("playsinline", "");
        document.body.appendChild(audio);
      }

      audio.srcObject =
        event.streams?.[0] || new MediaStream([event.track]);

      audio.play().catch(error => {
        console.warn("Incoming audio playback was blocked:", error);
        toast("Tap the game page once to enable incoming voice audio.");
      });
    };

    pc.onconnectionstatechange = () => {
      console.log(
        `Voice connection with ${remotePlayerId}:`,
        pc.connectionState
      );

      if (
        pc.connectionState === "failed" ||
        pc.connectionState === "closed"
      ) {
        removeVoicePeer(remotePlayerId);
      }
    };

    pc.oniceconnectionstatechange = () => {
      console.log(
        `Voice ICE connection with ${remotePlayerId}:`,
        pc.iceConnectionState
      );
    };

    if (initiator) {
      try {
        const offer = await pc.createOffer();

        await pc.setLocalDescription(offer);

        sendVoiceSignal(remotePlayerId, {
          description: pc.localDescription
        });
      } catch (error) {
        console.error("Could not create voice offer:", error);
        removeVoicePeer(remotePlayerId);
      }
    }

    updateVoiceUI();
  }

  async function handleVoiceSignal(data) {
    if (!localStream || !data?.fromPlayerId || !data.signal) return;

    const remotePlayerId = data.fromPlayerId;

    if (!voicePeers.has(remotePlayerId)) {
      await createVoicePeer(remotePlayerId, false);
    }

    const peer = voicePeers.get(remotePlayerId);

    if (!peer) return;

    const { pc } = peer;
    const signal = data.signal;

    try {
      if (signal.description) {
        await pc.setRemoteDescription(
          new RTCSessionDescription(signal.description)
        );

        for (const candidate of peer.pendingCandidates) {
          await pc.addIceCandidate(
            new RTCIceCandidate(candidate)
          );
        }

        peer.pendingCandidates = [];

        if (signal.description.type === "offer") {
          const answer = await pc.createAnswer();

          await pc.setLocalDescription(answer);

          sendVoiceSignal(remotePlayerId, {
            description: pc.localDescription
          });
        }
      }

      if (signal.candidate) {
        if (pc.remoteDescription) {
          await pc.addIceCandidate(
            new RTCIceCandidate(signal.candidate)
          );
        } else {
          peer.pendingCandidates.push(signal.candidate);
        }
      }
    } catch (error) {
      console.error("Voice connection error:", error);
    }
  }

  async function startVoiceChat() {
    if (!navigator.mediaDevices?.getUserMedia) {
      return toast(
        "Microphone access requires HTTPS or localhost and a supported browser."
      );
    }

    if (!state || !socket.connected) {
      return toast("Connect to your game room first.");
    }

    try {
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      });

      localStream.getAudioTracks().forEach(track => {
        track.enabled = true;
      });

      voiceWanted = true;

      socket.emit("voice:join");

      updateVoiceUI();

      toast("Voice chat enabled.");
    } catch (error) {
      console.error("Microphone access error:", error);

      toast(
        error.name === "NotAllowedError"
          ? "Microphone permission was denied. Allow microphone access in your browser."
          : "Could not access your microphone."
      );
    }
  }

  function toggleMicrophone() {
    if (!localStream) {
      startVoiceChat();
      return;
    }

    const tracks = localStream.getAudioTracks();

    const shouldEnable = tracks.some(track => !track.enabled);

    tracks.forEach(track => {
      track.enabled = shouldEnable;
    });

    updateVoiceUI();

    toast(
      shouldEnable
        ? "Microphone unmuted."
        : "Microphone muted."
    );
  }

  function leaveVoiceChat() {
    voiceWanted = false;

    if (socket.connected) {
      socket.emit("voice:leave");
    }

    closeVoicePeers();

    if (localStream) {
      localStream.getTracks().forEach(track => track.stop());
    }

    localStream = null;

    updateVoiceUI();
  }

  $("voiceToggle").addEventListener(
    "click",
    toggleMicrophone
  );

  $("voiceLeave").addEventListener(
    "click",
    leaveVoiceChat
  );

  // Existing participants initiate connections to peers already in voice chat.
  socket.on("voice:peers", async peers => {
    for (const peer of peers || []) {
      await createVoicePeer(peer.playerId, true);
    }
  });

  // A newly joined participant initiates the offer.
  // Existing participants wait for that offer.
  socket.on("voice:peer-joined", async data => {
    if (localStream && data?.playerId) {
      await createVoicePeer(data.playerId, false);
    }
  });

  socket.on("voice:peer-left", data => {
    if (data?.playerId) {
      removeVoicePeer(data.playerId);
    }
  });

  socket.on("voice:signal", handleVoiceSignal);

  // INITIALIZATION
  setTab(activeTab);
  updateMatchSettingsHint();
  updateVoiceUI();
  show("lobbyView");

})();
