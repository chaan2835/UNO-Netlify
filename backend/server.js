const express = require("express");
const http = require("http");
const cors = require("cors");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();

app.use(cors({
  origin: process.env.CLIENT_ORIGIN || "*"
}));

app.get("/", (req, res) => {
  res.json({
    service: "UNO multiplayer server",
    status: "ok"
  });
});

app.get("/health", (req, res) => {
  res.send("healthy");
});

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_ORIGIN || "*",
    methods: ["GET", "POST"]
  }
});

const rooms = new Map();

const COLORS = ["red", "yellow", "green", "blue"];
const ROOM_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// Generate a unique room code
function generateRoomCode() {
  let code;

  do {
    code = Array.from(
      { length: 6 },
      () => ROOM_CHARS[
        Math.floor(Math.random() * ROOM_CHARS.length)
      ]
    ).join("");
  } while (rooms.has(code));

  return code;
}

// Generate player token
function generateToken() {
  return crypto.randomBytes(18).toString("hex");
}

// Create card
function createCard(color, value) {
  return {
    id: crypto.randomUUID(),
    color,
    value
  };
}

// Shuffle cards
function shuffle(deck) {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));

    [deck[i], deck[j]] = [deck[j], deck[i]];
  }

  return deck;
}

// Create UNO deck
function createDeck() {
  const deck = [];

  for (const color of COLORS) {
    deck.push(createCard(color, "0"));

    for (let number = 1; number <= 9; number++) {
      deck.push(createCard(color, String(number)));
      deck.push(createCard(color, String(number)));
    }

    for (const value of ["skip", "reverse", "draw2"]) {
      deck.push(createCard(color, value));
      deck.push(createCard(color, value));
    }
  }

  for (let i = 0; i < 4; i++) {
    deck.push(createCard("wild", "wild"));
    deck.push(createCard("wild", "wild4"));
  }

  return shuffle(deck);
}

// Draw cards and return the cards actually drawn
function drawCards(room, player, count) {
  const drawnCards = [];

  for (let i = 0; i < count; i++) {
    if (room.deck.length === 0) {
      if (room.discard.length <= 1) {
        break;
      }

      const topCard = room.discard.pop();

      room.deck = shuffle(room.discard.splice(0));
      room.discard = [topCard];
    }

    if (room.deck.length > 0) {
      const card = room.deck.pop();

      player.hand.push(card);
      drawnCards.push(card);
    }
  }

  return drawnCards;
}

// Clear draw information
function clearDrawState(room) {
  room.drawnBy = null;
  room.drawnCardId = null;
}

// Check whether a card can be played
function canPlay(card, room) {
  const topCard = room.discard[room.discard.length - 1];

  if (!topCard) return false;

  return (
    card.color === "wild" ||
    card.color === room.currentColor ||
    card.value === topCard.value
  );
}

// Get current player
function currentPlayer(room) {
  return room.players[room.turn];
}

// Advance to the next player
function advanceTurn(room, steps = 1) {
  const count = room.players.length;

  if (count === 0) return;

  room.turn = (
    room.turn +
    room.direction * steps +
    count * 10
  ) % count;
}

// Public room state
function getPublicRoom(room) {
  const current = currentPlayer(room);

  return {
    roomId: room.id,
    status: room.status,
    direction: room.direction,
    currentColor: room.currentColor,

    topCard: room.discard[room.discard.length - 1],

    currentPlayerId: current?.id || null,

    winner: room.winner || null,

    players: room.players.map((player, index) => ({
      id: player.id,
      name: player.name,
      cardCount: player.hand.length,
      isHost: player.isHost,
      isCurrent: index === room.turn,
      isYou: false
    }))
  };
}

// Send room state to every connected player
function emitRoom(room) {
  for (const player of room.players) {
    if (!player.socketId) continue;

    const socket = io.sockets.sockets.get(player.socketId);

    if (!socket) continue;

    const state = getPublicRoom(room);

    state.players = state.players.map(p => ({
      ...p,
      isYou: p.id === player.id
    }));

    socket.emit("game:state", {
      ...state,

      hand: player.hand,

      // Only this player receives their own draw status.
      hasDrawn: room.drawnBy === player.id,

      // Only the player who drew receives the drawn card ID.
      drawnCardId:
        room.drawnBy === player.id
          ? room.drawnCardId
          : null
    });
  }
}

// Send an error to one player
function sendError(socket, message) {
  socket.emit("game:error", message);
}

// Find player by socket
function findPlayer(room, socket) {
  return room.players.find(
    player => player.socketId === socket.id
  );
}

// Find room containing a connected player
function findRoomBySocket(socket) {
  return [...rooms.values()].find(
    room => findPlayer(room, socket)
  );
}

// Start game
function startGame(room) {
  room.status = "playing";
  room.deck = createDeck();
  room.discard = [];

  room.direction = 1;
  room.currentColor = null;
  room.turn = 0;
  room.winner = null;

  clearDrawState(room);

  room.players.forEach(player => {
    player.hand = [];
  });

  // Deal seven cards to every player
  room.players.forEach(player => {
    drawCards(room, player, 7);
  });

  // First card cannot be a wild card
  let firstCard = room.deck.pop();

  while (firstCard.color === "wild") {
    room.deck.unshift(firstCard);
    shuffle(room.deck);
    firstCard = room.deck.pop();
  }

  room.discard.push(firstCard);
  room.currentColor = firstCard.color;

  // Apply the opening card's effect
  if (firstCard.value === "skip") {
    advanceTurn(room, 1);
  }

  if (firstCard.value === "reverse") {
    room.direction = -1;
  }

  if (firstCard.value === "draw2") {
    advanceTurn(room, 1);
    drawCards(room, currentPlayer(room), 2);

    // The player who drew two cards is skipped.
    advanceTurn(room, 1);
  }
}

// Play card
function playCard(room, player, cardId, chosenColor) {
  if (room.status !== "playing") {
    throw new Error("The game has not started.");
  }

  if (currentPlayer(room) !== player) {
    throw new Error("It is not your turn.");
  }

  // After drawing, only the newly drawn card can be played.
  if (room.drawnBy === player.id) {
    if (room.drawnCardId !== cardId) {
      throw new Error(
        "After drawing, you can only play the card you just drew."
      );
    }
  }

  const handIndex = player.hand.findIndex(
    card => card.id === cardId
  );

  if (handIndex === -1) {
    throw new Error("Card not found in your hand.");
  }

  const playedCard = player.hand[handIndex];

  if (!canPlay(playedCard, room)) {
    throw new Error("You cannot play that card.");
  }

  // Basic Wild Draw Four restriction
  if (
    playedCard.value === "wild4" &&
    player.hand.some(
      card => card.color === room.currentColor
    )
  ) {
    throw new Error(
      "You cannot play Wild Draw Four while holding a card of the current color."
    );
  }

  // Validate chosen wild color
  if (
    playedCard.color === "wild" &&
    !COLORS.includes(chosenColor)
  ) {
    throw new Error("Choose a valid color.");
  }

  // Remove card from hand
  player.hand.splice(handIndex, 1);

  // Put card on discard pile
  room.discard.push(playedCard);

  room.currentColor =
    playedCard.color === "wild"
      ? chosenColor
      : playedCard.color;

  // The draw action is now complete.
  clearDrawState(room);

  // Check winner
  if (player.hand.length === 0) {
    room.status = "finished";
    room.winner = player.name;
    return;
  }

  // Apply card effect
  switch (playedCard.value) {
    case "skip":
      // Skip the next player.
      advanceTurn(room, 2);
      break;

    case "reverse":
      room.direction *= -1;

      if (room.players.length === 2) {
        // In a two-player game, Reverse acts like Skip.
        advanceTurn(room, 2);
      } else {
        advanceTurn(room, 1);
      }
      break;

    case "draw2":
      advanceTurn(room, 1);
      drawCards(room, currentPlayer(room), 2);

      // Skip the player who drew two cards.
      advanceTurn(room, 1);
      break;

    case "wild4":
      advanceTurn(room, 1);
      drawCards(room, currentPlayer(room), 4);

      // Skip the player who drew four cards.
      advanceTurn(room, 1);
      break;

    default:
      advanceTurn(room, 1);
  }
}

// Remove player
function removePlayer(room, player) {
  const oldIndex = room.players.indexOf(player);

  if (room.drawnBy === player.id) {
    clearDrawState(room);
  }

  room.players = room.players.filter(
    p => p.id !== player.id
  );

  if (room.players.length === 0) {
    rooms.delete(room.id);
    return;
  }

  if (room.hostId === player.id) {
    room.hostId = room.players[0].id;
    room.players[0].isHost = true;
  }

  if (oldIndex < room.turn) {
    room.turn--;
  }

  if (room.turn >= room.players.length) {
    room.turn = 0;
  }

  // If the current player leaves during a game,
  // move the turn to a valid player.
  if (room.players.length > 0 && room.turn < 0) {
    room.turn = 0;
  }
}

// Socket connection
io.on("connection", socket => {
  console.log("Player connected:", socket.id);

  // Create room
  socket.on("room:create", ({ name } = {}) => {
    name = String(name || "").trim().slice(0, 18);

    if (!name) {
      return sendError(socket, "Enter your name.");
    }

    const roomId = generateRoomCode();

    const player = {
      id: generateToken(),
      socketId: socket.id,
      name,
      hand: [],
      isHost: true
    };

    const room = {
      id: roomId,
      hostId: player.id,
      players: [player],

      status: "waiting",

      deck: [],
      discard: [],

      turn: 0,
      direction: 1,
      currentColor: null,

      winner: null,

      // Draw tracking
      drawnBy: null,
      drawnCardId: null
    };

    rooms.set(roomId, room);

    socket.join(roomId);

    socket.emit("room:joined", {
      roomId,
      playerToken: player.id
    });

    emitRoom(room);
  });

  // Join room
  socket.on("room:join", ({ roomId, name } = {}) => {
    roomId = String(roomId || "").trim().toUpperCase();
    name = String(name || "").trim().slice(0, 18);

    const room = rooms.get(roomId);

    if (!name) {
      return sendError(socket, "Enter your name.");
    }

    if (!room) {
      return sendError(socket, "Room not found.");
    }

    if (room.status !== "waiting") {
      return sendError(
        socket,
        "The game has already started."
      );
    }

    if (room.players.length >= 6) {
      return sendError(socket, "Room is full.");
    }

    if (
      room.players.some(
        p => p.name.toLowerCase() === name.toLowerCase()
      )
    ) {
      return sendError(
        socket,
        "Name already exists in this room."
      );
    }

    const player = {
      id: generateToken(),
      socketId: socket.id,
      name,
      hand: [],
      isHost: false
    };

    room.players.push(player);

    socket.join(roomId);

    socket.emit("room:joined", {
      roomId,
      playerToken: player.id
    });

    emitRoom(room);
  });

  // Reconnect player
  socket.on("room:reconnect", ({ roomId, playerToken } = {}) => {
    const room = rooms.get(
      String(roomId || "").toUpperCase()
    );

    const player = room?.players.find(
      p => p.id === playerToken
    );

    if (!player) {
      return sendError(
        socket,
        "Your saved session is unavailable. Join again."
      );
    }

    player.socketId = socket.id;

    socket.join(room.id);

    socket.emit("room:joined", {
      roomId: room.id,
      playerToken: player.id
    });

    emitRoom(room);
  });

  // Start game
  socket.on("game:start", () => {
    const room = findRoomBySocket(socket);

    if (!room) {
      return sendError(socket, "You are not in a room.");
    }

    const player = findPlayer(room, socket);

    if (player.id !== room.hostId) {
      return sendError(
        socket,
        "Only the host can start."
      );
    }

    if (room.players.length < 2) {
      return sendError(
        socket,
        "At least 2 players are required."
      );
    }

    if (room.status !== "waiting") {
      return sendError(
        socket,
        "Game already started."
      );
    }

    startGame(room);
    emitRoom(room);
  });

  // Play card
  socket.on("game:play", ({ cardId, color } = {}) => {
    const room = findRoomBySocket(socket);

    if (!room) {
      return sendError(socket, "You are not in a room.");
    }

    try {
      playCard(
        room,
        findPlayer(room, socket),
        cardId,
        color
      );

      emitRoom(room);
    } catch (err) {
      sendError(socket, err.message);
    }
  });

  // Draw exactly one card
  socket.on("game:draw", () => {
    const room = findRoomBySocket(socket);

    if (!room || room.status !== "playing") {
      return sendError(socket, "Game is not active.");
    }

    const player = findPlayer(room, socket);

    if (currentPlayer(room) !== player) {
      return sendError(socket, "It is not your turn.");
    }

    // Prevent multiple draws in one turn.
    if (room.drawnBy === player.id) {
      return sendError(
        socket,
        "You have already drawn a card this turn."
      );
    }

    const drawnCards = drawCards(room, player, 1);

    // If no card could be drawn, end the turn.
    if (drawnCards.length === 0) {
      clearDrawState(room);
      advanceTurn(room);
      emitRoom(room);
      return;
    }

    const drawnCard = drawnCards[0];

    // If the drawn card is playable, give the player a choice.
    if (canPlay(drawnCard, room)) {
      room.drawnBy = player.id;
      room.drawnCardId = drawnCard.id;
    } else {
      // Unplayable card means the turn ends automatically.
      clearDrawState(room);
      advanceTurn(room);
    }

    emitRoom(room);
  });

  // End turn after drawing a playable card
  socket.on("game:endTurn", () => {
    const room = findRoomBySocket(socket);

    if (!room || room.status !== "playing") {
      return sendError(socket, "Game is not active.");
    }

    const player = findPlayer(room, socket);

    if (currentPlayer(room) !== player) {
      return sendError(socket, "It is not your turn.");
    }

    // A player can end their turn only after drawing.
    if (room.drawnBy !== player.id) {
      return sendError(
        socket,
        "You must draw a card before ending your turn."
      );
    }

    clearDrawState(room);

    advanceTurn(room);

    emitRoom(room);
  });

  // Call UNO
  socket.on("game:uno", () => {
    const room = findRoomBySocket(socket);

    const player = room && findPlayer(room, socket);

    if (!player || player.hand.length !== 1) {
      return sendError(
        socket,
        "You can call UNO when you have one card left."
      );
    }

    io.to(room.id).emit(
      "game:notice",
      `${player.name} called UNO!`
    );
  });

  // Leave room
  socket.on("room:leave", () => {
    const room = findRoomBySocket(socket);

    if (!room) return;

    const player = findPlayer(room, socket);

    socket.leave(room.id);

    removePlayer(room, player);

    if (rooms.has(room.id)) {
      emitRoom(room);
    }
  });

  // Disconnect
  socket.on("disconnect", () => {
    for (const room of rooms.values()) {
      const player = findPlayer(room, socket);

      if (player) {
        player.socketId = null;

        io.to(room.id).emit(
          "game:notice",
          `${player.name} disconnected.`
        );
      }
    }

    console.log("Player disconnected:", socket.id);
  });
});

// Start server
const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(`UNO server listening on port ${PORT}`);
});