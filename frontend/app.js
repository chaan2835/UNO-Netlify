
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
  let pendingCardId = null;
  let toastTimer = null;

  try {
    session = JSON.parse(
      localStorage.getItem("unoSession") || "null"
    );
  } catch {
    session = null;
  }

  const sharedRoom = new URLSearchParams(location.search)
    .get("room")?.trim().toUpperCase();

  if (sharedRoom && /^[A-Z0-9]{6}$/.test(sharedRoom)) {
    session = null;
    localStorage.removeItem("unoSession");
    activeTab = "join";
    $("roomCode").value = sharedRoom;
  }

  function toast(message) {
    $("toast").textContent = message;
    $("toast").classList.remove("hidden");

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
      $("toast").classList.add("hidden");
    }, 2800);
  }

  function show(view) {
    ["lobbyView", "roomView", "gameView"].forEach(id => {
      $(id).classList.toggle("hidden", id !== view);
    });
  }

  function setTab(tab) {
    activeTab = tab;

    document.querySelectorAll(".tab").forEach(button => {
      button.classList.toggle(
        "active",
        button.dataset.tab === tab
      );
    });

    $("joinCodeWrap").classList.toggle(
      "hidden",
      tab !== "join"
    );

    $("roomSubmit").textContent =
      tab === "join" ? "Join room ↗" : "Create room ↗";
  }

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

  function openColorModal(cardId) {
    pendingCardId = cardId;
    $("colorModal").classList.remove("hidden");
  }

  function playCard(card) {
    if (!isMyTurn()) {
      return toast("Wait for your turn.");
    }

    // While a penalty is active, only the matching card
    // can be played.
    if (hasPendingPenalty()) {
      if (card.value !== state.pendingDrawType) {
        return toast(
          state.pendingDrawType === "draw2"
            ? "You can only stack another +2 card."
            : "You can only stack another +4 card."
        );
      }
    }

    if (state.hasDrawn && card.id !== state.drawnCardId) {
      return toast(
        "After drawing, you can only play the card you just drew."
      );
    }

    if (card.color === "wild") {
      openColorModal(card.id);
      return;
    }

    socket.emit("game:play", {
      cardId: card.id
    });
  }

  function renderTopCard() {
    const container = $("topCard");

    container.innerHTML = "";

    if (!state.topCard) return;

    container.className = `uno-card large ${cardClass(state.topCard)}`;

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
  }

  function renderPlayers() {
    $("playerSlots").innerHTML = "";

    state.players.forEach(player => {
      const div = document.createElement("div");
      div.className = "player-slot";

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

  function renderHand() {
    $("myHand").innerHTML = "";

    const penaltyActive = hasPendingPenalty();

    (state.hand || []).forEach(card => {
      const isDrawnCard = card.id === state.drawnCardId;

      let disabled = !isMyTurn();

      if (penaltyActive) {
        // Only the same penalty card type can be stacked.
        disabled = disabled ||
          card.value !== state.pendingDrawType;
      } else if (state.hasDrawn) {
        // After a normal draw, only the drawn card can be played.
        disabled = disabled || !isDrawnCard;
      }

      const element = createCardElement(card, disabled);

      element.addEventListener("click", () => {
        if (!isMyTurn()) {
          return toast("Wait for your turn.");
        }

        playCard(card);
      });

      $("myHand").appendChild(element);
    });
  }

  function renderDrawButton() {
    const button = $("drawCard");

    if (!isMyTurn()) {
      button.disabled = true;
      button.textContent = "Draw card";
      return;
    }

    if (hasPendingPenalty()) {
      button.disabled = false;

      button.textContent =
        `Draw ${state.pendingDrawCount} cards`;

      return;
    }

    button.disabled = Boolean(state.hasDrawn);

    button.textContent = state.hasDrawn
      ? "Card drawn"
      : "Draw one card";
  }

  function renderTurnMessage() {
    const current = state.players.find(
      player => player.id === state.currentPlayerId
    );

    const penaltyActive = hasPendingPenalty();

    if (isFinished()) {
      $("gameMessage").textContent =
        state.status === "match-finished"
          ? "Match finished"
          : "Round finished";

      $("turnBanner").textContent = "Round complete";

      return;
    }

    if (penaltyActive) {
      const cardName = state.pendingDrawType === "draw2"
        ? "+2"
        : "+4";

      if (isMyTurn()) {
        $("gameMessage").textContent = "Your turn";

        $("turnBanner").textContent =
          `Penalty: ${state.pendingDrawCount} cards. ` +
          `Play another ${cardName} to stack or draw all ` +
          `${state.pendingDrawCount} cards and lose your turn.`;
      } else {
        $("gameMessage").textContent =
          `${current?.name || "Opponent"}'s turn`;

        $("turnBanner").textContent =
          `${current?.name || "Opponent"} must stack ${cardName} ` +
          `or draw ${state.pendingDrawCount} cards.`;
      }

      return;
    }

    $("gameMessage").textContent = isMyTurn()
      ? "Your turn"
      : `${current?.name || "Opponent"}'s turn`;

    $("turnBanner").textContent = isMyTurn()
      ? state.hasDrawn
        ? "You drew a card. Play it or keep it to end your turn."
        : "Your turn. Play a matching card or draw one card."
      : "Waiting for the current player...";
  }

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

  function renderResults() {
    const finished = isFinished();

    $("resultsPanel").classList.toggle(
      "hidden",
      !finished
    );

    if (!finished) return;

    $("winnerText").textContent =
      `🏆 ${state.roundWinner} wins this round!`;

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

      const score = document.createElement("strong");
      score.textContent = `${player.score} pts`;

      row.append(rank, name, score);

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
        cards.appendChild(
          createCardElement(card, true)
        );
      });

      section.appendChild(cards);
      $("finalHands").appendChild(section);
    });

    $("matchWinner").textContent =
      state.status === "match-finished"
        ? `🏆 ${state.matchWinner} has won the match with at least 500 points!`
        : "First player to reach 500 points wins the match.";

    const isHost = state.players.some(
      player => player.isYou && player.isHost
    );

    const canStartNext =
      isHost && state.status === "finished";

    $("nextRound").classList.toggle(
      "hidden",
      !canStartNext
    );

    $("nextRound").disabled = !canStartNext;

    $("nextRound").textContent = "Start next round";
  }

  function render() {
    if (!state) return;

    $("roomCodeDisplay").textContent = state.roomId;
    $("gameRoomCode").textContent = state.roomId;

    $("playerCount").textContent =
      `${state.players.length} / ${state.maxPlayers}`;

    $("roomStatusLabel").textContent =
      state.status === "waiting"
        ? "Waiting"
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

      show("roomView");

      return;
    }

    show("gameView");

    $("directionIndicator").textContent =
      state.direction === 1
        ? "Direction: clockwise"
        : "Direction: counter-clockwise";

    $("drawCount").textContent =
      `Starting cards: ${state.startingCards}`;

    const me = state.players.find(player => player.isYou);

    $("myName").textContent = me?.name || "";

    renderTurnMessage();
    renderOpponents();
    renderTopCard();
    renderHand();
    renderDrawButton();
    renderDrawModal();

    $("callUno").disabled =
      !state.hand ||
      state.hand.length !== 1 ||
      state.status !== "playing";

    renderResults();
  }

  // --------------------------------------------------
  // SOCKET EVENTS
  // --------------------------------------------------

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
  });

  socket.on("connect_error", () => {
    $("connectionText").textContent = "Connection failed";
  });

  socket.on("game:error", message => {
    toast(message);
  });

  socket.on("game:notice", message => {
    toast(message);
  });

  socket.on("room:joined", data => {
    session = {
      roomId: data.roomId,
      playerToken: data.playerToken
    };

    localStorage.setItem(
      "unoSession",
      JSON.stringify(session)
    );

    history.replaceState(
      {},
      "",
      `${location.pathname}?room=${data.roomId}`
    );
  });

  socket.on("game:state", incoming => {
    state = incoming;

    const me = incoming.players.find(
      player => player.isYou
    );

    if (me) {
      state.meId = me.id;
    }

    render();
  });

  // --------------------------------------------------
  // ROOM CREATION AND JOINING
  // --------------------------------------------------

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
      const roomId = $("roomCode")
        .value.trim().toUpperCase();

      if (!/^[A-Z0-9]{6}$/.test(roomId)) {
        return toast(
          "Enter a valid 6-character room code."
        );
      }

      socket.emit("room:join", {
        roomId,
        name
      });
    }
  });

  document.querySelectorAll(".tab").forEach(button => {
    button.addEventListener("click", () => {
      setTab(button.dataset.tab);
    });
  });

  // --------------------------------------------------
  // HOST SETTINGS
  // --------------------------------------------------

  function updateRoomSettings() {
    if (!state) return;

    socket.emit("room:settings", {
      maxPlayers: Number($("maxPlayers").value),
      startingCards: Number($("startingCards").value)
    });
  }

  $("maxPlayers").addEventListener(
    "change",
    updateRoomSettings
  );

  $("startingCards").addEventListener(
    "change",
    updateRoomSettings
  );

  $("startGame").addEventListener("click", () => {
    socket.emit("game:start");
  });

  // --------------------------------------------------
  // DRAW AND STACKING
  // --------------------------------------------------

  $("drawCard").addEventListener("click", () => {
    if (!isMyTurn()) {
      return toast("Wait for your turn.");
    }

    if (hasPendingPenalty()) {
      // Backend automatically draws the full accumulated
      // penalty and skips this player's turn.
      socket.emit("game:draw");
      return;
    }

    if (state.hasDrawn) {
      return toast("You have already drawn a card.");
    }

    socket.emit("game:draw");
  });

  // Normal drawn card: keep it and end your turn.
  $("keepDrawnCard").addEventListener("click", () => {
    if (!isMyTurn() || hasPendingPenalty()) return;

    $("drawModal").classList.add("hidden");

    socket.emit("game:keep");
  });

  // Normal drawn card: play it.
  $("playDrawnCard").addEventListener("click", () => {
    if (!isMyTurn() || hasPendingPenalty()) return;

    const card = state?.hand?.find(
      item => item.id === state.drawnCardId
    );

    if (!card) return;

    $("drawModal").classList.add("hidden");

    playCard(card);
  });

  // --------------------------------------------------
  // UNO
  // --------------------------------------------------

  $("callUno").addEventListener("click", () => {
    socket.emit("game:uno");
  });

  // --------------------------------------------------
  // LEAVE ROOM
  // --------------------------------------------------

  function leaveRoom() {
    socket.emit("room:leave");

    localStorage.removeItem("unoSession");

    session = null;
    state = null;
    pendingCardId = null;

    history.replaceState(
      {},
      "",
      location.pathname
    );

    $("drawModal").classList.add("hidden");
    $("colorModal").classList.add("hidden");

    show("lobbyView");
    setTab("create");
  }

  $("leaveRoom").addEventListener("click", leaveRoom);
  $("gameLeave").addEventListener("click", leaveRoom);
  $("resultsLeave").addEventListener("click", leaveRoom);

  // --------------------------------------------------
  // NEXT ROUND
  // --------------------------------------------------

  $("nextRound").addEventListener("click", () => {
    socket.emit("game:next-round");
  });

  // --------------------------------------------------
  // COPY ROOM CODE
  // --------------------------------------------------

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

  // --------------------------------------------------
  // WHATSAPP INVITE
  // --------------------------------------------------

  $("shareWhatsApp").addEventListener("click", () => {
    if (!state) {
      return toast("Room information is unavailable.");
    }

    const roomUrl = new URL(
      location.pathname,
      location.origin
    );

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

  // --------------------------------------------------
  // WILD CARD COLOUR SELECTION
  // --------------------------------------------------

  document.querySelectorAll(".color-choice").forEach(button => {
    button.addEventListener("click", () => {
      if (!pendingCardId) return;

      if (!isMyTurn()) {
        pendingCardId = null;
        $("colorModal").classList.add("hidden");

        return toast("It is no longer your turn.");
      }

      socket.emit("game:play", {
        cardId: pendingCardId,
        color: button.dataset.color
      });

      pendingCardId = null;

      $("colorModal").classList.add("hidden");
    });
  });

  $("colorModal").addEventListener("click", event => {
    if (event.target === $("colorModal")) {
      pendingCardId = null;

      $("colorModal").classList.add("hidden");
    }
  });

  // --------------------------------------------------
  // INITIALIZATION
  // --------------------------------------------------

  setTab(activeTab);
  show("lobbyView");
})();
