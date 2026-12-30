(() => {
  const SERVER_URL =
    window.UNO_SERVER_URL || "http://localhost:3000";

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

  // Restore saved session
  try {
    session = JSON.parse(
      localStorage.getItem("unoSession") || "null"
    );
  } catch {
    session = null;
  }

  // Handle shared room invitation
  const sharedRoom = new URLSearchParams(
    window.location.search
  ).get("room")?.trim().toUpperCase();

  if (sharedRoom && /^[A-Z0-9]{6}$/.test(sharedRoom)) {
    session = null;
    localStorage.removeItem("unoSession");

    activeTab = "join";
    $("roomCode").value = sharedRoom;
  }

  // Notifications
  function toast(message) {
    $("toast").textContent = message;
    $("toast").classList.remove("hidden");

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
      $("toast").classList.add("hidden");
    }, 2800);
  }

  // Screen navigation
  function show(view) {
    [
      "lobbyView",
      "roomView",
      "gameView"
    ].forEach(id => {
      $(id).classList.toggle("hidden", id !== view);
    });
  }

  // Tabs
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

    $("roomSubmit").innerHTML =
      tab === "join"
        ? 'Join room <span>↗</span>'
        : 'Create room <span>↗</span>';
  }

  // Card labels
  function cardName(card) {
    const names = {
      skip: "SKIP",
      reverse: "REV",
      draw2: "+2",
      wild: "WILD",
      wild4: "+4"
    };

    return names[card.value] || card.value;
  }

  function cardClass(card) {
    return card.color === "wild"
      ? "wild"
      : card.color;
  }

  // Build UNO card artwork
  function addCardFace(element, card) {
    if (card.color === "wild") {
      const wildArt = document.createElement("span");
      wildArt.className = "wild-art";

      if (card.value === "wild4") {
        const symbol = document.createElement("span");
        symbol.className = "wild-four";
        symbol.textContent = "+4";
        wildArt.appendChild(symbol);
      }

      element.appendChild(wildArt);
      return;
    }

    const label = document.createElement("span");
    label.className = "card-text";
    label.textContent = cardName(card);

    element.appendChild(label);
  }

  // Create card element
  function cardElement(card, disabled = false) {
    const element = document.createElement("button");

    element.type = "button";
    element.className = `uno-card ${cardClass(card)}`;
    element.disabled = disabled;

    addCardFace(element, card);

    return element;
  }

  // Check whose turn it is
  function isMyTurn() {
    return (
      state &&
      state.currentPlayerId === state.meId &&
      state.status === "playing"
    );
  }

  // Play selected card
  function playSelectedCard(card) {
    if (!isMyTurn()) {
      return toast("Wait for your turn.");
    }

    if (card.color === "wild") {
      pendingCardId = card.id;
      $("colorModal").classList.remove("hidden");
      return;
    }

    socket.emit("game:play", {
      cardId: card.id
    });
  }

  // Socket connection
  socket.on("connect", () => {
    $("connection").classList.add("online");
    $("connectionText").textContent = "Connected";

    if (
      session &&
      session.roomId &&
      session.playerToken
    ) {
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

  // Server errors
  socket.on("game:error", message => {
    toast(message);
  });

  // Game notifications
  socket.on("game:notice", message => {
    toast(message);
  });

  // Successful room creation or joining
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

  // Receive game state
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

  // Main rendering function
  function render() {
    if (!state) return;

    // Room information
    $("roomCodeDisplay").textContent = state.roomId;
    $("gameRoomCode").textContent = state.roomId;

    $("playerCount").textContent =
      `${state.players.length} / 6`;

    $("roomStatusLabel").textContent =
      state.status === "waiting"
        ? "Waiting"
        : state.status === "playing"
          ? "In game"
          : "Finished";

    // Render players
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

      div.appendChild(name);
      div.appendChild(status);

      $("playerSlots").appendChild(div);
    });

    // Host start button
    const isHost = state.players.some(
      player => player.isYou && player.isHost
    );

    $("startGame").disabled =
      !isHost ||
      state.players.length < 2 ||
      state.status !== "waiting";

    $("roomHint").textContent =
      state.players.length < 2
        ? "You need at least one more player to start."
        : "Everyone is here. The host can start the game.";

    // Show correct screen
    if (state.status === "waiting") {
      show("roomView");
    } else {
      show("gameView");
    }

    // Game information
    $("directionIndicator").textContent =
      state.direction === 1
        ? "Direction: clockwise"
        : "Direction: counter-clockwise";

    const myPlayer = state.players.find(
      player => player.isYou
    );

    $("myName").textContent =
      myPlayer ? myPlayer.name : "";

    const currentPlayer = state.players.find(
      player => player.id === state.currentPlayerId
    );

    $("gameMessage").textContent =
      state.status === "finished"
        ? "Game finished"
        : isMyTurn()
          ? "Your turn"
          : `${currentPlayer?.name || "Opponent"}'s turn`;

    $("turnBanner").textContent =
      state.status === "finished"
        ? "Round complete"
        : isMyTurn()
          ? state.hasDrawn
            ? "You drew a playable card. Choose Keep or Play."
            : "It's your turn. Play a matching card or draw."
          : "Waiting for the current player...";

    // Render opponents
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

        div.appendChild(name);
        div.appendChild(cards);

        $("opponents").appendChild(div);
      });

    // Render top card
    $("topCard").innerHTML = "";

    if (state.topCard) {
      $("topCard").className =
        `uno-card large ${cardClass(state.topCard)}`;

      addCardFace($("topCard"), state.topCard);
    }

    // Render player's hand
    $("myHand").innerHTML = "";

    (state.hand || []).forEach(card => {
      const isDrawnCard =
        state.hasDrawn &&
        state.drawnCardId === card.id;

      const disabled =
        !isMyTurn() ||
        (state.hasDrawn && !isDrawnCard);

      const element = cardElement(card, disabled);

      element.addEventListener("click", () => {
        if (!isMyTurn()) {
          return toast("Wait for your turn.");
        }

        if (state.hasDrawn && !isDrawnCard) {
          return toast(
            "You can only play the card you just drew."
          );
        }

        playSelectedCard(card);
      });

      $("myHand").appendChild(element);
    });

    // Draw and end turn buttons
    $("drawCard").disabled =
      !isMyTurn() || state.hasDrawn;

    $("endTurn").disabled =
      !isMyTurn() || !state.hasDrawn;

    $("callUno").disabled =
      !state.hand ||
      state.hand.length !== 1;

    // Draw decision popup
    const showDrawChoice =
      isMyTurn() &&
      state.hasDrawn &&
      Boolean(state.drawnCardId);

    $("drawChoiceModal").classList.toggle(
      "hidden",
      !showDrawChoice
    );

    $("drawnCardPreview").innerHTML = "";

    if (showDrawChoice) {
      const drawnCard = state.hand.find(
        card => card.id === state.drawnCardId
      );

      if (drawnCard) {
        $("drawnCardPreview").appendChild(
          cardElement(drawnCard, true)
        );
      }
    }

    // Winner
    $("winnerBanner").classList.toggle(
      "hidden",
      state.status !== "finished"
    );

    if (state.status === "finished") {
      $("winnerText").textContent =
        `🏆 ${state.winner} wins!`;
    }
  }

  // Create / Join room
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
        .value
        .trim()
        .toUpperCase();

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

  // Tab buttons
  document.querySelectorAll(".tab").forEach(button => {
    button.addEventListener("click", () => {
      setTab(button.dataset.tab);
    });
  });

  // Start game
  $("startGame").addEventListener("click", () => {
    socket.emit("game:start");
  });

  // Draw one card
  $("drawCard").addEventListener("click", () => {
    if (!isMyTurn() || state.hasDrawn) return;

    socket.emit("game:draw");
  });

  // Keep the drawn card and end turn
  $("keepDrawnCard").addEventListener("click", () => {
    if (!state?.hasDrawn) return;

    socket.emit("game:endTurn");
  });

  // Play the drawn card
  $("playDrawnCard").addEventListener("click", () => {
    if (!state?.hasDrawn || !state.drawnCardId) return;

    const drawnCard = state.hand.find(
      card => card.id === state.drawnCardId
    );

    if (!drawnCard) {
      return toast("Drawn card could not be found.");
    }

    $("drawChoiceModal").classList.add("hidden");

    playSelectedCard(drawnCard);
  });

  // End turn button
  $("endTurn").addEventListener("click", () => {
    if (!state?.hasDrawn) return;

    socket.emit("game:endTurn");
  });

  // Call UNO
  $("callUno").addEventListener("click", () => {
    socket.emit("game:uno");
  });

  // Leave room
  function leaveRoom() {
    socket.emit("room:leave");

    localStorage.removeItem("unoSession");

    session = null;
    state = null;

    history.replaceState(
      {},
      "",
      location.pathname
    );

    $("drawChoiceModal").classList.add("hidden");
    $("colorModal").classList.add("hidden");

    show("lobbyView");
    setTab("create");
  }

  $("leaveRoom").addEventListener("click", leaveRoom);
  $("gameLeave").addEventListener("click", leaveRoom);

  // Back to lobby after game
  $("backToRoom").addEventListener("click", () => {
    toast("The game has finished. Create a new room to play again.");
    leaveRoom();
  });

  // Copy room code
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

  // WhatsApp sharing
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

    const whatsappUrl =
      `https://wa.me/?text=${encodeURIComponent(message)}`;

    window.open(
      whatsappUrl,
      "_blank",
      "noopener,noreferrer"
    );
  });

  // Wild card color selection
  document.querySelectorAll(".color-choice").forEach(button => {
    button.addEventListener("click", () => {
      if (!pendingCardId) return;

      socket.emit("game:play", {
        cardId: pendingCardId,
        color: button.dataset.color
      });

      pendingCardId = null;

      $("colorModal").classList.add("hidden");
    });
  });

  // Close color modal
  $("colorModal").addEventListener("click", event => {
    if (event.target === $("colorModal")) {
      pendingCardId = null;
      $("colorModal").classList.add("hidden");
    }
  });

  // Initial screen
  setTab(activeTab);
  show("lobbyView");
})();